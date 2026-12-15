/**
 * Logging System Constants
 *
 * Defines categories, levels, and subblocks for the unified logging system.
 * Used by both console commands and logger implementation.
 */

// ============================================================================
// LOG LEVELS (Map to browser console methods)
// ============================================================================

export const LOG_LEVELS = {
  ERROR: 0,  // console.error() - Critical failures (always visible)
  WARN: 1,   // console.warn() - Non-fatal issues (visible by default)
  INFO: 2,   // console.info() - High-level operations (filter: Info)
  LOG: 3,    // console.log() - Normal debug output (filter: Verbose)
  DEBUG: 4   // console.debug() - Very detailed internal state (filter: Verbose)
};

export const LOG_LEVEL_NAMES = {
  0: 'ERROR',
  1: 'WARN',
  2: 'INFO',
  3: 'LOG',
  4: 'DEBUG'
};

// ============================================================================
// LOG CATEGORIES (23 major categories)
// ============================================================================

export const LOG_CATEGORIES = {
  // === INFRASTRUCTURE & NETWORKING ===
  CONNECTION: 'connection',
  SESSION_LIFECYCLE: 'session_lifecycle',
  ROOM_MANAGEMENT: 'room_management',
  SERVER_INFRASTRUCTURE: 'server_infrastructure',

  // === MESSAGE & DATA FLOW ===
  MESSAGE_PIPELINE: 'message_pipeline',
  MESSAGE_MANAGEMENT: 'message_management',
  STREAM_PARSING: 'stream_parsing',
  HISTORY_LOADING: 'history_loading',
  COMPACTION: 'compaction',

  // === CORE ORCHESTRATION ===
  ORCHESTRATOR: 'orchestrator',
  API_PROXY: 'api_proxy',
  TOOL_EXECUTION: 'tool_execution',

  // === USER INTERFACE ===
  APP_LIFECYCLE: 'app_lifecycle',
  RENDERING: 'rendering',
  FOCUS_NAV: 'focus_nav',
  EDITOR: 'editor',

  // === ACCESSIBILITY & MEDIA ===
  A11Y_ANNOUNCE: 'a11y_announce',
  TTS_VOICE: 'tts_voice',
  VOICE_SYNTHESIS: 'voice_synthesis',  // speak() callback config lookup
  IMAGE_PROCESSING: 'image_processing',

  // === CONFIGURATION & STATE ===
  CONFIG: 'config',
  PROJECT_MANAGEMENT: 'project_management',
  STATE_PERSISTENCE: 'state_persistence',

  // === ERRORS (ALWAYS ENABLED) ===
  ERRORS: 'errors'
};

// ============================================================================
// SUBBLOCKS (Granular control within categories)
// ============================================================================

export const LOG_SUBBLOCKS = {
  // CONNECTION
  'connection.socket_events': 'Socket connect/disconnect/reconnect events',
  'connection.tcp_keepalive': 'TCP keepalive probe status',
  'connection.network_state': 'Browser online/offline detection',
  'connection.wake_detection': 'Page visibility, sleep/wake handling',

  // SESSION_LIFECYCLE
  'session_lifecycle.start_stop': 'Session start and stop operations',
  'session_lifecycle.model_switch': 'Model switching flow',
  'session_lifecycle.restart': 'Session restart logic',
  'session_lifecycle.metadata': 'Session metadata storage/retrieval',

  // ROOM_MANAGEMENT
  'room_management.join': 'Project room join operations',
  'room_management.leave': 'Project room leave operations',
  'room_management.routing': 'Event routing to correct project rooms',

  // MESSAGE_PIPELINE
  'message_pipeline.send': 'Outgoing user messages to Claude',
  'message_pipeline.receive': 'Incoming Claude responses',
  'message_pipeline.normalize': 'Message normalization',
  'message_pipeline.deduplicate': 'Duplicate message filtering',
  'message_pipeline.optimistic': 'Optimistic UI updates',

  // STREAM_PARSING
  'stream_parsing.content_blocks': 'Content block start/delta/stop events',
  'stream_parsing.tool_calls': 'Tool call parsing and execution',
  'stream_parsing.tool_results': 'Tool result processing',
  'stream_parsing.thinking': 'Thinking block extraction',
  'stream_parsing.todo': 'TODO list detection from TodoWrite tool',
  'stream_parsing.lifecycle': 'Parser instance creation/processing/completion',

  // HISTORY_LOADING
  'history_loading.fetch': 'History fetch operations',
  'history_loading.replay': 'History event replay',
  'history_loading.complete': 'History load completion signal',

  // COMPACTION
  'compaction.state': 'Compaction start/end state changes',

  // RENDERING
  'rendering.message_list': 'MessageList component updates',
  'rendering.auto_scroll': 'Auto-scroll behavior and blocking',
  'rendering.component_lifecycle': 'Component mount/unmount events',

  // FOCUS_NAV
  'focus_nav.keyboard': 'Keyboard shortcut handling',
  'focus_nav.auto_focus': 'Auto-focus behavior',
  'focus_nav.sidebar': 'Sidebar focus and overlay toggling',

  // EDITOR
  'editor.markdown': 'Markdown insertion operations',
  'editor.state': 'Lexical editor state changes',

  // A11Y_ANNOUNCE
  'a11y_announce.live_region': 'ARIA live region updates',
  'a11y_announce.message_type': 'Message type determination for announcements',
  'a11y_announce.dedup': 'Announcement deduplication',
  'a11y_announce.visibility': 'Visibility-based announcement filtering',

  // TTS_VOICE
  'tts_voice.engine_routing': 'TTS engine selection',
  'tts_voice.audio_context': 'AudioContext initialization and state',
  'tts_voice.chunk_scheduling': 'Audio chunk scheduling and timing',
  'tts_voice.voice_loading': 'Voice list loading and availability',
  'tts_voice.stream_generation': 'Kokoro stream generation (VERY VERBOSE)',
  'tts_voice.playback': 'Playback start/stop/complete events',

  // IMAGE_PROCESSING
  'image_processing.paste': 'Image paste handling',
  'image_processing.resize': 'Image resizing operations',
  'image_processing.base64': 'Base64 encoding and conversion',

  // ORCHESTRATOR
  'orchestrator.initialization': 'Orchestrator startup and configuration',
  'orchestrator.state_transitions': 'State machine transitions',
  'orchestrator.tool_lifecycle': 'Tool registration, execution, completion',
  'orchestrator.api_compliance': 'API validation, error classification',
  'orchestrator.retry_logic': 'Retry manager, backoff delays',
  'orchestrator.cleanup': 'Resource cleanup, memory management',

  // API_PROXY
  'api_proxy.request_analysis': 'Request size, parameter analysis',
  'api_proxy.streaming': 'Stream chunks, SSE events',
  'api_proxy.response_handling': 'Response completion, error handling',
  'api_proxy.rate_limiting': 'Rate limit detection, backoff',

  // MESSAGE_MANAGEMENT
  'message_mgmt.creation': 'Message creation, multimodal assembly',
  'message_mgmt.validation': 'API validation errors, schema compliance',
  'message_mgmt.tool_tracking': 'Tool result association, tracking',
  'message_mgmt.memory': 'Memory usage reports, cleanup',

  // TOOL_EXECUTION
  'tool_execution.read_file': 'File read requests and results',
  'tool_execution.write_file': 'File write operations',
  'tool_execution.search': 'File search, grep operations',
  'tool_execution.delete': 'File deletion operations',
  'tool_execution.other': 'Other tool operations',

  // SERVER_INFRASTRUCTURE
  'server.startup': 'HTTP server start, port binding',
  'server.config': 'Configuration loading, SSL cert generation',
  'server.routes': 'Route registration, middleware setup',

  // PROJECT_MANAGEMENT
  'project_mgmt.loading': 'Project list fetching',
  'project_mgmt.switching': 'Project context switching',
  'project_mgmt.config': 'Project configuration loading',

  // STATE_PERSISTENCE
  'state.global': 'Global state save/load operations',
  'state.session': 'Session state persistence',

  // APP_LIFECYCLE
  'app.initialization': 'App startup, service worker registration',
  'app.routing': 'Route changes, navigation',
  'app.global_events': 'Window events, keyboard shortcuts',
  'app.lifecycle': 'Component mount/unmount, state updates',

  // ERRORS
  'errors.connection': 'Socket connection and network errors',
  'errors.session': 'Session operation errors',
  'errors.tts': 'TTS/voice synthesis errors',
  'errors.parsing': 'Stream parsing and message normalization errors',
  'errors.image': 'Image processing errors',
  'errors.tools': 'Tool execution errors',
  'errors.api': 'API request/response errors',
  'errors.general': 'Uncategorized errors'
};
