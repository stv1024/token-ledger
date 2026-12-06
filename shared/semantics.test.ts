import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshInput, minPromptTokens, modelNamespace, promptTokens, tokenScope, usageSemantics } from './semantics.ts';

test('harness-normalized input is not normalized a second time', () => {
  assert.equal(freshInput(usageSemantics('omp'), 160290, 2511639), 160290);
  assert.equal(freshInput(usageSemantics('claude-router'), 6, 70751), 6);
  assert.equal(freshInput(usageSemantics('codex-router'), 213818, 213252), 566);
  assert.equal(tokenScope({ provider: 'omp' }), 'session');
  assert.equal(tokenScope({ provider: 'custom-gpt' }), 'unknown');
  assert.equal(usageSemantics('not-claude'), null);
});

test('missing and inconsistent cache counts cannot fabricate fresh input', () => {
  const codex = usageSemantics('codex');
  assert.equal(freshInput(codex, 100, null), null);
  assert.equal(freshInput(codex, 100, 150), null);
  assert.equal(freshInput(codex, 100, 60, 30), 10);
  assert.equal(freshInput(codex, null, 60), null);
});

test('prompt coverage follows the raw harness convention, not missing-value arithmetic', () => {
  const usage = { input: 6, cached: 70751 };
  assert.equal(promptTokens('claude', usage), null);
  assert.equal(promptTokens('claude', { ...usage, cacheWrite: 45829 }), 116586);
  assert.equal(promptTokens('claude', { ...usage, cacheWrite: 0 }), 70757);
  assert.equal(promptTokens('codex', { input: 100, cached: 80 }), 100);
  assert.equal(promptTokens('codex', { input: 100, cached: 120 }), null);
  assert.equal(promptTokens('unknown', { input: 100, cached: 80, cacheWrite: 0 }), null);
});

test('cursor prompt usage is one turn and its input already includes cache', () => {
  assert.equal(tokenScope({ provider: 'cursor' }), 'turn');
  assert.deepEqual(usageSemantics('cursor'), { inputIncludesCached: true });
  assert.equal(freshInput(usageSemantics('cursor'), 1_000, 800), 200);
  assert.equal(promptTokens('cursor', { input: 1_000, cached: 800 }), 1_000);
  assert.equal(modelNamespace('cursor', 'grok-4.7'), 'x-ai');
  assert.equal(modelNamespace('cursor', 'gemini-3-flash'), 'google');
  assert.equal(modelNamespace('cursor', 'gpt-5.4'), 'openai');
  assert.equal(modelNamespace('cursor', 'composer-2.5'), null);
  assert.equal(modelNamespace('cursor', 'x-ai/grok-4.7'), null);
  // A stored unknown scope from before this harness was recognized stays unknown.
  assert.equal(tokenScope({ provider: 'cursor', tokenScope: 'unknown' }), 'unknown');
});

test('prompt floor is input + read only when the cache write alone is missing', () => {
  assert.equal(minPromptTokens('claude', { input: 6, cached: 70751 }), 70757);
  assert.equal(minPromptTokens('claude', { input: 6, cached: 70751, cacheWrite: 45829 }), 116586);
  assert.equal(minPromptTokens('omp', { input: 100, cached: 300 }), 400);
  assert.equal(minPromptTokens('claude', { input: null, cached: 300 }), null);
  assert.equal(minPromptTokens('claude', { input: 100, cached: null }), null);
  // Codex input already contains reads and writes; inconsistent counts give no floor.
  assert.equal(minPromptTokens('codex', { input: 100, cached: 80 }), 100);
  assert.equal(minPromptTokens('codex', { input: 100, cached: 120 }), null);
  assert.equal(minPromptTokens('unknown', { input: 100, cached: 80 }), null);
});
