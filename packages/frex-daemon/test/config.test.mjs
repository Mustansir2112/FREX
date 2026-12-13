import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, redact, DEFAULT_MODEL, DEFAULT_GEMINI_MODEL } from '../dist/index.js';

let prevFrexHome;
let tmpHome;
before(() => {
  prevFrexHome = process.env.FREX_HOME;
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'frex-cfg-home-'));
  process.env.FREX_HOME = tmpHome;
});
after(() => {
  if (prevFrexHome === undefined) delete process.env.FREX_HOME;
  else process.env.FREX_HOME = prevFrexHome;
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

describe('loadConfig', () => {
  test('defaults to qwen/qwen3.8-27b', () => {
    const c = loadConfig({});
    assert.equal(DEFAULT_MODEL, 'qwen/qwen3.8-27b');
    assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-2.5-flash');
    assert.equal(c.model, 'qwen/qwen3.8-27b');
    assert.equal(c.provider, 'groq');
    assert.equal(c.hasFallback, false);
  });

  test('defaults effort to high', () => {
    assert.equal(loadConfig({}).effort, 'high');
  });

  test('reads the key from GROQ_API_KEY', () => {
    const c = loadConfig({ GROQ_API_KEY: 'gsk_test123' });
    assert.equal(c.groqApiKey, 'gsk_test123');
    assert.equal(c.apiKey, 'gsk_test123');
    assert.equal(c.provider, 'groq');
    assert.equal(c.hasFallback, false);
  });

  test('reads the key from GEMINI_API_KEY', () => {
    const c = loadConfig({ GEMINI_API_KEY: 'AIzaSyTest123' });
    assert.equal(c.geminiApiKey, 'AIzaSyTest123');
    assert.equal(c.apiKey, 'AIzaSyTest123');
    assert.equal(c.provider, 'gemini');
    assert.equal(c.model, 'gemini-2.5-flash');
    assert.equal(c.hasFallback, false);
  });

  test('enables fallback when both keys are provided', () => {
    const c = loadConfig({
      GROQ_API_KEY: 'gsk_groq123',
      GEMINI_API_KEY: 'AIzaSyGemini123',
    });
    assert.equal(c.provider, 'groq');
    assert.equal(c.hasFallback, true);
    assert.equal(c.groqApiKey, 'gsk_groq123');
    assert.equal(c.geminiApiKey, 'AIzaSyGemini123');
    assert.equal(c.model, 'qwen/qwen3.8-27b');
    assert.equal(c.geminiModel, 'gemini-2.5-flash');
  });

  test('allows overriding model names via env', () => {
    const c = loadConfig({
      GROQ_API_KEY: 'gsk_groq123',
      GROQ_MODEL: 'custom-groq-model',
      GEMINI_API_KEY: 'AIzaSyGemini123',
      GEMINI_MODEL: 'custom-gemini-model',
    });
    assert.equal(c.model, 'custom-groq-model');
    assert.equal(c.geminiModel, 'custom-gemini-model');
  });

  test('trims whitespace around the key', () => {
    assert.equal(loadConfig({ GROQ_API_KEY: '  gsk_test123\n' }).apiKey, 'gsk_test123');
  });

  test('treats a blank key as absent', () => {
    assert.equal(loadConfig({ GROQ_API_KEY: '   ' }).apiKey, null);
  });
});

describe('redact', () => {
  test('never reveals the middle of a key', () => {
    const key = 'gsk_SECRETSECRETSECRET_tail';
    const r = redact(key);
    assert.ok(!r.includes('SECRETSECRET'));
    assert.ok(r.startsWith('gsk_SEC'));
  });

  test('handles a missing key', () => {
    assert.equal(redact(null), '(none)');
  });
});
