/**
 * NO AGENT IS ASSUMED TO BE INSTALLED (Brett, 2026-11-21: "you don't know when
 * someone will install, or which client or agent they want"). Each of the four
 * is looked for, an agent that is not there is reported missing - Copilot used
 * to be listed on every machine, installed or not - and a machine with none
 * still answers, and says so plainly.
 *
 * The CLIs are replaced at the two places this server starts them from
 * (lib/platform.js runCli, lib/agents/commandInstalled.js), so the suite says
 * what is installed rather than depending on the machine it runs on.
 */
import { jest } from '@jest/globals';
import express from 'express';

const installed = new Set();
const ran = [];
let answers = {};

jest.unstable_mockModule('../../lib/agents/commandInstalled.js', () => ({
    commandInstalled: jest.fn(async (command) => installed.has(command)),
    onPath: jest.fn(async (name) => (installed.has(name) ? name : null))
}));
jest.unstable_mockModule('../../lib/platform.js', () => ({
    runCli: jest.fn(async (command, args) => {
        ran.push(command);
        if (!installed.has(command)) {
            const error = new Error(`spawn ${command} ENOENT`);
            error.code = 'ENOENT';
            return { error, stdout: '', stderr: '' };
        }
        return { error: null, stdout: answers[command] || '', stderr: '' };
    }),
    spawnCli: jest.fn(),
    killTree: jest.fn()
}));
// The four live model queries start real agents; this suite is about detection.
const refreshCatalogSources = jest.fn(async () => {});
jest.unstable_mockModule('../../lib/modelCatalog/index.js', () => ({
    whenLiveQueriesSettled: jest.fn(async () => ({})),
    refreshCatalogSources,
    describeModel: (id) => id
}));

const { detectAgents, MISSING, READY, UNAUTHENTICATED } = await import('../../lib/agents/detect.js');
// Codex is a shipped plugin: its probe is the plugin's own (plugins/codex).
await (await import('../../lib/plugins.js')).loadPlugins({ paths: [] });
const { refreshAgents, __setAgentsForTests } = await import('../../lib/agents/index.js');
const { resolveGrokCommand } = await import('../../plugins/grok/grokCommand.js');
const { default: agentsRouter } = await import('../../lib/routes/agents.js');

const CLAUDE = process.platform === 'win32' ? 'C:\\tools\\claude.cmd' : '/opt/tools/claude';
const GROK = resolveGrokCommand();
const KEYS = ['CLAUDE_CMD_PATH', 'ANTHROPIC_API_KEY', 'CODEX_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY', 'COPILOT_GITHUB_TOKEN'];
let savedEnv;

beforeEach(() => {
    savedEnv = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
    for (const k of KEYS) delete process.env[k];
    // The program a Claude session is started with on this machine.
    process.env.CLAUDE_CMD_PATH = CLAUDE;
    installed.clear();
    ran.length = 0;
    answers = {};
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
    for (const k of KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
    jest.restoreAllMocks();
    __setAgentsForTests(null);
});

describe('each agent is looked for; none is assumed', () => {
    test('a machine with nothing installed: all four are missing, each with its own words', async () => {
        expect(await detectAgents()).toEqual({
            claude: { state: MISSING, detail: 'Claude Code is not installed' },
            grok: { state: MISSING, detail: 'Grok CLI is not installed' },
            codex: { state: MISSING, detail: 'Codex CLI is not installed' },
            copilot: { state: MISSING, detail: 'Copilot CLI is not installed' }
        });
    });

    test('a machine with only Codex: Codex is ready and the other three are missing', async () => {
        installed.add('codex');
        answers.codex = JSON.stringify({ checks: [{ category: 'auth', status: 'pass' }] });

        const agents = await detectAgents();

        expect(agents.codex).toEqual({ state: READY, detail: 'signed in' });
        expect([agents.claude.state, agents.grok.state, agents.copilot.state]).toEqual([MISSING, MISSING, MISSING]);
    });

    test('a machine with only Grok: Grok is ready on its own', async () => {
        installed.add(GROK);
        answers[GROK] = 'Default model: grok-4.6\nAvailable models:\n  * grok-4.6 (default)\n';

        const agents = await detectAgents();

        expect(agents.grok).toEqual({ state: READY, detail: 'signed in' });
        expect(agents.claude.state).toBe(MISSING);
    });

    test('Claude Code is the program a session starts (CLAUDE_CMD_PATH), not whatever `claude` is on PATH', async () => {
        installed.add(CLAUDE);
        answers[CLAUDE] = JSON.stringify({ loggedIn: true, subscriptionType: 'max' });

        const agents = await detectAgents();

        expect(agents.claude).toMatchObject({ state: READY, detail: 'signed in (max)' });
        expect(ran).toContain(CLAUDE);
        expect(ran).not.toContain('claude');
    });

    test('Copilot installed but not reached is "sign in", not "not installed"', async () => {
        installed.add('copilot');

        expect((await detectAgents()).copilot).toEqual({ state: UNAUTHENTICATED, detail: 'Run `copilot login`' });
    });

    test('Copilot that the model query opened a session on is ready', async () => {
        expect((await detectAgents({ reachable: ['copilot'] })).copilot).toEqual({ state: READY, detail: 'signed in' });
    });
});

describe('a server with no agent still answers, and says so plainly', () => {
    let server;
    let baseUrl;

    beforeAll(async () => {
        const app = express();
        app.use(express.json());
        app.use(agentsRouter);
        await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });
    afterAll(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    });

    test('GET /api/agents answers 200 with every agent missing, and the log says no agent is installed', async () => {
        await refreshAgents();
        const res = await fetch(`${baseUrl}/api/agents`);

        expect(res.status).toBe(200);
        const { agents } = await res.json();
        expect(Object.values(agents).map(a => a.state)).toEqual([MISSING, MISSING, MISSING, MISSING]);
        expect(console.warn).toHaveBeenCalledWith('[AGENTS] No agent is installed on this machine. Install Claude Code, Codex, Copilot or Grok, then check the agents again.');
    });

    test('with one agent installed it says nothing of the kind', async () => {
        installed.add('codex');
        answers.codex = JSON.stringify({ checks: [{ category: 'auth', status: 'pass' }] });

        await refreshAgents();

        expect(console.warn).not.toHaveBeenCalled();
    });

    test('checking the agents again asks them for their models again too (review M4)', async () => {
        refreshCatalogSources.mockClear();

        await refreshAgents();

        // Through the catalog's one round, so a Copilot just signed in, or an agent
        // just installed, comes with its models and its reachability.
        expect(refreshCatalogSources).toHaveBeenCalledTimes(1);
    });
});
