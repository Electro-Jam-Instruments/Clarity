// clarity-server/tests/fixtures/sharedServerProcess.js
//
// ANOTHER CLARITY SERVER ON THE SAME MACHINE, for the shared-files tests: a
// separate process with the same PROJECTS_ROOT. Its environment comes from the
// test (a scratch profile and root), never the machine's own.
//
//   node sharedServerProcess.js routes <root> [<port> <role>]
//     serves the real projects router on a free port; prints "PORT <n>".
//     With a port and role it also claims folders as that server (lib/folderClaims.js)
//   node sharedServerProcess.js claim <root> <folder> <port> <role> <project>
//     claims <folder> for one session; prints "CLAIMED" (or "REFUSED <sentence>");
//     "release" on stdin releases it and prints "RELEASED"
// "exit" on stdin ends it; the test may also kill it, as a crash would.

import readline from 'readline';

const [mode, root, ...rest] = process.argv.slice(2);
const say = (line) => process.stdout.write(`${line}\n`);
console.log = () => {};   // stdout carries only the lines above
const commands = {};
readline.createInterface({ input: process.stdin }).on('line', (line) => {
    if (line.trim() === 'exit') process.exit(0);
    commands[line.trim()]?.();
});

if (mode === 'routes') {
    process.env.PROJECTS_ROOT = root;
    const { default: express } = await import('express');
    const { default: router, loadProjectsFromConfig } = await import('../../lib/routes/projects.js');
    loadProjectsFromConfig();
    const [port, role] = rest;
    if (port) (await import('../../lib/folderClaims.js')).initFolderClaims({ root, port: Number(port), role });
    const app = express();
    app.use(express.json());
    app.use(router);
    const server = app.listen(0, '127.0.0.1', () => say(`PORT ${server.address().port}`));
} else if (mode === 'claim') {
    const [folder, port, role, project] = rest;
    const { initFolderClaims, claimFolder, releaseFolder } = await import('../../lib/folderClaims.js');
    initFolderClaims({ root, port: Number(port), role, nameOf: () => project });
    try {
        claimFolder(folder, { session_id: 'other-server-session', project_id: 'p' });
        say('CLAIMED');
    } catch (e) {
        say(`REFUSED ${e.message}`);
    }
    commands.release = () => { releaseFolder('other-server-session'); say('RELEASED'); };
}
