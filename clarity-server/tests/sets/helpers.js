// Shared steps for the in-process set tests (tests/sets/*.test.js).

import { makeNet } from './simNet.js';

/** A set on `ids`, everyone joined to the first, each with a phone paired on it. Returns the net and each server's phone key. */
export async function setOf(ids, { seed = 1, phones = true } = {}) {
    const net = makeNet({ seed });
    for (const id of ids) net.add(id);
    const [first, ...rest] = ids;
    const browsers = {};
    for (const id of rest) { browsers[id] = net.join(id, first); await net.run(); }
    const phone = {};
    if (phones) for (const id of ids) { phone[id] = net.pairDevice(id, `Phone on ${id}`); await net.run(); }
    await net.run();
    return { net, phone, browsers };
}

/** A person presses Remove on `on`'s page, for `target` (and any ticked let-in servers). Delivers until it settles. */
export async function removeOn(net, on, targets, opts = {}) {
    const p = net.node(on).remove({ targets: [].concat(targets), ...opts });
    let out, err;
    p.then(r => { out = r; }, e => { err = e; });
    await net.run();
    if (err) throw err;
    return out;
}

/** The ids in member mode with this set id. */
export const inSet = (net, set_id, ids) => ids.filter(id => net.v(id).set_id === set_id);

export const sorted = (a) => [...a].sort();
