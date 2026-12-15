// clarity-server/lib/frontendStatic.js
//
// THE APP, SERVED BY THE SERVER ITSELF, with no
// frontend toolchain and no second process. The release package
// carries the built app (frontend/dist), and the server serves it on its own
// ports: http://localhost:3001, https://localhost:3401.
//
//   - The app and its files are public: they hold no secrets, and a browser
//     must load the page before it can present a key. Everything else on a
//     locked server stays behind its keys.
//   - index.html is never cached (an update must reach the next load); the
//     hashed files under /assets are cached for good.
//   - The page is marked as served by a Clarity server, so the app talks to
//     the server that served it (config/api.js).
//   - Paths the server owns (/api, /socket.io, /unified, /health) are never
//     answered with the app.
//   - On a locked server, a page asked for from this computer under its name
//     or LAN address is sent to http://localhost:<port> (localhostAddressFor).


import express from 'express';
import fs from 'fs';
import path from 'path';
import { hostName } from './requestGuard.js';
import { isLoopbackName } from './allowedOrigins.js';
import { isFromThisComputer, hasProxyHeader } from './localTrust.js';

const SERVER_PATHS = /^\/(api|socket\.io|unified|health)(\/|$)/;
const SERVED_MARK = '<meta name="clarity-served-by" content="server">';
// Where a server listens that localhost reaches: every address, or loopback.
const ANSWERS_LOCALHOST = new Set(['0.0.0.0', '::', '127.0.0.1', '::1', 'localhost']);

/**
 * index.html with the served-by mark in its head - and, from a test run only,
 * the page's smaller retry budget (config.js testReconnectAttempts). Pure.
 */
export function markServed(html, { reconnectAttempts = 0, speechTrace = false } = {}) {
    if (html.includes(SERVED_MARK)) return html;
    const marks = SERVED_MARK
        + (reconnectAttempts > 0 ? `\n    <meta name="clarity-test-reconnect-attempts" content="${reconnectAttempts}">` : '')
        // A dev or test server's page records what it speaks in this server's log
        // (frontend/src/utils/speechTrace.js), so it can be read back afterwards.
        + (speechTrace ? '\n    <meta name="clarity-speech-trace" content="on">' : '');
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}\n    ${marks}`) : `${marks}\n${html}`;
}

/** Is this a request for a page of the app (not a file, not a server path)? Pure. */
export function isAppPage(method, urlPath) {
    if (method !== 'GET' && method !== 'HEAD') return false;
    if (SERVER_PATHS.test(urlPath)) return false;
    return !path.posix.basename(urlPath).includes('.');
}

/**
 * ON THIS COMPUTER, A LOCKED SERVER'S HOME IS http://localhost:<port> (the
 * https-and-pairing design, Design 1). A browser keeps its pairing per page
 * address, so the same browser at http://home-server:3001 and at localhost is
 * two strangers. A page of the app asked for from this computer itself under
 * any other name or address is sent to localhost, same path. Never one from
 * another machine, nor through a proxy (it may be from anywhere); never the
 * server's own paths; never on an unlocked server; never when it listens on
 * one other address only, where localhost would not answer.
 * @param {object} o
 * @param {string} o.listensOn  where it listens now: 0.0.0.0, ::, or a loopback address
 * @returns {string|null} where to send it, or null to serve it here
 */
export function localhostAddressFor({ method, path: urlPath, originalUrl, remoteAddress, headers = {} }, { port, locked, listensOn, interfaces } = {}) {
    if (!locked || !isAppPage(method, urlPath)) return null;
    if (!ANSWERS_LOCALHOST.has(String(listensOn || ''))) return null;
    const name = hostName(headers.host);
    if (!name || isLoopbackName(name)) return null;
    if (hasProxyHeader(headers) || !isFromThisComputer(remoteAddress, interfaces)) return null;
    return `http://localhost:${port}${originalUrl || urlPath}`;
}

/** The redirect above, as middleware (lib/server.js, before the app). */
export function createLocalhostRedirect({ port, isLocked, listensOn }) {
    return (req, res, next) => {
        const to = localhostAddressFor({ method: req.method, path: req.path, originalUrl: req.originalUrl, remoteAddress: req.socket?.remoteAddress, headers: req.headers },
            { port, locked: isLocked(), listensOn: listensOn() });
        return to ? res.redirect(302, to) : next();
    };
}

/**
 * The router serving the built app from distDir, or null when there is no
 * built app there (a repo checkout that has not built one: Vite serves it).
 */
export function createFrontendRouter({ distDir, reconnectAttempts = 0, speechTrace = false }) {
    const indexPath = path.join(distDir, 'index.html');
    if (!fs.existsSync(indexPath)) return null;
    const router = express.Router();
    // READ AT EACH REQUEST (an admin agent, 2026-11-20): a page kept in memory from
    // startup went stale when the app was rebuilt under a running server - it
    // named assets the rebuild had deleted, and the page hung loading. The file
    // is small; reading it each time means a rebuild is served at once.
    const sendPage = (req, res) => {
        res.set('Cache-Control', 'no-cache');
        let html
        try { html = fs.readFileSync(indexPath, 'utf8') } catch {
            // Mid-rebuild the file can be gone for a moment: say so, not a 500.
            return res.status(503).type('text').send('The app is being rebuilt - reload in a moment')
        }
        res.type('html').send(markServed(html, { reconnectAttempts, speechTrace }));
    };
    router.get('/', sendPage);
    router.get('/index.html', sendPage);
    router.use(express.static(distDir, {
        index: false,
        setHeaders: (res, file) => {
            const rel = path.relative(distDir, file).split(path.sep).join('/');
            res.set('Cache-Control', rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
        }
    }));
    // A file of the app that is not there is a 404 - never passed on to the API
    // routes, whose 401 "missing key" made a stale build look like a sign-in fault.
    router.use('/assets', (req, res) => res.status(404).type('text').send('Not found'));
    router.use((req, res, next) => (isAppPage(req.method, req.path) ? sendPage(req, res) : next()));
    return router;
}
