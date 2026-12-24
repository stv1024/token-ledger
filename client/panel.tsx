import type { PluginTheme } from '@getpaseo/plugin';
import { useAgent, type PluginAgentPanelProps } from '@getpaseo/plugin/client';
import { copyText, ScrollView } from '@getpaseo/plugin/client/ui';
import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import type { Ctx, InFlight, SyncResult } from '../shared/ledger.ts';
import { hitRate } from '../shared/pricing.ts';
import { Button, HeaderActions, line, LiveStatus, Notice, Ranges, type Themed } from './controls.tsx';
import { useLedgerHistory } from './data.ts';
import { useDenseLayout } from './layout.ts';
import { amount, compact, dayLabel, hitLabel, knownTokens, PAGE_SIZE, parts, turnScale, type Counts } from './metrics.ts';
import { useRangeStart, type Range } from './range.ts';
import { Legend, SummaryCard } from './summary.tsx';
import { Turn } from './turns.tsx';
import { fmtDuration, fmtTime, fmtTokens } from './ui.tsx';

function liveCounts(counts: Counts) {
  if (knownTokens(counts) === null) return null;
  return parts.map(([key, label]) => label + ' ' + compact(counts[key] ?? null)).join(' · ');
}

function useElapsed(startedAt: string | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  if (!startedAt) return "";
  return fmtDuration(Math.max(0, now - Date.parse(startedAt)));
}

function CtxBar({ ctx, theme }: { ctx: Ctx; theme: PluginTheme }) {
  const ratio = ctx.max > 0 ? Math.min(1, ctx.used / ctx.max) : 0;
  return (
    <View style={{ gap: 4 }}>
      <View style={{ height: 4, borderRadius: 2, backgroundColor: theme.colors.border, overflow: "hidden" }}>
        <View
          style={{
            width: `${Math.round(ratio * 100)}%`,
            height: 4,
            borderRadius: 2,
            backgroundColor: theme.colors.accent,
          }}
        />
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>
        context {fmtTokens(ctx.used)} / {fmtTokens(ctx.max)}
      </Text>
    </View>
  );
}

function InFlightCard({ inFlight, seq, theme }: { inFlight: InFlight; seq: number; theme: PluginTheme }) {
  const elapsed = useElapsed(inFlight.startedAt);
  const tokens = liveCounts(inFlight);
  const pct = hitLabel(hitRate(inFlight.cached, inFlight.promptTokens, inFlight.minPromptTokens));
  const ctx = inFlight.ctxUsed !== null && inFlight.ctxMax !== null ? { used: inFlight.ctxUsed, max: inFlight.ctxMax } : null;
  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.accent,
        borderWidth: 1,
        borderRadius: 10,
        padding: 12,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.accent }} />
        <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600", flex: 1 }}>
          Turn #{seq} in progress
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
          {elapsed}
        </Text>
      </View>
      {tokens ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
          {tokens}
          {` · cache hit ${pct}`}
          {inFlight.modelCalls != null && inFlight.modelCalls > 0 ? ` · ${inFlight.modelCalls} observation${inFlight.modelCalls > 1 ? 's' : ''}` : ''}
        </Text>
      ) : (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontStyle: "italic" }}>
          Waiting for usage
        </Text>
      )}
      {inFlight.tokenScope !== 'turn' ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
        {inFlight.tokenScope} snapshot, not current-turn usage. Excluded from totals.
      </Text> : null}
      {inFlight.effectiveCostUsd !== null ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
          {amount(inFlight.effectiveCostUsd, inFlight.costSource !== 'reported')} {inFlight.partialCost ? 'partial estimate' : 'current turn'}
        </Text>
      ) : null}
      {inFlight.pricingWarning ? <Text style={{ color: theme.colors.statusWarning, fontSize: 11 }}>{inFlight.pricingWarning}</Text> : null}
      {ctx ? <CtxBar ctx={ctx} theme={theme} /> : null}
      {inFlight.usageGap ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>Connection interrupted · usage may be incomplete.</Text> : null}
    </View>
  );
}

function LiveUsage({ data, theme, dense }: Themed & { data: SyncResult; dense: boolean }) {
  const snapshot = data.usageSnapshot;
  return <>
    {data.inFlight ? <InFlightCard inFlight={data.inFlight} seq={data.summary.turns + 1} theme={theme} />
      : data.ctx && <CtxBar ctx={data.ctx} theme={theme} />}
    {snapshot && <View style={{ gap: 8, backgroundColor: theme.colors.surface1, padding: 12, borderRadius: 8 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: '600' }}>
        Latest {snapshot.scope === 'session' ? 'session / branch' : 'unknown-scope'} snapshot
      </Text>
      <Legend theme={theme} counts={snapshot} dense={dense} exact />
      <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
        {snapshot.reportedCostUsd != null ? `Reported cost ${amount(snapshot.reportedCostUsd)} · ` : ''}
        Excluded from turn totals{snapshot.observedAt && ` · ${fmtTime(snapshot.observedAt)}`}
      </Text>
    </View>}
  </>;
}

type PanelActions = { openOverview(range: Range): void; openSettings(): void };

type SessionProps = Themed & {
  actions?: PanelActions;
  agentId: string; compact: boolean; title: string; subtitle?: string;
  initialRange: Range; onBack?(): void; openAgent?(): void;
};

export function SessionLedger({ theme, agentId, compact, title, subtitle, initialRange, onBack, openAgent, actions }: SessionProps) {
  const [copyLabel, setCopyLabel] = useState('Copy ID');
  useEffect(() => {
    if (copyLabel === 'Copy ID') return;
    const timer = setTimeout(() => setCopyLabel('Copy ID'), 2000);
    return () => clearTimeout(timer);
  }, [copyLabel]);
  const [range, setRange] = useState(initialRange);
  const history = useLedgerHistory(agentId, { since: useRangeStart(range), limit: PAGE_SIZE });
  const { live, data, request, invalidated, hasUpdates, error } = history;
  const { dense, width, setWidth } = useDenseLayout(compact);
  const [focus, setFocus] = useState<number | null>(null);
  function changeRange(next: Range) { setRange(next); setFocus(null); }
  const back = useRef<View>(null);
  useEffect(() => { back.current?.focus(); }, []);
  const c = theme.colors;
  const scale = data && turnScale(data);
  const keyboard = onBack ? { onKeyDown: (event: { key: string; stopPropagation(): void }) => {
    if (event.key === 'Escape') { event.stopPropagation(); onBack(); }
  } } : {};
  return <View style={{ flex: 1 }} {...keyboard}>
    <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} onLayout={e => setWidth(e.nativeEvent.layout.width)}
      contentContainerStyle={{ width: '100%', maxWidth: 1100, alignSelf: 'center', padding: dense ? 12 : 24, gap: 16 }}>
      {onBack && <View style={{ ...line, flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <Button theme={theme} label="All sessions" icon="ArrowLeft" buttonRef={back} onPress={onBack}
          style={{ borderColor: 'transparent', paddingHorizontal: 2 }} />
        <Button theme={theme} label={copyLabel} icon="Copy" accessibilityLabel="Copy full agent ID"
          onPress={() => copyText(agentId).then(() => setCopyLabel('Copied'), () => setCopyLabel('Copy failed'))} />
        {openAgent && <Button theme={theme} label="Open agent" icon="ArrowUpRight" onPress={openAgent} />}
      </View>}
      <View style={{ ...line, zIndex: 2, flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text accessibilityRole="header" numberOfLines={2} style={{ color: c.foreground, fontSize: dense ? 19 : 23, fontWeight: '700' }}>
            {title}
          </Text>
          {!!subtitle && <Text numberOfLines={2} style={{ fontSize: 12, color: c.foregroundMuted }}>{subtitle}</Text>}
        </View>
        {width >= 720 && <Ranges theme={theme} dense={dense} range={range} onRange={changeRange} />}
        {actions && <HeaderActions theme={theme} openOverview={() => actions.openOverview(range)}
          openSettings={actions.openSettings} />}
        {width < 720 && <View style={{ width: '100%' }}>
          <Ranges theme={theme} dense={dense} range={range} onRange={changeRange} />
        </View>}
      </View>
      <LiveStatus theme={theme} live={live} frozen />
      {live.data && <LiveUsage data={live.data} theme={theme} dense={dense} />}
      {error && <Notice theme={theme} warning message={invalidated ? 'History changed. Reload to continue.' : 'Could not load history.'}
        retry={history.retry} />}
      {invalidated && !error && <Notice theme={theme} message="Updating saved history…" />}
      {!data && !error && !live.loading && !live.error && !invalidated && <Notice theme={theme} message="Loading history…" />}
      {data && <>
        <SummaryCard theme={theme} dense={dense} summary={data.summary} coverage={data.coverage} session />
        <View style={{ ...line, flexWrap: 'wrap', justifyContent: 'space-between' }}>
          <Text accessibilityLiveRegion="polite" style={{ color: c.foreground, fontSize: 16, fontWeight: '600' }}>
            Saved records <Text style={{ fontSize: 13, color: c.foregroundMuted }}>{data.rows.length} / {data.matchedRows}</Text>
          </Text>
          <Button theme={theme} icon="RefreshCw" disabled={request === 'first'} label={
            request === 'first' ? 'Refreshing…' : hasUpdates ? 'New records · Refresh' : 'Refresh'}
            onPress={() => { setFocus(null); void history.refresh(); }} />
        </View>
        {!!data.rows.length && <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 12, color: c.foregroundMuted }}>
            Newest saved first{scale?.peak != null &&
              ` · ${scale.loadedOnly ? 'Loaded peak' : 'Range peak'} ${scale.peak.toLocaleString('en-US')} tok`}
          </Text>
          {data.rows.map(({ rowKey, row }, index) => {
            const date = dayLabel(row.endedAt);
            const group = index === 0 || date !== dayLabel(data.rows[index - 1].row.endedAt);
            return <View key={rowKey}>
              {group && <Text style={{ fontSize: 12, fontWeight: '500', color: c.foregroundMuted,
                backgroundColor: c.surface1, padding: 9, borderRadius: 6 }}>{date}</Text>}
              <Turn row={row} theme={theme} scale={scale?.peak ?? null} dense={dense} focus={index === focus} />
            </View>;
          })}
          {!!data.summary.partialCostTurns && <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>* Partial estimate</Text>}
        </View>}
        {data.nextCursor && <Button theme={theme} disabled={!!request || invalidated} style={{ alignSelf: 'center', minHeight: 42 }}
          label={request === 'more' ? 'Loading…' : `Load earlier records · ${data.matchedRows - data.rows.length} left`}
          onPress={() => { setFocus(data.rows.length); void history.loadMore(); }} />}
      </>}
    </ScrollView>
  </View>;
}

export function TokenLedgerPanel({ theme, layout, params: { agentId }, openOverview, openSettings }: PluginAgentPanelProps & PanelActions) {
  const agent = useAgent(agentId);
  return <SessionLedger key={agentId} theme={theme} compact={layout.compact} agentId={agentId}
    title={agent?.title || agentId.slice(0, 8)} subtitle={[agent?.provider, agent?.model].filter(Boolean).join(' · ')}
    initialRange="all" actions={{ openOverview, openSettings }} />;
}
