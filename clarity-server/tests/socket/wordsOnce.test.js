/**
 * A FINISHED MESSAGE CARRIES ITS WORDS ONCE (#130, #72), for each agent, live
 * and in history. What each agent sends goes through the real session core and
 * the real socket layer; this counts the words in what a client is sent.
 */
import { EventEmitter } from 'events';
import { jest } from '@jest/globals';
import AcpProviderBase from '../../src/providers/AcpProviderBase.js';
import { attachUnifiedHandlers } from '../../lib/socket/unified-handlers.js';
import { wordsOnce } from '../../lib/socket/wordsOnce.js';
import { pluginContext } from '../../lib/plugins.js';
import { createTranslator } from '../../plugins/claude/translate.js';
import { messagesOfEvent } from '../../../shared/utils/messageNormalizer.js';
import { MESSAGE_TYPE_CONFIG } from '../../../shared/config/messageTypeConfig.js';
import claude from '../../plugins/claude/index.js';
import { CodexProvider } from '../fixtures/codexPlugin.js';
import { GrokProvider } from '../fixtures/grokPlugin.js';
import { CopilotProvider } from '../fixtures/copilotPlugin.js';

class ClaudeProvider extends AcpProviderBase {
    constructor(options = {}) {
        super({ ...options, id: 'claude', connector: claude.createConnector(pluginContext('claude')), capabilities: claude.capabilities });
    }
}

const PROMPT = 'Which board is routed?';
const REPLY = 'The keypad board is routed.';

const acpReply = (client) => {
    for (const text of ['The keypad ', 'board is routed.']) client.emit('session-update', { sessionId: 'a1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
};
const claudeReply = (client) => {
    const { take } = createTranslator();
    client.emit('messages', take({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: REPLY }] } }).messages);
    client.emit('messages', messagesOfEvent({ type: 'result', subtype: 'success', result: REPLY }));
};

/** A session with a client attached: what the socket layer sends it, live and when it joins. */
function open(name, Provider) {
    const provider = new Provider({ idleTimeout: 60000 });
    const agent = new EventEmitter();
    const session = provider._createSessionState('s1', 'C:\\Projects\\recipe-book', agent, 'recipe-book');
    provider.sessions.set('s1', session);
    session.machine.send('SPAWN_OK');
    session.machine.send('PROMPT');
    provider._attachClientHandlers(session);
    const live = [], on = {};
    let connect;
    const io = { of: () => ({
        on: (event, fn) => { if (event === 'connection') connect = fn; },
        to: () => ({ emit: (event, data) => { if (event === 'unified:message') live.push(data); }, socketsLeave() {} })
    }) };
    attachUnifiedHandlers(io, { [name]: provider });
    connect({ id: 'c1', rooms: new Set(), handshake: { headers: {}, auth: {} }, data: {}, on: (event, fn) => { on[event] = fn; }, emit() {}, join() {}, leave() {} });
    const history = () => new Promise(resolve => on['unified:join-project']({ project_id: 'recipe-book', with_history: true }, a => resolve(a.buffered_events)));
    return { provider, agent, session, live, history };
}

const times = (message, words) => JSON.stringify(message).split(words).length - 1;

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

describe.each([
    ['claude', ClaudeProvider, claudeReply],
    ['codex', CodexProvider, acpReply],
    ['grok', GrokProvider, acpReply],
    ['copilot', CopilotProvider, acpReply]
])('%s', (name, Provider, reply) => {
    it('sends the words of a prompt and of a finished reply once, live and in history', async () => {
        const { provider, agent, session, live, history } = open(name, Provider);
        provider._recordPrompt(session, PROMPT, { queued: false });
        reply(agent);
        provider._closeStream(session);

        const finished = live.filter(m => !m.metadata?.is_delta || m.metadata.is_final);
        for (const list of [finished, await history()]) {
            const prompt = list.filter(m => m.secondary_type === 'user_text'), said = list.filter(m => m.secondary_type === 'assistant_text');
            expect(prompt.map(m => [m.content, times(m, PROMPT)])).toEqual([[PROMPT, 1]]);
            expect(said.map(m => [m.content, times(m, REPLY)])).toEqual([[REPLY, 1]]);
            for (const end of list.filter(m => m.secondary_type === 'session_result')) expect([end.content, times(end, REPLY)]).toEqual([REPLY, 1]);
        }
        // What the session core keeps is as it was.
        expect(session.messageHistory.find(m => m.secondary_type === 'assistant_text').text_content).toBe(REPLY);
    });
});

describe('wordsOnce', () => {
    it('sends both when they differ: a prompt with a picture, a tool result with no text of its own', () => {
        const picture = { secondary_type: 'user_text', content: [{ type: 'text', text: 'Look' }, { type: 'text', text: '[Image]' }], text_content: 'Look' };
        const empty = { secondary_type: 'tool_result', content: '', text_content: 'Succeeded' };
        expect(wordsOnce(picture)).toEqual(picture);
        expect(wordsOnce(empty)).toEqual(empty);
    });

    it('never changes the message it is given', () => {
        const kept = { secondary_type: 'assistant_text', content: REPLY, text_content: REPLY };
        expect(wordsOnce(kept)).toEqual({ secondary_type: 'assistant_text', content: REPLY });
        expect(kept.text_content).toBe(REPLY);
    });

    // A kind that folds and starts to take its name from text_content must be on the list.
    it.each(Object.entries(MESSAGE_TYPE_CONFIG).filter(([, c]) => c.visual.expandable && c.getShortSummary).map(([key]) => key))('a folded %s has the same name', (key) => {
        const [primary_category, secondary_type] = key.split(':');
        const message = { primary_category, secondary_type, content: REPLY, text_content: REPLY, metadata: {}, sent_by: { kind: 'agent', name: 'night-runner' } };
        const name = MESSAGE_TYPE_CONFIG[key].getShortSummary;
        expect(name(wordsOnce(message), '')).toBe(name(message, ''));
    });
});
