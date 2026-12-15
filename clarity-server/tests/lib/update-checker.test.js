// clarity-server/tests/lib/update-checker.test.js
//
// "Is there a newer version?" - and, just as important, "we could not tell".
//
// WHAT THIS PROTECTS (code review, 2026-10-18): the checker used to ask the
// GitHub releases API for `releases/latest`. The repository is private, so that
// endpoint answers 404 without a token, and every beta is a prerelease, which
// `releases/latest` excludes anyway. The failure collapsed into "no update
// available", so "Check for update" told the user they were current no matter
// what had shipped. It now reads the channel's public VERSION file, and a
// failure is reported as a failure.
//
// fetch is replaced for every test: nothing here touches the network.

import { jest } from '@jest/globals';
import {
  getUpdateInfo,
  getCurrentVersion,
  channelOf,
  compareVersions,
  __resetUpdateCacheForTests
} from '../../lib/update-checker.js';

const realFetch = global.fetch;
let calls;

function answer(status, body) {
  global.fetch = jest.fn(async (url) => {
    calls.push(String(url));
    return { ok: status >= 200 && status < 300, status, text: async () => body };
  });
}

beforeEach(() => {
  calls = [];
  __resetUpdateCacheForTests();
});

afterAll(() => {
  global.fetch = realFetch;
});

describe('where it asks', () => {
  it('reads the VERSION file for this install\'s own channel, on GitHub Pages', async () => {
    answer(200, '99.0.0-beta\n');
    await getUpdateInfo(true);
    const channel = channelOf(getCurrentVersion());
    expect(calls).toEqual([`https://electro-jam-instruments.github.io/Clarity/ClarityServer/${channel}/VERSION`]);
    // Never the private releases API.
    expect(calls.some(u => u.includes('api.github.com'))).toBe(false);
  });
});

describe('a real answer', () => {
  it('reports an update when the channel is ahead', async () => {
    answer(200, '99.0.0-beta');
    const info = await getUpdateInfo(true);
    expect(info.checked).toBe(true);
    expect(info.available).toBe(true);
    expect(info.latest).toBe('99.0.0-beta');
    expect(info.current).toBe(getCurrentVersion());
  });

  it('reports up to date when the channel matches this version', async () => {
    answer(200, getCurrentVersion());
    const info = await getUpdateInfo(true);
    expect(info.checked).toBe(true);
    expect(info.available).toBe(false);
  });

  it('announces exactly what the updater will install', async () => {
    // The updater installs the channel's package; the version we name must be
    // the channel's VERSION, not a GitHub release that may differ.
    answer(200, '99.0.0-beta');
    const info = await getUpdateInfo(true);
    expect(info.url).toBe('https://github.com/Electro-Jam-Instruments/Clarity/releases/tag/v99.0.0-beta');
  });
});

describe('"we could not tell" is never "you are up to date"', () => {
  it('reports a 404 as a failed check', async () => {
    answer(404, 'Not Found');
    const info = await getUpdateInfo(true);
    expect(info.checked).toBe(false);
    expect(info.available).toBe(false);
    expect(info.error).toMatch(/404/);
  });

  it('reports a network failure as a failed check', async () => {
    global.fetch = jest.fn(async () => { throw new Error('getaddrinfo ENOTFOUND'); });
    const info = await getUpdateInfo(true);
    expect(info.checked).toBe(false);
    expect(info.error).toMatch(/ENOTFOUND/);
  });

  it('reports a VERSION file that is not a version as a failed check', async () => {
    answer(200, '<html>maintenance</html>');
    const info = await getUpdateInfo(true);
    expect(info.checked).toBe(false);
    expect(info.error).toMatch(/not a version/);
  });

  it('does not cache a failure, so the next check really asks again', async () => {
    answer(404, 'Not Found');
    await getUpdateInfo(false);
    answer(200, '99.0.0-beta');
    const info = await getUpdateInfo(false);
    expect(info.checked).toBe(true);
    expect(info.available).toBe(true);
  });
});

describe('the cache', () => {
  it('reuses a good answer for the background poll', async () => {
    answer(200, '99.0.0-beta');
    await getUpdateInfo(false);
    await getUpdateInfo(false);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('bypasses it when a person asked', async () => {
    answer(200, '99.0.0-beta');
    await getUpdateInfo(false);
    await getUpdateInfo(true);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});

describe('version rules', () => {
  it('reads the channel from the suffix', () => {
    expect(channelOf('0.7.28-beta')).toBe('beta');
    expect(channelOf('0.8.22-rc3-alpha')).toBe('alpha');
    expect(channelOf('1.2.3')).toBe('stable');
  });

  it('compares versions numerically, not as text', () => {
    expect(compareVersions('0.7.10-beta', '0.7.9-beta')).toBe(1);
    expect(compareVersions('0.7.28-beta', '0.7.28-beta')).toBe(0);
    expect(compareVersions('0.8.0-beta', '0.7.99-beta')).toBe(1);
  });
});
