import type { PluginScreenProps } from '@getpaseo/plugin/client';
import { Icon, ScrollView, TextInput } from '@getpaseo/plugin/client/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { Button, line, LiveStatus, numeric, Ranges, type Themed } from './controls.tsx';
import { useOverview } from './data.ts';
import { useDenseLayout } from './layout.ts';
import { measure, sessions, sortLabels, type SortKey } from './metrics.ts';
import { SessionLedger } from './panel.tsx';
import { parseRange, useRangeStart, type Range } from './range.ts';
import { SummaryCard } from './summary.tsx';
import { fmtTime } from './ui.tsx';

type Session = ReturnType<typeof sessions>[number];
const columns = [96, 64, 122, 104];

function SessionRow({ item, theme, wide, onOpen, onJump, restore }: Themed & {
  item: Session; wide: boolean; onOpen(): void; onJump?(): void; restore: boolean;
}) {
  const { row, workspace, title } = item;
  const c = theme.colors;
  const ref = useRef<View>(null);
  useEffect(() => { if (restore) ref.current?.focus(); }, [restore]);
  const { turns, tokenLabel, costLabel, missingCost } = measure(row.summary);
  const snapshot = !turns && !!row.summary.unmeasuredTurns;
  const tokens = snapshot ? 'Snapshot' : tokenLabel;
  const cost = snapshot ? 'Excluded' : costLabel;
  const partial = !!(row.summary.partialCostTurns || missingCost) && row.summary.effectiveCostUsd != null;
  const time = row.lastActivityAt ? fmtTime(row.lastActivityAt) : 'Unknown';
  const meta = [row.archived && 'Archived', row.active && 'Active', workspace, row.model ?? row.provider, !wide && time].filter(Boolean).join(' · ');
  const numbers = [time, snapshot ? '' : String(turns), tokens, cost];
  return <View style={{ flexDirection: 'row', alignItems: 'center', borderBottomColor: c.border, borderBottomWidth: 1 }}>
    <Button theme={theme} buttonRef={ref} onPress={onOpen}
      accessibilityLabel={`${title}, ${meta}, ${turns} turns, ${tokens} tokens, ${cost}${partial ? ' partial' : ''}`}
      style={{ flex: 1, minWidth: 0, paddingVertical: 10, paddingHorizontal: wide ? 10 : 4, borderColor: 'transparent' }}>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text numberOfLines={wide ? 1 : 2} style={{ fontSize: 14, fontWeight: '500', color: c.foreground }}>{title}</Text>
        {!!meta && <Text numberOfLines={wide ? 1 : 2} style={{ fontSize: 12, color: c.foregroundMuted }}>{meta}</Text>}
      </View>
      {wide ? numbers.map((value, i) =>
        <Text key={i} style={{ ...numeric, width: columns[i], textAlign: 'right', color: c.foreground,
          fontSize: 13, fontWeight: i === 3 ? '600' : '400' }}>{value}{i === 3 && partial ? ' *' : ''}</Text>)
        : <View style={{ alignItems: 'flex-end', gap: 4, maxWidth: '42%' }}>
          <Text style={{ ...numeric, fontWeight: '600', fontSize: 14, color: c.foreground }}>{cost}{partial ? ' *' : ''}</Text>
          <Text style={{ ...numeric, color: c.foregroundMuted, fontSize: 12 }}>{tokens}{snapshot ? '' : ' tok'}</Text>
        </View>}
      <Icon name="ChevronRight" size={15} color={c.foregroundMuted} />
    </Button>
    <View style={{ width: 36 }}>
      {onJump && <Button theme={theme} icon="ArrowUpRight" accessibilityLabel={`Open agent ${title} in Paseo`}
        onPress={onJump} style={{ borderColor: 'transparent' }} />}
    </View>
  </View>;
}

/** Screen params seed the range. List filters and drill-down stay local to
 * preserve search, scroll position and the host's navigation history. */
export function TokenLedgerOverview({ theme, layout, navigation, params, openSettings }:
  PluginScreenProps & { openSettings(): void }) {
  const initial = parseRange(params.range);
  const [range, setRange] = useState<Range>(initial);
  useEffect(() => setRange(initial), [initial]);
  const live = useOverview(useRangeStart(range));
  const { data } = live;
  const { dense, width, setWidth } = useDenseLayout(layout.compact);
  const wide = width >= 720;
  const c = theme.colors;
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortKey>('cost');
  const [descending, setDescending] = useState(true);
  const [selectedId, setSelected] = useState<string | null>(null);
  const [restore, setRestore] = useState<string | null>(null);
  const list = useMemo(() => sessions(data?.groups ?? [], search, sort, descending),
    [data?.groups, search, sort, descending]);
  const selected = selectedId && (list.find(item => item.row.agentId === selectedId)
    ?? sessions(data?.groups ?? [], '', sort, descending).find(item => item.row.agentId === selectedId));
  const jump = (row: Session['row']) => navigation && row.status != null
    ? () => navigation.openAgent({ agentId: row.agentId }) : undefined;
  const count = data?.groups.reduce((n, group) => n + group.agents.length, 0) ?? 0;
  const header = { fontWeight: '700', color: c.foreground } as const;
  return <>
    <ScrollView style={{ flex: 1, backgroundColor: c.surface0, display: selected ? 'none' : 'flex' }}
      onLayout={e => { if (e.nativeEvent.layout.width) setWidth(e.nativeEvent.layout.width); }}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ width: '100%', maxWidth: 1100, alignSelf: 'center', padding: dense ? 12 : 24, gap: 18 }}>
      <View style={{ ...line, flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <Text accessibilityRole="header" style={{ ...header, fontSize: dense ? 19 : 23 }}>Usage overview</Text>
        {wide && <View style={{ flex: 1 }} />}
        {wide && <Ranges {...{ theme, dense, range, onRange: setRange }} />}
        <Button theme={theme} icon="Settings" accessibilityLabel="TokenLedger settings" onPress={openSettings} />
        {!wide && <View style={{ width: '100%' }}><Ranges {...{ theme, dense, range, onRange: setRange }} /></View>}
      </View>
      <LiveStatus theme={theme} live={live} />
      {data && <>
        <SummaryCard theme={theme} summary={data.totals} coverage={data.history?.coverage} dense={dense} />
        {count > 0 && <View style={{ gap: 12, marginTop: 6 }}>
          <View style={{ ...line, flexWrap: 'wrap' }}>
            <Text accessibilityRole="header" style={{ ...header, fontSize: 17, marginRight: 6 }}>
              Sessions <Text style={{ fontSize: 13, color: c.foregroundMuted }}>{search ? `${list.length} / ` : ''}{count}</Text>
            </Text>
            {wide && <View style={{ flex: 1 }} />}
            <View style={{ ...line, paddingHorizontal: 9, borderColor: c.border, borderWidth: 1,
              borderRadius: 7, flex: wide ? undefined : 1, minWidth: 135, width: wide ? 222 : undefined }}>
              <Icon name="Search" size={15} color={c.foregroundMuted} />
              <TextInput accessibilityLabel="Search sessions" placeholder="Search sessions" placeholderTextColor={c.foregroundMuted}
                value={search} onChangeText={setSearch} autoCorrect={false} autoCapitalize="none"
                style={{ color: c.foreground, flex: 1, minWidth: 0, height: 36, fontSize: 13, padding: 0 }} />
              {!!search && <Button theme={theme} icon="X" accessibilityLabel="Clear search"
                style={{ paddingHorizontal: 3, borderColor: 'transparent' }} onPress={() => setSearch('')} />}
            </View>
            <View style={{ ...line, gap: 4, flexWrap: 'wrap' }}>
              {(Object.keys(sortLabels) as SortKey[]).map(key => <Button key={key} theme={theme} label={sortLabels[key]}
                accessibilityLabel={`Sort sessions by ${sortLabels[key]}`} accessibilityState={{ selected: key === sort }}
                style={{ paddingHorizontal: dense ? 6 : 9 }} onPress={() => setSort(key)} />)}
              <Button theme={theme} icon={descending ? 'ArrowDown' : 'ArrowUp'}
                accessibilityLabel={descending ? 'Descending, switch to ascending' : 'Ascending, switch to descending'}
                onPress={() => setDescending(!descending)} />
            </View>
          </View>
          {!list.length ? <Text style={{ color: c.foregroundMuted }}>No matching sessions.</Text> :
            <View>
              {wide && <View style={{ ...line, backgroundColor: c.surface1, padding: 11, borderRadius: 6 }}>
                {['Session', 'Last active', 'Turns', 'Known tokens', 'Known cost'].map((title, i) =>
                  <Text key={title} style={{ color: c.foregroundMuted, fontSize: 12,
                    ...(i ? { width: columns[i - 1], textAlign: 'right' } : { flex: 1 }) }}>{title}</Text>)}
                <View style={{ width: 51 }} />
              </View>}
              {list.map(item => <SessionRow key={item.row.agentId} {...{ theme, wide, item }}
                restore={restore === item.row.agentId} onJump={jump(item.row)}
                onOpen={() => { setRestore(null); setSelected(item.row.agentId); }} />)}
              {list.some(({ row: { summary: s } }) => s.effectiveCostUsd != null && (s.partialCostTurns || measure(s).missingCost)) &&
                <Text style={{ fontSize: 12, color: c.foregroundMuted, paddingTop: 10 }}>* Partial cost or unpriced turns</Text>}
            </View>}
        </View>}
      </>}
    </ScrollView>
    {selected && <SessionLedger theme={theme} compact={layout.compact} agentId={selected.row.agentId}
      title={selected.title} subtitle={[selected.row.archived && 'Archived', selected.workspace, selected.row.provider, selected.row.model].filter(Boolean).join(' · ')}
      initialRange={range} onBack={() => { setRestore(selected.row.agentId); setSelected(null); }}
      openAgent={jump(selected.row)} />}
  </>;
}
