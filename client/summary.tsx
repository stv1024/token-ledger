import { Icon } from '@getpaseo/plugin/client/ui';
import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import type { HistoryCoverage, Summary } from '../shared/ledger.ts';
import { summaryHitRate } from '../shared/pricing.ts';
import { compact, dayLabel, hitLabel, knownTokens, measure, parts, type Counts } from './metrics.ts';
import { Button, line, numeric, type Themed } from './controls.tsx';

// Only chart marks use categorical colors. The labels and segment order
// carry the same information without requiring color discrimination.
export function palette({ colors }: Themed['theme']) {
  const hex = colors.surface0.match(/^#([\da-f]{2})/i);
  const red = hex ? parseInt(hex[1], 16) : Number(colors.surface0.match(/\d+/)?.[0]);
  return red < 128 ? ['#7eaaff', '#55bca2', '#ebb569', '#c2a1fa'] : ['#386fb8', '#217960', '#a86010', '#8553ae'];
}

export function Distribution({ theme, counts, scale = knownTokens(counts) }: Themed & {
  counts: Counts; scale?: number | null;
}) {
  const colors = palette(theme);
  const total = knownTokens(counts);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [visible, setVisible] = useState(false);
  function cancel() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }
  useEffect(() => cancel, []);
  function hide() {
    cancel();
    setActive(null);
    setVisible(false);
  }
  function hover(index: number) {
    setActive(index);
    if (!visible && timer.current === null) {
      timer.current = setTimeout(() => {
        timer.current = null;
        setVisible(true);
      }, 150);
    }
  }
  if (!total || !scale) return null;
  const part = active === null ? null : parts[active];
  const value = part && counts[part[0]];
  const percent = 100 * (value ?? 0) / total;
  const share = percent < 0.1 ? '<0.1' : percent.toFixed(1);
  const c = theme.colors;
  return <View accessible={false} onPointerLeave={hide} onPointerCancel={hide}
    style={{ height: 9, zIndex: visible ? 1 : 0 }}>
    {visible && part && !!value && <View pointerEvents="none" style={{
      position: 'absolute', bottom: 14, left: 0, maxWidth: '100%', paddingHorizontal: 8,
      paddingVertical: 4, backgroundColor: c.surface2, borderColor: c.border, borderWidth: 1, borderRadius: 5,
    }}>
      <Text style={{ fontSize: 12, color: c.foreground }}>
        {part[1]}: {value.toLocaleString('en-US')} tokens ({share}% of known tokens)
      </Text>
    </View>}
    <View style={{ flexDirection: 'row', height: 9, borderRadius: 3, overflow: 'hidden' }}>
      {parts.map(([key], i) => {
        const count = counts[key];
        if (!count) return null;
        return <View key={key} onPointerEnter={event => {
          if (event.nativeEvent.pointerType !== 'touch') hover(i);
        }} style={{ width: `${100 * count / scale}%`, backgroundColor: colors[i],
          borderLeftColor: c.surface0, borderLeftWidth: i && count / scale > .012 ? 1 : 0 }} />;
      })}
      <View style={{ flex: 1 }} onPointerEnter={hide} />
    </View>
  </View>;
}

export function Legend({ theme, counts, dense, exact = false }: Themed & {
  counts: Counts; dense: boolean; exact?: boolean;
}) {
  const colors = palette(theme);
  return <View style={{ ...line, columnGap: dense ? 0 : 22, flexWrap: 'wrap' }}>
    {parts.map(([key, label], i) => {
      const value = counts[key];
      return <View key={key} style={{ ...line, gap: dense ? 4 : 5, flexWrap: 'wrap', width: dense ? '50%' : undefined, paddingRight: dense ? 1 : 5 }}>
        <View style={{ backgroundColor: colors[i], width: 9, height: 9, borderRadius: 2 }} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: dense ? 11 : 12 }}>{label}</Text>
        <Text style={{ ...numeric, color: theme.colors.foreground, fontWeight: '600', fontSize: dense ? 11 : 12 }}>
          {exact && value != null ? value.toLocaleString('en-US') : compact(value ?? null)}
        </Text>
      </View>;
    })}
  </View>;
}

type SummaryProps = Themed & {
  summary: Summary; dense: boolean; coverage?: HistoryCoverage | null; session?: boolean;
};

function Coverage({ theme, summary: s, coverage: h, session }: SummaryProps) {
  const { tokens, partial, turns, priced, missingCost } = measure(s);
  const c = theme.colors;
  const sections = [
    [`${session ? 'Session' : 'Ledger'} · all dates`, h ? [
      `${h.validRows.toLocaleString('en-US')} saved records`,
      h.minEndedAt && `${dayLabel(h.minEndedAt)} – ${dayLabel(h.maxEndedAt)}`,
      h.priorHistory === 'unknown' && 'Earlier history unknown',
      h.priorHistory === 'trimmed' && 'Older history trimmed',
      h.lastTrim && `${h.lastTrim.removedRows} removed`,
      h.undatedRows && `${h.undatedRows} undated (all time only)`,
      h.usageGapRows && `${h.usageGapRows} with usage gaps`,
      h.invalidLinesGlobal && `${h.invalidLinesGlobal} invalid lines ledger-wide`,
      h.repeatedIdsGlobal && `${h.repeatedIdsGlobal} repeated IDs ledger-wide`,
    ].filter(Boolean).join(' · ') : 'History coverage unavailable.'],
    ['Selected range', [
      `${turns} turn${turns === 1 ? '' : 's'}`, s.unmeasuredTurns && `${s.unmeasuredTurns} snapshot${s.unmeasuredTurns === 1 ? '' : 's'} excluded`,
      tokens != null && `${tokens.toLocaleString('en-US')} known tokens`,
      partial && tokens != null && '≥ marks a lower bound',
      turns && 'Input can include unclassified writes. Subagent usage may be missing.',
    ].filter(Boolean).join(' · ')],
    ['Known cost', [`${priced - s.estimatedTurns} reported`, `${s.estimatedTurns} estimated`,
      s.partialCostTurns && `${s.partialCostTurns} partial`, `${missingCost} unknown`,
      s.estimatedTurns && '≈ includes estimates.', 'Actual charges may differ.'].filter(Boolean).join(' · ')],
    ['Cache hit', [
      s.unknownPromptTurns == null ? null : `${s.turns - s.unknownPromptTurns} of ${turns} turns`,
      'Reads divided by prompt tokens. Missing writes can give an upper bound (≤). A missing denominator or a bound of 99.5% or more shows ?.',
    ].filter(Boolean).join(' · ')],
  ];
  return <View style={{ ...line, alignItems: 'flex-start', flexWrap: 'wrap', gap: 16, padding: 14, paddingTop: 10 }}>
    {sections.slice(0, turns ? 4 : 2).map(([title, value]) => <View key={title} style={{ flexGrow: 1, flexBasis: '45%', minWidth: 210, gap: 4 }}>
      <Text style={{ color: c.foreground, fontSize: 13, fontWeight: '600' }}>{title}</Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{value}</Text>
    </View>)}
  </View>;
}

export function SummaryCard(props: SummaryProps) {
  const { theme, summary: s, dense } = props;
  const [open, setOpen] = useState(false);
  const c = theme.colors;
  const { tokens, tokenLabel, costLabel, turns, missingCost } = measure(s);
  const metrics = [
    ['Layers', 'Known tokens', tokenLabel],
    ['CircleDollarSign', 'Known cost', costLabel],
    ['RefreshCw', 'Cache hit', hitLabel(summaryHitRate(s))],
  ];
  const notes = [
    turns && s.unmeasuredTurns && `${s.unmeasuredTurns} snapshot${s.unmeasuredTurns === 1 ? '' : 's'} excluded`,
    missingCost && s.effectiveCostUsd != null && `${missingCost} unpriced`,
    s.partialCostTurns && `${s.partialCostTurns} partial estimate${s.partialCostTurns === 1 ? '' : 's'}`,
    s.pricingWarningTurns && `Review pricing.json for ${s.pricingWarningTurns} turns`,
  ].filter(Boolean).join(' · ');
  return <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 12 }}>
    <View style={{ padding: dense ? 10 : 20, gap: dense ? 12 : 16 }}>
      {turns ? <>
        <View style={{ ...line, gap: 0, alignItems: 'stretch' }}>
          {metrics.map(([icon, label, value], i) => <View key={label} style={{
            flex: dense && i === 2 ? .78 : 1, minWidth: 0, gap: 6,
            paddingLeft: i ? dense ? 7 : 20 : 0, borderLeftWidth: i ? 1 : 0, borderColor: c.border,
          }}>
            <View style={{ ...line, gap: 6 }}>
              {!dense && <Icon name={icon} color={c.foregroundMuted} size={16} />}
              <Text style={{ color: c.foregroundMuted, fontSize: dense ? 11 : 13, flexShrink: 1 }}>{label}</Text>
            </View>
            <Text style={{ ...numeric, fontSize: dense ? value.length > 8 ? 14 : 18 : value.length > 9 ? 20 : 27,
              color: c.foreground, fontWeight: '700' }}>{value}</Text>
          </View>)}
        </View>
        {!!tokens && <Distribution theme={theme} counts={s} />}
        <Legend theme={theme} counts={s} dense={dense} />
      </> : <Text style={{ color: c.foreground, fontSize: 14 }}>
        {s.unmeasuredTurns ? 'Snapshots only · excluded from turn totals' : 'No records in this range.'}
      </Text>}
      {!!notes && <Text style={{ fontSize: 12, color: c.foreground }}>{notes}</Text>}
    </View>
    <View style={{ borderTopWidth: 1, borderColor: c.border }}>
      <Button theme={theme} accessibilityLabel="Data coverage" accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)} style={{ minHeight: 42, borderColor: 'transparent', paddingHorizontal: dense ? 10 : 18 }}>
        <Icon name="Info" size={15} color={c.foregroundMuted} />
        <Text style={{ flex: 1, color: c.foreground, fontSize: 13 }}>Data coverage</Text>
        <Icon name={open ? 'ChevronDown' : 'ChevronRight'} size={16} color={c.foregroundMuted} />
      </Button>
      {open && <Coverage {...props} />}
    </View>
  </View>;
}
