import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { PluginClientContext } from '@getpaseo/plugin/client';
import { createPanelPlacement } from './layout.ts';

test('open the selected agent ledger in the appropriate pane for the mounted pills', () => {
  const open = mock.fn();
  const workspaceLayout = mock.fn(() => ({ open }));
  const client = { workspaceLayout } as unknown as PluginClientContext;
  const placement = createPanelPlacement();
  const target = { panelId: 'ledger', params: { agentId: 'agent' } };

  const removeWide = placement.observe('agent', false);
  placement.open(client, 'workspace', 'agent');
  assert.deepEqual(workspaceLayout.mock.calls[0].arguments, ['workspace']);
  assert.deepEqual(open.mock.calls[0].arguments, [target, { placement: { type: 'explorer' } }]);

  const removeCompact = placement.observe('agent', true);
  placement.open(client, 'workspace', 'agent');
  assert.deepEqual(open.mock.calls[1].arguments, [target, undefined]);
  removeCompact();
  removeWide();
  placement.open(client, 'workspace', 'agent');
  assert.deepEqual(open.mock.calls[2].arguments, [target, undefined]);
});

test('use the legacy agent and workspace IDs on clients without workspace layouts', () => {
  const openPanel = mock.fn();
  const client = { openPanel } as unknown as PluginClientContext;
  const placement = createPanelPlacement();
  placement.observe('agent', false);
  placement.open(client, 'workspace', 'agent');
  assert.deepEqual(openPanel.mock.calls[0].arguments, [
    'ledger', { workspaceId: 'workspace', agentId: 'agent', location: 'explorer' },
  ]);
});
