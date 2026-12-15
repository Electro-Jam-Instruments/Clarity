// scripts/c2c-spike/d6-measure.mjs - TODO 023 stage 6, D6 spike (run on each machine):
//   node scripts/c2c-spike/d6-measure.mjs
// D6 spike: what would it cost the server (Node, no native addon) to tie a pass to the
// session's own processes, and where does the lookup break?
//  1. connection -> PID: `netstat -ano` from Node (Node has no API for it)
//  2. PID -> ancestry: process list with parent ids (CIM via PowerShell; Toolhelp via C#)
//  3. reliability: a detached helper whose parent has exited; PID reuse; Grok-style terminal
import { execFile, spawn } from 'child_process';
import net from 'net';
import { promisify } from 'util';
import path from 'path';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
const time = async (fn, n) => { const t = []; let r; for (let i = 0; i < n; i++) { const s = process.hrtime.bigint(); r = await fn(); t.push(Number(process.hrtime.bigint() - s) / 1e6); } t.sort((a, b) => a - b); return { med: t[Math.floor(n / 2)].toFixed(1), p95: t[Math.floor(n * 0.95)].toFixed(1), max: t[n - 1].toFixed(1), r }; };

// A loopback server and a client process that connects to it and stays.
const srv = net.createServer(() => {}).listen(0, '127.0.0.1');
await new Promise(r => srv.once('listening', r));
const port = srv.address().port;
const client = spawn(process.execPath, ['-e', `require('net').connect(${port},'127.0.0.1');setInterval(()=>{},1e5)`], { stdio: 'ignore' });
let peer; srv.once('connection', s => { s.on('error', () => {}); peer = s.remotePort; });
while (!peer) await new Promise(r => setTimeout(r, 20));

const ownerByNetstat = async () => {
  const { stdout } = await run('netstat', ['-ano', '-p', 'TCP'], { maxBuffer: 1 << 24 });
  const row = stdout.split('\n').map(l => l.trim().split(/\s+/)).find(c => c[1] === `127.0.0.1:${peer}` && c[2] === `127.0.0.1:${port}`);
  return row ? Number(row[4]) : null;
};
const netstat = await time(ownerByNetstat, 15);
console.log(`1. connection -> pid by netstat -ano: median ${netstat.med} ms, p95 ${netstat.p95}, max ${netstat.max}; found pid ${netstat.r} (expected ${client.pid}) ${netstat.r === client.pid ? 'OK' : 'WRONG'}`);

const cim = await time(async () => (await run('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | % { "$($_.ProcessId) $($_.ParentProcessId)" }'], { maxBuffer: 1 << 24 })).stdout.split('\n').length, 5);
console.log(`2a. process list with parents via PowerShell CIM: median ${cim.med} ms, p95 ${cim.p95}, max ${cim.max} (${cim.r} rows)`);
const ps = await time(async () => (await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Add-Type -Path '${path.join(HERE, 'TreeScan.cs')}'; ([TreeScan]::Snapshot()).Count`])).stdout.trim(), 5);
console.log(`2b. process list via a PowerShell Toolhelp snapshot (incl. compile): median ${ps.med} ms, p95 ${ps.p95}, max ${ps.max} (${ps.r} processes)`);
client.kill();

// 3a. Detached helper whose parent exits: does its parent chain still reach the session root?
const root = spawn(process.execPath, ['-e', `
  const { spawn } = require('child_process');
  const mid = spawn(process.execPath, ['-e', "require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{detached:true,stdio:'ignore'}).unref(); console.log('x')"], { stdio: ['ignore','inherit','ignore'] });
  mid.on('exit', () => setInterval(() => {}, 1e5));`], { stdio: ['ignore', 'pipe', 'ignore'] });
await new Promise(r => root.stdout.once('data', r));
await new Promise(r => setTimeout(r, 1500));
const tree = (await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'tree-scan.ps1'), '-Root', String(root.pid)])).stdout;
const inTree = Number(/in_tree=(\d+)/.exec(tree)[1]);
console.log(`3a. detached helper after its parent exited: processes reachable from the session root = ${inTree} (root + conhost? the helper is ${inTree >= 2 && /node\.exe[\s\S]*node\.exe/.test(tree) ? 'STILL REACHABLE' : 'LOST: its parent id points at a process that no longer exists'})`);
root.kill();
srv.close();
process.exit(0);
