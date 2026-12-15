// clarity-server/tests/scripts/installRootSession.test.js
//
// THE INSTALLER'S ROOT SESSION IS ONE THE SERVER READS AS MEANT (2026-12-13).
// With no projects.json the server's own Root Session runs Claude Code, so a
// fresh install writes projects.json with the Root Session on an agent it has
// (install.ps1, Write-RootSession). This runs that function itself - taken out
// of install.ps1 by PowerShell's parser - for each agent, and loads what it
// wrote: the Root Session must work in PROJECTS_ROOT itself and run that agent.

import { describe, it, expect, afterAll } from '@jest/globals';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { windowsPowerShellEnv } from '../fixtures/windowsPowerShell.js';
import { projectStore, loadProjectsFromConfig } from '../../lib/routes/projects.js';
import { SESSION_TYPES } from '../../../shared/config/sessionTypes.js';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'install.ps1');
const maybe = process.platform === 'win32' ? describe : describe.skip;
const ORIGINAL_PROJECTS_ROOT = process.env.PROJECTS_ROOT;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-root-session-'));

/** Runs install.ps1's own Write-RootSession for one agent into a new projects folder; that folder. */
function installerWrites(agent) {
  const dir = path.join(scratch, agent);
  fs.mkdirSync(dir);
  const command = [
    '$ast = [Management.Automation.Language.Parser]::ParseFile($env:INSTALLER, [ref]$null, [ref]$null)',
    "$fn = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Write-RootSession' }, $true)",
    '. ([scriptblock]::Create($fn.Extent.Text))',
    '$null = Write-RootSession -ProjectsPath $env:PROJECTS -Agent @{ Key = $env:AGENT }'
  ].join('; ');
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    windowsHide: true,
    env: { ...windowsPowerShellEnv(), INSTALLER: SCRIPT, PROJECTS: dir, AGENT: agent }
  });
  return dir;
}

maybe("install.ps1's Root Session in projects.json", () => {
  afterAll(() => {
    if (ORIGINAL_PROJECTS_ROOT === undefined) delete process.env.PROJECTS_ROOT;
    else process.env.PROJECTS_ROOT = ORIGINAL_PROJECTS_ROOT;
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });

  it.each(SESSION_TYPES)('loads as the Root Session in PROJECTS_ROOT, run by %s', (agent) => {
    const dir = installerWrites(agent);
    process.env.PROJECTS_ROOT = dir;
    loadProjectsFromConfig();
    expect(Object.keys(projectStore)).toEqual(['root-session']);
    const p = projectStore['root-session'];
    expect(p.name).toBe('Root Session');
    expect(p.working_dir).toBe(dir);
    expect(p.session_type).toBe(agent);
    expect(p.relative_path).toBeNull();
    expect(p.has_error).toBe(false);
    expect(p.launch_error).toBeNull();
  }, 60000);
});
