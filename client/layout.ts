import { useState } from 'react';
import type { PluginClientContext } from '@getpaseo/plugin/client';

/** Pane width is independent of the host's mobile/desktop layout. */
export function useDenseLayout(compact: boolean) {
  const [width, setWidth] = useState(0);
  return { dense: width > 0 ? width < 560 : compact, width, setWidth };
}

/** Scoped to one client contribution, using only currently mounted icons. */
export function createPanelPlacement() {
  const layouts = new Map<string, Map<symbol, boolean>>();

  return {
    observe(agentId: string, compact: boolean): () => void {
      const token = Symbol();
      const entries = layouts.get(agentId) ?? new Map<symbol, boolean>();
      entries.set(token, compact);
      layouts.set(agentId, entries);
      return () => {
        entries.delete(token);
        if (!entries.size) layouts.delete(agentId);
      };
    },
    open(client: PluginClientContext, workspaceId: string, agentId: string): void {
      const entries = layouts.get(agentId);
      const explorer = !!entries?.size && [...entries.values()].every((compact) => !compact);
      if ('workspaceLayout' in client && typeof client.workspaceLayout === 'function') {
        client.workspaceLayout(workspaceId).open(
          { panelId: 'ledger', params: { agentId } },
          explorer ? { placement: { type: 'explorer' } } : undefined,
        );
      } else {
        // Paseo 0.16 predates the workspace layout API.
        client.openPanel('ledger', { workspaceId, agentId, ...(explorer ? { location: 'explorer' } : {}) });
      }
    },
  };
}

export type PanelPlacement = ReturnType<typeof createPanelPlacement>;
