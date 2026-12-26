// clarity-server/tests/plugins/codex/CodexProvider.test.js
//
// The tests the v0.7.1 commit message CLAIMED already existed. They did not:
// `grep -rn pickResumableSession clarity-server/tests` returned nothing. Written
// now, and the claim corrected.
//
// WHAT THIS PROTECTS: pickResumableSession reads SOMEBODY ELSE'S response shape
// (the codex-acp bridge's `session/list`), and every way it can be wrong is
// silent. Returning null does not fail — it starts a brand new conversation that
// looks exactly like "there was nothing to resume". For a screen-reader user
// there is nothing on screen to notice; the session simply has no memory.
//
// Codex has never run against a live signed-in account, so this shape is the
// least-verified thing in the provider. That is a reason for MORE tests, not
// fewer — they pin what we believe, so a live run that disagrees points straight
// at the assumption that was wrong.

import { jest } from '@jest/globals';
import { formatCodexStartupError, codexModelId, plainCodexModel } from '../../../plugins/codex/CodexProvider.js';
import { mkdtempSync, mkdirSync, symlinkSync, unlinkSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pickResumableSession, applyModel } from '../../../src/providers/AcpProviderBase.js';

const CWD = 'C:/Projects/alpha';

function session(overrides = {}) {
  return { sessionId: 's1', cwd: CWD, updatedAt: '2026-09-07T10:00:00Z', ...overrides };
}

describe('pickResumableSession', () => {
  test('picks the most recently updated session for this directory', () => {
    const result = pickResumableSession({
      sessions: [
        session({ sessionId: 'older', updatedAt: '2026-09-01T10:00:00Z' }),
        session({ sessionId: 'newest', updatedAt: '2026-09-07T09:00:00Z' }),
        session({ sessionId: 'middle', updatedAt: '2026-09-04T10:00:00Z' })
      ]
    }, CWD);

    expect(result).toBe('newest');
  });

  test('ignores sessions belonging to OTHER directories', () => {
    // The failure this prevents is not an error — it is resuming someone else's
    // conversation into this project, which reads as the agent hallucinating
    // context it was never given.
    const result = pickResumableSession({
      sessions: [
        session({ sessionId: 'elsewhere', cwd: 'C:/Projects/beta' }),
        session({ sessionId: 'mine' })
      ]
    }, CWD);

    expect(result).toBe('mine');
  });

  test('matches a folder reached through a link to the folder the agent saved', () => {
    // A project folder can be a junction to the real one. The agent saves the
    // real path; comparing the text started a new conversation instead.
    const root = mkdtempSync(join(tmpdir(), 'clarity-pick-'));
    try {
      const real = join(root, 'real');
      const link = join(root, 'link');
      mkdirSync(real);
      symlinkSync(real, link, 'junction');
      expect(pickResumableSession({ sessions: [session({ cwd: real })] }, link)).toBe('s1');
      expect(pickResumableSession({ sessions: [session({ cwd: link })] }, real)).toBe('s1');
    } finally {
      unlinkSync(join(root, 'link')); // removes the link only, never what it points at
      rmSync(root, { recursive: true, force: true });
    }
  });

    test('matches a directory regardless of slash direction, trailing slash or case', () => {
    // Windows. The bridge is free to echo the cwd in any of these forms, and a
    // miss here is invisible: it just quietly starts fresh.
    for (const cwd of [
      'C:\\Projects\\alpha',
      'C:/Projects/alpha/',
      'c:/PROJECTS/Alpha'
    ]) {
      expect(pickResumableSession({ sessions: [session({ cwd })] }, CWD)).toBe('s1');
    }
  });

  test('falls back to `id` when the entry has no `sessionId`', () => {
    const result = pickResumableSession({ sessions: [{ id: 'alt-key', cwd: CWD }] }, CWD);
    expect(result).toBe('alt-key');
  });

  test('keeps undated sessions rather than dropping them', () => {
    // An undated session is still better than starting over, so it must sort
    // last, not vanish.
    const result = pickResumableSession({ sessions: [{ sessionId: 'undated', cwd: CWD }] }, CWD);
    expect(result).toBe('undated');
  });

  test('prefers a dated session over an undated one', () => {
    const result = pickResumableSession({
      sessions: [
        { sessionId: 'undated', cwd: CWD },
        session({ sessionId: 'dated' })
      ]
    }, CWD);

    expect(result).toBe('dated');
  });

  test('uses createdAt when updatedAt is absent', () => {
    const result = pickResumableSession({
      sessions: [
        { sessionId: 'old', cwd: CWD, createdAt: '2026-09-01T10:00:00Z' },
        { sessionId: 'new', cwd: CWD, createdAt: '2026-09-06T10:00:00Z' }
      ]
    }, CWD);

    expect(result).toBe('new');
  });

  test('returns null for every shape that means "nothing to resume"', () => {
    // Each of these is a DIFFERENT thing going wrong upstream, and they all have
    // to degrade to the same safe answer rather than throwing inside session
    // startup. startSession logs which branch it took so they stay
    // distinguishable in the log even though the return value is identical.
    expect(pickResumableSession(null, CWD)).toBeNull();
    expect(pickResumableSession(undefined, CWD)).toBeNull();
    expect(pickResumableSession({}, CWD)).toBeNull();
    expect(pickResumableSession({ sessions: [] }, CWD)).toBeNull();
    expect(pickResumableSession({ sessions: 'not-an-array' }, CWD)).toBeNull();
    expect(pickResumableSession({ sessions: [session({ cwd: 'C:/somewhere/else' })] }, CWD)).toBeNull();
    expect(pickResumableSession({ sessions: [null, undefined] }, CWD)).toBeNull();
  });

  test('a session with no cwd does not match a real directory', () => {
    // norm(undefined) is '', and '' must never equal a real target — otherwise
    // every session with a missing cwd would match every project.
    expect(pickResumableSession({ sessions: [{ session_id: 'nocwd' }] }, CWD)).toBeNull();
  });
});

describe('formatCodexStartupError', () => {
  test('turns the -32000 refusal into the sign-in instruction, not a code', () => {
    // Measured verbatim from codex-acp 1.10.0 on an unauthenticated machine.
    const message = formatCodexStartupError('RPC error -32000: Authentication required');

    expect(message).toMatch(/codex login/);
    expect(message).not.toMatch(/-32000/);
  });

  test('offers the auth.json copy for a machine with no browser', () => {
    // Brett is routinely remote from the machine the server runs on, where an
    // OAuth flow cannot be completed.
    expect(formatCodexStartupError('not logged in')).toMatch(/auth\.json/);
  });

  test('NEVER suggests an API key', () => {
    // An API key bills per token; the ChatGPT subscription does not. Pinned on
    // both this path and the /api/agents remedy so a future "helpful" change
    // cannot reintroduce it in either place.
    for (const raw of ['RPC error -32000: Authentication required', 'not signed in']) {
      expect(formatCodexStartupError(raw)).not.toMatch(/api[- ]?key/i);
    }
  });

  test('a missing bridge names the bridge, not the codex binary', () => {
    // The single most likely first-run failure, and the one where a generic
    // ENOENT sends someone off to reinstall the wrong thing: `codex` itself has
    // no ACP mode, so having it installed proves nothing.
    const message = formatCodexStartupError('spawn codex-acp ENOENT');

    expect(message).toMatch(/@agentclientprotocol\/codex-acp/);
    expect(message).toMatch(/no ACP mode/);
  });

  test('passes an unrecognised failure through unchanged', () => {
    // Inventing a friendly message for something we do not understand would
    // hide the only evidence there is.
    expect(formatCodexStartupError('something nobody predicted')).toBe('something nobody predicted');
  });
});

// THE MODEL A CODEX SESSION REALLY RUNS. Codex refused gpt-6.1-sol on a
// resumed session ("Internal error") and ran its own default, while the app
// showed gpt-6.1-sol - the refusal only reached the server log.
describe('applyModel', () => {
  const client = (fails) => ({ setModel: async () => { if (fails) throw new Error('RPC error -32603: Internal error') } });
  beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  test('accepted: the session runs the model asked for', async () => {
    expect(await applyModel(client(false), { session_id: 'a' }, 'gpt-6.1-sol')).toEqual({ running_model: 'gpt-6.1-sol', model_refused: null });
  });

  test('refused: says which model, and runs "default" - not the refused one', async () => {
    expect(await applyModel(client(true), { session_id: 'a' }, 'gpt-6.1-sol')).toEqual({ running_model: 'default', model_refused: 'gpt-6.1-sol' });
  });

  test('refused, but Codex said what is current: that model', async () => {
    expect(await applyModel(client(true), { session_id: 'a', models: { currentModelId: 'gpt-6' } }, 'gpt-6.1-sol'))
      .toEqual({ running_model: 'gpt-6', model_refused: 'gpt-6.1-sol' });
  });

  test('nothing asked for: whatever Codex reports, nothing refused', async () => {
    expect(await applyModel(client(true), { session_id: 'a' }, null)).toEqual({ running_model: null, model_refused: null });
  });
});

// THE BRACKET FORM (codex-acp 2.5, 2026-11-05: Astra kept falling back to the
// default, gpt-6.1-sol[low], because a bare "gpt-6-astra" was refused).
describe('codexModelId: the id codex-acp accepts', () => {
  const RESULT = {
    models: { currentModelId: 'gpt-6.1-sol[low]', availableModels: [
      { modelId: 'gpt-6.1-sol[low]' }, { modelId: 'gpt-6.1-sol[ultra]' },
      { modelId: 'gpt-6-astra[low]' }, { modelId: 'gpt-6-astra[medium]' },
      { modelId: 'gpt-6-luna[low]' }, { modelId: 'gpt-6-luna[max]' }
    ] },
    configOptions: [{ id: 'reasoning_effort', currentValue: 'low' }]
  };
  test('no effort chosen: the session\'s current effort', () => {
    expect(codexModelId(RESULT, 'gpt-6-astra', null)).toBe('gpt-6-astra[low]');
  });
  test('an effort chosen: that one', () => {
    expect(codexModelId(RESULT, 'gpt-6-astra', 'medium')).toBe('gpt-6-astra[medium]');
  });
  test('an effort this model lacks: the first it offers', () => {
    expect(codexModelId(RESULT, 'gpt-6-luna', 'ultra')).toBe('gpt-6-luna[low]');
  });
  test('auto or nothing: send nothing; a bracketed id is passed as is', () => {
    expect(codexModelId(RESULT, 'auto', 'low')).toBeNull();
    expect(codexModelId(RESULT, null, 'low')).toBeNull();
    expect(codexModelId(RESULT, 'gpt-6-astra[high]', 'low')).toBe('gpt-6-astra[high]');
  });
  test('a bridge without the bracket form gets the plain id', () => {
    expect(codexModelId({ models: { availableModels: [{ modelId: 'gpt-6-astra' }] } }, 'gpt-6-astra', 'high')).toBe('gpt-6-astra');
  });
  test('the app names models without the effort', () => {
    expect(plainCodexModel('gpt-6-astra[medium]')).toBe('gpt-6-astra');
    expect(plainCodexModel('default')).toBe('default');
  });
});

// A LIVE MODEL CHANGE goes in the same form as at start (#84): codex-acp
// refuses a bare id ("Expected: modelId[effort]", measured on 2.16.1).
describe('the Codex connector, for a live model change', () => {
  test('sends the model with the session\'s effort', async () => {
    const { default: codex } = await import('../../../plugins/codex/index.js');
    const { providerForManifest } = await import('../../../lib/plugin-kit.js');
    const connector = providerForManifest(codex).connector;
    const opened = { models: { currentModelId: 'gpt-6-astra[medium]', availableModels: [{ modelId: 'gpt-6-astra[medium]' }, { modelId: 'gpt-6-luna[low]' }, { modelId: 'gpt-6-luna[high]' }] } };
    expect(connector.liveModelId(opened, 'gpt-6-luna', 'high')).toBe('gpt-6-luna[high]');
    expect(connector.liveModelId(opened, 'gpt-6-luna', null)).toBe('gpt-6-luna[low]');
  });
});
