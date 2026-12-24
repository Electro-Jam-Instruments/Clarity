// clarity-server/lib/insideFolder.js

import path from 'path';

/**
 * Is `dir` inside `root`? By path segments, not by text: a prefix check let
 * C:\Projects-old pass for C:\Projects. Case-insensitive on Windows.
 * @param {{ allowSame?: boolean }} [o] - whether `root` itself counts (default yes)
 */
export function isInsideFolder(dir, root, { allowSame = true } = {}) {
    const norm = (p) => {
        const r = path.resolve(p);
        return process.platform === 'win32' ? r.toLowerCase() : r;
    };
    const rel = path.relative(norm(root), norm(dir));
    if (rel === '') return allowSame;
    return !rel.startsWith('..') && !path.isAbsolute(rel);
}
