import type { PluginTheme } from '@getpaseo/plugin';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useState, type Ref } from 'react';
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
