// clarity-server/tests/routes/grokModelQuery.test.js
//
// Parsing `grok models` output (docs/TODOs/017 Phase 5, Layer 3).
//
// WHY THIS IS FENCED SEPARATELY: this is a TEXT FORMAT OWNED BY SOMEBODY ELSE.
// xAI can restyle their CLI output in any release, and when they do this parser
// starts returning an empty list — at which point the catalog silently falls
// back to the built-in one and the picker looks completely normal while being
// wrong. There is no error, no banner, and nothing for a screen reader to
// announce. A parser test is the only place that failure can be made loud.

import { parseAcpModelOption } from '../../../lib/modelCatalog/liveQuery.js';
import { parseGrokModels } from '../../../plugins/grok/models.js';

// Verbatim from a live run against @xai-official/grok v1.0.5, OAuth signed in
// (2026-08-11). Kept exactly as printed — reformatting it would defeat the point.
const REAL_OUTPUT = [
  'Default model: grok-4.6',
  'Available models:',
  '  * grok-4.6 (default)',
  '  - grok-4.5',
  ''
].join('\n');

describe('parseGrokModels', () => {
  test('reads the real CLI output', () => {
    expect(parseGrokModels(REAL_OUTPUT)).toEqual({
      models: ['grok-4.6', 'grok-4.5'],
      default_model: 'grok-4.6'
    });
  });

  test('the default is listed ONCE, not twice', () => {
    // It appears both on the "Default model:" line and as a bulleted item. A
    // picker showing "Grok 4.6" twice is an obvious defect to a sighted user and
    // a genuinely confusing one to arrow through by ear.
    const { models } = parseGrokModels(REAL_OUTPUT);
    expect(models.filter(id => id === 'grok-4.6')).toHaveLength(1);
  });

  test('ignores banners, notices and blank lines around the list', () => {
    // Login notices and update nags get printed above the list; none of them are
    // models, and treating one as a model would put it in the picker.
    const noisy = [
      'Signed in as user@example.com',
      'A new version of grok is available (1.0.14).',
      '',
      'Default model: grok-4.6',
      'Available models:',
      '  * grok-4.6 (default)',
      '  - grok-4.5',
      '',
      'Run `grok --help` for more.'
    ].join('\r\n');   // CRLF too — this is Windows

    expect(parseGrokModels(noisy)).toEqual({
      models: ['grok-4.6', 'grok-4.5'],
      default_model: 'grok-4.6'
    });
  });

  test('no declared default is no default: the first model is not guessed (2026-12-01)', () => {
    const { default_model: defaultModel } = parseGrokModels('Available models:\n  - grok-4.5\n  - grok-4.6');
    expect(defaultModel).toBeNull();
  });

  test('refuses a declared default that is not in the list', () => {
    // Same invariant every layer keeps: the default has to be selectable, or the
    // picker shows one model while the session runs on another.
    const { models, default_model: defaultModel } = parseGrokModels('Default model: grok-9\nAvailable models:\n  - grok-4.5');
    expect(models).toEqual(['grok-4.5']);
    expect(defaultModel).toBeNull();
  });

  test.each([
    ['empty output', ''],
    ['null', null],
    ['undefined', undefined],
    ['an error message', 'Error: not logged in. Run `grok login`.'],
    ['a totally different format', '{"models":["grok-4.6"]}']
  ])('%s yields no models rather than nonsense', (_label, input) => {
    // Returning [] is what makes the layer fall through. Inventing a model from
    // unparseable text would put a broken id in the picker, which is worse than
    // showing the built-in list.
    expect(parseGrokModels(input).models).toEqual([]);
  });

  test('a JSON-ish line is not mistaken for a list item', () => {
    // Guards the loose `^[*-]\s+` rule: a hyphen at the start of a line is only
    // a bullet when a space follows it.
    expect(parseGrokModels('-not-a-bullet\n--flag value').models).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Copilot over ACP — configOptions with category "model" (017 Phase 5b)
// ---------------------------------------------------------------------------
//
// THE HINGE FOR WORK-VS-HOME. ACP reserves a `model` CATEGORY among session
// config options, so "can Copilot be asked what it offers" is exactly "does
// session/new return an option with category 'model'". Free does not; a paid
// plan may. The same build has to handle both without being told which it is on.
//
// The failure mode is silent in the worst way: if this parser stops recognising
// a real model option, the result is null — which is indistinguishable from
// "this plan has no model selector", and the picker quietly shows a maintained
// list instead of the true one.

// VERBATIM from GitHub Copilot CLI 1.0.83 on a Free plan (2026-09-06).
const FREE_PLAN = {
  session_id: '73a33fd2-e98d-4e3d-a166-574408a2a7b9',
  configOptions: [
    {
      type: 'select',
      id: 'mode',
      name: 'Mode',
      currentValue: 'https://agentclientprotocol.com/protocol/session-modes#agent',
      options: [
        { value: 'https://agentclientprotocol.com/protocol/session-modes#agent', name: 'Agent' },
        { value: 'https://agentclientprotocol.com/protocol/session-modes#plan', name: 'Plan' },
        { value: 'https://agentclientprotocol.com/protocol/session-modes#autopilot', name: 'Autopilot' }
      ],
      category: 'mode'
    },
    {
      type: 'select',
      id: 'allow_all',
      name: 'Allow All',
      currentValue: 'off',
      options: [{ value: 'on', name: 'On' }, { value: 'off', name: 'Off' }],
      category: 'permissions'
    }
  ]
};

// What a plan WITH a model selector is specified to look like.
const PAID_PLAN = {
  session_id: 'x',
  configOptions: [
    ...FREE_PLAN.configOptions,
    {
      type: 'select',
      id: 'model',
      name: 'Model',
      currentValue: 'claude-opus-5',
      options: [
        { value: 'auto', name: 'Auto (Copilot picks)' },
        { value: 'claude-opus-5', name: 'Claude Opus 5' },
        { value: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' }
      ],
      category: 'model'
    }
  ]
};

// A REAL codex-acp 1.10.0 session/new response, ChatGPT Prolite, 2026-09-07,
// trimmed to the fields the parser reads. Kept verbatim for the same reason as
// the Copilot fixture: this is somebody else's shape, and the only thing that
// makes our reading of it true is that it came off a live agent.
//
// Two details this pins, both of which we would otherwise have got wrong:
//   1. Codex reports REASONING EFFORT as its OWN option (category
//      'thought_level'), so the model ids are bare — `gpt-6-astra`, not
//      `gpt-6-astra[medium]`. The parser must take the model option and ignore
//      the others, or effort ends up baked into the model id.
//   2. There is a SECOND list on the same response (`models.availableModels`)
//      carrying all 7 models x 5 effort levels as combined ids. Reading THAT
//      would produce a 35-entry picker for a setting that has its own control.
const CODEX_PROLITE = {
  session_id: '01a07d1d-7b74-74f1-bd03-10f7fb144306',
  // The per-model effort MATRIX, verbatim from the live response — note the
  // counts are NOT uniform: astra/sol/terra get 6 levels, luna 5 (no ultra),
  // and the older three only 4. This is the only place that is expressed.
  models: {
    availableModels: [
      { modelId: 'gpt-6-astra[low]' }, { modelId: 'gpt-6-astra[medium]' },
      { modelId: 'gpt-6-astra[high]' }, { modelId: 'gpt-6-astra[xhigh]' },
      { modelId: 'gpt-6-astra[max]' }, { modelId: 'gpt-6-astra[ultra]' },
      { modelId: 'gpt-5.6-sol[low]' }, { modelId: 'gpt-5.6-sol[medium]' },
      { modelId: 'gpt-5.6-sol[high]' }, { modelId: 'gpt-5.6-sol[xhigh]' },
      { modelId: 'gpt-5.6-sol[max]' }, { modelId: 'gpt-5.6-sol[ultra]' },
      { modelId: 'gpt-5.6-terra[low]' }, { modelId: 'gpt-5.6-terra[medium]' },
      { modelId: 'gpt-5.6-terra[high]' }, { modelId: 'gpt-5.6-terra[xhigh]' },
      { modelId: 'gpt-5.6-terra[max]' }, { modelId: 'gpt-5.6-terra[ultra]' },
      { modelId: 'gpt-5.6-luna[low]' }, { modelId: 'gpt-5.6-luna[medium]' },
      { modelId: 'gpt-5.6-luna[high]' }, { modelId: 'gpt-5.6-luna[xhigh]' },
      { modelId: 'gpt-5.6-luna[max]' },
      { modelId: 'gpt-5.5[low]' }, { modelId: 'gpt-5.5[medium]' },
      { modelId: 'gpt-5.5[high]' }, { modelId: 'gpt-5.5[xhigh]' },
      { modelId: 'gpt-5.4-mini[low]' }, { modelId: 'gpt-5.4-mini[medium]' },
      { modelId: 'gpt-5.4-mini[high]' }, { modelId: 'gpt-5.4-mini[xhigh]' },
      { modelId: 'gpt-5.3-codex-spark[low]' }, { modelId: 'gpt-5.3-codex-spark[medium]' },
      { modelId: 'gpt-5.3-codex-spark[high]' }, { modelId: 'gpt-5.3-codex-spark[xhigh]' }
    ],
    currentModelId: 'gpt-6-astra[medium]'
  },
  configOptions: [
    { id: 'mode', category: 'mode', currentValue: 'agent', options: [{ value: 'agent', name: 'Approve for me' }] },
    { id: 'collaboration_mode', category: 'collaboration_mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
    {
      id: 'model', name: 'Model', category: 'model', type: 'select',
      currentValue: 'gpt-6-astra',
      options: [
        { value: 'gpt-6-astra', name: 'GPT-6-Astra' },
        { value: 'gpt-5.6-sol', name: 'GPT-5.6-Sol' },
        { value: 'gpt-5.6-terra', name: 'GPT-5.6-Terra' },
        { value: 'gpt-5.6-luna', name: 'GPT-5.6-Luna' },
        { value: 'gpt-5.5', name: 'GPT-5.5' },
        { value: 'gpt-5.4-mini', name: 'GPT-5.4-Mini' },
        { value: 'gpt-5.3-codex-spark', name: 'GPT-5.3-Codex-Spark' }
      ]
    },
    { id: 'reasoning_effort', category: 'thought_level', currentValue: 'medium', options: [{ value: 'low', name: 'Low' }, { value: 'ultra', name: 'Ultra' }] },
    { id: 'fast-mode', category: 'model_config', currentValue: 'off', options: [{ value: 'off', name: 'Off' }] }
  ]
};

describe('parseAcpModelOption', () => {
  test('reads the 7 Codex models off a REAL signed-in response', () => {
    const parsed = parseAcpModelOption(CODEX_PROLITE);

    expect(parsed.models).toEqual([
      'gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna',
      'gpt-5.5', 'gpt-5.4-mini', 'gpt-5.3-codex-spark'
    ]);
    expect(parsed.default_model).toBe('gpt-6-astra');
  });

  test('takes the MODEL option and ignores the four others beside it', () => {
    // mode, collaboration_mode, thought_level and model_config all sit in the
    // same array. Matching on anything looser than category === 'model' would
    // offer approval presets or a fast-mode toggle as models.
    const parsed = parseAcpModelOption(CODEX_PROLITE);

    expect(parsed.models).not.toContain('agent');   // mode
    expect(parsed.models).not.toContain('medium');  // reasoning effort
    expect(parsed.models).not.toContain('off');     // fast-mode
  });

  test('ignores the effort-suffixed ids WHEN LISTING MODELS', () => {
    // They must not become picker entries — that would be 35 models instead of
    // 7. They are still read, but as the effort matrix (below), not as models.
    const parsed = parseAcpModelOption(CODEX_PROLITE);

    expect(parsed.models.every(id => !id.includes('['))).toBe(true);
    expect(parsed.default_model).not.toBe('gpt-6-astra[medium]');
  });

  test('reads the PER-MODEL effort matrix off the same response', () => {
    // The correction that started this: effort is a property of the MODEL, not
    // of the agent. `ultra` is an Astra/Sol/Terra level — offering it on Luna
    // or on gpt-5.5 would fail, and the flat effort option cannot express that
    // because it lists every level ANY model supports.
    const parsed = parseAcpModelOption(CODEX_PROLITE);

    expect(parsed.efforts['gpt-6-astra']).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    expect(parsed.efforts['gpt-5.6-luna']).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(parsed.efforts['gpt-5.5']).toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  test('ultra is offered on Astra but NOT on Luna or 5.5', () => {
    // Stated as its own test because it is the concrete user-visible promise:
    // the effort menu must change when you change model.
    const { efforts } = parseAcpModelOption(CODEX_PROLITE);

    expect(efforts['gpt-6-astra']).toContain('ultra');
    expect(efforts['gpt-5.6-luna']).not.toContain('ultra');
    expect(efforts['gpt-5.5']).not.toContain('ultra');
    expect(efforts['gpt-5.5']).not.toContain('max');
  });

  test('a model id that never appears with a suffix simply has no entry', () => {
    // "The agent did not say" — which the resolver must read as "keep the
    // built-in levels", never as "this model supports no effort at all".
    const { efforts } = parseAcpModelOption({
      configOptions: [{ id: 'model', category: 'model', currentValue: 'solo', options: [{ value: 'solo' }] }]
    });

    expect(efforts).toEqual({});
  });

  test('a Free plan yields null — no model selector exists', () => {
    // Falls through to models.json / built-in, which is correct.
    expect(parseAcpModelOption(FREE_PLAN)).toBeNull();
  });

  test('an agent with a models list and no config options yields null — it has no model selector', () => {
    // Plain ids in session/new, no `category: "model"` option. Reading
    // availableModels here would change Copilot and Codex too; such an agent's list
    // is a machine's models.json to give.
    const MODELS_LIST_ONLY = {
      session_id: 'g1',
      modes: { availableModes: [{ id: 'default', name: 'Default' }], currentModeId: 'default' },
      models: {
        availableModels: [{ modelId: 'auto', name: 'Auto' }, { modelId: 'gemini-2.5-pro', name: 'gemini-2.5-pro' }],
        currentModelId: 'auto'
      }
    };
    expect(parseAcpModelOption(MODELS_LIST_ONLY)).toBeNull();
  });

  test('mode and permissions options are NOT mistaken for models', () => {
    // Offering "Agent / Plan / Autopilot" as models would be a confidently
    // wrong picker, and every entry would fail when selected.
    const result = parseAcpModelOption(FREE_PLAN);
    expect(result).toBeNull();
  });

  test('a plan WITH a model selector yields the real list', () => {
    // FENCE UPDATED DELIBERATELY (2026-09-07): the result now carries `efforts`,
    // the per-model effort matrix. `{}` here because this fixture describes no
    // effort levels — which the resolver reads as "the agent did not say", not
    // as "these models support no effort".
    expect(parseAcpModelOption(PAID_PLAN)).toEqual({
      models: ['auto', 'claude-opus-5', 'gpt-5.6-sol'],
      default_model: 'claude-opus-5',
      efforts: {}
    });
  });

  test('the agent current selection becomes the default', () => {
    expect(parseAcpModelOption(PAID_PLAN).default_model).toBe('claude-opus-5');
  });

  test('a currentValue outside the list does not become the default', () => {
    // Same invariant every layer keeps: the default has to be selectable.
    const odd = { configOptions: [{ id: 'model', category: 'model', currentValue: 'ghost', options: [{ value: 'real-one' }] }] };
    expect(parseAcpModelOption(odd).default_model).toBeNull();
  });

  test('is found by CATEGORY, not by the option id', () => {
    // The spec reserves the category; the id is the agent's own naming. Keying
    // on id === 'model' would miss a plan that calls it anything else.
    const custom = { configOptions: [{ id: 'copilot_model', category: 'model', options: [{ value: 'm1' }] }] };
    expect(parseAcpModelOption(custom).models).toEqual(['m1']);
  });

  test.each([
    ['no session result', null],
    ['no configOptions', { session_id: 'x' }],
    ['configOptions not an array', { configOptions: 'nope' }],
    ['a model option with no options array', { configOptions: [{ id: 'model', category: 'model' }] }],
    ['a model option with an EMPTY options array', { configOptions: [{ id: 'model', category: 'model', options: [] }] }],
    ['options with no usable values', { configOptions: [{ id: 'model', category: 'model', options: [{ name: 'x' }, {}] }] }]
  ])('%s yields null rather than an empty or bogus list', (_label, input) => {
    expect(parseAcpModelOption(input)).toBeNull();
  });
});
