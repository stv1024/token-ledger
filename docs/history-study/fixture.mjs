export const target = 'demo';
export const count = 100_000;
export const turns = 247;
export const extra = 32;

export function record(i) {
  const single = i > count || (i % 400 === 0 && i <= turns * 400);
  const agentId = single ? target : 'group-' + i % 101;
  // Repeated turn IDs, timestamp ties, late events, multibyte text.
  const tick = Math.floor(i / 3) - (i % 800 === 0 ? 500 : 0);
  return {
    v: 1, id: 'row-' + i, agentId, turnId: 'turn-' + i % 20,
    sessionId: 'session-' + agentId, provider: 'codex', model: 'acme-测试',
    tokenScope: 'turn', startedAt: null,
    endedAt: new Date(Date.UTC(2026, 0, 1) + tick * 60000).toISOString(),
    durationMs: 100, status: 'completed',
    input: 1000 + i % 50, cached: 100, cacheWrite: 0, output: i,
    costUsd: 0.0000012, sessionCostUsd: null, modelCalls: 1,
    quality: 'exact', source: 'turn_usage',
  };
}
