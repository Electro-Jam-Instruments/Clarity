// clarity-server/tests/fixtures/callApp.js
//
// CALL AN EXPRESS APP (OR ROUTER) IN THIS PROCESS: no listener, no socket, no
// network. The request is handed straight to the app's handlers and the answer
// is read from what they send. So several servers' REAL route handlers can be
// wired to each other through a fake fetch in one test.
//
//   const { status, body } = await callApp(app, 'GET', '/health', { key });
//   const fetchFn = fetchInto((url) => apps[new URL(url).host]);   // a fetch for initFleet

import http from 'http';
import net from 'net';

/** @returns {Promise<{ status: number, body: any }>} */
export function callApp(app, method, url, { key = null, headers = {}, body, raw } = {}) {
    return new Promise((resolve, reject) => {
        const req = new http.IncomingMessage(new net.Socket());
        req.method = method;
        req.url = url;
        req.headers = { host: 'localhost:3001', ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers };
        if (body !== undefined) req.body = body;   // as express.json() would have left it
        // The bytes as sent, for an app that mounts the real body readers (lib/auth.js bodyReaders).
        if (raw !== undefined) {
            req.headers['content-type'] = 'application/json';
            req.headers['content-length'] = String(Buffer.byteLength(raw));
            req.push(raw);
            req.push(null);
        }
        const res = new http.ServerResponse(req);
        res.end = (chunk) => {
            let body = null;
            try { body = chunk ? JSON.parse(String(chunk)) : null; } catch { body = String(chunk); }
            resolve({ status: res.statusCode, body });
            return res;
        };
        app(req, res, (err) => (err ? reject(err) : resolve({ status: 404, body: null })));
    });
}

/**
 * A fetch that lands in the app `appFor(url)` returns - or fails as an
 * unreachable address does when it returns none. `{ raw: true }`: the body
 * goes as the bytes sent, for apps that read it themselves.
 */
export function fetchInto(appFor, { raw = false } = {}) {
    return async (url, init = {}) => {
        const app = appFor(url);
        if (!app) throw new Error('unreachable');
        const u = new URL(url);
        const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
        const sent = raw ? { raw: init.body || undefined } : { body: init.body ? JSON.parse(init.body) : undefined };
        const { status, body } = await callApp(app, init.method || 'GET', u.pathname + u.search, { headers, ...sent });
        return { status, json: async () => body };
    };
}
