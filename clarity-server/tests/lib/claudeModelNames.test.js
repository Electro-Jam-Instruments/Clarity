// A Claude Code answer whose names carry no version (the laptop's
// production, 2026-12-06): "Opus" for claude-opus-5-5 where other machines
// answer "Opus 5.5". Every server must say the same name.
import { parseClaudeModels } from '../../lib/modelCatalog/liveQuery.js';

const names = (answer) => {
    const parsed = parseClaudeModels({ models: answer });
    return parsed.models.map(id => parsed.meta[id].model_name);
};

describe('Claude model names', () => {
    it('adds the version from the resolved model when the name has none', () => {
        expect(names([
            { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus' },
            { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable' },
            { value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet' },
            { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku' }
        ])).toEqual(['Opus 5.5', 'Fable 5.2', 'Sonnet 5', 'Haiku 4.5']);
    });

    it('keeps a name that already has its version, and the Default name', () => {
        expect(names([
            { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' },
            { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5' }
        ])).toEqual(['Default', 'Opus 5.5']);
    });

    it('leaves a name that is not just the family alone', () => {
        expect(names([{ value: 'x', resolvedModel: 'claude-opus-5-5', displayName: 'Something else' }]))
            .toEqual(['Something else']);
    });
});
