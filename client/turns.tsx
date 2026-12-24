import { Icon } from '@getpaseo/plugin/client/ui';
import { memo, useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { TurnRow } from '../shared/ledger.ts';
import { hitRate } from '../shared/pricing.ts';
import { Button, line, numeric, type Themed } from './controls.tsx';
import { amount, compact, costSource, dayLabel, hitLabel, knownTokens, parts, unknownReason, unavailableCost } from './metrics.ts';
import { Distribution, palette } from './summary.tsx';
import { fmtDuration } from './ui.tsx';

function Details({ row, theme }: Themed & { row: TurnRow }) {
  const c = theme.colors;
  const colors = palette(theme);
  type Cell = { part: typeof parts[number]; cost: boolean };
  const [hover, setHover] = useState<Cell>();
  const [focus, setFocus] = useState<Cell>();
  const [pinned, setPinned] = useState<Cell>();
  const active = hover ?? focus ?? pinned;
  const hint = active && unknownReason(row, active.part, active.cost);
  function unknown(part: Cell['part'], cost = false) {
    const cell = { part, cost };
    const matches = (other?: Cell) => other?.part === part && other.cost === cost;
    const reason = unknownReason(row, part, cost);
    const label = part[1] + (cost ? ' cost' : ' tokens');
    return <Pressable accessibilityRole="button" accessibilityLabel={`${label} unknown. ${reason.title}. ${reason.detail}`}
      onHoverIn={() => setHover(cell)} onHoverOut={() => setHover(undefined)}
      onFocus={() => setFocus(cell)} onBlur={() => setFocus(undefined)}
      onPress={() => { setFocus(undefined); setPinned(old => matches(old) ? undefined : cell); }}
      style={{ flex: 1, alignItems: 'flex-end', justifyContent: 'center', alignSelf: 'stretch', cursor: 'auto' }}>
      <Text style={{ ...numeric, fontSize: 11,
        color: c.foreground, cursor: 'auto' }}>Unknown</Text>
    </Pressable>;
  }
  const source = costSource(row);
  const split = row.tokenScope === 'turn' ? row.costBreakdown : null;
  const residual = split?.otherUsd;
  const flags = [
    row.status, row.durationMs != null && fmtDuration(row.durationMs), row.model ?? row.provider,
    row.modelCalls != null && `${row.modelCalls} observation${row.modelCalls === 1 ? '' : 's'}`,
  ].filter(Boolean).join(' · ');
  const reviewed = row.source === 'reviewed_omp' ? 'Session log · verified turn usage'
    : row.source === 'reviewed_cancel' ? 'Session log · recovered final request'
    : row.source === 'reviewed_cache' ? 'Session log · verified cache writes' : null;
  const note = row.cursorUsageMissing ? 'Cursor harness ? No usage received through ACP. The provider response is unknown.'
    : row.tokenScope !== 'turn' ? 'Snapshot excluded from turn totals.'
    : row.usageGap ? 'Connection interrupted. Some usage may be missing.'
    : row.incompleteUsage && knownTokens(row) == null ? 'No token counts available.' : null;
  return <View style={{ paddingHorizontal: 12, paddingTop: 8, gap: 8, paddingBottom: 15 }}>
    <Text style={{ fontSize: 12, color: c.foregroundMuted }}>{flags}</Text>
    {reviewed && <Text style={{ fontSize: 12, color: c.foreground }}>{reviewed}</Text>}
    {note && <Text style={{ color: c.foreground, fontSize: 12 }}>{note}</Text>}
    {row.tokenScope !== 'turn' && row.sessionCostUsd != null &&
      <Text style={{ color: c.foreground, fontSize: 12 }}>Reported session cost · {amount(row.sessionCostUsd)}</Text>}
    {!row.cursorUsageMissing && <View style={{ gap: 6, maxWidth: 470 }}>
      {parts.map(([key, label, usd], i) => <View key={key} style={line}>
        <View style={{ ...line, gap: 5, flex: 1, minWidth: 78 }}>
          <View style={{ backgroundColor: colors[i], width: 7, height: 7, borderRadius: 1.5 }} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{label}</Text>
        </View>
        {row[key] == null ? unknown(parts[i]) :
          <Text style={{ ...numeric, color: c.foreground, fontSize: 13, textAlign: 'right', flex: 1 }}>
            {row[key].toLocaleString('en-US')}
          </Text>}
        {split && (split[usd] == null ? unknown(parts[i], true) :
          <Text style={{ ...numeric, color: c.foreground, fontSize: 12, textAlign: 'right', flex: 1 }}>
            {amount(split[usd], true)}
          </Text>)}
      </View>)}
      {hint && <View accessibilityLiveRegion="polite" style={{ backgroundColor: c.surface2,
        padding: 8, borderRadius: 6, gap: 3 }}>
        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: '600' }}>{hint.title}</Text>
        <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 17 }}>{hint.detail}</Text>
      </View>}
    </View>}
    <View style={{ ...line, flexWrap: 'wrap', columnGap: 22 }}>
      {row.tokenScope === 'turn' && <Text style={{ fontSize: 12, color: c.foreground }}>
        Cache hit {hitLabel(hitRate(row.cached, row.promptTokens, row.minPromptTokens))}
      </Text>}
      {source && <Text style={{ fontSize: 12, color: c.foreground }}>
        Cost source · {source}{row.partialCost ? ' (partial)' : ''}
      </Text>}
    </View>
    {residual != null && Math.abs(residual) >= .000001 && <Text style={{ fontSize: 12, color: c.foregroundMuted }}>
      Reported cost less component estimates · {residual < 0 ? '−' : '+'}{amount(Math.abs(residual))}
    </Text>}
    {row.pricingWarning ? <Text style={{ fontSize: 12, color: c.foreground }}>{row.pricingWarning}</Text>
      : row.tokenScope === 'turn' && row.effectiveCostUsd == null && knownTokens(row) != null &&
        <Text style={{ fontSize: 12, color: c.foregroundMuted }}>No reported cost or usable price for this usage.</Text>}
  </View>;
}

export const Turn = memo(function Turn({ row, theme, scale, dense, focus }: Themed & {
  row: TurnRow; scale: number | null; dense: boolean; focus: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const ref = useRef<View>(null);
  useEffect(() => { if (focus) ref.current?.focus(); }, [focus]);
  const c = theme.colors;
  const snapshot = row.tokenScope !== 'turn';
  const total = snapshot ? null : knownTokens(row);
  const time = dayLabel(row.endedAt) === 'Undated' ? '' :
    new Date(row.endedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const status = [row.status !== 'completed' && row.status, row.usageGap && 'gap'].filter(Boolean).join(' · ');
  const tokens = snapshot ? `${row.tokenScope === 'session' ? 'Session' : 'Unknown scope'} snapshot` :
    total == null ? 'Unknown' : compact(total, row.incompleteUsage) + ' tok';
  const cost = snapshot ? 'Excluded' : row.effectiveCostUsd == null
    ? unavailableCost(total != null, !!row.pricingWarning)
    : amount(row.effectiveCostUsd, !!row.costSource && row.costSource !== 'reported');
  const bar = !!total && <Distribution theme={theme} counts={row} scale={scale} />;
  return <View style={{ backgroundColor: expanded ? c.surface1 : c.surface0, borderBottomWidth: 1, borderColor: c.border }}>
    <Button theme={theme} onPress={() => setExpanded(!expanded)} buttonRef={ref}
      accessibilityLabel={`Turn ${row.seq}, ${time}, ${row.status}, ${tokens}, ${cost}${row.usageGap ? ', usage gap' : ''}${row.partialCost && row.effectiveCostUsd != null ? ', partial estimate' : ''}`}
      accessibilityState={{ expanded }}
      style={{ flexDirection: 'column', minHeight: 48, borderColor: 'transparent', paddingVertical: 9,
        paddingHorizontal: dense ? 4 : 10 }}>
      <View style={{ ...line, alignSelf: 'stretch', gap: dense ? 5 : 10 }}>
        <Text style={{ ...numeric, color: c.foregroundMuted, fontSize: 12, minWidth: dense ? 26 : 46 }}>#{row.seq}</Text>
        <Text style={{ ...numeric, color: c.foreground, fontSize: 13 }}>{time}</Text>
        <View style={{ flex: 1 }}>{!dense && bar}</View>
        <Text style={{ ...numeric, width: dense ? 78 : snapshot ? 155 : 110, textAlign: 'right', color: c.foreground, fontSize: 13 }}>
          {tokens}
        </Text>
        <Text style={{ ...numeric, width: dense ? 72 : 104, textAlign: 'right', color: c.foreground, fontSize: 13, fontWeight: '600' }}>
          {cost}{row.partialCost && row.effectiveCostUsd != null ? ' *' : ''}
        </Text>
        <Icon name={expanded ? 'ChevronDown' : 'ChevronRight'} size={15} color={c.foregroundMuted} />
      </View>
      {dense && !!bar && <View style={{ alignSelf: 'stretch' }}>{bar}</View>}
      {!!status && !expanded && <Text style={{ color: c.foreground, fontSize: 12, alignSelf: 'flex-start' }}>{status}</Text>}
    </Button>
    {expanded && <Details row={row} theme={theme} />}
  </View>;
});
