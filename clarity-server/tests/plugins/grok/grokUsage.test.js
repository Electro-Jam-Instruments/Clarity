/**
 * GROK'S CONTEXT USE (Brett, 2026-11-01: a Grok session's status bar showed
 * "Ready  grok-4.7" - no context bar, no percentage, and the raw model id).
 * Grok sends no usage_update (Codex does); it reports the turn's tokens in the
 * session/prompt result and the model's window in its model list - captured
 * from a real `grok agent stdio` turn on Server-A. And a model the build has never
 * heard of is named readably, not by its raw id.
 */
import { describe, it, expect } from '@jest/globals';
import { contextSizeFrom, usedFromPromptResult } from '../../../src/providers/AcpProviderBase.js';
import { toModel } from '../../../lib/modelCatalog/localFile.js';
import { readableModelName } from '../../../../shared/config/modelContext.js';

// Shapes as Grok sent them (trimmed).
const sessionNew = {
  sessionId: 's1',
  models: {
    currentModelId: 'grok-4.7',
    availableModels: [
      { modelId: 'grok-4.7', name: 'Grok 4.7', _meta: { totalContextTokens: 256000 } },
      { modelId: 'grok-4.6', name: 'Grok 4.6', _meta: { totalContextTokens: 200000 } }
    ]
  }
};
const promptResult = {
  stopReason: 'end_turn',
  _meta: { totalTokens: 17927, inputTokens: 17887, outputTokens: 31, usage: { inputTokens: 17887, outputTokens: 31, totalTokens: 17918 } }
};

describe('reading Grok’s usage', () => {
  it('the context window comes from the current model in the session result', () => {
    expect(contextSizeFrom(sessionNew)).toBe(256000);
    // A current id not in the list: the first window given, rather than none.
    expect(contextSizeFrom({ models: { currentModelId: 'other', availableModels: sessionNew.models.availableModels } })).toBe(256000);
    expect(contextSizeFrom({})).toBeNull();
  });

  it('the tokens come from the turn result', () => {
    expect(usedFromPromptResult(promptResult)).toBe(17927);
    expect(usedFromPromptResult({ stop_reason: 'end_turn', _meta: { usage: { inputTokens: 100, outputTokens: 5 } } })).toBe(105);
    expect(usedFromPromptResult({ stop_reason: 'end_turn' })).toBeNull();   // Codex: none here
  });
});

describe('a model the build does not know is named readably', () => {
  it.each([
    ['grok-4.7', 'Grok 4.7'],
    ['grok-4.7-build-fast', 'Grok 4.7 Build Fast'],
    ['gpt-6.1-sol', 'GPT 6.1 Sol']
  ])('%s -> %s', (id, name) => {
    expect(readableModelName(id)).toBe(name);
    expect(toModel(id)).toEqual({ id, name, short_name: name });
  });
});
