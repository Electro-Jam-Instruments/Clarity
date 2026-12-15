/**
 * createMachine — hand-rolled lifecycle transition table.
 *
 * THE single home for session-lifecycle state (docs/research/011 §3.1).
 * It lives in shared/ because both ends use it: the server's session managers
 * and the app's client machines. ONE source file - do not fork it.
 * No xstate: the machines here are flat (≤7 states) and the entire value is
 * writing the table down and refusing illegal transitions in ONE place.
 *
 * Design rules (011 §3.1, normative):
 *  1. `send()` is the ONLY writer of the state — scattered assignments become events.
 *  2. Illegal events are logged via `onIllegal` and IGNORED (never throw on a
 *     live path — late/duplicate events are normal in distributed teardown).
 *  3. Entry/exit actions (`$enter`/`$exit` on a state) own the invariants
 *     (deregister, sweep, emit-once) so no call site can forget them.
 *  4. A transition target may be a function of the send context (e.g. ACP
 *     TURN_FAIL consults the underlying client state).
 *  5. A self-transition (target === current state) is an internal no-op:
 *     legal, silent, runs NO actions — this is how idempotent terminal events
 *     (double-STOP, late CLIENT_CLOSED after stop) stay quiet.
 *
 * NOTE ON LOCATION: 011 §3.1 proposes shared/lifecycle/, but the server npm
 * package `files` list ships src/ and NOT the repo-root shared/ — so the ONE
 * source file lives here and shared/lifecycle/machine.js re-exports it for
 * the round-3 frontend machines.
 *
 * @param {Object} def
 * @param {string} def.name - machine name for illegal-event logs
 * @param {string} def.initial - initial state key
 * @param {Object} def.states - { state: { EVENT: target|fn(ctx)=>target, $enter?, $exit? } }
 * @param {Function} [def.onIllegal] - (name, state, event) => void
 * @returns {{ state: string, can(event): boolean, send(event, ctx): string }}
 */
export function createMachine({ name, initial, states, onIllegal }) {
  let state = initial;

  const targetFor = (event, ctx) => {
    if (typeof event !== 'string' || event.startsWith('$')) return undefined;
    let target = states[state] ? states[state][event] : undefined;
    if (typeof target === 'function') target = target(ctx);
    return typeof target === 'string' && states[target] ? target : undefined;
  };

  return {
    get state() {
      return state;
    },
    /** True when `event` is legal in the current state (self-loops included). */
    can(event, ctx) {
      return targetFor(event, ctx) !== undefined;
    },
    /**
     * Fire an event. Illegal events log-and-ignore; self-transitions are
     * silent no-ops; real transitions run from.$exit then to.$enter.
     * @returns {string} the (possibly unchanged) current state
     */
    send(event, ctx) {
      const target = targetFor(event, ctx);
      if (target === undefined) {
        if (onIllegal) onIllegal(name, state, event);
        return state;
      }
      if (target === state) return state; // idempotent no-op, no actions
      const from = state;
      if (typeof states[from].$exit === 'function') states[from].$exit(ctx, from, event);
      state = target;
      if (typeof states[target].$enter === 'function') states[target].$enter(ctx, from, event);
      return state;
    }
  };
}

export default createMachine;
