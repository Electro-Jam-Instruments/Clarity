// scripts/c2c-spike/agent-tree.mjs - TODO 023 stage 6 spike: CAN AN AGENT'S OWN PROCESSES
// INHERIT A PASS PIPE? Start a real agent CLI exactly as Clarity does (spawnCli = cross-spawn),
// with stdio 3 holding a test pass; ACP agents get `initialize` (free, no model). With "mcp":
// also session/new with a stdio MCP server (a harmless PowerShell process), so the agent
// binary's OWN spawn path is exercised - still no model call. Then every process in the tree
// is inspected: does it hold the pass handle, and is it inheritable?
//   node scripts/c2c-spike/agent-tree.mjs <claude|copilot|grok|codex> [spawnCli|cmd] [mcp]
// Windows only. Starts the CLI hidden and kills exactly that tree at the end.
import { spawnCli, killTree } from '../../clarity-server/lib/platform.js';
import path from 'path';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
import { spawn, execFileSync } from 'child_process';
import crypto from 'crypto';
const [family, how, mode] = process.argv.slice(2);
const pass = 'CLARITY-PASS1:' + crypto.randomBytes(8).toString('hex');
const cmds = {
  claude: ['claude', ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', 'haiku', '--dangerously-skip-permissions']],
  copilot: ['copilot', ['--acp', '--stdio', '--allow-all', '--no-ask-user']],
  grok: ['grok', ['agent', '--always-approve', 'stdio']],
  codex: ['codex-acp', []],
};
const [cmd, args] = cmds[family];
const env = { ...process.env }; delete env.CLAUDECODE;
const opts = { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], env, windowsHide: true };
const p = how === 'cmd'
  ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmd} ${args.join(' ')}"`], { ...opts, windowsVerbatimArguments: true })
  : spawnCli(cmd, args, opts);
p.stdio[3].write(pass + '\n');
let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', () => {});
const rpc = (id, method, params) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
const wait = async (needle, ms) => { const t = Date.now(); while (Date.now() - t < ms && !out.includes(needle)) await new Promise(r => setTimeout(r, 200)); return out.includes(needle); };
const t0 = Date.now();
if (family !== 'claude') {
  rpc(1, 'initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true } });
  console.log(`${family}: initialize answered=${await wait('"id":1', 15000)} after ${Date.now() - t0} ms`);
} else {
  await new Promise(r => setTimeout(r, 6000));
}
if (mode === 'mcp') {
  if (family === 'grok') {
    const m = /"authMethods":\[\{"id":"([^"]+)"/.exec(out);
    rpc(2, 'authenticate', { methodId: m ? m[1] : 'grok-api-key' });
    console.log('authenticate answered', await wait('"id":2', 10000));
  }
  rpc(3, 'session/new', { cwd: HERE, mcpServers: [{ name: 'probe', command: 'powershell.exe', args: ['-NoProfile', '-Command', 'Start-Sleep 20'], env: [] }] });
  const ok = await wait('"id":3', 40000);
  const line = out.split('\n').find(l => l.includes('"id":3')) || '';
  console.log('session/new answered', ok, line.slice(0, 200));
  await new Promise(r => setTimeout(r, 5000));
}
console.log(execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'tree-scan.ps1'), '-Root', String(p.pid)], { encoding: 'utf8' }).trim());
killTree(p, 'SIGKILL'); setTimeout(() => process.exit(0), 500);
