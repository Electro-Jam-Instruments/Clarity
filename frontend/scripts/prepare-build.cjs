// Prepare build - writes the version into sw.js, so each version has its own cache.
// Run before vite build: node scripts/prepare-build.cjs

const fs = require('fs');
const path = require('path');

const version = process.env.VERSION || require('../package.json').version;

const swPath = path.join(__dirname, '../public/sw.js');
let swContent = fs.readFileSync(swPath, 'utf-8');
swContent = swContent.replace(/__VERSION__/g, version);
fs.writeFileSync(swPath, swContent);
console.log(`[prepare-build] Updated sw.js with version ${version}`);
