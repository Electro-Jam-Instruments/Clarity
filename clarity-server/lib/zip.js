// clarity-server/lib/zip.js
//
// READ AND WRITE A ZIP, with nothing but Node. The Kokoro voice add-on
// is published as kokoro-voice.zip; the server unpacks it, and the build packs
// it. Only what those two need: stored or deflated entries, no zip64, no
// encryption. Reading refuses any entry that would land outside the folder it
// is unpacked into, and checks every entry's CRC.

import zlib from 'zlib';

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

export function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

/** A name that unpacks inside its folder: relative, forward slashes, no "..". Pure. */
export function isSafeEntryName(name) {
    if (typeof name !== 'string' || !name || name.length > 260) return false;
    if (name.includes('\\') || name.includes('\0') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false;
    return name.split('/').every((part, i, all) => part !== '..' && part !== '.' && (part !== '' || i === all.length - 1));
}

/**
 * A zip of these files, deflated, every date the same (1980-01-01), so the
 * same files always make the same bytes.
 * @param {{name: string, data: Buffer}[]} files
 * @returns {Buffer}
 */
export function writeZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const { name, data } of files) {
        if (!isSafeEntryName(name) || name.endsWith('/')) throw new Error(`Not a file name a zip may hold: ${name}`);
        const nameBuf = Buffer.from(name, 'utf8');
        const deflated = zlib.deflateRawSync(data, { level: 9 });
        const stored = deflated.length >= data.length;
        const body = stored ? data : deflated;
        const crc = crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6);            // names are UTF-8
        local.writeUInt16LE(stored ? 0 : 8, 8);
        local.writeUInt16LE(0, 10);                // 00:00
        local.writeUInt16LE(0x21, 12);             // 1980-01-01
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(body.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(stored ? 0 : 8, 10);
        central.writeUInt16LE(0, 12);
        central.writeUInt16LE(0x21, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(body.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, nameBuf, body);
        centrals.push(central, nameBuf);
        offset += 30 + nameBuf.length + body.length;
    }
    const dir = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(dir.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, dir, end]);
}

/**
 * The files in a zip. Throws on anything it does not read exactly: a damaged
 * or unsupported archive, an entry named to escape its folder, a bad CRC.
 * Folder entries are skipped (folders come from the file names).
 * @param {Buffer} buf
 * @param {{maxBytes?: number}} [opts] the most it may unpack to, in total
 * @returns {{name: string, data: Buffer}[]}
 */
export function readZip(buf, { maxBytes = 512 * 1024 * 1024 } = {}) {
    let end = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xFFFF); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw new Error('Not a zip file');
    const count = buf.readUInt16LE(end + 10);
    let p = buf.readUInt32LE(end + 16);
    const files = [];
    let total = 0;
    for (let n = 0; n < count; n++) {
        if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('The zip is damaged');
        const flags = buf.readUInt16LE(p + 8);
        const method = buf.readUInt16LE(p + 10);
        const crc = buf.readUInt32LE(p + 16);
        const csize = buf.readUInt32LE(p + 20);
        const usize = buf.readUInt32LE(p + 24);
        const nlen = buf.readUInt16LE(p + 28);
        const xlen = buf.readUInt16LE(p + 30);
        const clen = buf.readUInt16LE(p + 32);
        const local = buf.readUInt32LE(p + 42);
        const name = buf.toString('utf8', p + 46, p + 46 + nlen);
        p += 46 + nlen + xlen + clen;
        if (flags & 1) throw new Error(`${name} is encrypted`);
        if (name.endsWith('/')) continue;
        if (!isSafeEntryName(name)) throw new Error(`The zip names a file outside its folder: ${name}`);
        if (method !== 0 && method !== 8) throw new Error(`${name} is packed in a way this cannot read`);
        total += usize;
        if (total > maxBytes) throw new Error('The zip unpacks to more than it should');
        if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('The zip is damaged');
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const body = buf.subarray(start, start + csize);
        const data = method === 0 ? Buffer.from(body) : zlib.inflateRawSync(body);
        if (data.length !== usize || crc32(data) !== crc) throw new Error(`${name} in the zip is damaged`);
        files.push({ name, data });
    }
    return files;
}
