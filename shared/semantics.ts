/** Usage belongs to the harness contract, never to the selected model name. */
export type UsageSemantics = { inputIncludesCached: boolean };
export type TokenScope = 'turn' | 'session' | 'unknown';

const CLAUDE = /^(?:claude|anthropic)(?:$|[-/:])/i;
const CODEX = /^codex(?:$|[-/:])/i;
const OMP = /^omp(?:$|[-/:])/i;
const ANTIGRAVITY = /^antigravity(?:$|[-/:])/i;
const CURSOR = /^cursor(?:$|[-/:])/i;
const known = (provider: string) => CLAUDE.test(provider) || CODEX.test(provider) || OMP.test(provider)
  || ANTIGRAVITY.test(provider) || CURSOR.test(provider);

// Custom providers declared with `extends` in the daemon config run their base harness.
let bases = new Map<string, string>();
let basesRevision = 0;

export function setProviderBases(next: Record<string, string>) {
  const map = new Map(Object.entries(next));
  if (JSON.stringify([...map]) === JSON.stringify([...bases])) return;
  bases = map;
  basesRevision++;
}
export const providerBasesRevision = () => basesRevision;

/** The harness whose usage contract a provider follows; unresolved names stay as they are. */
export function harnessOf(provider: string | null): string | null {
  let current = provider;
  for (let depth = 0; current && !known(current) && depth < 4; depth++) {
    const base = bases.get(current);
    if (!base) break;
    current = base;
  }
  return current && known(current) ? current : provider;
}

export function providerSemantics(provider: string | null): {
  tokens: 'turn' | 'request' | 'session' | 'unknown'; cost: 'session' | 'unknown';
} {
  const harness = harnessOf(provider) ?? '';
  if (CLAUDE.test(harness)) return { tokens: 'turn', cost: 'session' };
  if (CODEX.test(harness)) return { tokens: 'request', cost: 'unknown' };
  // OMP exposes current-branch session totals, not monotonic billing counters.
  // Without branch epochs and final-drain ordering, neither tokens nor cost
  // can safely be differenced into turns.
  if (OMP.test(harness)) return { tokens: 'session', cost: 'unknown' };
  // Paseo's ACP connection reports the usage of each prompt response; no cost.
  if (ANTIGRAVITY.test(harness)) return { tokens: 'turn', cost: 'unknown' };
  // Cursor puts one prompt's usage on turn_completed. input_tokens already
  // includes cache reads and writes. No runtime cost is reported.
  if (CURSOR.test(harness)) return { tokens: 'turn', cost: 'unknown' };
  return { tokens: 'unknown', cost: 'unknown' };
}

/**
 * The usage of a turn arrives only as an agent snapshot around its outcome, and
 * the outcome event has none (Paseo ACP providers, verified in 0.18.1). Snapshots
 * between two prompt responses repeat the previous response's usage, even when
 * they name a newer active turn.
 */
export function lateTurnUsage(provider: string | null): boolean {
  return ANTIGRAVITY.test(harnessOf(provider) ?? '');
}

/** OpenRouter namespace for the bare model IDs that a harness reports. */
export function modelNamespace(provider: string | null, model?: string | null): string | null {
  const harness = harnessOf(provider) ?? '';
  if (ANTIGRAVITY.test(harness)) return 'google';
  // Cursor reports the selected model id without a vendor prefix, and one agent
  // can switch vendors. Only prefix ids whose vendor is unambiguous.
  if (!CURSOR.test(harness) || !model || model.includes('/')) return null;
  const id = model.trim().toLowerCase();
  if (id.startsWith('grok')) return 'x-ai';
  if (id.startsWith('gemini')) return 'google';
  if (/^(?:gpt-|o\d|chatgpt-)/.test(id)) return 'openai';
  return null;
}

export function tokenScope(record: { provider: string | null; harness?: string | null; tokenScope?: TokenScope }): TokenScope {
  if (record.tokenScope) return record.tokenScope;
  const scope = providerSemantics(record.harness ?? record.provider).tokens;
  return scope === 'request' ? 'turn' : scope;
}

export function usageSemantics(provider: string | null): UsageSemantics | null {
  const harness = harnessOf(provider) ?? '';
  if (CLAUDE.test(harness) || OMP.test(harness) || ANTIGRAVITY.test(harness)) return { inputIncludesCached: false };
  if (CODEX.test(harness) || CURSOR.test(harness)) return { inputIncludesCached: true };
  return null;
}

/** Uncached input; when writes are unavailable it can still contain writes. */
export function freshInput(
  semantics: UsageSemantics | null,
  input: number | null,
  cached: number | null,
  cacheWrite?: number | null,
): number | null {
  if (!semantics?.inputIncludesCached || input === null) return input;
  if (cached === null) return null;
  const remaining = input - cached - (cacheWrite ?? 0);
  return remaining >= 0 ? remaining : null;
}

/** Complete prompt size from raw usage; missing counts are not measured zero. */
export function promptTokens(provider: string | null, usage: {
  input: number | null; cached: number | null; cacheWrite?: number | null;
}): number | null {
  const semantics = usageSemantics(provider);
  if (!semantics || usage.input === null) return null;
  if (semantics.inputIncludesCached) {
    if (usage.cached != null && usage.cached + (usage.cacheWrite ?? 0) > usage.input) return null;
    return usage.input;
  }
  if (usage.cached === null || usage.cacheWrite == null) return null;
  return usage.input + usage.cached + usage.cacheWrite;
}

/**
 * Smallest prompt the known counts allow. It is the complete prompt when that is known.
 * When only the cache write is missing (Claude/OMP), it is input + read, so read / floor
 * is an upper bound of the hit rate. Codex input already contains the write.
 */
export function minPromptTokens(provider: string | null, usage: {
  input: number | null; cached: number | null; cacheWrite?: number | null;
}): number | null {
  const complete = promptTokens(provider, usage);
  if (complete !== null) return complete;
  const semantics = usageSemantics(provider);
  if (!semantics || semantics.inputIncludesCached || usage.input === null || usage.cached === null) return null;
  return usage.input + usage.cached;
}
