/**
 * A CLAUDE CODE SESSION, IN THE SHAPE OF ctx.ACPClient (docs/plugins.md "The
 * client"), so it runs in Clarity's one session core like every other agent.
 *
 * Claude Code is driven the way it always was: the `claude` program in
 * stream-json mode, one process per session, each message a line on its
 * standard input. Its events are made into Clarity's messages by translate.js
 * and sent as they are ('messages').
 *
 * START AND OPEN. Which conversation a process runs is fixed when it starts
 * (--resume <id>, or --session-id <a new id>), so start() only checks the
 * program can be run, and createSession / loadSession start the process.
 * A process has started when it answers the `initialize` control request
 * (as the model query does, lib/modelCatalog/liveQuery.js); one that exits
 * first failed to start, with its own words.
 *
 * RESUME. Claude Code does not replay a conversation it resumes, so
 * loadSession reads the conversation's transcript (transcripts.js) and sends
 * it as history (`replaying`), then starts `claude --resume <id>`.
 *
 * A TURN runs from the message written to its `result`; sendPrompt resolves
 * there. A result after an interrupt (cancel) ends it as cancelled; a failed
 * one rejects with Claude's words. The result's summary goes back to the core
 * (_meta.clarity), so the end-of-turn row says what it always said.
 *
 * A TURN OF CLAUDE'S OWN: when a background sub-agent finishes, Claude runs a
 * turn to take its answer in, with no message from us. It starts with
 * system/init and ends with its result (measured: a result at 12 s, then init
 * at 49 s and another result at 52 s). It is said as working, and its result
 * row is shown, as it always was. A message sent during it is written when it
 * ends, so each result is matched to its own turn.
 *
 * EACH END SAYS IF IT MAY NOT BE THE LAST (#167): self_started when Claude began
 * the turn, background_running with how many tasks still run. A background task
 * that finishes starts another turn, with another answer.
 */

import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import readline from 'readline';
import { createTranslator, messagesOf } from './translate.js';
import { claudeArgs, cliModelOf, EFFORTS } from './cli.js';
import { transcriptEvents, transcriptFile } from './transcripts.js';
import { DEFAULT_EFFORT } from '../../../shared/config/effort.js';

/** ACP content blocks → Claude's: text as it is, an image as a base64 source. A lone text is sent as a string. */
export function claudeContent(blocks) {
    const list = (Array.isArray(blocks) ? blocks : [{ type: 'text', text: String(blocks ?? '') }])
        .map(b => (b?.type === 'image' ? { type: 'image', source: { type: 'base64', media_type: b.mimeType, data: b.data } } : b))
        .filter(b => b && (b.type === 'text' || b.type === 'image'));
    return list.length === 1 && list[0].type === 'text' ? list[0].text : list;
}

export default class ClaudeClient extends EventEmitter {
    /**
     * @param {Object} opts
     * @param {string} opts.command - the claude program
     * @param {string[]} [opts.prefixArgs] - arguments before Clarity's (a wrapper's subcommand)
     * @param {Object} opts.options - the session's start options
     * @param {Object} opts.session - the session handle (working, compacting, endTurn, subagentStarted, subagentFinished, log)
     * @param {Object} opts.ctx - the plugin context (spawnAgent, killTree, describeModel, ownConversation)
     */
    constructor({ command, prefixArgs = [], options = {}, session, ctx }) {
        super();
        this.command = command;
        this.prefixArgs = prefixArgs;
        this.options = options;
        this.session = session;
        this.ctx = ctx;
        this.state = 'idle';
        this.replaying = false;
        this.process = null;
        this.conversationId = null;
        this.pending = null;        // the turn we asked for: { resolve, reject }
        this.ownTurn = false;       // a turn Claude started itself is running
        this.backgroundRunning = 0; // sub-agents, commands and monitors running now
        this.waitingWrite = null;   // a message held until Claude's own turn ends
        this.taskCalls = new Map(); // background task id → the tool call that started it
        this.ended = [];            // the tool calls whose tasks ended since Claude's last own turn
        this.cancelled = false;
        this.agents = new Map();    // running sub-agents: key → name
        this.controls = new Map();  // control request id → { resolve, reject }
        this.translator = null;
    }

    /** Clarity's handshake: nothing to start yet (see the file header). */
    async start(startOptions = {}) {
        this.startOptions = startOptions;
        this.state = 'ready';
        return { agentCapabilities: { loadSession: true } };
    }

    async createSession(cwd) {
        await this._launch(cwd, { conversationId: randomUUID() });
        return { sessionId: this.conversationId };
    }

    async loadSession(id, cwd) {
        const file = transcriptFile(cwd, id, this.startOptions?.env ? { ...process.env, ...this.startOptions.env } : process.env);
        this.replaying = true;
        try {
            if (file) this.emit('messages', transcriptEvents(file).flatMap(e => messagesOf({ ...e, is_history: true })));
        } finally {
            this.replaying = false;
        }
        await this._launch(cwd, { resumeId: id });
        return { sessionId: this.conversationId };
    }

    /** Start the process on a conversation, and wait for it to answer `initialize`. */
    async _launch(cwd, conversation) {
        const { args, env, model, effort } = claudeArgs(this.options, conversation);
        this.conversationId = conversation.resumeId || conversation.conversationId;
        this._rememberOwn();
        this.translator = createTranslator({ model, effort, describeModel: this.ctx.describeModel });
        this.session?.log?.('START', `claude ${args.join(' ')}`);
        const child = this.ctx.spawnAgent(this.command, [...this.prefixArgs, ...args], {
            cwd, env: { ...(this.startOptions?.env || {}), ...env }, pass: this.startOptions?.pass || null
        });
        this.process = child;
        child.stdin.on('error', (err) => this.session?.log?.('STDIN', `write failed: ${err.message}`));
        child.stderr.setEncoding('utf-8');
        let stderr = '';
        child.stderr.on('data', (text) => {
            stderr = (stderr + text).slice(-4000);
            this.emit('stderr', text);
        });

        const started = new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('close', (code, signal) => {
                const words = stderr.trim().replace(/\s+/g, ' ').slice(0, 500);
                reject(new Error(`Claude Code exited during startup (code=${code}, signal=${signal})${words ? `: ${words}` : ''}`));
            });
            this._control({ subtype: 'initialize' }).then(resolve, reject);
        });

        readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => this._onLine(line));
        await started;
        child.removeAllListeners('close');
        child.removeAllListeners('error');
        child.on('error', (err) => {
            this.state = 'error';
            this._failTurn(err);
            this.emit('error', err);
        });
        child.on('close', (code, signal) => {
            this.state = 'closed';
            const words = stderr.trim().replace(/\s+/g, ' ').slice(0, 500);
            this._failTurn(new Error(`Claude Code exited (code=${code}, signal=${signal})${words ? `: ${words}` : ''}`));
            this.emit('close', code, signal);
        });
    }

    /** A project that resumes only its own conversation (continue: false) remembers it. */
    _rememberOwn() {
        if (this.options.continue === false && this.options.project_id && this.conversationId) {
            this.ctx.ownConversation.set(this.options.project_id, this.conversationId);
        }
    }

    _write(obj) {
        this.process.stdin.write(JSON.stringify(obj) + '\n');
    }

    _control(request) {
        const request_id = `clarity-${randomUUID()}`;
        return new Promise((resolve, reject) => {
            this.controls.set(request_id, { resolve, reject });
            try {
                this._write({ type: 'control_request', request_id, request });
            } catch (err) {
                this.controls.delete(request_id);
                reject(err);
            }
        });
    }

    async sendPrompt(_sessionId, content) {
        if (this.state !== 'ready') throw new Error(`Claude Code is not ready (state=${this.state})`);
        this.cancelled = false;
        const message = { type: 'user', message: { role: 'user', content: claudeContent(content) }, session_id: this.conversationId, parent_tool_use_id: null };
        return new Promise((resolve, reject) => {
            this.pending = { resolve, reject };
            if (this.ownTurn) this.waitingWrite = message;
            else this._write(message);
        });
    }

    /** Stop the running turn: Claude's interrupt. The turn's result then ends it as cancelled. */
    cancel() {
        if (!this.pending || !this.process) return;
        this.cancelled = true;
        if (this.waitingWrite) {
            // Never written: nothing to interrupt.
            this.waitingWrite = null;
            this._settle({ stopReason: 'cancelled' });
            return;
        }
        this._control({ subtype: 'interrupt' }).catch(() => { /* the result says the rest */ });
    }

    /**
     * A new model on the running process: Claude's apply_flag_settings with
     * the model, taken from the next turn on (measured, 2.1.353). Not
     * set_model: that checks the model by sending the API a message. The 200K
     * choice is this process's environment, and Default is no --model at all,
     * so a change into or out of either needs a new process: refused, and the
     * session starts again with it.
     */
    async setModel(_sessionId, model) {
        if (!this.process || this.state !== 'ready') throw new Error('Claude Code is not running');
        const next = cliModelOf(model);
        const now = cliModelOf(this.options.model);
        if (!next.cliModel || next.cliModel === 'default' || next.without1m !== now.without1m) {
            throw new Error('Claude Code takes this model when its session starts again');
        }
        await this._control({ subtype: 'apply_flag_settings', settings: { model: next.cliModel } });
        this.options = { ...this.options, model };
        this.translator?.changed({ model });
    }

    /**
     * A new effort on the running process: Claude's apply_flag_settings with
     * effortLevel, taken at once (measured, 2.1.353). Default is no level:
     * null clears it, also one the process was started with, and the model's
     * own default runs (measured, 2.1.358, #164). Ultracode is a setting of its
     * own, so a change into or out of it needs a new process: refused, and the
     * session starts again with it.
     */
    async setConfigOption(_sessionId, configId, value) {
        if (!this.process || this.state !== 'ready') throw new Error('Claude Code is not running');
        if (configId !== 'reasoning_effort' || !(value === DEFAULT_EFFORT || EFFORTS.includes(value)) || this.options.effort === 'ultracode') {
            throw new Error('Claude Code takes this effort when its session starts again');
        }
        const effort = value === DEFAULT_EFFORT ? null : value;
        await this._control({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } });
        this.options = { ...this.options, effort };
        this.translator?.changed({ effort });
    }

    respondToPermission() { /* Claude Code is never asked through Clarity (no --permission-prompt-tool) */ }
    respondWithError() { /* as above */ }

    destroy() {
        const child = this.process;
        this.state = 'closed';
        this._failTurn(new Error('Client killed'));
        if (child) {
            try { child.stdin.end(); } catch { /* already gone */ }
            this.ctx.killTree(child, 'SIGTERM');
        }
    }

    _settle(value) {
        const p = this.pending;
        this.pending = null;
        p?.resolve(value);
    }

    _failTurn(err) {
        const p = this.pending;
        this.pending = null;
        p?.reject(err);
        for (const c of this.controls.values()) c.reject(err);
        this.controls.clear();
    }

    _onLine(line) {
        const text = line.trim();
        if (!text) return;
        let event;
        try {
            event = JSON.parse(text);
        } catch (error) {
            this.emit('parse-error', { error, line: text });
            return;
        }
        if (event.type === 'control_response') {
            const r = event.response || {};
            const waiting = this.controls.get(r.request_id);
            if (!waiting) return;
            this.controls.delete(r.request_id);
            if (r.subtype === 'error') waiting.reject(new Error(r.error || 'control request refused'));
            else waiting.resolve(r.response || {});
            return;
        }
        if (typeof event.session_id === 'string' && event.type === 'system' && event.subtype === 'init' && event.session_id !== this.conversationId) {
            this.conversationId = event.session_id;
            this._rememberOwn();
        }
        if (event.type === 'result' && !event.parent_tool_use_id && this.cancelled && (event.is_error || event.subtype === 'error_during_execution')) {
            event.interrupted = true;
        }

        this._noteTask(event);
        const out = this.translator.take(event);
        if (out.agents) {
            this._noteAgents(out.agents);
            this.backgroundRunning = out.running;
        }
        // The model this turn runs, in Claude's own words: the toolbar names it (#87).
        if (out.init && !this.replaying) this.session?.modelRunning?.(out.init.model);
        if (out.init && !this.pending && !this.ownTurn) {
            this.ownTurn = true;
            this.session?.working(true, this.ended);
            this.ended = [];
        }
        if ('compacting' in out && !this.replaying) this.session?.compacting?.(out.compacting);
        if (out.messages.length) this.emit('messages', out.messages);
        if (out.usage) this.emit('session-update', { sessionId: this.conversationId, update: { sessionUpdate: 'usage_update', used: out.usage.used, size: out.usage.size } });
        if (out.result) this._onResult(out.result);
    }

    _onResult(result) {
        const background = this.backgroundRunning ? { background_running: this.backgroundRunning } : {};
        if (this.ownTurn) {
            // Claude's own turn: its result row is shown, as it always was.
            this.ownTurn = false;
            this.emit('messages', messagesOf(result).map(m => ({ ...m, metadata: { ...m.metadata, self_started: true, ...background } })));
            this.session?.endTurn();
            this.session?.working(false);
            if (this.waitingWrite) {
                const message = this.waitingWrite;
                this.waitingWrite = null;
                this._write(message);
            }
            return;
        }
        if (!this.pending) return;
        const row = messagesOf(result)[0];
        if (result.interrupted) {
            this._settle({ stopReason: 'cancelled' });
        } else if (result.is_error) {
            const p = this.pending;
            this.pending = null;
            p.reject(new Error(row?.text_content || result.result || 'Claude Code could not finish the turn'));
        } else {
            this._settle({
                stopReason: 'end_turn',
                _meta: {
                    clarity: {
                        summary: row?.text_content,
                        metadata: { cost: result.total_cost_usd, duration_ms: result.duration_ms, num_turns: result.num_turns, ...background }
                    }
                }
            });
        }
    }

    /** Which tool call each background task is of, and which ended: a turn of Claude's own is for those. */
    _noteTask({ type, subtype, task_id: task, tool_use_id: call }) {
        if (type !== 'system' || !task) return;
        if (call) this.taskCalls.set(task, call);
        if (subtype === 'task_notification' && !this.replaying) this.ended.push(this.taskCalls.get(task) || task);
    }

    /** The running sub-agents, from Claude's full list: each start and finish is said once. */
    _noteAgents(list) {
        const now = new Map(list.map(a => [a.key, a.name]));
        for (const key of this.agents.keys()) {
            if (!now.has(key)) this.session?.subagentFinished(key);
        }
        for (const [key, name] of now) {
            if (!this.agents.has(key)) this.session?.subagentStarted(key, name);
        }
        this.agents = now;
    }
}
