// Codex signs in with an API key only when one is set (src/providers/codex/CodexProvider.js).
import { codexApiKeyIsSet } from '../../../src/providers/codex/CodexProvider.js';

describe('codexApiKeyIsSet', () => {
    test('either name counts, CODEX_API_KEY or OPENAI_API_KEY', () => {
        expect(codexApiKeyIsSet({ CODEX_API_KEY: 'sk-x' })).toBe(true);
        expect(codexApiKeyIsSet({ OPENAI_API_KEY: 'sk-y' })).toBe(true);
    });
    test('unset or blank means the stored ChatGPT sign-in', () => {
        expect(codexApiKeyIsSet({})).toBe(false);
        expect(codexApiKeyIsSet({ OPENAI_API_KEY: '   ' })).toBe(false);
    });
});
