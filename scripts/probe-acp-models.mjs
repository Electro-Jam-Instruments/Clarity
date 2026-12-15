/**
 * What does an ACP agent expose over the protocol on THIS machine's account?
 * (docs/TODOs/017)
 *
 * THE QUESTION: model selection in the Agent Client Protocol is no longer a
 * `models` field on the session/new response — that experimental API (ModelId,
 * ModelInfo, UnstableSetSessionModel*) was REMOVED from the spec. It now lives in
 * `configOptions`, as an entry whose `category` is "model".
 *
 * So "can this agent be asked what models it offers?" is exactly the question
 * "does a configOption with category 'model' come back?" — and the answer
 * depends on the ACCOUNT, not on the code. Copilot Free exposes none (measured
 * 2026-08-21: only `mode` and `allow_all`). Codex could not be asked at all from
 * an unauthenticated box (session/new answers -32000).
 *
 * That is why this script exists: the built-in lists are a FLOOR, and the only
 * honest way to raise one is to read the real answer off a signed-in machine
 * rather than derive plausible-looking ids. The Copilot list already carries a
 * third of its entries marked (*) as derived-not-observed, and one of those was
 * wrong for months.
 *
 * RUN IT ON THE SIGNED-IN MACHINE:
 *
 *     node scripts/probe-acp-models.mjs codex
 *     node scripts/probe-acp-models.mjs copilot
 *
 * No app, no server. It starts the agent, performs the handshake, opens a
 * session in a temp directory, prints both responses VERBATIM and gives a
 * verdict. It sends NO prompt, so it costs nothing and writes nothing.
 *
 * Paste the whole output back. The `configOptions` block is the answer.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// The ACP agents and how each is launched. Codex is NOT `codex` — that binary
// has no ACP mode at all; ACP comes from the separate codex-acp bridge, spawned
// with no arguments. Grok is absent on purpose: it answers `grok models` on the
// command line and never needed this route.
const AGENTS = {
    copilot: { command: 'copilot', args: ['--acp'] },
    codex: { command: 'codex-acp', args: [] }
};

const name = (process.argv[2] || 'codex').toLowerCase();
const agent = AGENTS[name];

if (!agent) {
    console.error(`Unknown agent "${name}". Try one of: ${Object.keys(AGENTS).join(', ')}`);
    process.exit(1);
}

// Override when the binary is not on PATH, e.g. CLARITY_ACP_COMMAND=C:\...\codex-acp.cmd
const COMMAND = process.env.CLARITY_ACP_COMMAND || agent.command;
const TIMEOUT_MS = 30_000;

const child = spawn(COMMAND, agent.args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    // Required on Windows: these are npm global bins, i.e. .cmd shims, which
    // cannot be launched without a shell.
    shell: process.platform === 'win32'
});

let nextId = 1;
const pending = new Map();
let buffer = '';

child.stdout.on('data', chunk => {
    buffer += chunk.toString();
    // ACP is newline-delimited JSON-RPC over stdio.
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;

        let message;
        try {
            message = JSON.parse(line);
        } catch {
            console.log('[non-JSON stdout]', line);
            continue;
        }

        // The agent asks the CLIENT things too (fs/read, permissions) and sends
        // notifications such as _auth/status_update. Answer requests with an
        // empty result; we never send a prompt, so nothing important arrives.
        if (message.method && message.id !== undefined) {
            send({ jsonrpc: '2.0', id: message.id, result: {} });
            continue;
        }
        if (message.method) {
            console.log(`[notification] ${message.method} ${JSON.stringify(message.params ?? {})}`);
            continue;
        }
        if (message.id !== undefined && pending.has(message.id)) {
            pending.get(message.id)(message);
            pending.delete(message.id);
        }
    }
});

child.stderr.on('data', d => process.stderr.write(`[${name} stderr] ${d}`));
child.on('error', err => {
    console.error(`\nCould not start "${COMMAND}": ${err.message}`);
    console.error(name === 'codex'
        ? 'Install the bridge:  npm install -g @agentclientprotocol/codex-acp'
        : 'Set CLARITY_ACP_COMMAND to the full path if it is not on PATH.');
    process.exit(1);
});

function send(message) {
    child.stdin.write(JSON.stringify(message) + '\n');
}

function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${method} timed out after ${TIMEOUT_MS}ms`)), TIMEOUT_MS);
        pending.set(id, message => {
            clearTimeout(timer);
            resolve(message);
        });
        send({ jsonrpc: '2.0', id, method, params });
    });
}

function show(label, value) {
    console.log(`\n===== ${label} =====`);
    console.log(JSON.stringify(value, null, 2));
}

const workingDir = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-acp-probe-`));

try {
    const initialize = await request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } }
    });
    show('initialize', initialize.result ?? initialize);

    const session = await request('session/new', { cwd: workingDir, mcpServers: [] });
    show('session/new', session.result ?? session);

    if (session.error) {
        console.log('\n===== VERDICT =====');
        console.log(`${name}: session/new REFUSED — ${session.error.message} (code ${session.error.code})`);
        console.log(session.error.code === -32000
            ? '\nThat is the not-signed-in answer. Run `codex login` on THIS machine\n(or copy ~/.codex/auth.json from one that is signed in) and re-run.'
            : '\nUnexpected refusal — paste this output back.');
    } else {
        // ---- the actual answer ---------------------------------------------
        const options = session.result?.configOptions ?? [];
        const modelOptions = options.filter(o => o?.category === 'model');

        console.log('\n===== VERDICT =====');
        console.log(`agent:            ${name} (${COMMAND})`);
        console.log(`configOptions:    ${options.length} (${options.map(o => o?.id ?? o?.name ?? '?').join(', ') || 'none'})`);
        console.log(`category "model": ${modelOptions.length}`);

        if (modelOptions.length) {
            const values = (modelOptions[0].options ?? []).map(o => o?.value ?? o).filter(Boolean);
            console.log(`current:          ${modelOptions[0].currentValue ?? '(none)'}`);
            console.log(`offered:          ${values.join(', ') || '(empty)'}`);
            console.log('\nYES — this account exposes model selection over ACP. The live-query\nlayer will populate the picker from this and the built-in list stops\nmattering.');
        } else {
            console.log('\nNO — no model option on this account. The picker keeps using the\nmaintained list, so any missing model has to be added to models.json\nbeside projects.json (or to the built-in list).');
        }
    }
} catch (error) {
    console.error(`\nProbe failed: ${error.message}`);
    process.exitCode = 1;
} finally {
    child.kill();
    fs.rmSync(workingDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
