import type { PluginTheme } from '@getpaseo/plugin';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useEffect, useState, type Ref } from 'react';
import { Pressable, Text, View, type PressableProps, type TextStyle, type ViewStyle } from 'react-native';
import { RANGE_LABELS, RANGES, type Range } from './range.ts';
import type { SyncResult } from '../shared/ledger.ts';

export type Themed = { theme: PluginTheme };
export const line = { flexDirection: 'row', alignItems: 'center', gap: 8 } as const;
export const numeric = { fontVariant: ['tabular-nums'] } satisfies TextStyle;

export function Button({ theme: { colors: c }, label, icon, style, children, buttonRef, ...props }:
  Themed & Omit<PressableProps, 'style'> & {
    label?: string; icon?: string; style?: ViewStyle; buttonRef?: Ref<View>;
  }) {
  const [focus, setFocus] = useState(false);
  const [hover, setHover] = useState(false);
  const selected = props.accessibilityState?.selected;
  return <Pressable ref={buttonRef} accessibilityRole="button" accessibilityLabel={label}
    onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
    onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
    {...props}
    style={({ pressed }) => ({
      ...line, minHeight: 36, justifyContent: 'center', borderRadius: 7, paddingHorizontal: 9,
      borderColor: c.border, borderWidth: 1, opacity: props.disabled ? .6 : 1, ...style,
      ...(pressed || selected || hover ? { backgroundColor: selected || pressed ? c.surface2 : c.surface1 } : {}),
      ...(selected || focus ? { borderColor: focus ? c.foreground : c.accent, borderWidth: 1 } : {}),
    })}>
    {children ?? <>{icon && <Icon name={icon} size={15} color={c.foreground} />}
      {label && <Text style={{ fontSize: 13, color: c.foreground, fontWeight: selected ? '700' : '400' }}>{label}</Text>}</>}
  </Pressable>;
}

function HeaderAction({ theme: { colors: c }, icon, label, onPress }: Themed & {
  icon: string; label: string; onPress(): void;
}) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [tip, setTip] = useState(false);
  useEffect(() => {
    if (!hover) return;
    const timer = setTimeout(() => setTip(true), 300);
    return () => clearTimeout(timer);
  }, [hover]);
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    onPress={() => { setHover(false); setTip(false); onPress(); }}
    onHoverIn={() => setHover(true)} onHoverOut={() => { setHover(false); setTip(false); }}
    onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
    style={({ pressed }) => ({
      width: 36, height: 36, borderRadius: 7, alignItems: 'center', justifyContent: 'center',
      backgroundColor: pressed ? c.surface2 : hover ? c.surface1 : 'transparent',
      borderWidth: 1, borderColor: focus ? c.accent : 'transparent',
    })}>
    <Icon name={icon} size={16} color={c.foregroundMuted} />
    {tip && <View pointerEvents="none" style={{ position: 'absolute', right: 0, top: 38,
      backgroundColor: c.surface2, paddingHorizontal: 8, paddingVertical: 5,
      borderRadius: 5, borderWidth: 1, borderColor: c.border }}>
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12 }}>{label}</Text>
    </View>}
  </Pressable>;
}

export function HeaderActions({ theme, openOverview, openSettings }: Themed & {
  openOverview?(): void; openSettings(): void;
}) {
  return <View style={{ ...line, gap: 2, flexShrink: 0, zIndex: 1 }}>
    {openOverview && <HeaderAction theme={theme} icon="ChartNoAxesCombined" label="Usage overview" onPress={openOverview} />}
    <HeaderAction theme={theme} icon="Settings" label="TokenLedger settings" onPress={openSettings} />
  </View>;
}

export function Ranges({ theme, dense, range, onRange }: Themed & {
  dense: boolean; range: Range; onRange(value: Range): void;
}) {
  return <View style={{ ...line, gap: 5, flexWrap: 'wrap' }}>
    {RANGES.map(key => <Button key={key} theme={theme} label={RANGE_LABELS[key]}
      accessibilityState={{ selected: key === range }} onPress={() => onRange(key)}
      style={{ paddingHorizontal: dense ? 9 : 12, minHeight: dense ? 40 : 36 }} />)}
  </View>;
}

export function Notice({ theme, message, retry, warning }: Themed & {
  message: string; retry?: () => void; warning?: boolean;
}) {
  return <View style={line}>
    {warning && <Icon name="TriangleAlert" size={16} color={theme.colors.statusWarning} />}
    <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground, fontSize: 13, flex: 1 }}>{message}</Text>
    {retry && <Button theme={theme} label="Retry" onPress={retry} />}
  </View>;
}

export function LiveStatus({ theme, live, frozen = false }: Themed & {
  live: { data?: { history?: SyncResult['history'] }; loading: boolean; error: Error | null; refetch(): unknown };
  frozen?: boolean;
}) {
  const meta = live.data?.history;
  const failed = meta?.status === 'write_failed';
  return <>
    {meta?.correctionError && <Notice theme={theme} warning message="Usage corrections could not be verified. Showing original records." />}
    {live.error ? <Notice theme={theme} warning message="Live usage unavailable." retry={() => void live.refetch()} />
      : live.loading && <Notice theme={theme} message={live.data ? 'Updating usage…' : 'Loading usage…'} />}
    {(failed || !!meta?.pendingRows) && <Notice theme={theme} warning={failed}
      message={[failed && 'Ledger write failed.', meta?.pendingRows &&
        `${meta.pendingRows} pending across all dates · ${frozen ? 'excluded from history' : 'included in live totals when in range'}`]
        .filter(Boolean).join(' ')} />}
  </>;
}
