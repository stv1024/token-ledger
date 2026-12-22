import type { PluginServerContext } from "@getpaseo/plugin/server";
import { ledgerHistoryPage, ledgerHistorySummary } from "./shared/ledger.ts";
import { historyPage, historySummary } from "./server/history.ts";
import { ensurePricing } from "./server/pricing.ts";
import { ledgerEnsure, ledgerOverview, ledgerOverviewFeed, ledgerSync, ledgerSyncFeed } from "./shared/ledger.ts";
import { ensureTracker, handleEnsure, handleOverview, handleSync, observeStart, observeEnd, prepareAgent, serveOverview, serveSync, stopTracker } from "./server/tracker.ts";
import { initializePreferences } from './server/preferences.ts';
import { refreshProviderBases } from './server/providers.ts';
import type { PaseoApi } from './server/paseo-types.ts';

export default function contribute(server: PluginServerContext) {
  const preferences = initializePreferences(server);
  const ready = async (paseo: PaseoApi) => { await preferences.ready; await refreshProviderBases(paseo); };
  const historyReady = async (paseo: PaseoApi) => {
    await ready(paseo);
    await ensureTracker(paseo);
    await ensurePricing();
  };
  server.handle(ledgerHistoryPage, async (input, context) => { await historyReady(context.paseo); return historyPage(input); });
  server.handle(ledgerHistorySummary, async (input, context) => { await historyReady(context.paseo); return historySummary(input); });
  server.handle(ledgerSync, async (input, context) => { await ready(context.paseo); return handleSync(input, context); });
  server.handle(ledgerEnsure, async (input, context) => { await ready(context.paseo); return handleEnsure(input, context); });
  server.handle(ledgerOverview, async (input, context) => { await ready(context.paseo); return handleOverview(input, context); });
  server.handle(ledgerSyncFeed, async (input, context) => { await ready(context.paseo); await serveSync(input, context); });
  server.handle(ledgerOverviewFeed, async (input, context) => { await ready(context.paseo); await serveOverview(input, context); });
  // Establish timeline demand before the provider can emit its first turn.
  // Lifecycle hooks run even with no desktop/mobile client connected.
  const beforeOpen = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    if (request.purpose !== "interactive") return;
    // A newly-created agent is not in the daemon catalog until the session
    // opens. Establish catalog demand now; its first upsert attaches usage.
    try {
      await ready(paseo);
      if (request.reason === "create") await ensureTracker(paseo);
      else await prepareAgent(paseo, request.agentId);
    } catch (error) {
      console.error("token-ledger: could not prepare tracking", error);
    }
  });
  // Covers a plugin reload while an existing provider session stays open.
  const onStart = server.addHook("agent.turn.before", async (event, { paseo }) => {
    try { await ready(paseo); await observeStart(event, paseo); }
    catch (error) { console.error("token-ledger: could not attach turn tracking", error); }
  });
  const onEnd = server.addHook("agent.turn.after", async (event, { paseo }) => { await ready(paseo); await observeEnd(event, paseo); });
  return async () => {
    beforeOpen();
    onStart();
    onEnd();
    await stopTracker();
    await preferences.dispose();
  };
}
