import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PriorityChainProvider,
  createProviderChain,
  ProviderError,
} from '../dist/index.js';

test('PriorityChainProvider succeeds on first provider when healthy', async () => {
  let calledFirst = false;
  let calledSecond = false;

  const mockFirst = {
    name: 'claude',
    async proposePatch(req) {
      calledFirst = true;
      return {
        patch: { kind: 'cosmetic', edits: [] },
        usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
        history: [],
      };
    },
  };

  const mockSecond = {
    name: 'gemini',
    async proposePatch(req) {
      calledSecond = true;
      return {
        patch: { kind: 'cosmetic', edits: [] },
        usage: { inputTokens: 5, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
        history: [],
      };
    },
  };

  const chain = new PriorityChainProvider([
    { provider: mockFirst, model: 'claude-3-7-sonnet-20250219' },
    { provider: mockSecond, model: 'gemini-2.5-flash' },
  ]);

  const result = await chain.proposePatch({
    blocks: { profileBlock: '', fileBlock: '', turnBlock: '' },
    history: [],
    model: '',
    effort: 'high',
  });

  assert.equal(calledFirst, true);
  assert.equal(calledSecond, false);
  assert.equal(result.usage.inputTokens, 10);
});

test('PriorityChainProvider falls back to second provider on 429 rate limit', async () => {
  let deltaEmitted = '';

  const mockFirst = {
    name: 'claude',
    async proposePatch() {
      throw new ProviderError('HTTP 429: Rate limit exceeded', true);
    },
  };

  const mockSecond = {
    name: 'gemini',
    async proposePatch() {
      return {
        patch: { kind: 'structural', edits: [] },
        usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
        history: ['turn1'],
      };
    },
  };

  const chain = new PriorityChainProvider([
    { provider: mockFirst, model: 'claude-3-7-sonnet-20250219' },
    { provider: mockSecond, model: 'gemini-2.5-flash' },
  ]);

  const result = await chain.proposePatch(
    {
      blocks: { profileBlock: '', fileBlock: '', turnBlock: '' },
      history: [],
      model: '',
      effort: 'high',
    },
    {
      onDelta(text) {
        deltaEmitted += text;
      },
    }
  );

  assert.equal(result.patch.kind, 'structural');
  assert.equal(result.history[0], 'turn1');
  assert.ok(deltaEmitted.includes('claude failed'));
  assert.ok(deltaEmitted.includes('gemini'));
});

test('PriorityChainProvider fails when all providers fail', async () => {
  const mockFirst = {
    name: 'claude',
    async proposePatch() {
      throw new ProviderError('HTTP 401: Invalid API Key', true);
    },
  };

  const mockSecond = {
    name: 'gemini',
    async proposePatch() {
      throw new ProviderError('HTTP 429: Quota exceeded', true);
    },
  };

  const chain = new PriorityChainProvider([
    { provider: mockFirst, model: 'claude-3-7-sonnet-20250219' },
    { provider: mockSecond, model: 'gemini-2.5-flash' },
  ]);

  await assert.rejects(
    async () => {
      await chain.proposePatch({
        blocks: { profileBlock: '', fileBlock: '', turnBlock: '' },
        history: [],
        model: '',
        effort: 'high',
      });
    },
    (err) => {
      assert.ok(err instanceof ProviderError);
      assert.ok(err.message.includes('All configured providers failed'));
      assert.ok(err.message.includes('[claude'));
      assert.ok(err.message.includes('[gemini'));
      return true;
    }
  );
});

test('createProviderChain orders by priority and skips disabled/empty keys', () => {
  const configs = [
    { id: 'groq', name: 'Groq', enabled: true, priority: 4, apiKey: 'gsk_123', model: 'qwen' },
    { id: 'claude', name: 'Claude', enabled: true, priority: 1, apiKey: 'sk-ant-123', model: 'claude-3' },
    { id: 'gemini', name: 'Gemini', enabled: false, priority: 2, apiKey: 'AIzaSy123', model: 'gemini-2.5' },
    { id: 'openai', name: 'GPT', enabled: true, priority: 3, apiKey: '', model: 'gpt-4o' },
  ];

  const chain = createProviderChain(configs);
  assert.equal(chain.entries.length, 2);
  assert.equal(chain.entries[0].provider.name, 'claude');
  assert.equal(chain.entries[1].provider.name, 'groq');
});

test('PriorityChainProvider stops immediately on non-retryable errors and resets history on fallback', async () => {
  let calledSecond = false;
  const abortChain = new PriorityChainProvider([
    {
      provider: {
        name: 'claude',
        async proposePatch() {
          throw new ProviderError('aborted', false);
        },
      },
      model: 'claude-3-7-sonnet-20250219',
    },
    {
      provider: {
        name: 'gemini',
        async proposePatch() {
          calledSecond = true;
          return { patch: { kind: 'cosmetic', edits: [] }, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, history: [] };
        },
      },
      model: 'gemini-2.5-flash',
    },
  ]);

  await assert.rejects(
    () => abortChain.proposePatch({ blocks: { profileBlock: '', fileBlock: '', turnBlock: '' }, history: [], model: '', effort: 'high' }),
    /aborted/,
  );
  assert.equal(calledSecond, false);

  let receivedHistory = null;
  const fallbackChain = new PriorityChainProvider([
    {
      provider: {
        name: 'claude',
        async proposePatch() {
          throw new ProviderError('HTTP 429', true);
        },
      },
      model: 'claude-3-7-sonnet-20250219',
    },
    {
      provider: {
        name: 'gemini',
        async proposePatch(req) {
          receivedHistory = req.history;
          return { patch: { kind: 'cosmetic', edits: [] }, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, history: [] };
        },
      },
      model: 'gemini-2.5-flash',
    },
  ]);

  let receivedTurnBlock = '';
  const fallbackWithSummary = new PriorityChainProvider([
    {
      provider: {
        name: 'claude',
        async proposePatch() {
          throw new ProviderError('HTTP 429', true);
        },
      },
      model: 'claude-3-7-sonnet-20250219',
    },
    {
      provider: {
        name: 'gemini',
        async proposePatch(req) {
          receivedHistory = req.history;
          receivedTurnBlock = req.blocks.turnBlock;
          return { patch: { kind: 'cosmetic', edits: [] }, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, history: [] };
        },
      },
      model: 'gemini-2.5-flash',
    },
  ]);

  await fallbackWithSummary.proposePatch({
    blocks: { profileBlock: '', fileBlock: '', turnBlock: '<request>make darker</request>' },
    history: [{ role: 'assistant', content: [{ type: 'tool_use' }] }],
    canonicalHistory: [
      { prompt: 'make button blue', rationale: 'Updated button bg.', files: ['src/Button.tsx'], kind: 'cosmetic' },
    ],
    model: '',
    effort: 'high',
  });
  assert.deepEqual(receivedHistory, []);
  assert.match(receivedTurnBlock, /<prior_turns_summary>/);
  assert.match(receivedTurnBlock, /make button blue/);
});

