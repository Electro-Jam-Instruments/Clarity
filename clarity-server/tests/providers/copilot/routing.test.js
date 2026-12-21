/**
 * Project Routing Tests
 *
 * Tests that:
 * 1. CopilotProvider is wired into the server startup
 * 2. Unified handlers are attached on /unified namespace
 * 3. Project config supports session_type ('claude', 'copilot', 'grok', 'codex')
 * 4. API responses include session_type per project
 * 5. GrokProvider is wired and routed for grok- session ids
 */

import { jest } from '@jest/globals';
import { EventEmitter } from 'events';

// =============================================
// Server wiring tests
// =============================================

describe('Server wiring - CopilotProvider integration', () => {
  it('should import CopilotProvider without errors', async () => {
    const { CopilotProvider } = await import('../../fixtures/copilotPlugin.js');
    expect(CopilotProvider).toBeDefined();
    expect(typeof CopilotProvider).toBe('function');
  });

  it('should import attachUnifiedHandlers without errors', async () => {
    const { attachUnifiedHandlers } = await import('../../../lib/socket/unified-handlers.js');
    expect(attachUnifiedHandlers).toBeDefined();
    expect(typeof attachUnifiedHandlers).toBe('function');
  });

  it('should create CopilotProvider instance successfully', async () => {
    const { CopilotProvider } = await import('../../fixtures/copilotPlugin.js');
    const provider = new CopilotProvider();

    expect(provider).toBeInstanceOf(EventEmitter);
    expect(provider.sessions).toBeInstanceOf(Map);
    expect(typeof provider.startSession).toBe('function');
    expect(typeof provider.sendPrompt).toBe('function');
    expect(typeof provider.stopSession).toBe('function');
    expect(typeof provider.hasSession).toBe('function');
    expect(typeof provider.getEventBuffer).toBe('function');
  });

  it('should attach unified handlers to /unified namespace', async () => {
    const { attachUnifiedHandlers } = await import('../../../lib/socket/unified-handlers.js');
    const { CopilotProvider } = await import('../../fixtures/copilotPlugin.js');

    const provider = new CopilotProvider();

    // Mock Socket.IO server
    const namespaceHandlers = {};
    const namespace = {
      on: jest.fn((event, handler) => {
        namespaceHandlers[event] = handler;
      }),
      to: jest.fn(() => ({ emit: jest.fn(), socketsLeave: jest.fn() })),
      _handlers: namespaceHandlers
    };

    const io = {
      of: jest.fn(() => namespace)
    };

    const result = attachUnifiedHandlers(io, { copilot: provider });

    // Should create /unified namespace
    expect(io.of).toHaveBeenCalledWith('/unified');

    // Should register connection handler
    expect(namespace.on).toHaveBeenCalledWith('connection', expect.any(Function));

    // Should return the namespace
    expect(result).toBe(namespace);
  });

  it('server.js should have CopilotProvider and GrokProvider wiring', async () => {
    // Verify the import exists in server.js by reading the file
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');

    const __filename = fileURLToPath(import.meta.url);
    const serverPath = path.default.resolve(path.default.dirname(__filename), '../../../lib/server.js');
    const serverContent = fs.default.readFileSync(serverPath, 'utf-8');

    // Check ACP provider imports. Copilot, Codex and Grok are shipped plugins: their
    // providers come from the plugin loader, beside any installed plugin's.
    expect(serverContent).not.toContain('CopilotProvider');
    expect(serverContent).not.toContain('GrokProvider');
    expect(serverContent).not.toContain('CodexProvider');

    // Check attachUnifiedHandlers import
    // (resumeAcpSession rides along: the restore after a restart.)
    expect(serverContent).toContain("import { attachUnifiedHandlers, resumeAcpSession } from './socket/unified-handlers.js'");

    // Check instantiation.
    expect(serverContent).toContain('...(await createPluginProviders())');

    // FENCE UPDATED DELIBERATELY (2026-09-07, 017 C2): attachUnifiedHandlers took
    // positional providers — `(io, copilotProvider, grokProvider)` — which made a
    // third agent a third argument and a caller passing them out of order a
    // silent mis-wiring. It now takes a map whose KEYS ARE SESSION TYPES.
    expect(serverContent).toContain('attachUnifiedHandlers(io, acpProviders)');
  });
});

describe('Server wiring - GrokProvider integration', () => {
  it('should import GrokProvider without errors', async () => {
    const { GrokProvider } = await import('../../fixtures/grokPlugin.js');
    expect(GrokProvider).toBeDefined();
    expect(typeof GrokProvider).toBe('function');
  });

  it('should create GrokProvider instance successfully', async () => {
    const { GrokProvider } = await import('../../fixtures/grokPlugin.js');
    const provider = new GrokProvider();
    expect(provider).toBeInstanceOf(EventEmitter);
    expect(provider.sessions).toBeInstanceOf(Map);
    expect(typeof provider.startSession).toBe('function');
    expect(typeof provider.sendPrompt).toBe('function');
    expect(typeof provider.hasResumableSession).toBe('function');
    expect(provider.hasResumableSession('/x')).toBe(false);
  });
});

// =============================================
// Project session_type tests
// =============================================

describe('Project config - session_type field', () => {
  it('projects.js should support session_type from config', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');

    const __filename = fileURLToPath(import.meta.url);
    const projectsPath = path.default.resolve(path.default.dirname(__filename), '../../../lib/routes/projects.js');
    const projectsContent = fs.default.readFileSync(projectsPath, 'utf-8');

    // Should read session_type from project definition with 'claude' default
    expect(projectsContent).toContain("projectDef.session_type || 'claude'");
    expect(projectsContent).toContain('session_type: sessionType');
  });

  it('session_type should default to claude when not specified', () => {
    // Simulate what projects.js does when loading a project without session_type
    const projectDef = {
      project_id: 'test-project',
      name: 'Test Project',
      relative_path: 'test'
    };

    const sessionType = projectDef.session_type || 'claude';
    expect(sessionType).toBe('claude');
  });

  it('session_type should be copilot when specified', () => {
    const projectDef = {
      project_id: 'copilot-project',
      name: 'Copilot Project',
      relative_path: 'copilot-test',
      session_type: 'copilot'
    };

    const sessionType = projectDef.session_type || 'claude';
    expect(sessionType).toBe('copilot');
  });

  it('session_type should be grok when specified', () => {
    const projectDef = {
      project_id: 'grok-project',
      name: 'Grok Project',
      relative_path: 'grok-test',
      session_type: 'grok'
    };

    const sessionType = projectDef.session_type || 'claude';
    expect(sessionType).toBe('grok');
  });

  it('session_type should preserve claude when explicitly set', () => {
    const projectDef = {
      project_id: 'cli-project',
      name: 'CLI Project',
      relative_path: 'cli-test',
      session_type: 'claude'
    };

    const sessionType = projectDef.session_type || 'claude';
    expect(sessionType).toBe('claude');
  });

  it('projectSchema should list every ACP agent as a valid session_type', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const __filename = fileURLToPath(import.meta.url);
    const schemaPath = path.default.resolve(
      path.default.dirname(__filename),
      '../../../../shared/config/projectSchema.js'
    );
    const content = fs.default.readFileSync(schemaPath, 'utf-8');
    // FENCE UPDATED DELIBERATELY (2026-09-07, 017 C2): 'codex' added; 'gemini'
    // was added (2026-11-04) and removed again (2026-11-12). This pins
    // the SCHEMA, which is what writes the self-documenting _doc block into
    // projects.json — a session_type the router accepts but the schema omits
    // would be undiscoverable to anyone reading the file.
    expect(content).toMatch(/values:\s*\[\s*'claude',\s*'copilot',\s*'grok',\s*'codex'\s*\]/);
  });
});

describe('Provider routing by sessionId / session_type', () => {
  it('resolveAcpProject takes the agent and folder from the PROJECT, by id', async () => {
    // FENCE UPDATED DELIBERATELY (2026-11-13): this was selectAcpTypeForStart,
    // which routed on the type the CLIENT declared and read launch settings by
    // the folder the client named. Both now come from projects.json by id.
    const { resolveAcpProject } = await import('../../../lib/socket/unified-handlers.js');
    const { projectStore } = await import('../../../lib/routes/projects.js');
    const { serverIdentity } = await import('../../../lib/serverIdentity.js');
    const key = (raw) => `${serverIdentity().server_id}:${raw}`;
    const providers = { copilot: { name: 'copilot' }, grok: { name: 'grok' }, codex: { name: 'codex' } };
    projectStore['route-g'] = { project_id: 'route-g', working_dir: 'C:/g', session_type: 'grok' };
    projectStore['route-x'] = { project_id: 'route-x', working_dir: 'C:/x', session_type: 'codex', always_approve: false };
    try {
      expect(resolveAcpProject(key('route-g'), providers)).toMatchObject({ ok: true, acpType: 'grok', working_dir: 'C:/g' });
      expect(resolveAcpProject(key('route-x'), providers)).toMatchObject({ ok: true, acpType: 'codex', launch: { alwaysApprove: false } });
      expect(resolveAcpProject(key('nope'), providers)).toEqual({ ok: false, error: `Unknown project: ${key('nope')}` });
      // Named only under THIS server's id: a bare id or another server's key is unknown here.
      expect(resolveAcpProject('route-g', providers).ok).toBe(false);
      expect(resolveAcpProject('elsewhere:route-g', providers).ok).toBe(false);
    } finally {
      delete projectStore['route-g'];
      delete projectStore['route-x'];
    }
  });

  it('resolveAcpProject refuses a project whose agent is not a registered ACP agent', async () => {
    // It used to fall back to Copilot - a Claude Code project, restrictions and
    // all, would have started as Copilot with every request approved.
    const { resolveAcpProject } = await import('../../../lib/socket/unified-handlers.js');
    const { projectStore } = await import('../../../lib/routes/projects.js');
    const { serverIdentity } = await import('../../../lib/serverIdentity.js');
    const key = (raw) => `${serverIdentity().server_id}:${raw}`;
    const providers = { copilot: { name: 'copilot' } }; // grok/codex not installed
    projectStore['route-c'] = { project_id: 'route-c', working_dir: 'C:/c', session_type: 'claude' };
    projectStore['route-g'] = { project_id: 'route-g', working_dir: 'C:/g', session_type: 'grok' };
    projectStore['route-bad'] = { project_id: 'route-bad', working_dir: 'C:/b', session_type: 'copilot', launch_error: 'always_approve must be true or false' };
    try {
      expect(resolveAcpProject(key('route-c'), providers).ok).toBe(false);
      expect(resolveAcpProject(key('route-g'), providers).ok).toBe(false);
      expect(resolveAcpProject(key('route-bad'), providers)).toMatchObject({ ok: false, error: expect.stringMatching(/will not start/) });
    } finally {
      delete projectStore['route-c'];
      delete projectStore['route-g'];
      delete projectStore['route-bad'];
    }
  });

  it('providerForSession prefers the provider that owns the session', async () => {
    const { providerForSession } = await import('../../../lib/socket/unified-handlers.js');
    const copilot = { hasSession: (id) => id === 'copilot-1' };
    const grok = { hasSession: (id) => id === 'grok-1' };
    const codex = { hasSession: (id) => id === 'codex-1' };
    const providers = { copilot, grok, codex };
    expect(providerForSession('grok-1', providers)).toBe(grok);
    expect(providerForSession('copilot-1', providers)).toBe(copilot);
    expect(providerForSession('codex-1', providers)).toBe(codex);
    // Not started yet: routed by the type prefix the SERVER minted into the name.
    expect(providerForSession('grok-not-started', providers)).toBe(grok);
    expect(providerForSession('codex-not-started', providers)).toBe(codex);
    // An id belonging to nobody resolves to the DEFAULT provider, not null —
    // callers check hasSession themselves and rely on getting an object.
    expect(providerForSession('unknown-thing', providers)).toBe(copilot);
  });

  it('providerForSession routes a not-started plugin session whose type holds dashes', async () => {
    const { providerForSession } = await import('../../../lib/socket/unified-handlers.js');
    const { registerSessionType } = await import('../../../../shared/config/sessionTypes.js');
    registerSessionType({ id: 'route-agent', display_name: 'Route Agent' });
    registerSessionType({ id: 'route-agent-two', display_name: 'Route Agent Two' });
    const nobody = { hasSession: () => false };
    const providers = { copilot: { ...nobody }, 'route-agent': { ...nobody }, 'route-agent-two': { ...nobody } };
    expect(providerForSession('route-agent-5f0c2b1e-0000-4000-8000-000000000000', providers)).toBe(providers['route-agent']);
    expect(providerForSession('route-agent-two-5f0c2b1e-0000-4000-8000-000000000000', providers)).toBe(providers['route-agent-two']);
  });
});

// =============================================
// End-to-end: CopilotProvider + Unified handlers integration
// =============================================

describe('CopilotProvider + Unified handlers integration', () => {
  let provider;
  let io;
  let namespace;

  beforeEach(async () => {
    const { CopilotProvider } = await import('../../fixtures/copilotPlugin.js');
    const { attachUnifiedHandlers } = await import('../../../lib/socket/unified-handlers.js');

    provider = new CopilotProvider({ idleTimeout: 60000 });

    // Build mock IO
    const namespaceHandlers = {};
    const emitted = [];
    namespace = {
      on: jest.fn((event, handler) => {
        namespaceHandlers[event] = handler;
      }),
      to: jest.fn((room) => ({
        emit: jest.fn((event, data) => {
          emitted.push({ room, event, data });
        }),
        socketsLeave: jest.fn()
      })),
      _emitted: emitted,
      _handlers: namespaceHandlers
    };

    io = {
      of: jest.fn(() => namespace)
    };

    attachUnifiedHandlers(io, { copilot: provider });
  });

  afterEach(() => {
    provider.stopAll();
  });

  it('should broadcast session-started events to unified namespace', () => {
    // Simulate provider emitting session-started
    provider.emit('session-started', {
      session_id: 'test-1',
      working_dir: '/project'
    });

    expect(namespace.to).toHaveBeenCalledWith('unified-test-1');
  });

  it('should broadcast session-output events as unified:message', () => {
    provider.emit('session-output', {
      session_id: 'test-1',
      event: {
        id: 'msg-1',
        primary_category: 'ASSISTANT',
        secondary_type: 'assistant_text',
        text_content: 'Hello!'
      }
    });

    expect(namespace.to).toHaveBeenCalledWith('unified-test-1');
  });

  it('should broadcast session-ended events', () => {
    provider.emit('session-ended', {
      session_id: 'test-1',
      stop_reason: 'end_turn'
    });

    expect(namespace.to).toHaveBeenCalledWith('unified-test-1');
  });

  it('should broadcast session-error events', () => {
    provider.emit('session-error', {
      session_id: 'test-1',
      error: 'Something went wrong'
    });

    expect(namespace.to).toHaveBeenCalledWith('unified-test-1');
  });
});

// =============================================
// Session type routing logic
// =============================================

describe('Session type routing logic', () => {
  it('claude session type should use default Claude Code path', () => {
    const project = {
      project_id: 'my-project',
      session_type: 'claude',
      working_dir: '/project'
    };

    // CLI projects use the existing Claude Code session (default namespace)
    expect(project.session_type).toBe('claude');
    expect(project.session_type !== 'copilot').toBe(true);
  });

  it('copilot session type should use unified path', () => {
    const project = {
      project_id: 'copilot-project',
      session_type: 'copilot',
      working_dir: '/project'
    };

    // Copilot projects use the /unified namespace
    expect(project.session_type).toBe('copilot');
    expect(project.session_type === 'copilot').toBe(true);
  });

  it('should determine correct namespace based on session_type', async () => {
    // Uses the SHARED predicate rather than a copy of the rule written inline.
    // The inline copy here was `=== 'copilot' || === 'grok'` — the same two-way
    // test that existed in a dozen other places, so this test would have kept
    // passing while the app it describes had stopped matching it.
    const { isAcpSessionType } = await import('../../../../shared/config/sessionTypes.js');
    const getNamespace = (sessionType) => (isAcpSessionType(sessionType) ? '/unified' : '/');

    expect(getNamespace('claude')).toBe('/');
    expect(getNamespace('copilot')).toBe('/unified');
    expect(getNamespace('grok')).toBe('/unified');
    expect(getNamespace('codex')).toBe('/unified');
    expect(getNamespace(undefined)).toBe('/');
  });

  it('mixed project list should route correctly', () => {
    const projects = [
      { project_id: 'proj-1', session_type: 'claude' },
      { project_id: 'proj-2', session_type: 'copilot' },
      { project_id: 'proj-3', session_type: 'claude' },
      { project_id: 'proj-4', session_type: 'copilot' }
    ];

    const cliProjects = projects.filter(p => p.session_type === 'claude');
    const copilotProjects = projects.filter(p => p.session_type === 'copilot');

    expect(cliProjects).toHaveLength(2);
    expect(copilotProjects).toHaveLength(2);
    expect(cliProjects.map(p => p.project_id)).toEqual(['proj-1', 'proj-3']);
    expect(copilotProjects.map(p => p.project_id)).toEqual(['proj-2', 'proj-4']);
  });
});
