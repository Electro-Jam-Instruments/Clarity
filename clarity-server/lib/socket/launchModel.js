// clarity-server/lib/socket/launchModel.js
//
// THE MODEL A PROJECT IS STARTED ON, for both session sockets (Claude Code in
// handlers.js, the ACP agents in unified-handlers.js). server.js wires in the
// model catalog's own rule (lib/modelCatalog offeredModel): the project's saved
// model when its agent offers it on this machine, else the agent's own default,
// else nothing - the agent is then started with no model and picks.
//
// Injected rather than imported: the catalog starts the agent CLIs to ask them,
// and the socket layer must not drag that in to answer one question.

let offered = () => null;
let ready = async () => {};

/**
 * @param {(sessionType: string, saved: string|null) => string|null} fn
 * @param {(sessionType: string) => Promise<unknown>} whenReady - resolves once that
 *        agent has first been asked; before that there is no list to check a saved
 *        model against. Bounded by that one query's own timeout.
 */
export function setLaunchModelResolver(fn, whenReady) {
    offered = typeof fn === 'function' ? fn : () => null;
    ready = typeof whenReady === 'function' ? whenReady : async () => {};
}

/** The model to start `sessionType` on for a project saved on `saved`; null = send none. */
export function launchModel(sessionType, saved = null) {
    return offered(sessionType, saved || null);
}

/**
 * Resolves when `sessionType`'s saved model can be checked: its own agent's first
 * answer, never another agent's (already settled in normal running).
 */
export function modelsReady(sessionType) {
    return ready(sessionType);
}
