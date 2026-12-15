// shared/config/site.js
//
// Where Clarity is published (shared/config/site.json), for every Node reader.
// The installers and the release workflow cannot import this; a test keeps them
// in step (clarity-server/tests/lib/site.test.js).

import { createRequire } from 'module';

// require, not fs: a test that mocks fs must still see where Clarity is published.
const site = createRequire(import.meta.url)('./site.json');

/** The Pages site, no trailing slash: "https://host/path". */
export const PAGES_BASE = site.pages_base.replace(/\/+$/, '');
/** "Owner/Name" on GitHub. */
export const REPO = site.repo;
/** A release's page on GitHub. */
export const releasePage = (tag) => `https://github.com/${REPO}/releases/tag/${tag}`;
