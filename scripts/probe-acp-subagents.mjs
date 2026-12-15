/**
 * DOES A REAL CODEX SESSION EMIT SUB-AGENT EVENTS, AND DO WE CLASSIFY THEM?
 *
 * The sub-agent fix (2026-10-03) was derived by reading codex-acp's compiled
 * source: its sub-agent tool is `spawnAgent`, and it flags such tool calls with
 * `_meta.jetbrains.air.subagent === true`. That is good evidence for what the
 * bridge CAN send — it is not evidence that a live Codex session DOES send it,
 * nor that our normalizer classifies the real thing.
 *
 * This script closes that gap. It drives codex-acp over ACP exactly as the
 * server does, sends ONE prompt chosen to provoke a sub-agent, and for every
 * tool call it prints the raw title, the raw `_meta`, and what
 * CopilotNormalizer makes of it. The verdict at the end says plainly whether a
 * sub-agent was seen and whether it was classified as SUBAGENT.
 *
 *     node scripts/probe-acp-subagents.mjs
 *     node scripts/probe-acp-subagents.mjs --prompt "your own prompt"
 *
 * Costs real tokens on this machine's Codex account. Writes nothing outside a
 * temp directory, which it removes. No app, no server, no browser window.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
// pathToFileURL: a bare Windows path is not a valid ESM specifier ('c:' is read
// as a URL scheme), so dynamic import must be given a file:// URL.
const { normalizeACPEvent } = await import(pathToFileURL(
    path.join(here, '..', 'clarity-server', 'src', 'providers', 'copilot', 'CopilotNormalizer.js')
).href);

const argv = process.argv.slice(2);
const promptIndex = argv.indexOf('--prompt');
const PROMPT = promptIndex !== -1 && argv[promptIndex + 1]
    ? argv[promptIndex + 1]
    // Names the tool outright: we are testing OUR handling of the event, not
    // Codex's judgement about when to delegate.
    : 'Use your spawnAgent tool to start a sub-agent that replies with the single word PONG, then tell me what it said. If you cannot spawn a sub-agent, say exactly: NO SUBAGENT SUPPORT.';

const COMMAND = process.env.CLARITY_ACP_COMMAND || 'codex-acp';
const TIMEOUT_MS = 180_000;

const child = spawn(COMMAND, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: process.platform === 'win32'   // npm global bins are .cmd shims
});

let nextId = 1;
const pending = new Map();
let buffer = '';

const seen = [];          // every tool call, raw + classified
let sawSubagentFlag = false;
let sawSpawnAgent = false;

function send(message) { child.stdin.write(JSON.stringify(message) + '\n'); }

function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${method} timed out`)), TIMEOUT_MS);
        pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
        send({ jsonrpc: '2.0', id, method, params });
    });
}

function record(update) {
    const kind = update.sessionUpdate;
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return;

    const air = update?._meta?.jetbrains?.air;
    if (air?.subagent === true) sawSubagentFlag = true;
    if (update.title === 'spawnAgent') sawSpawnAgent = true;

    let classified = null;
    try {
        classified = normalizeACPEvent({ sessionId: 'probe', update })[0] ?? null;
    } catch (e) {
        classified = { primary_category: `THREW: ${e.message}` };
    }

    seen.push({
        kind,
        title: update.title,
        meta: update._meta ? JSON.stringify(update._meta) : '(none)',
        category: classified?.primary_category,
        secondary: classified?.secondary_type,
        agent: classified?.metadata?.tool_input?.subagent_type
    });

    console.log(
        `[${kind}] title=${JSON.stringify(update.title)}\n` +
        `    _meta: ${update._meta ? JSON.stringify(update._meta) : '(none)'}\n` +
        `    we classify it as: ${classified?.primary_category} / ${classified?.secondary_type}` +
        (classified?.metadata?.tool_input?.subagent_type ? ` (agent: ${classified.metadata.tool_input.subagent_type})` : '')
    );
}

child.stdout.on('data', chunk => {
    buffer += chunk.toString();
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;

        let message;
        try { message = JSON.parse(line); } catch { continue; }

        // The agent asks the CLIENT things (fs reads, permissions). Approve
        // permissions so a sub-agent is not blocked behind an unanswered ask —
        // an unanswered request is exactly how a prompt hangs.
        if (message.method && message.id !== undefined) {
            const options = message.params?.options || [];
            const allow = options.find(o => /allow/i.test(o?.optionId || o?.kind || '')) || options[0];
            send({
                jsonrpc: '2.0', id: message.id,
                result: message.method === 'session/request_permission' && allow
                    ? { outcome: { outcome: 'selected', optionId: allow.optionId || allow.id } }
                    : {}
            });
            continue;
        }
        if (message.method === 'session/update') { record(message.params?.update ?? {}); continue; }
        if (message.method) continue;
        if (message.id !== undefined && pending.has(message.id)) {
            pending.get(message.id)(message);
            pending.delete(message.id);
        }
    }
});

child.stderr.on('data', d => process.stderr.write(`[codex stderr] ${d}`));
child.on('error', err => {
    console.error(`Could not start "${COMMAND}": ${err.message}`);
    process.exit(1);
});

const workingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-subagent-probe-'));

try {
    const init = await request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } }
    });
    if (init.error) throw new Error(`initialize: ${init.error.message}`);

    const session = await request('session/new', { cwd: workingDir, mcpServers: [] });
    if (session.error) throw new Error(`session/new: ${session.error.message} (${session.error.code})`);
    const sessionId = session.result.sessionId;

    console.log(`\nprompt: ${PROMPT}\n${'='.repeat(70)}`);
    const answer = await request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: PROMPT }]
    });
    if (answer.error) throw new Error(`session/prompt: ${answer.error.message}`);

    console.log(`${'='.repeat(70)}\n===== VERDICT =====`);
    console.log(`tool calls seen:            ${seen.length}`);
    console.log(`any titled 'spawnAgent':    ${sawSpawnAgent ? 'YES' : 'no'}`);
    console.log(`any _meta subagent flag:    ${sawSubagentFlag ? 'YES' : 'no'}`);

    const classifiedSub = seen.filter(s => s.category === 'SUBAGENT');
    console.log(`classified SUBAGENT by us:  ${classifiedSub.length}`);

    // The verdict asks what WE did, not whether a particular signal appeared.
    // The first version asked only about the _meta flag and the spawnAgent
    // title — neither of which a live Codex run actually sends — so it reported
    // "no sub-agent appeared" while four of them sat in the output above.
    if (classifiedSub.length === 0 && !sawSubagentFlag && !sawSpawnAgent) {
        console.log('\nNo sub-agent appeared in this run. That is NOT proof the fix is wrong —');
        console.log('it may mean this account/prompt never delegates. Try --prompt with a task');
        console.log('that genuinely needs parallel work, or check `codex` supports sub-agents here.');
    } else if (classifiedSub.length > 0) {
        console.log('\nCONFIRMED end to end: a real Codex sub-agent arrived and we classified it');
        console.log('as SUBAGENT, which is the category the UI groups and show/hides on.');
    } else {
        console.log('\nPROBLEM: a sub-agent arrived but we did NOT classify it as SUBAGENT.');
        console.log('The raw lines above show the shape we failed to match — fix against those.');
    }
} catch (error) {
    console.error(`\nProbe failed: ${error.message}`);
    process.exitCode = 1;
} finally {
    child.kill();
    fs.rmSync(workingDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
