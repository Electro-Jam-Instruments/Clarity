// clarity-server/lib/socket/serverSocket.js
// The server's socket.io server and its default namespace: server-wide events
// (the global-broadcast room) and open-folder. Sessions, every agent's, are on
// /unified (unified-handlers.js).

import { Server } from 'socket.io';
import { execFile } from 'child_process';
import { safeOn } from './safeOn.js';
import { corsOptions } from '../allowedOrigins.js';

/**
 * Create the socket.io server on the HTTP server.
 * @param {http.Server} httpServer
 * @param {Function} getProjectConfig - a project's config by its id
 * @param {Server} [injectedIo] - test seam: a fake io, so the handlers can be driven without a real websocket
 * @returns {Server}
 */
export function initializeServerSocket(httpServer, getProjectConfig, injectedIo = null) {
    const io = injectedIo || new Server(httpServer, {
        // The same answer as the HTTP side, from the same place: a socket must
        // not be refused where a request is allowed, or the rail shows a server
        // it cannot talk to.
        cors: corsOptions({ methods: ['GET', 'POST'] }),
        transports: ['websocket', 'polling'],
        // Images go over the socket as base64: 10MB, the Express body limit.
        // socket.io's 1MB default drops the connection ("transport close").
        maxHttpBufferSize: 10 * 1024 * 1024,
        // History pages are text: compressed, they take a fraction of a slow link (#130).
        perMessageDeflate: { threshold: 1024 }
    });

    // TCP keepalive on the raw sockets: the OS finds a stale connection
    // (alongside socket.io's own ping/pong).
    io.engine.on('connection', (socket) => {
        const rawSocket = socket.request?.socket;
        if (rawSocket && typeof rawSocket.setKeepAlive === 'function') {
            rawSocket.setKeepAlive(true, 60000);
            console.log('[WebSocket] TCP keepalive enabled for connection');
        }
    });

    io.on('connection', (socket) => {
        console.log(`[WebSocket] Client connected: ${socket.id}`);

        // Server-wide events (projects-config-changed and the like) go to this room.
        socket.join('global-broadcast');

        // Open a project's folder in the system file manager.
        safeOn(socket, 'open-folder', (data, callback) => {
            const reply = typeof callback === 'function' ? callback : () => {};
            const projectConfig = getProjectConfig(data?.project_id);
            if (!projectConfig || !projectConfig.working_dir) {
                reply({ success: false, error: 'Project not found' });
                return;
            }
            const folderPath = projectConfig.working_dir;
            console.log(`[WebSocket] Opening folder: ${folderPath}`);
            // The folder is ONE argument to the file manager, never part of a
            // shell command line: a folder name with $(...) or quotes in it is
            // just a name.
            const opener = process.platform === 'win32' ? 'explorer'
                : process.platform === 'darwin' ? 'open' : 'xdg-open';
            execFile(opener, [folderPath], { windowsHide: true }, (error) => {
                // explorer.exe exits 1 even when it opened the window.
                if (error && !(process.platform === 'win32' && error.code === 1)) {
                    console.error(`[WebSocket] Failed to open folder:`, error.message);
                    reply({ success: false, error: error.message });
                } else {
                    reply({ success: true, path: folderPath });
                }
            });
        });

        safeOn(socket, 'disconnect', (reason) => {
            // WHY the connection ended is the whole diagnostic:
            //   'ping timeout'    -> no pong within pingTimeout; one side was too busy to answer.
            //   'transport close' -> the underlying connection actually dropped.
            //   'transport error' -> socket/protocol error.
            //   'client namespace disconnect' -> the browser closed it deliberately.
            // How long it was up matters too: hours of idle, or seconds after connecting.
            const connectedMs = socket.handshake?.issued ? Date.now() - socket.handshake.issued : null;
            const connectedFor = connectedMs == null ? 'unknown' : `${Math.round(connectedMs / 1000)}s`;
            console.log(`[WebSocket] Client disconnected: ${socket.id} reason="${reason}" connectedFor=${connectedFor} transport=${socket.conn?.transport?.name || 'unknown'}`);
        });
    });

    return io;
}
