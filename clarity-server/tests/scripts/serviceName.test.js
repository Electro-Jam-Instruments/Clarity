// clarity-server/tests/scripts/serviceName.test.js
//
// AN INSTALL'S SERVICE NAME IS ONE RULE IN THREE FILES (2026-11-21). The
// installer (install.ps1, run on its own by irm | iex), the service setup
// (scripts/setup-service.ps1) and the updater (scripts/update-swap.ps1, run from
// a copy outside the install) each work out which Windows service an install
// names as its own. They cannot share a file, so they carry the same two
// functions - and if one copy drifted, setup could register one name while the
// updater stopped another. This fails if any copy differs.

import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FILES = ['install.ps1', 'scripts/setup-service.ps1', 'scripts/update-swap.ps1'];

function copyIn(rel) {
  const text = fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
  const m = text.match(/# KEEP Get-DefaultServiceName AND Get-InstallServiceName IDENTICAL[\s\S]*?\nfunction Get-InstallServiceName \{[\s\S]*?\n\}\n/);
  return m ? m[0] : null;
}

describe('Get-DefaultServiceName and Get-InstallServiceName', () => {
  it('are the same in the installer, the service setup and the updater', () => {
    const copies = FILES.map(copyIn);
    expect(copies[0]).not.toBeNull();
    expect(copies[0]).toContain("'dev' { return 'ClarityServer-dev' }");
    for (const c of copies.slice(1)) expect(c).toBe(copies[0]);
  });
});

// THE INSTALL ROOT IS ONE RULE IN THE SAME THREE FILES: which folder is an
// install's root, and the one line an old-layout install is refused with.
function rootIn(rel) {
  const text = fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
  const m = text.match(/# THE INSTALL ROOT\. An install is one root folder[\s\S]*?\nfunction Resolve-InstallRoot \{[\s\S]*?\n\}\n/);
  return m ? m[0] : null;
}

describe('Resolve-InstallRoot', () => {
  it('is the same in the installer, the service setup and the updater, and says the approved line', () => {
    const copies = FILES.map(rootIn);
    expect(copies[0]).not.toBeNull();
    expect(copies[0]).toContain('is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.');
    for (const c of copies.slice(1)) expect(c).toBe(copies[0]);
  });
});
