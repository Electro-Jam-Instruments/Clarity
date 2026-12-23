// clarity-server/lib/routes/projects.js
// Project configuration endpoints

import express from 'express';
import path from 'path';
import fs from 'fs';
import { mkdir, rm, readFile } from 'fs/promises';
import os from 'os';
import { exec } from 'child_process';
import { promisify } from 'util';
const execAsync = promisify(exec);
import { fileURLToPath } from 'url';
import { ExitCode } from '../exitCodes.js';
import { SESSION_TYPES, pluginSessionTypes } from '../../../shared/config/sessionTypes.js';
import { pluginSettingsProblem, pluginCapabilities } from '../plugins.js';
import { DEFAULT_EFFORT, isValidEffort } from '../../../shared/config/effort.js';
import { buildCatalog, offeredModel, whenLiveQueriesSettled } from '../modelCatalog/index.js';
import { runningProjectIds, workingProjectIds, runningSessions, forgetProjectSessions } from '../sessionRecord.js';
import { serverIdentity } from '../serverIdentity.js';
import { requireKey } from '../auth.js';
import { recordControl, callerFromRequest } from '../controlLog.js';
import { getAgents } from '../agents/index.js';
import { isOfferable } from '../agents/detect.js';
import { projectsRoot, testProjectsDelayMs, wireVersion } from '../config.js';
import { projectsTextToRead } from '../configNames.js';
import { withProjectsFileLock, writeFileAtomic } from '../machineLock.js';
import { foldersElsewhere, heldElsewhere } from '../folderClaims.js';
import { assertNotRunningOnSibling, normalizeWorkingDir } from '../siblingGuard.js';
import { changeItThereMessage } from '../../../shared/config/folderInUse.js';
import {
  parseRepo, ownerAllowed, allowedOwners, canRead, cloneRepo,
  takeCreateSlot, rememberedAnswer, rememberAnswer
} from '../projectCreate.js';

// CREATING A PROJECT NEEDS A DEVICE KEY on a locked server - not a session
// pass (lib/auth.js requireKey). An unlocked server checks nothing.
const keyToCreate = (req, res, next) => {
  if (requireKey(req, res, { success: false, error: 'unauthorized', message: 'Creating a project needs a valid key' })) next();
};

// Ends running agent sessions: { working_dir } ends every session in a folder
// (an agent change), { project_id } only that project's (archive). Registered by
// lib/server.js, which owns the providers — this module must not import them
// (it is loaded by the route layer, and the providers pull in the whole ACP
// stack). Null until the server wires it, so the route degrades to "write the
// config and change nothing else" rather than throwing.
let sessionStopper = null;

/**
 * @param {(match: { working_dir?: string, project_id?: string }) => number} fn - returns how many were stopped
 */
function setProjectSessionStopper(fn) {
  sessionStopper = typeof fn === 'function' ? fn : null;
}

// Directory name sanitization constants
const INVALID_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_DIR_LENGTH = 100;

/**
 * Strip UTF-8 BOM if present. Editors/PowerShell often write projects.json
 * with a BOM; JSON.parse then fails and we fall back to root-session only.
 */
function stripBom(text) {
  if (typeof text !== 'string') return text;
  return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
}

/**
 * Sanitize directory name for cross-platform compatibility
 */
function sanitizeDirectoryName(name) {
  let sanitized = name
    .replace(INVALID_CHARS, '-')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .replace(/\s+/g, '-')
    .trim()
    .substring(0, MAX_DIR_LENGTH);

  if (RESERVED_NAMES.test(sanitized)) {
    sanitized = `${sanitized}-project`;
  }

  return sanitized;
}

/**
 * Generate project ID from directory name
 */
function generateProjectId(directory) {
  return directory.toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Validate directory name
 * Returns { valid: true } or { valid: false, error: string }
 */
function validateDirectoryName(name) {
  if (!name || typeof name !== 'string') {
    return { valid: false, error: 'Directory name is required' };
  }

  const trimmed = name.trim();

  if (trimmed.length === 0) {
    return { valid: false, error: 'Directory name cannot be empty' };
  }

  if (trimmed.length > MAX_DIR_LENGTH) {
    return { valid: false, error: `Directory name exceeds ${MAX_DIR_LENGTH} characters` };
  }

  // Check for path traversal attempts
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    return { valid: false, error: 'Directory name contains invalid path characters' };
  }

  return { valid: true };
}

const router = express.Router();

// Server identity lives in lib/serverIdentity.js: fixed per instance, saved
// once, read at request time (2026-10-19).

// Get __dirname equivalent for ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');  // the repository root

// Git command timeout in milliseconds (prevents hanging on corrupted repos)
const GIT_COMMAND_TIMEOUT_MS = 5000;

/**
 * Get git information for a directory (ASYNC version)
 * Returns branch name and repository name (from remote origin)
 * Uses async exec to avoid blocking the event loop
 * Includes 5s timeout to prevent hanging on corrupted/slow git repos
 */
async function getGitInfoAsync(workingDir) {
  const result = { branch: null, repoName: null };

  if (!workingDir || !fs.existsSync(workingDir)) {
    return result;
  }

  // Run both git commands in parallel with timeout
  const [branchResult, remoteResult] = await Promise.allSettled([
    execAsync('git rev-parse --abbrev-ref HEAD', { cwd: workingDir, timeout: GIT_COMMAND_TIMEOUT_MS }),
    execAsync('git config --get remote.origin.url', { cwd: workingDir, timeout: GIT_COMMAND_TIMEOUT_MS })
  ]);

  if (branchResult.status === 'fulfilled') {
    result.branch = branchResult.value.stdout.trim() || null;
  }

  if (remoteResult.status === 'fulfilled') {
    const remoteUrl = remoteResult.value.stdout.trim();
    if (remoteUrl) {
      const match = remoteUrl.match(/[/:]([^/:]+\/[^/.]+)(?:\.git)?$/);
      if (match) {
        result.repoName = match[1];
      }
    }
  }

  return result;
}

/**
 * Fetch git info for all projects asynchronously
 * Updates projectStore in place as results come in
 * This runs in the background and doesn't block startup
 * @param {Function} onComplete - Optional callback called when all git info is fetched
 *                                Receives { updatedCount, elapsed } as argument
 */
async function fetchGitInfoForAllProjects(onComplete) {
  const projects = Object.values(projectStore).filter(p => !p.has_error && p.working_dir);

  if (projects.length === 0) {
    if (onComplete) onComplete({ updatedCount: 0, elapsed: 0 });
    return;
  }

  console.log(`[CONFIG] Fetching git info for ${projects.length} projects in background...`);
  const startTime = Date.now();

  // Run all git info fetches in parallel
  const results = await Promise.allSettled(
    projects.map(async (project) => {
      const gitInfo = await getGitInfoAsync(project.working_dir);
      return { project_id: project.project_id, working_dir: project.working_dir, gitInfo };
    })
  );

  // Update projectStore with results
  let updatedCount = 0;
  for (const result of results) {
    if (result.status === 'fulfilled') {
      const { project_id: projectId, working_dir: workingDir, gitInfo } = result.value;
      // ONLY IF THE PROJECT STILL POINTS WHERE WE LOOKED. projects.json can
      // be reloaded while the fetch runs - the store is rebuilt, so the project
      // is a new object under the same id, and it may have been repointed at
      // another folder. This branch belongs to the folder that was asked about;
      // writing it onto a project now elsewhere shows the wrong branch until the
      // next restart (nothing refetches).
      if (projectStore[projectId] && projectStore[projectId].working_dir === workingDir) {
        projectStore[projectId].git_branch = gitInfo.branch;
        projectStore[projectId].git_repo = gitInfo.repoName;
        updatedCount++;
      }
    }
  }

  const elapsed = Date.now() - startTime;
  console.log(`[CONFIG] Git info fetched for ${updatedCount} projects in ${elapsed}ms`);

  // Notify caller that git info is ready (single event after ALL fetches complete)
  // Use explicit callback if provided, otherwise use registered callback
  const callback = onComplete || onGitInfoCompleteCallback;
  if (callback && updatedCount > 0) {
    callback({ updatedCount, elapsed });
  }
}

/**
 * Fatal project-config error. Carries the shared exit code (shared/exit-codes.json)
 * so ONLY the process entry point (lib/server.js auto-start) converts
 * it to a process exit code. loadProjectsFromConfig used to process.exit() here,
 * which was reachable at RUNTIME (file watcher, reload/create/delete routes) and
 * bypassed the shutdown guards — stranding every spawned CLI/ACP child as a
 * zombie (docs/research/007 R-1/H2). Runtime callers sit in try/catch and
 * degrade gracefully; startup callers still exit with the same code + message.
 */
class ProjectConfigError extends Error {
  constructor(exitCode, message) {
    super(message || ExitCode.getMessage(exitCode));
    this.name = 'ProjectConfigError';
    this.exitCode = exitCode;
  }
}

/**
 * VALIDATE THE LAUNCH SETTINGS, EVERY AGENT'S — and refuse, never silently correct.
 *
 * These settings exist to RESTRICT a session (the locked SampleApp project).
 * Every lenient reading of a bad value is the unrestricted one: a string
 * "false" for skip_permissions or always_approve reads as true under
 * `!== false`, and dropping an unusable cli_args list drops the --settings that
 * loads the lock. So a project whose launch settings are malformed gets a
 * launch_error, and both session families refuse to start it. A session that
 * will not start is recoverable; one that starts unrestricted under a name
 * saying "locked" is not.
 *
 * Argument values may hold any character: every agent is started with each
 * argument passed as exactly one argument (lib/platform.js), never through a
 * shell.
 *
 * @returns {string|null} the reason the project must not launch, or null.
 */
const isWordList = (v) => Array.isArray(v) && v.every(a => typeof a === 'string' && a.length > 0);
/**
 * Is `dir` inside `root`? By path segments, not by text: a prefix check let
 * C:\Projects-old pass for C:\Projects. Case-insensitive on Windows.
 * @param {{ allowSame?: boolean }} [o] - whether `root` itself counts (default yes)
 */
export function isInsideFolder(dir, root, { allowSame = true } = {}) {
    const norm = (p) => {
        const r = path.resolve(p);
        return process.platform === 'win32' ? r.toLowerCase() : r;
    };
    const rel = path.relative(norm(root), norm(dir));
    if (rel === '') return allowSame;
    return !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function validateLaunchSettings(projectDef) {
  for (const key of ['skip_permissions', 'continue', 'always_approve']) {
    if (projectDef[key] !== undefined && typeof projectDef[key] !== 'boolean') {
      return `"${key}" must be true or false, got ${JSON.stringify(projectDef[key])}`;
    }
  }
  for (const key of ['cli_args', 'agent_args']) {
    const args = projectDef[key];
    if (args !== undefined && args !== null && !isWordList(args)) {
      return `"${key}" must be a list of non-empty strings, got ${JSON.stringify(args)}`;
    }
  }
  const command = projectDef.command;
  if (command !== undefined && command !== null
      && !(typeof command === 'string' && command.length > 0)
      && !(isWordList(command) && command.length > 0)) {
    return `"command" must be a program name or a list of words, got ${JSON.stringify(command)}`;
  }
  const plugins = projectDef.plugins;
  if (plugins !== undefined && plugins !== null && !isSettingsByPlugin(plugins)) {
    return `"plugins" must be an object of objects, by plugin id, got ${JSON.stringify(plugins)}`;
  }
  return null;
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSettingsByPlugin = (v) => isPlainObject(v) && Object.values(v).every(isPlainObject);

/**
 * Why a project's agent cannot run here, or null: its session_type names no
 * agent this server has (a plugin not loaded). Read after plugins load.
 */
export function missingAgentError(sessionType) {
  return SESSION_TYPES.includes(sessionType) ? null : `needs the "${sessionType}" plugin, which is not loaded`;
}

/** A project's plugin settings, as kept in the store: the object, or null. */
function pluginSettingsOf(plugins) {
  return isSettingsByPlugin(plugins) ? plugins : null;
}

/**
 * A project as the page is sent it: without its plugin settings. Those are for
 * the plugin a session runs (options.plugin), and may name machines, folders or
 * accounts; the page never reads them.
 */
function forPage(project) {
  if (!project || typeof project !== 'object') return project;
  const { plugins: _settings, ...rest } = project;
  return rest;
}

/**
 * Load projects from projects.json configuration file
 *
 * Environment Variables (REQUIRED):
 *   PROJECTS_ROOT: The root directory for all projects. This is REQUIRED.
 *                The projects.json file must exist at PROJECTS_ROOT/projects.json
 *
 * Throws ProjectConfigError (never process.exit) on fatal config errors:
 * missing/nonexistent PROJECTS_ROOT. On a throw the existing projectStore is
 * left untouched (the store is only cleared after the config parses).
 */
function loadProjectsFromConfig() {
  // PROJECTS_ROOT is REQUIRED - no hardcoded paths
  const rootFolder = projectsRoot();
  if (!rootFolder) {
    const code = ExitCode.ERR_PROJECTS_ROOT_NOT_SET;
    console.error(`[CONFIG] EXIT CODE ${code}: ${ExitCode.getMessage(code)}`);
    console.error('[CONFIG] Example: set PROJECTS_ROOT=C:\\path\\to\\project');
    throw new ProjectConfigError(code);
  }

  // Verify PROJECTS_ROOT exists
  if (!fs.existsSync(rootFolder) || !fs.statSync(rootFolder).isDirectory()) {
    const code = ExitCode.ERR_PROJECTS_ROOT_NOT_FOUND;
    console.error(`[CONFIG] EXIT CODE ${code}: ${ExitCode.getMessage(code)}`);
    console.error(`[CONFIG] Path provided: ${rootFolder}`);
    throw new ProjectConfigError(code, `${ExitCode.getMessage(code)} Path provided: ${rootFolder}`);
  }

  console.log(`[CONFIG] PROJECTS_ROOT: ${rootFolder}`);

  // Look for projects.json in PROJECTS_ROOT
  const configPath = path.join(rootFolder, 'projects.json');

  if (!fs.existsSync(configPath)) {
    console.warn(`[CONFIG] projects.json not found at ${configPath}`);
    console.log('[CONFIG] Creating default config with root-session only');
    return createDefaultProjects(rootFolder);
  }

  console.log(`[CONFIG] Loading projects from: ${configPath}`);

  let config = null;

  try {
    const fileContent = projectsTextToRead(stripBom(fs.readFileSync(configPath, 'utf-8')));
    config = JSON.parse(fileContent);

    // Validate required fields (root_directory in config is ignored - we use PROJECTS_ROOT)
    if (!config.version || !config.projects) {
      console.error('[CONFIG] Missing required fields in projects.json (need: version, projects)');
      return createDefaultProjects(rootFolder);
    }

    // Always use PROJECTS_ROOT as the root directory
    const rootDir = rootFolder;
    console.log(`[CONFIG] Using PROJECTS_ROOT as root directory: ${rootDir}`);

    // GIT INFO SURVIVES A RELOAD.
    //
    // The rebuild below sets git_branch/git_repo to null "to be populated
    // async", but the async fetch runs EXACTLY ONCE, at server start. Nothing
    // refetches it. So every reload — POST /api/reload-projects, creating or
    // deleting a project, and now switching a project's agent from the brain
    // menu — silently blanked the branch name for EVERY project in the left
    // rail until the next restart. Switching one project's agent is a menu
    // click, which turned a rare consequence into a routine one.
    //
    // Carried over rather than refetched: nothing about editing projects.json
    // changes what branch a directory is on, and shelling out to git for every
    // project on every config write would be a real cost for no new
    // information. Keyed on working_dir so a project repointed at a different
    // directory correctly loses the old branch instead of inheriting it.
    const previousGitInfo = new Map(
      Object.values(projectStore)
        .filter(p => p.working_dir && (p.git_branch || p.git_repo))
        .map(p => [p.working_dir, { git_branch: p.git_branch, git_repo: p.git_repo }])
    );

    // Clear the module-level projectStore and rebuild it
    // This allows reloading when projects.json changes
    for (const key of Object.keys(projectStore)) {
      delete projectStore[key];
    }

    for (const projectDef of config.projects) {
      if (!projectDef.project_id || !projectDef.name) {
        console.warn(`[CONFIG] Skipping project missing required fields (project_id, name):`, projectDef);
        continue;
      }

      const projectId = projectDef.project_id;
      const name = projectDef.name;
      const relativePath = projectDef.relative_path;

      let workingDir;
      let hasError = false;
      let errorMessage = null;

      if (relativePath === null) {
        workingDir = rootDir;
      } else {
        const cleanPath = relativePath.replace(/^\.[/\\]/, '');
        workingDir = path.normalize(path.join(rootDir, cleanPath));

        if (!isInsideFolder(workingDir, rootDir)) {
          hasError = true;
          errorMessage = `Security: Path escapes root directory`;
          console.warn(`[CONFIG] Path escapes root for ${projectId}: ${relativePath}`);
        }

        if (!hasError && !fs.existsSync(workingDir)) {
          hasError = true;
          errorMessage = `Directory not found: ${workingDir}`;
          console.warn(`[CONFIG] Directory does not exist for ${projectId}: ${workingDir}`);
        }
      }

      // Load project immediately WITHOUT git info (will be fetched async)
      // session_type: the agent that runs it (shared/config/builtinPlugins.js, or an installed plugin); none saved is Claude Code
      const sessionType = projectDef.session_type || 'claude';

      projectStore[projectId] = {
        project_id: projectId,
        name: name,
        working_dir: workingDir,
        session_type: sessionType,
        relative_path: relativePath,
        has_error: hasError,
        error_message: errorMessage,
        // Populated async at startup, and carried across reloads (see above) so
        // a config write does not blank the branch names in the rail.
        git_branch: previousGitInfo.get(workingDir)?.git_branch ?? null,
        git_repo: previousGitInfo.get(workingDir)?.git_repo ?? null,
        chrome: projectDef.chrome || false,
        effort: projectDef.effort || null,  // Per-project effort (low/medium/high), null = use default
        model: projectDef.model || null,  // Model ID from projects.json (e.g., 'claude-opus-4-6[1m]')
        // Copilot (session_type: 'copilot') launch tuning — see shared/config/projectSchema.js.
        agent: projectDef.agent || null,             // → --agent <name>
        context: projectDef.context || null,         // → --context <tier>
        agent_args: Array.isArray(projectDef.agent_args) ? projectDef.agent_args : null,  // verbatim extra flags
        command: projectDef.command || null,         // launch binary override (string or [binary, ...prefix])
        // Grok max-open (session_type: 'grok') — see shared/config/projectSchema.js
        always_approve: projectDef.always_approve !== false, // default true when omitted
        sandbox: projectDef.sandbox === undefined ? null : projectDef.sandbox,
        // Grok/ACP: inject prior session history on Resume (default true).
        // Claude Code: false = Resume never passes --continue (fresh conversation),
        // and crash relaunch only ever resumes by the exact conversation id.
        continue: projectDef.continue !== false,
        // Claude Code launch restrictions — see shared/config/projectSchema.js.
        skip_permissions: projectDef.skip_permissions !== false, // default true = today's launch line
        cli_args: Array.isArray(projectDef.cli_args) ? projectDef.cli_args : null,
        // Plugin agents' own settings, by plugin id - see shared/config/projectSchema.js.
        plugins: pluginSettingsOf(projectDef.plugins),
        // Agent groups (docs/research/024): the lead this project is grouped under.
        group_with: typeof projectDef.group_with === 'string' && projectDef.group_with ? projectDef.group_with : null,
        // Stop when idle (#108): minutes a quiet session waits before it stops; null = the server's default, 0 = never.
        stop_after_idle_minutes: typeof projectDef.stop_after_idle_minutes === 'number' && projectDef.stop_after_idle_minutes >= 0 ? projectDef.stop_after_idle_minutes : null,
        // Set when any of the above is malformed, its agent is not here, or
        // its plugin settings do not fit that plugin's projectSettings schema.
        // resolveLaunchParams refuses to start such a project rather than
        // launch it without its restrictions, or as another agent.
        launch_error: validateLaunchSettings(projectDef) || missingAgentError(sessionType)
          || pluginSettingsProblem(sessionType, projectDef.plugins?.[sessionType])
      };

      if (projectStore[projectId].launch_error) {
        console.warn(`[CONFIG] ${projectId}: launch settings rejected — ${projectStore[projectId].launch_error}. It will refuse to start until fixed.`);
      }

      if (hasError) {
        console.log(`[CONFIG] Loaded project with ERROR: ${projectId} (${name}) - ${errorMessage}`);
      } else {
        console.log(`[CONFIG] Loaded project: ${projectId} (${name})`);
      }
    }

    if (Object.keys(projectStore).length === 0) {
      console.log('[CONFIG] No valid projects found in config');
      createDefaultProjects(rootFolder);
      return;
    }

    console.log(`[CONFIG] Successfully loaded ${Object.keys(projectStore).length} projects`);

    // Note: Git info is fetched separately via fetchGitInfoForAllProjects()
    // This is called by server.js AFTER the callback is registered to ensure
    // the Socket.IO notification fires correctly on first load

  } catch (error) {
    if (error instanceof SyntaxError) {
      console.error('[CONFIG] Invalid JSON in projects.json:', error.message);
    } else {
      console.error('[CONFIG] Error loading projects.json:', error.message);
    }
    createDefaultProjects(rootFolder);
  }
}

/**
 * Create default projects with just root-session
 * Updates the module-level projectStore in place
 * @param {string} rootFolder - The PROJECTS_ROOT path (required)
 */
function createDefaultProjects(rootFolder) {
  console.log(`[CONFIG] Using default configuration (root-session only) with root: ${rootFolder}`);
  // Clear existing entries
  for (const key of Object.keys(projectStore)) {
    delete projectStore[key];
  }
  // Add default project
  projectStore['root-session'] = {
    project_id: 'root-session',
    name: 'Root Session',
    working_dir: rootFolder,
    session_type: 'claude',
    relative_path: null
  };
}

// Module-level project store (mutable to allow reloading when projects.json changes)
// NOTE: This must be declared before loadProjectsFromConfig() which modifies it
// No prototype: an id such as "constructor" or "__proto__" is not a project.
let projectStore = Object.create(null);

// Callback for when git info fetch completes (set by server.js after io is ready)
let onGitInfoCompleteCallback = null;

/**
 * Register a callback to be called when git info fetch completes
 * This is called by server.js after Socket.IO is initialized
 * @param {Function} callback - Receives { updatedCount, elapsed }
 */
function setGitInfoCompleteCallback(callback) {
  onGitInfoCompleteCallback = callback;
}

// NOTE: no import-time loadProjectsFromConfig() call. startServer() (lib/server.js)
// loads the store during startup so a bad PROJECTS_ROOT fails the STARTUP path
// (entry points convert ProjectConfigError.exitCode to the process exit code)
// instead of killing whichever process happens to import this module.

// Helper to get project configuration by ID. Returns undefined for unknown ids —
// callers must handle it (start-session acks a clean error). The old root-session
// FALLBACK here was dangerous: a stale project id from an out-of-date client would
// silently start a --dangerously-skip-permissions agent in the projects ROOT
// directory instead of failing (docs/research/007 H3).
function getProjectConfig(projectId) {
  const config = projectStore[projectId];
  if (!config) {
    console.error(`[ProjectStore] Unknown project: ${projectId}`);
    return undefined;
  }
  return config;
}

/** This server's sessions, as the rail counts them: one per project, and how many are running. */
export function sessionCounts() {
  const running = runningProjectIds();
  const ids = Object.keys(projectStore);
  return { total: ids.length, running: ids.filter(id => running.has(id)).length };
}

// Export for use by other modules
export { projectStore, getProjectConfig, loadProjectsFromConfig, fetchGitInfoForAllProjects, setGitInfoCompleteCallback, setProjectSessionStopper, ProjectConfigError };

// Routes

// Get all projects
router.get('/api/projects', (req, res) => {
  const answer = () => {
    // running: a session is running for it now - the page puts it in the rail's
    // top list from the first render, so nothing moves as sessions load.
    // working: that session is mid-turn. With running, the whole of what the
    // rail says about a session until the page hears from the session itself -
    // one request per server instead of a round trip per project.
    const running = runningProjectIds();
    const working = workingProjectIds();
    // elsewhere: another Clarity server on this machine runs its folder now
    // ({ project, role, port, server_name }) - the rail says "In use on
    // production, port 3001" before anyone tries (lib/folderClaims.js).
    const inUse = foldersElsewhere();
    // session: the running session itself - its id, the agent's own
    // conversation id, and whether that conversation came back (#107).
    const sessions = runningSessions();
    const projects = Object.values(projectStore).map(p => ({ ...forPage(p), running: running.has(p.project_id), working: working.has(p.project_id),
      session: sessions.get(p.project_id) || null,
      elsewhere: (p.working_dir && inUse.get(normalizeWorkingDir(p.working_dir))) || null }));
    res.json({
      success: true,
      server_id: serverIdentity().server_id,
      server_name: serverIdentity().server_name,
      // With the list it goes with: a page of another build does not load these.
      wire_version: wireVersion(),
      // Agents this server's plugins add (lib/plugins.js): the page learns them here.
      session_types: pluginSessionTypes().map(t => ({ ...t, capabilities: pluginCapabilities(t.id) })),
      // What each agent's sessions can do, shipped ones included: the page shows controls from these.
      session_capabilities: Object.fromEntries(SESSION_TYPES.map(t => [t, pluginCapabilities(t)])),
      projects: projects,
      timestamp: new Date().toISOString()
    });
  };
  // A test run may answer slowly on purpose (config.js testProjectsDelayMs).
  const delay = testProjectsDelayMs();
  if (delay) setTimeout(answer, delay); else answer();
});

// Reload projects from configuration file
router.post('/api/reload-projects', (req, res) => {
  console.log('[API] Reloading projects from configuration file...');

  try {
    // loadProjectsFromConfig() mutates projectStore in place (clears + repopulates).
    // It returns nothing, so DO NOT capture its return value and DO NOT manually
    // clear projectStore after — doing so wipes the freshly-loaded entries and
    // leaves the server with an empty project list.
    loadProjectsFromConfig();

    console.log(`[API] Successfully reloaded ${Object.keys(projectStore).length} projects`);

    res.json({
      success: true,
      message: `Reloaded ${Object.keys(projectStore).length} projects`,
      projects: Object.values(projectStore).map(forPage),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('[API] Failed to reload projects:', error);
    res.status(500).json({
      success: false,
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// Get single project configuration
router.get('/api/projects/:project_id', (req, res) => {
  const { project_id: projectId } = req.params;
  const config = getProjectConfig(projectId);
  if (config) {
    res.json({
      success: true,
      project: forPage(config),
      timestamp: new Date().toISOString()
    });
  } else {
    res.status(404).json({
      success: false,
      error: `Project ${projectId} not found`
    });
  }
});

// IS IT IN USE ON ANOTHER CLARITY SERVER ON THIS MACHINE? Asked by a page
// BEFORE it takes a message that would start a session (rc20): a project in use
// elsewhere keeps the person's text in the box, and nothing is shown as sent.
// The same checks a start makes - another server's claim, and the servers that
// claim no folders, asked (lib/siblingGuard.js) - without claiming anything.
// { elsewhere: { project, role, port, server_name } | null }; a check that
// could not be made is left to the start, which says why.
router.get('/api/projects/:project_id/elsewhere', async (req, res) => {
  const project = projectStore[req.params.project_id];
  if (!project) return res.status(404).json({ success: false, error: 'not_found', message: `No project with id '${req.params.project_id}'` });
  try {
    const held = heldElsewhere(project.working_dir);
    if (!held) await assertNotRunningOnSibling(project.working_dir);
    res.json({ success: true, elsewhere: held });
  } catch (e) {
    res.json({ success: true, elsewhere: e.in_use_elsewhere || null });
  }
});

// Get current working directory (for Root Session)
router.get('/api/cwd', (req, res) => {
  res.json({
    cwd: REPO_ROOT
  });
});

/**
 * Change which AGENT a project runs on (docs/TODOs/017), and which MODEL
 * and EFFORT it runs at (2026-10-29).
 *
 * WHY THIS IS SERVER-SIDE AND NOT A CLIENT PREFERENCE. session_type is a
 * property of the PROJECT, not of the browser looking at it: the server owns
 * sessions, and every client connects to every running session. Kept in
 * localStorage, two machines would disagree about what a project even is — one
 * would render a Grok session UI while the other rendered Copilot, both pointed
 * at the same running agent. Writing projects.json is what makes the change true
 * for everyone, and the config file watcher then tells every connected client.
 *
 * MODEL AND EFFORT ARE THE PROJECT'S TOO (Brett, 2026-10-29: "set it from
 * server-b, restart it from Server-C"). Kept in each browser, a choice made on one
 * device never reached another. They are saved here, and the server starts and
 * restarts sessions with them - the app sends none of its own. null clears one
 * (the agent's own default). A new agent with no model given clears both: the
 * old agent's model and effort may not exist on the new one.
 *
 * NOT a general-purpose project editor. It takes these three fields, because
 * every other field in projects.json is either identity (project_id,
 * relative_path — changing them silently orphans a session) or launch tuning
 * that has no UI. A field gets added here when something can actually set it.
 *
 * A NEW AGENT ENDS THE RUNNING SESSION (below): a conversation cannot cross
 * agents. A new model or effort does not - the app restarts the session when the
 * turn allows, so a reply is never cut off.
 */
let projectWrites = Promise.resolve();
/**
 * ONE READ-MODIFY-WRITE OF projects.json AT A TIME, for every change: create,
 * delete, group and patch. Two quick changes must not each read the old file
 * and the second write lose the first (go-public review M2, 2026-11-21: create
 * and delete wrote outside the queue). Only the read-modify-write waits its
 * turn - never a clone, a folder delete or the agents' model lists.
 *
 * ON THE WHOLE MACHINE (2026-12-01): the test and dev servers share this file
 * with production, so each change also holds the machine-wide lock
 * (lib/machineLock.js), and reads the file inside it. Written whole (temp file,
 * then renamed), so no reader ever sees half of it.
 */
function inProjectWrites(fn) {
  const root = projectsRoot();
  const run = projectWrites.then(() => (root ? withProjectsFileLock(root, fn) : fn()));
  projectWrites = run.catch(() => {});
  return run;
}

/** A change that could not even take its turn (the lock's folder could not be written): said, never thrown out of the route. */
const failedWrite = (res) => (error) => {
  console.error('[API] Could not change projects.json:', error);
  if (!res.headersSent) res.status(500).json({ success: false, error: 'server_error', message: error.message });
};

/** projects.json, written whole. */
const writeProjectsFile = (configPath, config) => writeFileAtomic(configPath, JSON.stringify(config, null, 2));
// AGENT GROUPS (Brett, 2026-11-01; docs/research/024): put a project under a
// lead ({ group_with: '<lead project_id>' }) or take it out ({ group_with: null }).
// Rules: the lead is on this server, is not itself in a group, and is not this
// project; a project that leads a group cannot join one (one level).
router.put('/api/projects/:project_id/group', (req, res) => inProjectWrites(() => setGroup(req, res)).catch(failedWrite(res)));

async function setGroup(req, res) {
  const { project_id: projectId } = req.params;
  const lead = req.body?.group_with ?? null;
  const fail = (status, error, message) => res.status(status).json({ success: false, error, message });
  if (!projectStore[projectId]) return fail(404, 'not_found', `No project with id '${projectId}'`);
  if (lead !== null) {
    if (typeof lead !== 'string' || !projectStore[lead]) return fail(400, 'validation_error', `No project with id '${lead}' to group with`);
    if (lead === projectId) return fail(400, 'validation_error', 'A project cannot be grouped with itself');
    if (projectStore[lead].group_with) return fail(400, 'validation_error', `'${projectStore[lead].name}' is in a group itself, so it cannot lead one`);
    if (Object.values(projectStore).some(p => p.group_with === projectId)) return fail(400, 'validation_error', `'${projectStore[projectId].name}' leads a group, so it cannot join one`);
  }
  const rootFolder = projectsRoot();
  if (!rootFolder) return fail(500, 'server_error', 'PROJECTS_ROOT not configured on server');
  const configPath = path.join(rootFolder, 'projects.json');
  try {
    const config = JSON.parse(stripBom(await readFile(configPath, 'utf-8')));
    const entry = Array.isArray(config.projects) ? config.projects.find(p => p.project_id === projectId) : null;
    if (!entry) return fail(409, 'not_in_config', `Project '${projectId}' is not an entry in projects.json and cannot be grouped`);
    if ((entry.group_with || null) === lead) return res.json({ success: true, changed: false, project: forPage(projectStore[projectId]) });
    if (lead) entry.group_with = lead; else delete entry.group_with;
    writeProjectsFile(configPath, config);
    loadProjectsFromConfig();
    recordControl(lead ? 'project-group' : 'project-ungroup', callerFromRequest(req), { project_id: projectId, ...(lead ? { lead } : {}) });
    console.log(`[PROJECTS] ${projectStore[projectId]?.name || projectId} ${lead ? `grouped with ${projectStore[lead]?.name || lead}` : 'taken out of its group'}`);
    res.json({ success: true, changed: true, project: forPage(projectStore[projectId]) });
  } catch (error) {
    console.error(`[API] Failed to change the group of '${projectId}':`, error);
    fail(500, 'server_error', error.message);
  }
}

router.patch('/api/projects/:project_id', async (req, res) => {
  // THE AGENTS' OWN ANSWERS FIRST. The lists are asked for on first use; a save
  // that came before anyone had opened the model list (a second device after a
  // restart, a remote caller) was checked against no list at all and refused.
  // Waited for BEFORE the write lock: asking an agent can take seconds, and
  // every server on the machine waits for that lock.
  try {
    await whenLiveQueriesSettled();
  } catch (error) {
    return res.status(500).json({ success: false, error: 'server_error', message: error.message });
  }
  // One read-modify-write of projects.json at a time: two quick changes must not
  // each read the old file and the second write lose the first.
  return inProjectWrites(() => patchProject(req, res)).catch(failedWrite(res));
});

async function patchProject(req, res) {
  const { project_id: projectId } = req.params;
  const body = req.body || {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  if (!projectStore[projectId]) {
    return res.status(404).json({
      success: false,
      error: 'not_found',
      message: `No project with id '${projectId}'`
    });
  }

  if (!has('session_type') && !has('model') && !has('effort') && !has('stop_after_idle_minutes')) {
    return res.status(400).json({ success: false, error: 'validation_error', message: 'Nothing to change: give session_type, model, effort or stop_after_idle_minutes' });
  }
  // Stop when idle (#108): minutes, 0 for never, null for the server's default.
  if (has('stop_after_idle_minutes') && body.stop_after_idle_minutes !== null && !(typeof body.stop_after_idle_minutes === 'number' && body.stop_after_idle_minutes >= 0)) {
    return res.status(400).json({ success: false, error: 'validation_error', message: 'stop_after_idle_minutes must be a number of minutes (0 for never) or null for the server default' });
  }
  if (has('session_type') && !SESSION_TYPES.includes(body.session_type)) {
    return res.status(400).json({
      success: false,
      error: 'validation_error',
      message: `session_type must be one of: ${SESSION_TYPES.join(', ')}`
    });
  }

  const rootFolder = projectsRoot();
  if (!rootFolder) {
    return res.status(500).json({
      success: false,
      error: 'server_error',
      message: 'PROJECTS_ROOT not configured on server'
    });
  }

  const configPath = path.join(rootFolder, 'projects.json');

  try {
    if (!fs.existsSync(configPath)) {
      return res.status(500).json({
        success: false,
        error: 'server_error',
        message: 'projects.json not found on this server'
      });
    }

    const config = JSON.parse(stripBom(await readFile(configPath, 'utf-8')));
    const entry = Array.isArray(config.projects)
      ? config.projects.find(p => p.project_id === projectId)
      : null;

    if (!entry) {
      // In projectStore but not in the file: the project is synthesised (e.g.
      // the implicit root project), so there is nothing on disk to edit. Say so
      // rather than silently appending a second entry for the same id.
      return res.status(409).json({
        success: false,
        error: 'not_in_config',
        message: `Project '${projectId}' is not an entry in projects.json and cannot be changed here`
      });
    }

    // THE SERVER RUNNING A PROJECT'S SESSION OWNS ITS SETTINGS (Brett, rc20).
    // Checked here, inside the projects.json lock: a session another Clarity
    // server on this machine runs was started on these settings, and only that
    // server changes them - from its own pages - until the session ends.
    const runner = heldElsewhere(projectStore[projectId].working_dir);
    if (runner) {
      console.log(`[API] Project '${projectId}' not changed: Clarity ${runner.role} on port ${runner.port} runs it`);
      return res.status(409).json({ success: false, error: 'in_use_elsewhere', in_use_elsewhere: runner, message: changeItThereMessage(runner) });
    }

    const previous = entry.session_type || 'claude';
    const agent = has('session_type') ? body.session_type : previous;
    const agentChanged = agent !== previous;
    // A RESTRICTED PROJECT STAYS RESTRICTED. skip_permissions: false and
    // continue: false are Claude Code launch settings; another agent would run
    // the same folder without them. Only a person editing projects.json may
    // lift them, so the agent is not changed here.
    if (agentChanged) {
      const held = ['skip_permissions', 'continue'].filter(k => entry[k] === false);
      if (held.length) {
        return res.status(409).json({
          success: false,
          error: 'restricted',
          message: `Project '${projectId}' is restricted (${held.map(k => `${k}: false`).join(', ')}), so its agent cannot be changed from the app. Change it in projects.json on this server.`
        });
      }
    }
    // A new agent starts clean unless the same request chose for it.
    const next = {
      model: has('model') ? (body.model || null) : (agentChanged ? null : (entry.model || null)),
      effort: has('effort') ? (body.effort || null) : (agentChanged ? null : (entry.effort || null))
    };
    if (next.effort === DEFAULT_EFFORT) next.effort = null;
    // The agents' own answers are in (asked for before the lock, above).
    // A NEW MODEL THAT DOES NOT OFFER THE SAVED EFFORT (Ultracode on a model
    // without it, Codex's "ultra" on one that lacks it) goes back to the
    // model's own default - one rule, here, not in every app.
    let effortCleared = false;
    if (has('model') && !has('effort') && next.effort) {
      const offered = effortsFor(agent, next.model);
      if (offered && !offered.includes(next.effort)) { next.effort = null; effortCleared = true; }
    }
    const refused = checkModelAndEffort(agent, next.model, next.effort, has('model'));
    if (refused) {
      return res.status(400).json({ success: false, error: 'validation_error', message: refused });
    }

    const idle = has('stop_after_idle_minutes') ? body.stop_after_idle_minutes : (entry.stop_after_idle_minutes ?? null);
    const changed = agentChanged || next.model !== (entry.model || null) || next.effort !== (entry.effort || null) || idle !== (entry.stop_after_idle_minutes ?? null);
    if (!changed) {
      return res.json({ success: true, project: forPage(projectStore[projectId]), changed: false });
    }

    entry.session_type = agent;
    for (const k of ['model', 'effort']) {
      if (next[k]) entry[k] = next[k];
      else delete entry[k];
    }
    if (idle === null) delete entry.stop_after_idle_minutes;
    else entry.stop_after_idle_minutes = idle;

    // Rewritten whole, preserving every other key — including the `_doc` block
    // and anything a human added — because this file is hand-edited and losing
    // someone's comments to a UI click would be unforgivable.
    writeProjectsFile(configPath, config);
    console.log(`[API] Project '${projectId}': ${previous} -> ${agent}, model ${next.model || 'default'}, effort ${next.effort || 'default'}, stop when idle ${idle ?? 'default'}`);

    // END THE OLD AGENT'S SESSION HERE, on the server — but only once the change
    // is actually on disk.
    //
    // A conversation cannot continue across agents, so the session must end —
    // and the SERVER is the only place that can guarantee it. Leaving it to the
    // browser meant the stop travelled on a socket the change itself was about
    // to tear down, and it raced the reload: the new view could ask "what is
    // running here?" while the old session was still dying, attach to it, and
    // stall. It was also wrong for every other machine, which had a live
    // session for a project that no longer claims to be that agent.
    //
    // AFTER the write, not before: killing a live conversation is irreversible,
    // so it must not happen for a change that then fails to save. A failed write
    // now leaves the session exactly as it was.
    const stopped = agentChanged ? (sessionStopper?.({ working_dir: projectStore[projectId]?.working_dir }) ?? 0) : 0;
    if (stopped > 0) {
      console.log(`[API] Stopped ${stopped} running session(s) for '${projectId}' on the agent change`);
    }

    loadProjectsFromConfig();
    recordControl('project-change', callerFromRequest(req), { project_id: projectId, fields: Object.keys(body).slice(0, 20) });

    res.json({
      success: true,
      changed: true,
      previous_session_type: previous,
      effort_cleared: effortCleared,
      project: forPage(projectStore[projectId])
    });
  } catch (error) {
    console.error(`[API] Failed to change project '${projectId}':`, error);
    res.status(500).json({
      success: false,
      error: 'update_failed',
      message: error.message || 'Failed to update project'
    });
  }
}

/**
 * Is this model, at this effort, something this server's agent can run? A model
 * being CHOSEN must be in THIS server's catalog for the agent (one saved earlier
 * that the agent no longer lists is not refused: the project starts on the
 * agent's default, and its effort can still be changed). The effort must be one
 * the model lists, else (Claude) one of Claude's levels, else a plain word.
 * @returns {string|null} why not, or null when it can.
 */
function checkModelAndEffort(agent, model, effort, modelChosen = true) {
  const models = buildCatalog()?.agents?.[agent]?.models || [];
  if (model && modelChosen && !models.some(m => m.id === model)) {
    return `${model} is not a model this server offers for ${agent}`;
  }
  if (!effort) return null;
  const listed = effortsFor(agent, model);
  if (listed) {
    return listed.includes(effort) ? null : `${effort} is not an effort ${model || 'the default model'} offers`;
  }
  if (agent === 'claude') return isValidEffort(effort) ? null : `${effort} is not a Claude effort level`;
  return /^[a-z0-9_-]{1,32}$/i.test(effort) ? null : `${effort} is not an effort level`;
}

/** The efforts listed by the model a project on `model` is started on (offeredModel), or null. */
function effortsFor(agent, model) {
  const entry = buildCatalog()?.agents?.[agent];
  const listed = (entry?.models || []).find(m => m.id === offeredModel(agent, model))?.efforts;
  return listed?.length ? listed : null;
}

// Create a new project
// CREATE A PROJECT HERE: an empty folder, or a clone of a GitHub repo,
// under this server's PROJECTS_ROOT - by the app's Add Project form and by remote
// callers (other tools) alike. lib/projectCreate.js explains each limit. Starting a
// session stays where it is (the session sockets); this only makes the project.
router.post('/api/projects', keyToCreate, async (req, res) => {

  const body = req.body || {};
  const requestId = typeof body.request_id === 'string' && body.request_id.trim() ? body.request_id.trim().slice(0, 100) : null;
  const again = rememberedAnswer(requestId);
  if (again) return res.status(again.status).json(again.body);   // a retry gets the first answer

  // From a repo? Only an allowed owner's, by https, read with this server's own sign-in.
  let repo = null;
  if (body.repo !== undefined && body.repo !== null && body.repo !== '') {
    repo = parseRepo(body.repo);
    if (!repo) {
      return res.status(400).json({ success: false, error: 'validation_error', message: 'repo must be owner/name or https://github.com/owner/name' });
    }
    if (!ownerAllowed(repo.owner)) {
      const owners = allowedOwners();
      return res.status(403).json({
        success: false,
        error: 'repo_not_allowed',
        message: owners.length
          ? `This server only clones repos owned by: ${owners.join(', ')}`
          : 'This server clones no repos: CLARITY_REPO_OWNERS is not set in its .env'
      });
    }
  }

  const name = body.name || (repo ? repo.name : undefined);
  const directory = body.directory || (repo ? repo.name : undefined);

  // COPY ANOTHER PROJECT'S SETTINGS (#109): its agent, model, effort, chrome and
  // idle time. Anything the body gives itself wins.
  let source = null;
  if (body.copy_from !== undefined && body.copy_from !== null) {
    source = typeof body.copy_from === 'string' ? projectStore[body.copy_from] : null;
    if (!source) return res.status(400).json({ success: false, error: 'validation_error', message: `No project with id '${body.copy_from}' to copy settings from` });
  }
  const given = (k) => body[k] !== undefined;
  const chrome = given('chrome') ? body.chrome === true : !!source?.chrome;

  // Which agent the project runs on (stored in projects.json, like PATCH below).
  const sessionType = (given('session_type') ? body.session_type : source?.session_type) || null;
  if (sessionType) {
    if (!SESSION_TYPES.includes(sessionType)) {
      return res.status(400).json({ success: false, error: 'validation_error', message: `session_type must be one of: ${SESSION_TYPES.join(', ')}` });
    }
    let agents = null;
    try { agents = await getAgents(); } catch { /* unknown: do not refuse on a failed probe */ }
    if (agents && agents[sessionType] && !isOfferable(agents[sessionType])) {
      const can = SESSION_TYPES.filter(t => isOfferable(agents[t]));
      return res.status(409).json({ success: false, error: 'agent_unavailable', message: `This server cannot run ${sessionType}. It can run: ${can.join(', ') || 'none'}` });
    }
  }

  // Which model the project starts on (2026-11-12, the rail's "Add project"): one this
  // server's catalog offers for the agent, checked BEFORE anything is created. Left out,
  // the agent's own default applies, as before.
  const modelIn = given('model') ? body.model : source?.model;
  const model = typeof modelIn === 'string' && modelIn.trim() ? modelIn.trim() : null;
  // Effort, in the same call (#109): one the model offers, or left out for its default.
  const effortIn = given('effort') ? body.effort : source?.effort;
  const effort = typeof effortIn === 'string' && effortIn.trim() && effortIn.trim() !== DEFAULT_EFFORT ? effortIn.trim() : null;
  if (model || effort) {
    await whenLiveQueriesSettled();   // the agent's own list, asked on first use (see PATCH)
    const refused = checkModelAndEffort(sessionType || 'claude', model, effort);
    if (refused) {
      return res.status(400).json({ success: false, error: 'validation_error', message: refused });
    }
  }
  // Stop when idle (#108), in the same call.
  const idleIn = given('stop_after_idle_minutes') ? body.stop_after_idle_minutes : (source?.stop_after_idle_minutes ?? null);
  if (idleIn !== null && !(typeof idleIn === 'number' && idleIn >= 0)) {
    return res.status(400).json({ success: false, error: 'validation_error', message: 'stop_after_idle_minutes must be a number of minutes (0 for never) or null for the server default' });
  }
  // Its group, in the same call (#109), by the rules PUT .../group keeps: the
  // lead exists and is not in a group itself.
  const lead = given('group_with') ? body.group_with : null;
  if (lead !== null) {
    if (typeof lead !== 'string' || !projectStore[lead]) return res.status(400).json({ success: false, error: 'validation_error', message: `No project with id '${lead}' to group with` });
    if (projectStore[lead].group_with) return res.status(400).json({ success: false, error: 'validation_error', message: `'${projectStore[lead].name}' is in a group itself, so it cannot lead one` });
  }

  // Validate required fields
  if (!name || typeof name !== 'string' || name.trim().length === 0) {
    return res.status(400).json({
      success: false,
      error: 'validation_error',
      message: 'Project name is required'
    });
  }

  if (!directory || typeof directory !== 'string' || directory.trim().length === 0) {
    return res.status(400).json({
      success: false,
      error: 'validation_error',
      message: 'Directory name is required'
    });
  }

  // Validate directory name
  const dirValidation = validateDirectoryName(directory);
  if (!dirValidation.valid) {
    return res.status(400).json({
      success: false,
      error: 'validation_error',
      message: dirValidation.error
    });
  }

  const trimmedName = name.trim();
  const sanitizedDir = sanitizeDirectoryName(directory.trim());
  const projectId = generateProjectId(sanitizedDir);

  // Get PROJECTS_ROOT
  const rootFolder = projectsRoot();
  if (!rootFolder) {
    return res.status(500).json({
      success: false,
      error: 'server_error',
      message: 'PROJECTS_ROOT not configured on server'
    });
  }

  const configPath = path.join(rootFolder, 'projects.json');
  const fullPath = path.join(rootFolder, sanitizedDir);

  try {
    // Check if project name already exists in projects.json
    const existingProjects = Object.values(projectStore);
    const nameExists = existingProjects.some(p => p.name.toLowerCase() === trimmedName.toLowerCase());
    if (nameExists) {
      return res.status(409).json({
        success: false,
        error: 'project_exists',
        message: `Project with name '${trimmedName}' already exists`
      });
    }

    // Check if project ID already exists
    if (projectStore[projectId]) {
      return res.status(409).json({
        success: false,
        error: 'project_exists',
        message: `Project with ID '${projectId}' already exists`
      });
    }

    // Check if directory already exists on disk (a remote caller can never
    // take over an existing folder - adopting one is the app's job)
    if (fs.existsSync(fullPath)) {
      return res.status(409).json({
        success: false,
        error: 'directory_exists',
        message: `Directory '${sanitizedDir}' already exists`
      });
    }

    if (!takeCreateSlot(req.auth_key_name)) {
      return res.status(429).json({ success: false, error: 'too_many', message: 'Too many projects created with this key in the last hour; try again later' });
    }

    // Windows lets this server write its projects folder?
    try {
      fs.accessSync(rootFolder, fs.constants.W_OK);
    } catch {
      return res.status(500).json({ success: false, error: 'root_not_writable', message: `This server cannot write its projects folder (${rootFolder})` });
    }

    if (repo) {
      // GitHub lets this server read it? Checked before anything is created.
      const readable = await canRead(repo);
      if (!readable.ok) {
        return res.status(403).json({ success: false, error: 'repo_unreadable', message: `${repo.owner}/${repo.name}: ${readable.reason}` });
      }
      const cloned = await cloneRepo(repo, fullPath);
      if (!cloned.ok) {
        try { await rm(fullPath, { recursive: true, force: true }); } catch { /* nothing was made */ }
        return res.status(502).json({ success: false, error: 'clone_failed', message: `${repo.owner}/${repo.name}: ${cloned.reason}` });
      }
      console.log(`[API] Cloned ${repo.owner}/${repo.name} into ${fullPath}`);
    } else {
      await mkdir(fullPath, { recursive: true });
      console.log(`[API] Created directory: ${fullPath}`);
    }

    // Prepare new project entry
    const newProject = {
      project_id: projectId,
      name: trimmedName,
      relative_path: sanitizedDir,
      chrome: chrome,
      ...(sessionType ? { session_type: sessionType } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(idleIn !== null ? { stop_after_idle_minutes: idleIn } : {}),
      ...(lead ? { group_with: lead } : {})
    };

    try {
      // Add it to projects.json, in turn with every other change to it.
      await inProjectWrites(async () => {
        let config = { version: '1.0', projects: [] };
        if (fs.existsSync(configPath)) config = JSON.parse(stripBom(await readFile(configPath, 'utf-8')));
        config.projects.push(newProject);
        writeProjectsFile(configPath, config);
      });
      console.log(`[API] Added project to projects.json: ${projectId}`);

      // Reload projects to update projectStore
      loadProjectsFromConfig();

      // Who made it, from what - in the server log.
      let device = req.headers['x-clarity-device-name'] || req.headers['x-clarity-device'] || 'unnamed device';
      try { device = decodeURIComponent(device); } catch { /* keep as sent */ }
      console.log(`[PROJECTS] Created "${trimmedName}" (${projectId}) ${repo ? `from ${repo.owner}/${repo.name}` : 'empty'}${sessionType ? ` for ${sessionType}` : ''} - key "${req.auth_key_name || 'none (no keys)'}", ${String(device).slice(0, 64)}`);
      // PROJECTS ARE CONTROL ACTIONS TOO (Brett, 2026-11-01): a project named
      // "no-prior-memory-for-this-session-i-m-sta" appeared on Server-C and nothing
      // said who made it. Recorded with the caller (controlLog.js); said aloud
      // on every page when the caller is not the app.
      recordControl('project-create', callerFromRequest(req), { project_id: projectId, project_name: trimmedName, folder: sanitizedDir, ...(repo ? { repo: `${repo.owner}/${repo.name}` } : {}) });

      // Return success with full project info. It is already in GET /api/projects
      // (loaded just above), and the projects.json watcher tells every client.
      const createdProject = projectStore[projectId];
      const answer = {
        success: true,
        server_id: serverIdentity().server_id,
        project: forPage(createdProject) || {
          ...newProject,
          working_dir: fullPath
        }
      };
      rememberAnswer(requestId, 201, answer);
      res.status(201).json(answer);

    } catch (saveError) {
      // Rollback: remove created directory
      console.error(`[API] Failed to save projects.json, rolling back directory: ${fullPath}`);
      try {
        await rm(fullPath, { recursive: true });
        console.log(`[API] Rollback successful: removed ${fullPath}`);
      } catch (rollbackError) {
        console.error(`[API] Rollback failed, orphaned directory: ${fullPath}`, rollbackError);
      }
      throw saveError;
    }

  } catch (error) {
    console.error('[API] Failed to create project:', error);

    if (error.code === 'EACCES' || error.code === 'EPERM') {
      return res.status(500).json({
        success: false,
        error: 'create_failed',
        message: 'Could not create directory: Permission denied'
      });
    }

    return res.status(500).json({
      success: false,
      error: 'create_failed',
      message: error.message || 'Failed to create project'
    });
  }
});

// Remove or Delete a project
// Without ?deleteFiles=true: removes from projects.json only (files preserved on disk)
// With ?deleteFiles=true: deletes directory from disk AND removes from projects.json
router.delete('/api/projects/:project_id', async (req, res) => {
  const { project_id: projectId } = req.params;
  const deleteFiles = req.query.deleteFiles === 'true';

  // Validate project exists via direct lookup (do NOT use getProjectConfig - it falls back to root-session)
  const project = projectStore[projectId];
  if (!project) {
    return res.status(404).json({
      success: false,
      error: 'not_found',
      message: `Project '${projectId}' not found`
    });
  }

  // Guard: cannot remove root project
  if (project.relative_path === null) {
    return res.status(400).json({
      success: false,
      error: 'validation_error',
      message: 'Cannot remove or delete the root project'
    });
  }

  // The same guard as its settings: a session another Clarity server on
  // this machine runs owns the project - and its folder - until it ends.
  const runner = heldElsewhere(project.working_dir);
  if (runner) {
    console.log(`[API] Project '${projectId}' not ${deleteFiles ? 'deleted' : 'removed'}: Clarity ${runner.role} on port ${runner.port} runs it`);
    return res.status(409).json({ success: false, error: 'in_use_elsewhere', in_use_elsewhere: runner, message: changeItThereMessage(runner) });
  }

  const rootFolder = projectsRoot();
  if (!rootFolder) {
    return res.status(500).json({
      success: false,
      error: 'server_error',
      message: 'PROJECTS_ROOT not configured on server'
    });
  }

  const configPath = path.join(rootFolder, 'projects.json');
  let fileError = null;
  let filesDeleted = false;

  // Step 1: If deleteFiles requested, attempt directory deletion first
  if (deleteFiles && project.working_dir) {
    // Security: the folder must be inside the projects root - by path segments, so
    // a sibling such as C:\Projects-old is refused (path traversal guard). The
    // root itself is refused just below, with its own message.
    if (!isInsideFolder(project.working_dir, rootFolder)) {
      return res.status(400).json({
        success: false,
        error: 'security_error',
        message: 'Cannot delete: project directory is outside root folder'
      });
    }

    // Don't delete if working_dir IS the root folder
    if (!isInsideFolder(project.working_dir, rootFolder, { allowSame: false })) {
      return res.status(400).json({
        success: false,
        error: 'validation_error',
        message: 'Cannot delete the root directory'
      });
    }

    try {
      if (fs.existsSync(project.working_dir)) {
        // force: true handles read-only files (e.g. .git/objects on Windows)
        // maxRetries + retryDelay handle transient EBUSY locks on Windows
        await rm(project.working_dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        console.log(`[API] Deleted directory: ${project.working_dir}`);
        filesDeleted = true;
      } else {
        console.log(`[API] Directory not found (already removed): ${project.working_dir}`);
        filesDeleted = true; // Directory already gone, consider it success
      }
    } catch (fileDeleteError) {
      // File deletion failed, but we still proceed to remove from projects.json
      console.error(`[API] Failed to delete directory ${project.working_dir}:`, fileDeleteError);
      fileError = fileDeleteError.message || 'Failed to delete project directory';
    }
  }

  // Step 2: Always remove from projects.json (even if file deletion failed)
  try {
    await inProjectWrites(async () => {
      const config = JSON.parse(stripBom(await readFile(configPath, 'utf-8')));
      config.projects = config.projects.filter(p => p.project_id !== projectId);
      writeProjectsFile(configPath, config);
    });
    console.log(`[API] Removed project from projects.json: ${projectId}`);

    // Reload projectStore
    loadProjectsFromConfig();
    forgetProjectSessions(projectId);   // off the list for good: nothing to start again
    // Recorded with the name it had (it is gone from the list now).
    recordControl(deleteFiles ? 'project-delete' : 'project-remove', callerFromRequest(req), { project_id: projectId, project_name: project.name, files_deleted: !!filesDeleted });

    // Build response
    const response = {
      success: true,
      message: deleteFiles
        ? (filesDeleted ? `Project '${projectId}' deleted (files removed)` : `Project '${projectId}' removed from list (file deletion failed)`)
        : `Project '${projectId}' removed (files preserved)`,
      files_deleted: filesDeleted
    };

    if (fileError) {
      response.file_error = fileError;
    }

    res.json(response);

  } catch (error) {
    console.error('[API] Failed to update projects.json:', error);
    return res.status(500).json({
      success: false,
      error: 'config_error',
      message: error.message || 'Failed to update project configuration'
    });
  }
});

// ARCHIVE AND RESTORE (#110). Archiving takes a project off the list and keeps
// everything else: its folder, its conversation, and its settings and group,
// in projects.json's "archived" list. Restoring puts it back as it was, and
// its next session resumes the conversation in that folder. No one edits
// projects.json by hand, and every change goes through the one write queue.

/** Archived projects, newest first; ?name= finds them by name (any part, any case). */
router.get('/api/archived-projects', async (req, res) => {
  const rootFolder = projectsRoot();
  const configPath = rootFolder ? path.join(rootFolder, 'projects.json') : null;
  let archived = [];
  try {
    if (configPath && fs.existsSync(configPath)) archived = JSON.parse(stripBom(await readFile(configPath, 'utf-8'))).archived || [];
  } catch (e) {
    return res.status(500).json({ success: false, error: 'server_error', message: e.message });
  }
  const want = typeof req.query.name === 'string' ? req.query.name.trim().toLowerCase() : '';
  const list = archived
    .filter(p => !want || String(p.name || '').toLowerCase().includes(want))
    .sort((a, b) => String(b.archived_at || '').localeCompare(String(a.archived_at || '')));
  res.json({ success: true, projects: list });
});

router.post('/api/projects/:project_id/archive', async (req, res) => {
  const { project_id: projectId } = req.params;
  const project = projectStore[projectId];
  if (!project) return res.status(404).json({ success: false, error: 'not_found', message: `Project '${projectId}' not found` });
  if (project.relative_path === null) return res.status(400).json({ success: false, error: 'validation_error', message: 'Cannot archive the root project' });
  if (Object.values(projectStore).some(p => p.group_with === projectId)) {
    return res.status(409).json({ success: false, error: 'leads_group', message: `'${project.name}' leads a group: take its projects out of the group first` });
  }
  const runner = heldElsewhere(project.working_dir);
  if (runner) return res.status(409).json({ success: false, error: 'in_use_elsewhere', in_use_elsewhere: runner, message: changeItThereMessage(runner) });
  const rootFolder = projectsRoot();
  if (!rootFolder) return res.status(500).json({ success: false, error: 'server_error', message: 'PROJECTS_ROOT not configured on server' });
  const configPath = path.join(rootFolder, 'projects.json');
  try {
    let found = false;
    await inProjectWrites(async () => {
      const config = JSON.parse(stripBom(await readFile(configPath, 'utf-8')));
      const entry = (config.projects || []).find(p => p.project_id === projectId);
      if (!entry) return;
      found = true;
      config.projects = config.projects.filter(p => p.project_id !== projectId);
      config.archived = (config.archived || []).filter(p => p.project_id !== projectId).concat({ ...entry, archived_at: new Date().toISOString() });
      writeProjectsFile(configPath, config);
    });
    if (!found) return res.status(409).json({ success: false, error: 'not_in_config', message: `Project '${projectId}' is not an entry in projects.json and cannot be archived` });
    // Its session ends: the project is off the list. The conversation stays in its folder.
    // Only its own: another project may share the folder.
    const stopped = sessionStopper?.({ project_id: projectId }) ?? 0;
    loadProjectsFromConfig();
    recordControl('project-archive', callerFromRequest(req), { project_id: projectId });
    console.log(`[PROJECTS] Archived "${project.name}" (${projectId})${stopped ? `, its session stopped` : ''}`);
    res.json({ success: true, project_id: projectId });
  } catch (error) {
    console.error(`[API] Failed to archive '${projectId}':`, error);
    res.status(500).json({ success: false, error: 'archive_failed', message: error.message || 'Failed to archive project' });
  }
});

router.post('/api/projects/:project_id/restore', async (req, res) => {
  const { project_id: projectId } = req.params;
  if (projectStore[projectId]) return res.status(409).json({ success: false, error: 'project_exists', message: `Project '${projectId}' is on the list already` });
  const rootFolder = projectsRoot();
  if (!rootFolder) return res.status(500).json({ success: false, error: 'server_error', message: 'PROJECTS_ROOT not configured on server' });
  const configPath = path.join(rootFolder, 'projects.json');
  try {
    let refused = null;
    await inProjectWrites(async () => {
      const config = JSON.parse(stripBom(await readFile(configPath, 'utf-8')));
      const entry = (config.archived || []).find(p => p.project_id === projectId);
      if (!entry) { refused = [404, 'not_found', `No archived project with id '${projectId}'`]; return; }
      if ((config.projects || []).some(p => p.project_id === projectId)) {
        refused = [409, 'project_exists', `Project '${projectId}' is on the list already`]; return;
      }
      if ((config.projects || []).some(p => String(p.name).toLowerCase() === String(entry.name).toLowerCase())) {
        refused = [409, 'project_exists', `A project named '${entry.name}' is on the list already`]; return;
      }
      // Two projects in one folder would both resume its latest conversation,
      // unless both keep to their own (continue: false), as a shared folder must.
      const folderOf = (rel) => String(rel || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      const sharing = (config.projects || []).find(p => p.relative_path != null && folderOf(p.relative_path) === folderOf(entry.relative_path)
        && !(p.continue === false && entry.continue === false));
      if (sharing) {
        refused = [409, 'folder_in_use', `Its folder '${entry.relative_path}' is used by '${sharing.name}' now`]; return;
      }
      if (!fs.existsSync(path.join(rootFolder, entry.relative_path || ''))) {
        refused = [409, 'folder_missing', `Its folder '${entry.relative_path}' is gone`]; return;
      }
      const { archived_at: _archivedAt, ...restored } = entry;
      // Its group comes back only while its lead is still a lead it can join.
      const lead = restored.group_with ? (config.projects || []).find(p => p.project_id === restored.group_with) : null;
      if (restored.group_with && (!lead || lead.group_with)) delete restored.group_with;
      config.archived = config.archived.filter(p => p.project_id !== projectId);
      if (!config.archived.length) delete config.archived;
      config.projects = (config.projects || []).concat(restored);
      writeProjectsFile(configPath, config);
    });
    if (refused) return res.status(refused[0]).json({ success: false, error: refused[1], message: refused[2] });
    loadProjectsFromConfig();
    recordControl('project-restore', callerFromRequest(req), { project_id: projectId });
    console.log(`[PROJECTS] Restored "${projectStore[projectId]?.name || projectId}" (${projectId})`);
    res.json({ success: true, project: forPage(projectStore[projectId]) });
  } catch (error) {
    console.error(`[API] Failed to restore '${projectId}':`, error);
    res.status(500).json({ success: false, error: 'restore_failed', message: error.message || 'Failed to restore project' });
  }
});

export default router;
