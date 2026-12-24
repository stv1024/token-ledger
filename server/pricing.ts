import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from 'node:crypto';
import { providerBaseEntries } from '../shared/semantics.ts';
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { CostSource, TurnRecord, TurnRow } from "../shared/ledger.ts";
import { canonicalModel, costBreakdownWithPricing, knownCost, modelPricing, partialCost, type CostBreakdown, type ModelPricing } from "../shared/pricing.ts";
import { isCursor, freshInput, minPromptTokens, modelNamespace, promptTokens, providerBasesRevision, tokenScope, usageSemantics } from "../shared/semantics.ts";
import { getPreferences, preferencesRevision } from './preferences.ts';
import { notifyLedgerFeed } from './feed.ts';

type PriceTier = ModelPricing & { upToInputTokens?: number };
type PriceEntry = { providers?: string[]; model: string; aliases?: string[]; tiers: PriceTier[] };
const ReferenceModel = z.object({
  provider: z.string().min(1), model: z.string().min(1),
  openRouterId: z.string().regex(/^[^\s/]+\/[^\s/]+$/),
}).strict();

export const PriceFileSchema = z.object({
  version: z.literal(1),
  currency: z.literal("USD"),
  updatedAt: z.string().optional(),
  referenceModels: z.array(ReferenceModel).optional(),
  prices: z.array(
    z.object({
      providers: z.array(z.string()).optional(),
      model: z.string(),
      aliases: z.array(z.string().min(1)).optional(),
      tiers: z.array(
        z.object({
          upToInputTokens: z.number().int().positive().optional(),
          input: z.number().nonnegative(),
          cacheRead: z.number().finite().nonnegative().optional(),
          cacheWrite: z.number().finite().nonnegative().optional(),
          output: z.number().nonnegative(),
        }),
      ).min(1).refine((tiers) => tiers.every((tier, i) =>
        i === tiers.length - 1 ? tier.upToInputTokens === undefined :
          tier.upToInputTokens !== undefined && (i === 0 || tier.upToInputTokens > tiers[i - 1].upToInputTokens!)
      ), 'Tiers must increase and end with an unbounded tier'),
    }),
  ),
});

const DATA_DIR = join(process.env.PASEO_HOME ?? join(homedir(), ".paseo"), "plugins", "token-ledger");
const PRICE_FILE = join(DATA_DIR, "pricing.json");
const OPENROUTER_CACHE_FILE = join(DATA_DIR, "openrouter-pricing.json");
const OPENROUTER_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function providerMatches(entry: PriceEntry, provider: string | null): boolean {
  if (!entry.providers?.length) return true;
  return entry.providers.some((part) => (provider ?? '').toLowerCase().includes(part.toLowerCase()));
}

function chooseTier(entry: PriceEntry, prompt: number | null): PriceTier | null {
  if (entry.tiers.length === 1) return entry.tiers[0];
  if (prompt === null) return null;
  return entry.tiers.find((tier) => tier.upToInputTokens === undefined || prompt <= tier.upToInputTokens) ?? null;
}


type OpenRouterPrice = { id: string; prompt: number; completion: number; cacheRead?: number; cacheWrite?: number };
const OpenRouterCacheSchema = z.object({
  fetchedAt: z.string().datetime(),
  prices: z.array(z.object({ id: z.string(), prompt: z.number().finite().nonnegative(),
    completion: z.number().finite().nonnegative(), cacheRead: z.number().finite().nonnegative().optional(),
    cacheWrite: z.number().finite().nonnegative().optional() })),
});

let overridePrices: PriceEntry[] = [];
let referenceModels: z.infer<typeof ReferenceModel>[] = [];
let openRouterPrices: OpenRouterPrice[] = [];
let loadPromise: Promise<void> | null = null;
let revision = 0;
function bumpRevision() { revision++; notifyLedgerFeed(); }
export const pricingRevision = () => `${revision}:${preferencesRevision()}:${providerBasesRevision()}`;

let cachedRevision = '';
let fingerprint = '';
/** Process counters can repeat across restarts. Bump the format when built-in rules change. */
export function interpretation() {
  const current = pricingRevision();
  if (cachedRevision !== current) {
    const { openRouterPricing, builtinPricing, customPricesOverride } = getPreferences();
    fingerprint = createHash('sha256').update(JSON.stringify([
      'history-v1', providerBaseEntries(), overridePrices, openRouterPricing, builtinPricing,
      customPricesOverride, openRouterPricing ? openRouterPrices : [],
      ...(openRouterPricing && referenceModels.length ? [referenceModels] : []),
    ])).digest('base64url');
    cachedRevision = current;
  }
  return fingerprint;
}

async function readOverrides() {
  const config = PriceFileSchema.parse(JSON.parse(await readFile(PRICE_FILE, "utf8")));
  const references = config.referenceModels ?? [];
  if (JSON.stringify([config.prices, references]) !== JSON.stringify([overridePrices, referenceModels])) {
    overridePrices = config.prices;
    referenceModels = references;
    bumpRevision();
  }
}

async function loadOverrides(): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  try {
    await readOverrides();
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      console.error('token-ledger: invalid pricing.json; custom estimates unavailable', error);
      return;
    }
    // Community installations start with no account-specific pricing policy.
    const empty = { version: 1, currency: 'USD', prices: [] };
    try {
      await writeFile(PRICE_FILE, `${JSON.stringify(empty, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    } catch (writeError) {
      if (!(writeError instanceof Error && 'code' in writeError && writeError.code === 'EEXIST')) throw writeError;
      await readOverrides();
    }
  }
}

let refreshPromise: Promise<void> | null = null;
let nextRefresh = 0;
let nextOverrideCheck = 0;
async function loadCachedPrices(): Promise<void> {
  try {
    const cached = OpenRouterCacheSchema.parse(JSON.parse(await readFile(OPENROUTER_CACHE_FILE, "utf8")));
    openRouterPrices = cached.prices;
    nextRefresh = Math.min(Date.parse(cached.fetchedAt), Date.now()) + OPENROUTER_MAX_AGE_MS;
  } catch {}
}
function refreshPrices(): void {
  if (!getPreferences().openRouterPricing || refreshPromise || Date.now() < nextRefresh) return;
  nextRefresh = Date.now() + 5 * 60 * 1000;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  refreshPromise = (async () => {
    const response = await fetch("https://openrouter.ai/api/v1/models", { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as { data?: Array<{ id?: string; pricing?: Record<string, string> }> };
    const prices = (body.data ?? []).flatMap((item): OpenRouterPrice[] => {
      const prompt = Number(item.pricing?.prompt);
      const completion = Number(item.pricing?.completion);
      if (!item.id || !Number.isFinite(prompt) || prompt < 0 || !Number.isFinite(completion) || completion < 0) return [];
      const readPrice = item.pricing?.input_cache_read;
      const rawCache = typeof readPrice === 'string' && readPrice.trim() !== '' ? Number(readPrice) : NaN;
      const writePrice = item.pricing?.input_cache_write;
      const rawWrite = typeof writePrice === 'string' && writePrice.trim() !== '' ? Number(writePrice) : NaN;
      return [{
        id: item.id,
        prompt: prompt * 1_000_000,
        completion: completion * 1_000_000,
        ...(Number.isFinite(rawCache) && rawCache >= 0 ? { cacheRead: rawCache * 1_000_000 } : {}),
        ...(Number.isFinite(rawWrite) && rawWrite >= 0 ? { cacheWrite: rawWrite * 1_000_000 } : {}),
      }];
    });
    if (!prices.length) throw new Error('Empty pricing response');
    const cached = OpenRouterCacheSchema.parse({ fetchedAt: new Date().toISOString(), prices });
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(OPENROUTER_CACHE_FILE, `${JSON.stringify(cached)}\n`, "utf8");
    openRouterPrices = prices;
    bumpRevision();
    nextRefresh = Date.now() + OPENROUTER_MAX_AGE_MS;
  })().catch((error) => {
    console.error("token-ledger: OpenRouter pricing refresh failed; using cached prices", error);
  }).finally(() => { clearTimeout(timeout); refreshPromise = null; });
}

/** Local pricing is available immediately; remote freshness never blocks RPC. */
export async function ensurePricing(): Promise<void> {
  loadPromise ??= Promise.all([loadOverrides(), loadCachedPrices()]).then(() => {
    bumpRevision(); nextOverrideCheck = Date.now() + 30000;
  }).catch((error) => { loadPromise = null; throw error; });
  await loadPromise;
  if (Date.now() >= nextOverrideCheck) {
    nextOverrideCheck = Date.now() + 30000;
    try {
      await readOverrides();
    } catch (error) { console.error('token-ledger: retaining last valid pricing overrides', error); }
  }
  refreshPrices();
}

function lookupOpenRouter(provider: string | null, model: string): ModelPricing | null {
  const find = (id: string) => {
    const canonical = canonicalModel(id);
    const matches = openRouterPrices.filter((price) => canonicalModel(price.id) === canonical);
    return matches.length === 1 ? matches[0] : null;
  };
  // A harness that reports bare model IDs gets its vendor namespace, and only after an exact miss.
  const namespace = model.includes('/') ? null : modelNamespace(provider);
  const price = find(model) ?? (namespace ? find(`${namespace}/${model}`) : null);
  if (!price) return null;
  return { input: price.prompt, cacheRead: price.cacheRead, cacheWrite: price.cacheWrite, output: price.completion };
}

/** Detect the old lossy matching rule only to warn; never select a price with it. */
function legacyPriceKey(value: string): string {
  let model = value.trim().toLowerCase();
  if (model.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(model);
      if (Array.isArray(parsed) && typeof parsed.at(-1) === 'string') model = parsed.at(-1);
    } catch {}
  }
  return (model.split('/').at(-1) ?? model).replace(/\[1m\]$/, '').replace(/[._]/g, '-').replace(/-+/g, '-');
}


type PriceMatch = { entry: PriceEntry } | { pricing: ModelPricing; source: 'openrouter' | 'builtin' } | { warning: string } | null;
const matches = new Map<string, PriceMatch>();
let matchesRevision = '';

/** Matching scans every price, so it runs once per provider and model until pricing changes. */
function matchPricing(provider: string | null, model: string): PriceMatch {
  const current = pricingRevision();
  if (current !== matchesRevision) { matches.clear(); matchesRevision = current; }
  const key = JSON.stringify([provider, model]);
  let match = matches.get(key);
  if (match === undefined) { match = findPricing(provider, model); matches.set(key, match); }
  return match;
}

function resolvePricing(provider: string | null, model: string | null, prompt: number | null): { pricing: ModelPricing; source: Exclude<CostSource, "reported"> } | { warning: string } | null {
  if (!model) return null;
  const match = matchPricing(provider, model);
  if (!match || !('entry' in match)) return match;
  const pricing = chooseTier(match.entry, prompt);
  return pricing ? { pricing, source: 'override' } : null;
}

function findPricing(provider: string | null, model: string): PriceMatch {
  const canonical = canonicalModel(model);
  const matches = overridePrices.filter((entry) =>
    [entry.model, ...(entry.aliases ?? [])].some((id) => canonicalModel(id) === canonical) && providerMatches(entry, provider));
  const scoped = matches.filter((entry) => entry.providers?.length);
  const candidates = scoped.length ? scoped : matches;
  if (candidates.length > 1) return { warning: `Multiple custom prices match ${model}. Keep one matching entry in pricing.json; reference-price fallback is blocked.` };
  if (candidates.length === 1) return { entry: candidates[0] };
  const legacyKey = legacyPriceKey(model);
  const formerScope = `${provider ?? ''} ${model}`.toLowerCase();
  const legacyMatch = overridePrices.some((entry) =>
    (!entry.providers?.length || entry.providers.some((scope) => formerScope.includes(scope.toLowerCase())))
    && [entry.model, ...(entry.aliases ?? [])].some((id) => legacyPriceKey(id) === legacyKey));
  if (legacyMatch) return { warning: `Review custom pricing for ${model}: add its full ID to model/aliases and check providers in pricing.json. The old name/provider folding is unsafe; reference-price fallback is blocked.` };
  const openrouter = getPreferences().openRouterPricing ? lookupOpenRouter(provider, model) : null;
  if (openrouter) return { pricing: openrouter, source: "openrouter" };
  // Explicit exact pairs only. Never substitute a local price or strip an ID suffix.
  if (getPreferences().openRouterPricing && referenceModels.length) {
    const refs = referenceModels.filter(r => r.provider === provider && r.model === model);
    if (refs.length > 1) return { warning: 'Multiple reference mappings match. Review referenceModels in pricing.json.' };
    if (refs.length) {
      const pricing = lookupOpenRouter(null, refs[0].openRouterId);
      return pricing ? { pricing, source: 'openrouter' }
        : { warning: 'Mapped reference price unavailable. Review referenceModels in pricing.json.' };
    }
  }
  const builtin = getPreferences().builtinPricing ? modelPricing(model) : null;
  return builtin ? { pricing: builtin, source: "builtin" } : null;
}

type PriceableUsage = Pick<TurnRecord, "provider" | "model" | "input" | "cached" | "cacheWrite" | "output"> & {
  harness?: TurnRecord['harness'];
  requests?: TurnRecord['requests'];
  tokenScope?: TurnRecord['tokenScope'];
};

/** Reference estimates only for usage with a verified per-turn accounting scope. */
export function estimateUsageCost(usage: PriceableUsage): {
  effectiveCostUsd: number | null;
  costSource: Exclude<CostSource, 'reported'> | null;
  costBreakdown: CostBreakdown | null;
  partialCost: boolean;
  pricingWarning: string | null;
} {
  const unavailable = { effectiveCostUsd: null, costSource: null, costBreakdown: null, partialCost: true, pricingWarning: null };
  const harness = usage.harness ?? usage.provider;
  const semantics = usageSemantics(harness);
  if (tokenScope(usage) !== 'turn' || !semantics) return unavailable;
  const requests = usage.requests?.length ? usage.requests : [usage];
  let breakdown: CostBreakdown | null = null;
  let source: Exclude<CostSource, 'reported'> | null = null;
  let incomplete = false;
  let pricingWarning: string | null = null;
  for (const request of requests) {
    const resolved = resolvePricing(usage.provider, usage.model, promptTokens(harness, request));
    if (!resolved) { incomplete = true; continue; }
    if ('warning' in resolved) { pricingWarning ??= resolved.warning; incomplete = true; continue; }
    const input = freshInput(semantics, request.input, request.cached, request.cacheWrite);
    const part = costBreakdownWithPricing({ ...request, input, costUsd: null }, resolved.pricing);
    if (!part) { incomplete = true; continue; }
    source = resolved.source;
    incomplete ||= partialCost(part);
    if (!breakdown) breakdown = { ...part };
    else {
      for (const field of ['inUsd', 'cacheUsd', 'cacheWriteUsd', 'outUsd'] as const) {
        const value = part[field];
        if (value != null) breakdown[field] = (breakdown[field] ?? 0) + value;
      }
    }
  }
  return { effectiveCostUsd: knownCost(breakdown), costSource: source, costBreakdown: breakdown, partialCost: incomplete || !breakdown, pricingWarning };
}

export function enrichTurn(record: TurnRecord, seq: number): TurnRow {
  const scope = tokenScope(record);
  const harness = record.harness ?? record.provider;
  const input = freshInput(usageSemantics(harness), record.input, record.cached, record.cacheWrite);
  const estimated = estimateUsageCost(record);
  const runtime = scope === 'turn' ? record.costUsd : null;
  // Runtimes can report list-price fallbacks for unbilled local models; the raw value stays on disk.
  const overridden = getPreferences().customPricesOverride && estimated.costSource === 'override' && estimated.effectiveCostUsd !== null;
  const reported = overridden ? null : runtime;
  const breakdown = estimated.costBreakdown && reported !== null
    ? { ...estimated.costBreakdown, otherUsd: reported - estimated.effectiveCostUsd! }
    : estimated.costBreakdown;
  return {
    ...record, input, seq, tokenScope: scope,
    ...(record.quality === 'unavailable' && !record.usageGap && isCursor(harness)
      ? { cursorUsageMissing: true } : {}),
    // Historical session/unknown rows counted snapshots, not model calls.
    modelCalls: scope === 'turn' ? record.modelCalls : null,
    promptTokens: promptTokens(harness, record),
    minPromptTokens: minPromptTokens(harness, record),
    incompleteUsage: scope !== 'turn' || record.quality !== 'exact' || !!record.usageGap
      || input === null || record.cached === null || record.cacheWrite == null || record.output === null,
    partialCost: reported === null && (estimated.partialCost || record.quality !== 'exact' || !!record.usageGap),
    pricingWarning: estimated.pricingWarning,
    costUsd: reported,
    effectiveCostUsd: reported ?? estimated.effectiveCostUsd,
    costSource: reported !== null ? 'reported' : estimated.costSource,
    costBreakdown: breakdown,
  };
}

export function pricingFilePath(): string {
  return PRICE_FILE;
}
