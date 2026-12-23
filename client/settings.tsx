import { AuthorFooter } from "./author.tsx";
import { useSettings, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from '@getpaseo/plugin/client/ui';
import { Text, View } from 'react-native';
import { preferences, type Preferences } from '../shared/preferences.ts';

export function TokenLedgerSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(preferences);
  const save = (patch: Partial<Preferences>) => {
    if (settings.status === 'ready' && !settings.saving) {
      void settings.save({ ...settings.values, ...patch }, settings.revision);
    }
  };
  if (settings.status === 'loading') return <Text style={{ color: theme.colors.foregroundMuted }}>Loading settings…</Text>;
  if (settings.status !== 'ready') return (
    <SettingsSection title="TokenLedger">
      <SettingsCard>
        <SettingsAction label="Settings unavailable" error={settings.error} actionLabel="Retry" onPress={() => { void settings.reload(); }} />
        {settings.status === 'invalid' ? <SettingsAction label="Restore default preferences" hint="Ledger records and custom prices are preserved." actionLabel="Reset preferences" disabled={settings.saving} onPress={() => { void settings.reset(); }} /> : null}
      </SettingsCard>
    </SettingsSection>
  );
  return (
    <View style={{ gap: 24 }}>
      <SettingsSection title="Display">
        <SettingsCard>
          <SettingsSwitch label="Timeline summaries" hint="Add a usage summary after each newly finished turn. Changes apply to future summaries." value={settings.values.timelineSummaries} disabled={settings.saving} onValueChange={(timelineSummaries) => save({ timelineSummaries })} />
          <SettingsSwitch label="Summaries without usage" hint="Add a summary after turns that report no usage or cost." value={settings.values.timelineUnavailableSummaries} disabled={settings.saving} onValueChange={(timelineUnavailableSummaries) => save({ timelineUnavailableSummaries })} />
          <SettingsSelect label="Live update frequency" hint="How often pushed usage changes reach open views. Changes apply to newly opened views." value={settings.values.refreshInterval} disabled={settings.saving} options={[{ label: 'Normal · 1s', value: 'normal' }, { label: 'Relaxed · 10s', value: 'relaxed' }]} onValueChange={(refreshInterval) => save({ refreshInterval })} />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Cost estimates">
        <SettingsCard>
          <SettingsSwitch label="OpenRouter reference prices" hint="Use cached reference prices and refresh the public catalog in the background." value={settings.values.openRouterPricing} disabled={settings.saving} onValueChange={(openRouterPricing) => save({ openRouterPricing })} />
          <SettingsSwitch label="Built-in fallback prices" hint="Use known model prices when no custom or OpenRouter price matches." value={settings.values.builtinPricing} disabled={settings.saving} onValueChange={(builtinPricing) => save({ builtinPricing })} />
          <SettingsSwitch label="Custom prices override reported costs" hint="For local or unbilled models. Scope entries with providers in pricing.json." value={settings.values.customPricesOverride} disabled={settings.saving} onValueChange={(customPricesOverride) => save({ customPricesOverride })} />
          <SettingsRow label="Custom prices" hint="Edit pricing.json in the TokenLedger data folder on this host. Changes are picked up within 30 seconds of the next usage request." />
          <SettingsRow label="Unpriced models" hint="Use referenceModels in pricing.json to map an exact provider and model to an OpenRouter ID. Reference prices are estimates." />
        </SettingsCard>
      </SettingsSection>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Reported costs take priority, followed by custom prices and enabled reference sources. Reference prices may differ from gateway discounts or Fast Mode charges. Preferences apply to clients connected to this host.</Text>
      {settings.saveError ? <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text> : null}
      <AuthorFooter colors={theme.colors} />
    </View>
  );
}
