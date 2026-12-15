/**
 * ACP filesystem request handlers — prevent agent hang on fs/read_text_file
 */

import { jest } from '@jest/globals';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  handleReadTextFile,
  handleWriteTextFile,
  tryHandleAcpFsRequest
} from '../../../src/providers/copilot/acpFsHandlers.js';

describe('handleReadTextFile', () => {
  let dir;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'acp-fs-'));
    writeFileSync(join(dir, 'hello.txt'), 'line1\nline2\nline3\n', 'utf8');
  });

  afterEach(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  it('reads full file by relative path under workingDir', () => {
    const r = handleReadTextFile({ path: 'hello.txt' }, dir);
    expect(r.content).toContain('line1');
    expect(r.content).toContain('line3');
  });

  it('supports line + limit (1-based)', () => {
    const r = handleReadTextFile({ path: 'hello.txt', line: 2, limit: 1 }, dir);
    expect(r.content).toBe('line2');
  });

  it('throws for missing file', () => {
    expect(() => handleReadTextFile({ path: 'nope.txt' }, dir)).toThrow(/not found/i);
  });
});

describe('handleWriteTextFile', () => {
  let dir;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'acp-fs-w-'));
  });

  afterEach(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  it('writes and creates parent dirs', () => {
    handleWriteTextFile({ path: 'sub/a.txt', content: 'hi' }, dir);
    expect(readFileSync(join(dir, 'sub', 'a.txt'), 'utf8')).toBe('hi');
  });
});

describe('tryHandleAcpFsRequest', () => {
  it('handles read and responds via client', () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-fs-h-'));
    writeFileSync(join(dir, 'f.txt'), 'data', 'utf8');
    const client = {
      respondToRequest: jest.fn(),
      respondWithError: jest.fn()
    };
    const handled = tryHandleAcpFsRequest(
      { id: 7, method: 'fs/read_text_file', params: { path: 'f.txt' } },
      client,
      dir
    );
    expect(handled).toBe(true);
    expect(client.respondToRequest).toHaveBeenCalledWith(7, { content: 'data' });
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns false for unrelated methods', () => {
    const client = { respondToRequest: jest.fn(), respondWithError: jest.fn() };
    expect(tryHandleAcpFsRequest(
      { id: 1, method: 'session/request_permission', params: {} },
      client,
      '/tmp'
    )).toBe(false);
  });
});
