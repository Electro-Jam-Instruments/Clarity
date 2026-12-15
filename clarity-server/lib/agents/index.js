/**
 * Agent availability, cached (docs/TODOs/017 Phase 6).
 *
 * Mirrors lib/modelCatalog's shape on purpose — lazy cache, explicit refresh —
 * because it answers the sibling question and should behave the same way. A GET
 * must not shell out to four CLIs, and "go and look again" must be possible on
 * demand rather than only on a restart.
 */

import { detectAgents, isOfferable } from './detect.js';
import { refreshCatalogSources, whenLiveQueriesSettled } from '../modelCatalog/index.js';
import { reachableAgents } from '../modelCatalog/liveQuery.js';

let agents = null;
let inFlight = null;

// The detector actually used. Indirection exists ONLY so tests can replace the
// PROBE rather than its result: a test that stubs the result is undone by the
// first refresh, which re-runs the real one — and the real one spawns four CLIs,
// so the same test would pass or fail depending on what the machine running the
// suite happens to have installed. Same reasoning as the model catalog's
// live-query seam.
let detector = detectAgents;

// A machine with no agent still runs: it serves the page, which says the same.
function sayIfNone(map) {
    if (!Object.values(map || {}).some(isOfferable)) {
        console.warn('[AGENTS] No agent is installed on this machine. Install Claude Code, Codex, Copilot or Grok, then check the agents again.');
    }
    return map;
}

async function probe() {
    // A STUBBED detector takes nothing from the catalog, so it must not wait for
    // it either. Replacing only the detector left this await in the path, and it
    // is not cheap or hermetic: whenLiveQueriesSettled() spawns `grok models`
    // and a real Copilot ACP handshake. A unit test that never intended to touch
    // a CLI was therefore doing so, taking however long this machine's agents
    // take, and tripping jest's default 5s timeout under parallel load —
    // measured as an intermittent failure of agents.routes.test.js that
    // disappeared when the suite was run on its own.
    if (detector !== detectAgents) {
        agents = sayIfNone(await detector({}));
        return agents;
    }

    // Wait for the model catalog's own round first, then reuse what it learned:
    // its Copilot handshake already proves installed-and-usable, so probing
    // Copilot again would double the startup cost for an answer we hold.
    await whenLiveQueriesSettled();
    // Reachability, NOT "did it return models" — a Free plan returns no model
    // list and is still perfectly usable.
    agents = sayIfNone(await detector({ reachable: reachableAgents() }));
    return agents;
}

/**
 * The agent map, probing once on first ask.
 *
 * Concurrent callers share one probe rather than starting four more processes
 * each — the same reason loadModelCatalog is an ensure rather than a fetch.
 */
export async function getAgents() {
    if (agents) return agents;
    if (!inFlight) {
        inFlight = probe().finally(() => { inFlight = null; });
    }
    return inFlight;
}

/**
 * Re-probe every agent. Returns the fresh map.
 *
 * ASKS THE AGENTS AGAIN TOO (review M4): detection reuses what the model queries
 * learned (Copilot's reachability), and an agent installed since then must come
 * with its models. Through the catalog's own round, so a reload already running
 * is joined, not doubled. A stubbed detector takes nothing from the catalog.
 */
export async function refreshAgents() {
    if (detector === detectAgents) await refreshCatalogSources();
    agents = null;
    inFlight = null;
    return getAgents();
}

/**
 * Test seam: install a known map AND make a refresh return it too.
 *
 * Pass null to restore the real detector.
 */
export function __setAgentsForTests(map) {
    agents = map || null;
    inFlight = null;
    detector = map ? async () => map : detectAgents;
}
