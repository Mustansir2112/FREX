import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { FallbackProvider, EMPTY_USAGE } from '../dist/index.js';

describe('FallbackProvider', () => {
  test('returns primary result when primary succeeds', async () => {
    let fallbackCalled = false;
    const mockPrimary = {
      name: 'mock-groq',
      async proposePatch(req) {
        return {
          patch: { kind: 'cosmetic', edits: [], rationale: 'primary success', shadowCss: null },
          usage: { ...EMPTY_USAGE },
          history: [],
        };
      },
    };
    const mockFallback = {
      name: 'mock-gemini',
      async proposePatch(req) {
        fallbackCalled = true;
        return {
          patch: { kind: 'cosmetic', edits: [], rationale: 'fallback success', shadowCss: null },
          usage: { ...EMPTY_USAGE },
          history: [],
        };
      },
    };

    const provider = new FallbackProvider(mockPrimary, mockFallback, 'gemini-2.0-flash');
    const result = await provider.proposePatch({
      blocks: { profile: '', file: '', turn: '' },
      history: [],
      model: 'llama-3.3-70b-versatile',
      effort: 'high',
    });

    assert.equal(result.patch.rationale, 'primary success');
    assert.equal(fallbackCalled, false);
  });

  test('falls back to secondary provider when primary fails', async () => {
    let receivedModel = '';
    const mockPrimary = {
      name: 'mock-groq',
      async proposePatch(req) {
        throw new Error('Rate limit exceeded 429');
      },
    };
    const mockFallback = {
      name: 'mock-gemini',
      async proposePatch(req) {
        receivedModel = req.model;
        return {
          patch: { kind: 'cosmetic', edits: [], rationale: 'fallback success', shadowCss: null },
          usage: { ...EMPTY_USAGE },
          history: [],
        };
      },
    };

    const provider = new FallbackProvider(mockPrimary, mockFallback, 'gemini-2.0-flash');
    const result = await provider.proposePatch({
      blocks: { profile: '', file: '', turn: '' },
      history: [],
      model: 'llama-3.3-70b-versatile',
      effort: 'high',
    });

    assert.equal(result.patch.rationale, 'fallback success');
    assert.equal(receivedModel, 'gemini-2.0-flash');
  });
});
