#!/usr/bin/env node
// clarity-server/bin/generate-cert.js
//
// Makes the self-signed HTTPS certificate in ~/.clarity-server. The server
// serves HTTPS on its own whenever the certificate is there.
//
//   node bin/generate-cert.js            make one if there is none
//   node bin/generate-cert.js --force    replace the one that is there

import { generateCertificate } from '../lib/config.js';

try {
    await generateCertificate({ force: process.argv.includes('--force') });
    console.log('Certificate made. Start (or restart) the server, open its HTTPS address and accept the warning once.');
} catch (error) {
    console.error('Certificate error:', error.message);
    process.exit(1);
}
