// clarity-server/lib/serverKeys.js
//
// A SERVER'S OWN IDENTITY, AND SIGNED MESSAGES BETWEEN SERVERS (step 1 of
// finding-and-trusting-design.md, pieces 1 and 6).
//
//   - IDENTITY: an Ed25519 key pair (Node's own crypto), made the first time a
//     locked server starts and kept in its access file (lib/keyStore.js). The
//     public key is the identity; the private key never leaves the file and
//     this process, and is never logged or sent. A reinstall makes a new one;
//     a port change is a new server (a new access file, so a new identity).
//   - EVERY REQUEST BETWEEN SERVERS IS SIGNED, in headers: the method, the path,
//     who it is for, who it is from, a fresh random value, and a hash of the
//     body's exact bytes. So a stranger is refused from the headers, before any
//     body is read (lib/auth.js); the body's hash is checked as it is read
//     (lib/server.js, express.json's verify hook).
//   - EVERY ANSWER IS SIGNED: an envelope, the answer as one string with its
//     signature beside it, over who asked, who answers, the asker's random
//     value and the status. The asker holds the value only while its call is
//     in flight; nothing is saved. An answer unsigned or signed wrongly is no
//     answer.
//   - NO CLOCK. A request sent again CHANGES nothing, because every request
//     between servers is safe to repeat (records and members only ever move
//     one way; a statement carries its server's counter). A request the
//     member has TAKEN reads nothing when sent again (review M1): each request
//     carries the sender's count - its run (its saved counter, raised at each
//     start) and a number that rises with each request in that run - and the
//     receiver keeps, per member identity, the run and a window of the numbers
//     it has taken (seenRequests). A number taken before, one older than the
//     window, or an older run is refused. The memory is bounded: one window
//     per member, in memory. What it does not cover (review 2, N1 and N2): a
//     request the member never received - sent to someone else at an address
//     listed for it - is still good there; and after the RECEIVER restarts it
//     has forgotten every run, so any captured request can be read once more
//     until the sender's next real request arrives.
//     A request sent to another server is refused: it names who it is for.
//
// Pure functions: the keys are passed in, so a test can be several servers.

import crypto from 'crypto';

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');   // Ed25519 SubjectPublicKeyInfo, before the 32 key bytes

export const HEADER = {
    from: 'x-clarity-from',
    to: 'x-clarity-to',
    nonce: 'x-clarity-nonce',
    body: 'x-clarity-body-sha256',
    count: 'x-clarity-count',
    signature: 'x-clarity-signature'
};

/** A new identity: { public_key, private_key }, both base64url (raw 32-byte public key; PKCS#8 private key). */
export function makeIdentity() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    return {
        public_key: publicKey.export({ format: 'der', type: 'spki' }).subarray(SPKI_PREFIX.length).toString('base64url'),
        private_key: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
    };
}

/** Is this a public key as an identity is written (43 base64url characters, 32 bytes)? */
export function isPublicKey(k) {
    return typeof k === 'string' && k.length === 43 && B64URL_RE.test(k);
}

/** Throws unless `id` is a whole identity whose two halves belong together. */
export function checkIdentity(id) {
    if (!id || !isPublicKey(id.public_key) || typeof id.private_key !== 'string' || !B64URL_RE.test(id.private_key)) throw new Error('the identity is not valid');
    const probe = Buffer.from('clarity-identity-check');
    if (!crypto.verify(null, probe, publicKeyObject(id.public_key), crypto.sign(null, probe, privateKeyObject(id.private_key)))) throw new Error('the identity\'s two halves do not belong together');
}

/** What a join link carries for the server that made it: the public key's SHA-256, base64url. */
export function fingerprint(public_key) {
    return crypto.createHash('sha256').update(Buffer.from(public_key, 'base64url')).digest('base64url');
}

function publicKeyObject(public_key) {
    return crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(public_key, 'base64url')]), format: 'der', type: 'spki' });
}

function privateKeyObject(private_key) {
    return crypto.createPrivateKey({ key: Buffer.from(private_key, 'base64url'), format: 'der', type: 'pkcs8' });
}

/**
 * A JOIN LINK'S PROOF (review H1): the link's code never travels. The joining
 * server proves it holds the code with an HMAC keyed by the code, over the
 * link's id, the identity of the server the link names (its fingerprint), a
 * fresh random value and the exact bytes of its word on itself (`server`: its
 * server_id, public key and its browser's key hash among them). Someone in the
 * middle can only pass the request on unchanged, which joins the server that
 * made it.
 */
export function joinLinkProof({ code, link_id, fingerprint: to, nonce, server }) {
    return crypto.createHmac('sha256', Buffer.from(String(code), 'utf8'))
        .update(JSON.stringify(['clarity-join-link-1', String(link_id), String(to), String(nonce), String(server)]), 'utf8').digest('base64url');
}

/** Two proofs are the same, compared in constant time. */
export function sameProof(a, b) {
    const x = Buffer.from(typeof a === 'string' ? a : ''), y = Buffer.from(typeof b === 'string' ? b : '');
    return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** The SHA-256 of a body's exact bytes, base64url. No body is the empty one. */
export function bodyHash(bytes) {
    return crypto.createHash('sha256').update(bytes ?? '').digest('base64url');
}

export const newNonce = () => crypto.randomBytes(24).toString('base64url');

const sign = (private_key, parts) => crypto.sign(null, Buffer.from(JSON.stringify(parts), 'utf8'), privateKeyObject(private_key)).toString('base64url');

function verify(public_key, parts, signature) {
    if (!isPublicKey(public_key) || typeof signature !== 'string' || !B64URL_RE.test(signature)) return false;
    try {
        return crypto.verify(null, Buffer.from(JSON.stringify(parts), 'utf8'), publicKeyObject(public_key), Buffer.from(signature, 'base64url'));
    } catch { return false; }
}

const requestParts = ({ method, path, to, from, nonce, count, body_hash }) => ['clarity-request-1', String(method).toUpperCase(), path, to, from, nonce, count, body_hash];
const COUNT_RE = /^\d{1,15}\.\d{1,15}$/;
// A MEMBER'S ANSWER AND A JOIN'S ANSWER ARE SIGNED IN TWO CONTEXTS (review M2):
// the public join collect route signs for whoever asks, so its answer must
// never open as an answer to a member's call.
const ANSWER = 'clarity-answer-1';
const JOIN_ANSWER = 'clarity-join-answer-1';
const answerParts = (tag, { asker, answerer, nonce, status, signed }) => [tag, asker, answerer, nonce, status, signed];

/**
 * The headers of a signed request, and the random value its answer must carry.
 * @param {{ identity: { private_key }, from: string, to: string, method: string, path: string, count: string, body?: string }} o
 *        path: the URL's path and query, as the receiver sees it; count: "<run>.<number>", this
 *        request's place among the sender's (lib/authKeys.js requestCount); body: the exact string sent
 * @returns {{ headers: object, nonce: string }}
 */
export function signRequest({ identity, from, to, method, path, count, body = '' }) {
    const nonce = newNonce();
    const body_hash = bodyHash(body);
    const signature = sign(identity.private_key, requestParts({ method, path, to, from, nonce, count, body_hash }));
    return { nonce, headers: { [HEADER.from]: from, [HEADER.to]: to, [HEADER.nonce]: nonce, [HEADER.count]: count, [HEADER.body]: body_hash, [HEADER.signature]: signature } };
}

/** Does this request carry a server's signature (lib/auth.js)? */
export const isSignedRequest = (headers = {}) => typeof headers[HEADER.signature] === 'string';

/**
 * CHECK A SIGNED REQUEST FROM ITS HEADERS ALONE (no body read yet).
 * @param {{ headers: object, method: string, path: string, self: string, publicKeyOf: (server_id) => string|null }} o
 * @returns {{ ok: true, from: string, public_key: string, nonce: string, count: string, body_hash: string } | { ok: false, why: string }}
 *          body_hash: what the body must hash to; the caller checks it as the body is read
 */
export function checkRequest({ headers = {}, method, path, self, publicKeyOf }) {
    const h = (name) => (typeof headers[name] === 'string' ? headers[name] : '');
    const from = h(HEADER.from), to = h(HEADER.to), nonce = h(HEADER.nonce), count = h(HEADER.count), body_hash = h(HEADER.body), signature = h(HEADER.signature);
    if (!from || !nonce || !COUNT_RE.test(count) || !body_hash || !signature) return { ok: false, why: 'the signature is incomplete' };
    if (to !== self) return { ok: false, why: `it is for ${to.slice(0, 64) || 'nobody'}, not this server` };
    const public_key = publicKeyOf(from);
    if (!public_key) return { ok: false, why: `${from.slice(0, 64)} is not a member of this server's group` };
    if (!verify(public_key, requestParts({ method, path, to, from, nonce, count, body_hash }), signature)) return { ok: false, why: `the signature is not ${from.slice(0, 64)}'s` };
    return { ok: true, from, public_key, nonce, count, body_hash };
}

/**
 * THE REQUESTS A SERVER HAS TAKEN FROM EACH MEMBER (review M1), in memory: per
 * member identity, the sender's run and the numbers taken in it, within a
 * window behind the highest. A later run starts afresh. Requests in flight
 * together may arrive in any order; each number is taken once.
 * @returns {(public_key: string, count: string) => boolean} take: true when this request is new
 */
export function seenRequests(window = 1024) {
    const held = new Map();   // public_key -> { run, top, taken: Set<number> }
    const take = (public_key, count) => {
        const [run, n] = String(count).split('.').map(Number);
        const h = held.get(public_key);
        if (!h || run > h.run) {
            held.set(public_key, { run, top: n, taken: new Set([n]) });
            return true;
        }
        if (run < h.run || n <= h.top - window || h.taken.has(n)) return false;
        h.taken.add(n);
        if (n > h.top) {
            h.top = n;
            for (const x of h.taken) if (x <= n - window) h.taken.delete(x);
        }
        return true;
    };
    // A FRESH JOIN STARTS AFRESH (review 2, N3): a server whose counter was set
    // back (a restored access file) is refused as "older than those taken"
    // until what was taken from it is forgotten - which a new membership does.
    take.forget = (public_key) => { held.delete(public_key); };
    return take;
}

/**
 * A SIGNED ANSWER: { signed, signature } - the answer as one string, signed with
 * who asked, who answers, the asker's random value and the status.
 */
function signEnvelope(tag, { identity, asker, answerer, nonce, status, body }) {
    const signed = JSON.stringify(body ?? null);
    return { signed, signature: sign(identity.private_key, answerParts(tag, { asker, answerer, nonce: String(nonce || ''), status, signed })) };
}

function openEnvelope(tag, { envelope, public_key, asker, answerer, nonce, status }) {
    if (!envelope || typeof envelope.signed !== 'string') return undefined;
    if (!verify(public_key, answerParts(tag, { asker, answerer, nonce, status, signed: envelope.signed }), envelope.signature)) return undefined;
    try { return JSON.parse(envelope.signed); } catch { return undefined; }
}

/** A member's answer to a member's signed request (lib/auth.js). */
export const signAnswer = (o) => signEnvelope(ANSWER, o);

/**
 * THE ANSWER INSIDE A SIGNED ENVELOPE, or undefined when it is not one signed by
 * `answerer`'s key for this very call: unsigned, signed wrongly, for another
 * asker, another call or another status - or a join's answer. Undefined is no answer.
 */
export const openAnswer = (o) => openEnvelope(ANSWER, o);

/** A join collect's answer (lib/joins.js): signed in its own context, never a member's answer. */
export const signJoinAnswer = (o) => signEnvelope(JOIN_ANSWER, o);

/** A join collect's answer, opened only as one: a member's answer never opens here. */
export const openJoinAnswer = (o) => openEnvelope(JOIN_ANSWER, o);

const STATEMENT = 'clarity-statement-1';

/**
 * A SERVER'S STATEMENT ABOUT ITSELF, SIGNED BY IT (review M3; the design's
 * piece 3): { signed, signature } - its server_id, name, role, addresses and
 * counter (self_count) as one string. Another member may pass it on, with the
 * signature; only the signature makes it believed. So a server's counter is
 * only ever set by that server.
 */
export function signStatement({ identity, statement }) {
    const signed = JSON.stringify(statement);
    return { signed, signature: sign(identity.private_key, [STATEMENT, signed]) };
}

/** The statement inside, when `server_id`'s own key signed it and it is about that server with a whole counter; else undefined. */
export function openStatement({ envelope, public_key, server_id }) {
    if (!envelope || typeof envelope.signed !== 'string' || !verify(public_key, [STATEMENT, envelope.signed], envelope.signature)) return undefined;
    let s;
    try { s = JSON.parse(envelope.signed); } catch { return undefined; }
    return s && s.server_id === server_id && Number.isSafeInteger(s.self_count) && s.self_count > 0 && Array.isArray(s.addresses) ? s : undefined;
}

/**
 * ONE VALUE IN ONE FORM (identity step 2, lib/serverSet.js): JSON with every
 * object's keys sorted, so two servers holding the same record hash and sign
 * the same bytes, whatever order its fields arrived in.
 */
export function canon(v) {
    if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
    return JSON.stringify(v ?? null);
}

/** The SHA-256 of a value's one form, base64url: a set body's id for signing, a record's id for holding it once. */
export function valueHash(v) {
    return crypto.createHash('sha256').update(canon(v), 'utf8').digest('base64url');
}

/** A server's signature over a value, in its own context (`tag`), so one kind of record never passes for another. */
export function signValue({ identity, tag, value }) {
    return sign(identity.private_key, [tag, canon(value)]);
}

/** Is `signature` the signature of `public_key` over `value` in the context `tag`? */
export function checkValue({ public_key, tag, value, signature }) {
    return verify(public_key, [tag, canon(value)], signature);
}
