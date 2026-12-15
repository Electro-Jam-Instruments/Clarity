/**
 * THE PROJECT LIST SAYS WHICH PROJECTS ARE RUNNING (2026-10-30).
 *
 * WHAT THIS PROTECTS (Brett: sessions "pushed into the server" made the rail
 * jump as it loaded). GET /api/projects carries running: true for a project
 * with a session now, so a page lays out its rail once - running sessions at
 * the top - instead of moving each up as it learns it is running. The ACP
 * families record under the client's "serverId:projectId", Claude under the
 * plain id; both must come out as this server's own project_id.
 */
import { describe, it, expect } from '@jest/globals';
import { initSessionRecord, recordSessionStarted, recordSessionEnded, recordSessionWorking, runningProjectIds, workingProjectIds } from '../../lib/sessionRecord.js';

describe('runningProjectIds', () => {
  it('names each running project by this server\'s own id, whichever family runs it', () => {
    initSessionRecord({ file: null });
    recordSessionStarted({ project_id: 'clarity-main', agent: 'claude', session_id: 'c1' });
    recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'codex', session_id: 'x1' });
    expect([...runningProjectIds()].sort()).toEqual(['clarity-main', 'song-sketch']);
  });

  it('a session that ends is no longer running', () => {
    recordSessionEnded({ session_id: 'x1' });
    expect(runningProjectIds().has('song-sketch')).toBe(false);
    expect(runningProjectIds().has('clarity-main')).toBe(true);
  });
});

// ...and which are mid-turn (working), so the rail says Working from that one
// answer per server, before the page hears from each session (slow links).
describe('workingProjectIds', () => {
  it('names a running project while its session is mid-turn, whichever family runs it', () => {
    initSessionRecord({ file: null });
    recordSessionStarted({ project_id: 'clarity-main', agent: 'claude', session_id: 'c1' });
    recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'codex', session_id: 'x1' });
    recordSessionWorking({ session_id: 'c1', working: true });
    recordSessionWorking({ session_id: 'x1', working: true });
    expect([...workingProjectIds()].sort()).toEqual(['clarity-main', 'song-sketch']);
    recordSessionWorking({ session_id: 'c1', working: false });
    expect([...workingProjectIds()]).toEqual(['song-sketch']);
  });

  it('a session that ends is not working, nor is one the project no longer runs', () => {
    recordSessionEnded({ session_id: 'x1' });
    expect(workingProjectIds().has('song-sketch')).toBe(false);
    recordSessionWorking({ session_id: 'old-c0', working: true });
    expect(workingProjectIds().has('clarity-main')).toBe(false);
  });
});
