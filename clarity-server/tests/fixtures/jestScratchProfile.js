// clarity-server/tests/fixtures/jestScratchProfile.js
//
// EVERY TEST FILE GETS ITS OWN EMPTY PROFILE (jest setupFiles). The server
// keeps keys, the access file, the fleet list and running sessions in the
// account's profile (lib/config.js getConfigDir). The product used to skip
// reading them "under jest" (NODE_ENV=test) - which meant a locked server
// started with NODE_ENV=test in its environment came up UNLOCKED (go-public
// review M1, 2026-11-21). Now the product always reads them, and a test simply
// has nothing real to read: no real key, access or fleet file is ever touched.
import fs from 'fs';
import os from 'os';
import path from 'path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-jest-profile-'));
process.env.USERPROFILE = dir;
process.env.HOME = dir;
// os.homedir() asks Windows, not the variables above: jest gives a test a copy of process.env.
// Without this a test read, and wrote in, the account's real agent folders (~/.grok/sessions).
os.homedir = () => dir;
// And its own empty ProgramData: no real machine settings file (lib/machineEnv.js) is read.
process.env.ProgramData = path.join(dir, 'ProgramData');
// And its own AppData: nothing a test does lands in the account's real
// %APPDATA% or %LOCALAPPDATA% (npm's global folder, agents' settings, caches).
process.env.APPDATA = path.join(dir, 'AppData', 'Roaming');
process.env.LOCALAPPDATA = path.join(dir, 'AppData', 'Local');
