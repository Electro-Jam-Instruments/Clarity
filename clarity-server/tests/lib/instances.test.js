// clarity-server/tests/lib/instances.test.js
//
// The machine's instance list comes from the install's own service
// definitions (ClarityServer.xml, ClarityServer-<name>.xml) - one source of
// truth - and always includes the server answering, even when it has no
// definition (a dev server started by hand).

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { listInstances } from '../../lib/instances.js';

let root, saved;
const xml = (env) => `<service>\n  <id>x</id>\n${Object.entries(env).map(([k, v]) => `  <env name="${k}" value="${v}"/>`).join('\n')}\n</service>\n`;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'instances-'));
    saved = { role: process.env.CLARITY_ROLE, label: process.env.CLARITY_LABEL };
    delete process.env.CLARITY_ROLE; delete process.env.CLARITY_LABEL;
});
afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    if (saved.role === undefined) delete process.env.CLARITY_ROLE; else process.env.CLARITY_ROLE = saved.role;
    if (saved.label === undefined) delete process.env.CLARITY_LABEL; else process.env.CLARITY_LABEL = saved.label;
});

it('a server with no service definitions reports just itself', () => {
    expect(listInstances({ port: 3002, https_port: 3402 }, root)).toEqual([
        { name: null, port: 3002, https_port: 3402, role: 'prod', label: null, self: true }
    ]);
});

it('lists every instance from the definitions, settings read from each one\'s env file', () => {
    const envFile = path.join(root, 'test1.env');
    fs.writeFileSync(envFile, 'SERVER_PORT=3005\nCLARITY_ROLE="test"\nCLARITY_LABEL=Lab workbench\n');
    fs.writeFileSync(path.join(root, 'ClarityServer.xml'), xml({ PATH: 'x' }));
    fs.writeFileSync(path.join(root, 'ClarityServer-test1.xml'), xml({ CLARITY_ENV_FILE: envFile }));
    fs.writeFileSync(path.join(root, 'ClarityServer-dev.xml'), xml({ SERVER_PORT: '3002', CLARITY_ROLE: 'dev' }));
    fs.writeFileSync(path.join(root, 'ClarityServer.xml.bak-20261017'), xml({ SERVER_PORT: '9999' }));   // not a definition

    const list = listInstances({ port: 3001, https_port: 3401 }, root);
    expect(list[0]).toEqual({ name: 'main', port: 3001, https_port: 3401, role: 'prod', label: null, self: true });
    expect(list.slice(1).sort((a, b) => a.port - b.port)).toEqual([
        { name: 'dev', port: 3002, https_port: 3402, role: 'dev', label: null, self: false },
        { name: 'test1', port: 3005, https_port: 3405, role: 'test', label: 'Lab workbench', self: false }
    ]);
});

it('the server answering is described by its LIVE settings, not its definition', () => {
    process.env.CLARITY_ROLE = 'dev';
    fs.writeFileSync(path.join(root, 'ClarityServer-dev.xml'), xml({ SERVER_PORT: '3002', CLARITY_ROLE: 'prod' }));
    expect(listInstances({ port: 3002, https_port: 3402 }, root)).toEqual([
        { name: 'dev', port: 3002, https_port: 3402, role: 'dev', label: null, self: true }
    ]);
});

it('skips a definition it cannot place on a port', () => {
    fs.writeFileSync(path.join(root, 'ClarityServer-broken.xml'), xml({ CLARITY_ROLE: 'test' }));
    expect(listInstances({ port: 3001, https_port: 3401 }, root)).toHaveLength(1);
});
