import type { PaseoAgent, PaseoApi, PaseoWorkspace, PaseoWorkspaceListResult, PaseoWorkspaceUpdate } from './paseo-types.ts';
import { includingBackground } from '../shared/background.ts';
import { subscribeCatalog, type CatalogSubscription } from '../shared/catalog-subscription.ts';
import { subscribeAgents } from '../shared/agents.ts';
import { notifyLedgerFeed } from './feed.ts';

type Metadata = Pick<PaseoAgent, 'id' | 'workspaceId' | 'title' | 'provider' | 'model' | 'status' | 'updatedAt' | 'archivedAt'>;

/** Metadata only: live usage belongs to the tracker, not the overview catalog. */
export class Catalog {
  readonly agents = new Map<string, Metadata>();
  readonly workspaceNames = new Map<string, string>();
  private subscription: CatalogSubscription | null = null;
  private disposed = false;

  private history = new Map<string, Metadata>();
  private historySubscription?: CatalogSubscription;

  // Archive pagination runs independently of tracker startup and overview reads.
  historicalAgent(paseo: PaseoApi, id: string): Metadata | undefined {
    if (this.disposed) return;
    if (!this.historySubscription) {
      this.historySubscription = subscribeAgents<PaseoAgent>(paseo, {
        onSnapshot: entries => {
          this.history.clear();
          for (const agent of entries) this.history.set(agent.id, this.metadata(agent));
          notifyLedgerFeed();
        },
        onUpdate: update => {
          if (update.kind === 'remove') {
            if (this.history.delete(update.agentId)) notifyLedgerFeed();
          } else {
            const agent = update.agent;
            this.history.set(agent.id, this.metadata(agent));
            if (agent.archivedAt || !this.agents.has(agent.id)) notifyLedgerFeed();
          }
        },
        onError: () => {
          this.history.clear();
          notifyLedgerFeed();
        },
      }, true);
      void this.historySubscription.ready.catch(() => {});
    }
    this.historySubscription.ensure();
    return this.history.get(id);
  }

  private metadata(agent: PaseoAgent): Metadata {
    const { id, workspaceId, title, provider, model, status, updatedAt, archivedAt } = agent;
    return { id, workspaceId, title, provider, model, status, updatedAt, archivedAt };
  }
  note(agent: PaseoAgent): void {
    if (agent.archivedAt) {
      this.agents.delete(agent.id);
      this.history.set(agent.id, this.metadata(agent));
    } else this.agents.set(agent.id, this.metadata(agent));
  }
  remove(id: string): void { this.agents.delete(id); }

  ensureWorkspaces(paseo: PaseoApi): Promise<void> {
    if (this.disposed) return Promise.resolve();
    let filter: {} = {};
    this.subscription ??= subscribeCatalog<PaseoWorkspace, PaseoWorkspaceListResult, PaseoWorkspaceUpdate>({
      open: () => includingBackground(async (option) => {
        const page = await paseo.workspaces.list({ subscribe: {}, filter: option, page: { limit: 200 } });
        filter = option;
        return page;
      }),
      next: (cursor) => paseo.workspaces.list({ filter, page: { limit: 200, cursor } }),
      entries: (page) => page.entries,
      id: (workspace) => workspace.id,
      update: (value) => {
        const message = value as { type?: unknown; payload: PaseoWorkspaceUpdate };
        if (message.type !== 'workspace_update') return null;
        const update = message.payload;
        return update.kind === 'upsert' ? { id: update.workspace.id, item: update.workspace, value: update }
          : { id: update.id, item: null, value: update };
      },
      onSnapshot: (workspaces) => {
        this.workspaceNames.clear();
        for (const w of workspaces) this.workspaceNames.set(w.id, w.title ?? w.name);
        notifyLedgerFeed();
      },
      onUpdate: (update) => {
        if (update.kind === 'upsert') {
          const w = update.workspace;
          this.workspaceNames.set(w.id, w.title ?? w.name);
        } else {
          this.workspaceNames.delete(update.id);
        }
        notifyLedgerFeed();
      },
      onError: (error) => console.error('token-ledger: workspace catalog failed', error),
    });
    this.subscription.ensure();
    return this.subscription.ready.catch(() => {});
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([this.subscription?.release(), this.historySubscription?.release()]);
    this.history.clear();
  }
}
