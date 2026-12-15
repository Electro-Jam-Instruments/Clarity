// clarity-server/tests/config/config.test.js
// Tests for the configuration loader

import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import os from 'os';

// Mock fs before importing config
jest.unstable_mockModule('fs', () => ({
    default: {
        existsSync: jest.fn(),
        readFileSync: jest.fn(),
        writeFileSync: jest.fn(),
        mkdirSync: jest.fn()
    },
    existsSync: jest.fn(),
    readFileSync: jest.fn(),
    writeFileSync: jest.fn(),
    mkdirSync: jest.fn()
}));

const mockFs = await import('fs');
const { loadConfig, getConfigDir, testProjectsDelayMs, testAckDelayMs } = await import('../../lib/config.js');

describe('Config Module', () => {
    const originalEnv = process.env;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env = { ...originalEnv };
        // Clear any CLARITY_ env vars
        Object.keys(process.env).forEach(key => {
            if (key.startsWith('CLARITY_')) {
                delete process.env[key];
            }
        });
        // Clear the port/config env vars the loader reads, so these tests are hermetic
        // regardless of what the host shell exports (e.g. a machine with HTTPS_PORT set
        // would otherwise leak it in at Layer 2 and override config-file/default values).
        delete process.env.SERVER_PORT;
        delete process.env.HTTPS_PORT;
        delete process.env.CORS_ORIGINS;
        // BIND_HOST isn't CLARITY_-prefixed but drives the security gate — a host
        // (or a parent clarity-server) exporting BIND_HOST=0.0.0.0 would make
        // loadConfig THROW here once the CLARITY_ALLOW_INSECURE_BIND above is cleared.
        delete process.env.BIND_HOST;
    });

    afterAll(() => {
        process.env = originalEnv;
    });

    describe('testProjectsDelayMs', () => {
        it('a test run answers its project list as late as it is told', () => {
            process.env.CLARITY_TEST_RUN = '1'; process.env.SERVER_PORT = '3002';   // test switches never work on 3001
            process.env.CLARITY_TEST_PROJECTS_DELAY_MS = '2500';
            expect(testProjectsDelayMs()).toBe(2500);
        });

        it('any other server never waits, whatever its environment says', () => {
            process.env.CLARITY_TEST_PROJECTS_DELAY_MS = '2500';
            expect(testProjectsDelayMs()).toBe(0);
        });

        it('no delay, or a nonsense one, is none', () => {
            process.env.CLARITY_TEST_RUN = '1'; process.env.SERVER_PORT = '3002';   // test switches never work on 3001
            expect(testProjectsDelayMs()).toBe(0);
            process.env.CLARITY_TEST_PROJECTS_DELAY_MS = 'soon';
            expect(testProjectsDelayMs()).toBe(0);
        });
    });

    describe('testAckDelayMs', () => {
        it('a test run holds its socket answers back as long as it is told', () => {
            process.env.CLARITY_TEST_RUN = '1'; process.env.SERVER_PORT = '3002';   // test switches never work on 3001
            process.env.CLARITY_TEST_ACK_DELAY_MS = '12000';
            expect(testAckDelayMs()).toBe(12000);
        });

        it('any other server never waits, whatever its environment says', () => {
            process.env.CLARITY_TEST_ACK_DELAY_MS = '12000';
            expect(testAckDelayMs()).toBe(0);
        });
    });

    describe('getConfigDir', () => {
        it('should return directory path in user home', () => {
            const configDir = getConfigDir();
            expect(configDir).toContain('.clarity-server');
            expect(configDir).toContain(process.env.USERPROFILE);   // a scratch profile under jest (tests/fixtures/jestScratchProfile.js)
            expect(configDir).not.toContain('config.json');
        });
    });

    describe('loadConfig', () => {
        it('should return defaults', async () => {
            mockFs.default.existsSync.mockReturnValue(false);

            const config = await loadConfig();

            expect(config.serverPort).toBe(3001);
            // No dev address compiled in: the dev launchers set CORS_ORIGINS.
            expect(config.corsOrigins).not.toContain('http://localhost:5174');
            // Nothing is trusted without a key unless the owner set it.
            expect(config.trustedOrigins).toEqual([]);
        });

        it('environment variables override the defaults', async () => {
            process.env.SERVER_PORT = '5000';

            const config = await loadConfig();

            expect(config.serverPort).toBe(5000);
        });

        it('should support SERVER_PORT env var', async () => {
            mockFs.default.existsSync.mockReturnValue(false);
            process.env.SERVER_PORT = '7000';

            const config = await loadConfig();

            expect(config.serverPort).toBe(7000);
        });

        it('should throw error for invalid port number', async () => {
            mockFs.default.existsSync.mockReturnValue(false);

            process.env.SERVER_PORT = 'invalid';
            await expect(loadConfig()).rejects.toThrow('Invalid server port number');
        });

        it('should throw error for port out of range', async () => {
            mockFs.default.existsSync.mockReturnValue(false);

            process.env.SERVER_PORT = '70000';
            await expect(loadConfig()).rejects.toThrow('Invalid server port number');
        });

        it('should parse CORS origins from comma-separated env var', async () => {
            mockFs.default.existsSync.mockReturnValue(false);
            process.env.CORS_ORIGINS = 'http://localhost:3000, http://example.com';

            const config = await loadConfig();

            expect(config.corsOrigins).toContain('http://localhost:3000');
            expect(config.corsOrigins).toContain('http://example.com');
            expect(config.trustedOrigins).toEqual(['http://localhost:3000', 'http://example.com']);
        });

    });

});
