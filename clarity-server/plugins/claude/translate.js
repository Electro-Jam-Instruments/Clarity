/**
 * CLAUDE CODE'S STREAM-JSON, MADE INTO CLARITY'S MESSAGES.
 *
 * The messages are made by shared/utils/messageNormalizer.js (messagesOfEvent),
 * the same code that has always made Claude Code's rows, so what a person sees
 * and hears is what it was. What this adds is what the old session manager
 * did around it, one event at a time:
 *
 * - THE BACKGROUND TASKS (system/background_tasks_changed): the full set after
 *   every change, never a row. A task a tool call is waiting on (awaited) is
 *   part of that call's turn and not counted.
 * - PROGRESS (tool_progress, task_progress, task_started, system task_* other
 *   than task_notification): counted, and said once at the end of the turn as
 *   "Working... N tool operations completed (last: X)". task_notification is
 *   how a sub-agent says it finished, with its answer: it is a row.
 * - ONE "COMPACTING" PER COMPACTION: Claude repeats its compacting status while
 *   it works; repeats are dropped until its boundary or the turn's result.
 * - THE MODEL AT INIT: the init row says the model in the app's words and the
 *   session's effort.
 * - CONTEXT USED: each main-agent reply's request size (input and cache
 *   tokens), and the window from the turn's result.
 */

import { messagesOfEvent } from '../../../shared/utils/messageNormalizer.js';
import { splitContextSuffix } from '../../../shared/config/modelContext.js';

const isProgress = (event) => event.type === 'tool_progress' || event.type === 'task_progress' || event.type === 'task_started' ||
    (event.type === 'system' && typeof event.subtype === 'string' && event.subtype.startsWith('task_') && event.subtype !== 'task_notification');

/** The messages an event makes, never null. */
export const messagesOf = (event) => messagesOfEvent(event) || [];

/** What runs in the background, from a background_tasks_changed list: sub-agents, commands and monitors. */
const runningTasks = (tasks) => (Array.isArray(tasks) ? tasks : [])
    .filter(t => t && t.task_id && !t.awaited && t.subagent_type !== 'main-session');

/** The sub-agents among them: [{ key, name }]. */
export function runningAgents(tasks) {
    return runningTasks(tasks)
        .filter(t => t.subagent_type)
        .map(t => ({ key: String(t.task_id), name: t.subagent_type || t.description || 'sub-agent' }));
}

/**
 * One session's translator.
 * @param {{ model?: string|null, effort?: string|null, describeModel?: (id: string) => string|null }} launch
 * @returns {{ take: (event: Object) => Object }}
 *   take(event) → { messages, usage?, agents?, running?, init?, result?, control? }
 *   changed({ model?, effort? }): a live change, said from the next init on
 *   - messages: the rows to show now
 *   - usage: { used, size } when the context use changed
 *   - agents: the running sub-agents, when background_tasks_changed said so
 *   - running: how many background tasks run in all, commands too; said with agents
 *   - compacting: true as a compaction starts, false as it ends
 *   - init: the event, when a turn starts (system/init)
 *   - result: the event, when the main conversation's turn ends
 *   - control: the event, for a control_response
 */
export function createTranslator({ model = null, effort = null, describeModel = (id) => id } = {}) {
    let progress = 0;
    let lastTool = null;
    let compacting = false;
    let liveModel = null;
    let usage = { used: null, size: splitContextSuffix(model).size ?? null };

    const progressSummary = () => {
        if (progress === 0) return [];
        const event = {
            type: 'system',
            subtype: 'progress_summary',
            content: `Working... ${progress} tool ${progress === 1 ? 'operation' : 'operations'} completed${lastTool ? ` (last: ${lastTool})` : ''}`,
            timestamp: new Date().toISOString()
        };
        progress = 0;
        lastTool = null;
        return messagesOf(event);
    };

    const noteUsage = (event) => {
        let next = null;
        if (event.type === 'assistant' && !event.parent_tool_use_id && event.message?.usage) {
            const u = event.message.usage;
            const used = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
            if (used > 0 && used !== usage.used) next = { ...usage, used };
        } else if (event.type === 'result' && event.modelUsage && typeof event.modelUsage === 'object') {
            const windows = Object.entries(event.modelUsage);
            const own = windows.find(([id]) => id === liveModel);
            const size = own?.[1]?.contextWindow || Math.max(0, ...windows.map(([, m]) => m?.contextWindow || 0));
            if (size > 0 && size !== usage.size) next = { ...usage, size };
        }
        if (!next) return null;
        usage = next;
        return { used: usage.used, size: usage.size };
    };

    function take(event) {
        if (!event || typeof event !== 'object') return { messages: [] };
        if (event.type === 'control_response') return { messages: [], control: event };
        if (event.type === 'system' && event.subtype === 'background_tasks_changed') {
            return { messages: [], agents: runningAgents(event.tasks), running: runningTasks(event.tasks).length };
        }
        if (isProgress(event)) {
            progress += 1;
            const name = event.tool_name || event.last_tool_name || event.name;
            if (name) lastTool = name;
            return { messages: [] };
        }

        const out = { messages: [] };
        if (event.type === 'system' && event.subtype === 'init') {
            if (event.model) liveModel = event.model;
            event.clarity_model_name = describeModel(event.model || model);
            if (effort) event.clarity_effort = effort;
            out.init = event;
        }
        if (event.type === 'system' && event.subtype === 'status' && event.status === 'compacting') {
            if (compacting) return out;
            compacting = true;
            out.compacting = true;
        } else if (compacting && ((event.type === 'system' && (event.subtype === 'compact_boundary' || (event.subtype === 'status' && event.compact_result))) || event.type === 'result')) {
            // compact_result: how a compaction ended, a failed one too, which has no boundary.
            compacting = false;
            out.compacting = false;
        }
        const used = noteUsage(event);
        if (used) out.usage = used;

        if (event.type === 'result' && !event.parent_tool_use_id) {
            out.messages = progressSummary();
            out.result = event;
            return out;
        }
        out.messages = messagesOf(event);
        return out;
    }

    function changed(next) {
        if ('model' in next) model = next.model;
        if ('effort' in next) effort = next.effort;
    }

    return { take, changed };
}
