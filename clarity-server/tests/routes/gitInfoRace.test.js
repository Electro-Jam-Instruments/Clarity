/**
 * GIT INFO AND A RELOAD THAT REPOINTS A PROJECT. The background git check
 * asks about a project's folder; if projects.json is reloaded while it runs and
 * the project now points at another folder, the answer belongs to the old
 * folder and must not be written onto the project. A project that still points
 * where we looked gets its branch, as before - including when a reload rebuilt
 * it as a new object under the same id.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { projectStore, fetchGitInfoForAllProjects } from '../../lib/routes/projects.js';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'ignore' });
const makeRepo = (dir, branch) => {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-b', branch);
  git(dir, 'commit', '--allow-empty', '-m', 'first');
};

let root, repoA, repoB;
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-gitrace-'));
  repoA = path.join(root, 'a');
  repoB = path.join(root, 'b');
  makeRepo(repoA, 'branch-of-a');
  makeRepo(repoB, 'branch-of-b');
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  for (const k of Object.keys(projectStore)) delete projectStore[k];
});
afterEach(() => jest.restoreAllMocks());

it('gives a project the branch of its folder', async () => {
  projectStore.p1 = { project_id: 'p1', working_dir: repoA };
  await fetchGitInfoForAllProjects();
  expect(projectStore.p1.git_branch).toBe('branch-of-a');
});

it('still gives it when a reload rebuilt the project (a new object, same folder) during the check', async () => {
  projectStore.p1 = { project_id: 'p1', working_dir: repoA };
  const running = fetchGitInfoForAllProjects();
  projectStore.p1 = { project_id: 'p1', working_dir: repoA, git_branch: null, git_repo: null };
  await running;
  expect(projectStore.p1.git_branch).toBe('branch-of-a');
});

it('does NOT give a project the branch of the folder it used to point at', async () => {
  projectStore.p1 = { project_id: 'p1', working_dir: repoA };
  const running = fetchGitInfoForAllProjects();
  projectStore.p1 = { project_id: 'p1', working_dir: repoB, git_branch: null, git_repo: null };
  await running;
  expect(projectStore.p1.git_branch).toBeNull();
});

it('ignores a project removed during the check', async () => {
  projectStore.p1 = { project_id: 'p1', working_dir: repoA };
  const running = fetchGitInfoForAllProjects();
  delete projectStore.p1;
  await running;
  expect(projectStore.p1).toBeUndefined();
});
