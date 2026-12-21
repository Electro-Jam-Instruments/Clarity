# Logging System

Category-based logging system with runtime configuration for debugging and development.

## Quick Start

The logger is automatically loaded when the app starts and exposed to `window.logger` and `window.logPresets`.

### Using Presets (Recommended)

Open the browser console and use a preset for your debugging scenario:

```javascript
// TTS/Voice debugging
logPresets.ttsDebug()

// Message flow issues
logPresets.messageFlow()

// Connection problems
logPresets.connectionDebug()

// Orchestrator/tool issues
logPresets.orchestratorDebug()

// UI/rendering issues
logPresets.uiDebug()

// Server/backend issues
logPresets.serverDebug()

// Accessibility issues
logPresets.accessibilityDebug()

// Stream parsing issues
logPresets.streamParsingDebug()

// Infrastructure only
logPresets.infrastructureOnly()

// Quiet mode (errors only)
logPresets.quiet()

// Everything (maximum verbosity)
logPresets.verbose()

// List all presets
logPresets.list()
```

### Manual Control

```javascript
// Enable/disable categories
logger.setCategory(LOG_CATEGORIES.TTS_VOICE, true)
logger.setCategory(LOG_CATEGORIES.MESSAGE_PIPELINE, false)

// Set log level (0=ERROR, 1=WARN, 2=INFO, 3=LOG, 4=DEBUG)
logger.setLevel(LOG_LEVELS.DEBUG)  // Show everything
logger.setLevel(LOG_LEVELS.INFO)   // Show INFO and above
logger.setLevel(LOG_LEVELS.ERROR)  // Show errors only

// Enable/disable subblocks
logger.setSubblock('tts_voice.chunk_scheduling', false)  // Too noisy
logger.setSubblock('stream_parsing.content_blocks', true)

// View current configuration
logger.printConfig()

// Reset to defaults
logger.resetConfig()
```

## Categories

### Infrastructure & Networking
- `connection` - Socket lifecycle, reconnection
- `session_lifecycle` - Session start/stop/restart
- `room_management` - Multi-project room joins
- `server_infrastructure` - HTTP server, routes

### Message & Data Flow
- `message_pipeline` - Send/receive, normalization
- `message_management` - Unified message manager
- `stream_parsing` - Content blocks, tool execution
- `history_loading` - Conversation recovery
- `compaction` - Conversation compaction

### Core Orchestration
- `orchestrator` - Tool lifecycle, state machine
- `api_proxy` - Claude API requests, streaming
- `tool_execution` - File operations, tools

### User Interface
- `app_lifecycle` - App initialization, routing
- `rendering` - Message list updates, auto-scroll
- `focus_nav` - Keyboard shortcuts, focus
- `editor` - Lexical editor operations

### Accessibility & Media
- `a11y_announce` - Screen reader announcements
- `tts_voice` - Audio synthesis, voice loading
- `image_processing` - Image resize, base64

### Configuration & State
- `project_management` - Project loading, switching
- `state_persistence` - Global state, localStorage

### Errors
- `errors` - All error handling (always enabled)

## Log Levels

Browser console filter integration:

| Level | Method | Chrome Filter | Usage |
|-------|--------|---------------|-------|
| ERROR | `console.error()` | Always visible | Critical failures |
| WARN | `console.warn()` | Default | Non-fatal issues |
| INFO | `console.info()` | "Info" filter | High-level operations |
| LOG | `console.log()` | "Verbose" filter | Normal debug output |
| DEBUG | `console.debug()` | "Verbose" filter | Very detailed state |

## Usage in Code

### Importing

```javascript
import { logger, LOG_CATEGORIES, LOG_LEVELS } from '@shared/utils/logging/logger.js';
```

### Logging Examples

```javascript
// Error (critical failures)
logger.error(
  LOG_CATEGORIES.CONNECTION,
  'connection.socket_events',
  '❌ SOCKET DISCONNECTED',
  { reason: 'transport close' }
);

// Warning (non-fatal issues)
logger.warn(
  LOG_CATEGORIES.TTS_VOICE,
  'tts_voice.audio_context',
  '⚠️ AudioContext suspended - resuming'
);

// Info (high-level operations)
logger.info(
  LOG_CATEGORIES.SESSION_LIFECYCLE,
  'session_lifecycle.start_stop',
  '✅ Session started',
  { sessionId, workingDir }
);

// Log (normal debug output)
logger.log(
  LOG_CATEGORIES.MESSAGE_PIPELINE,
  'message_pipeline.receive',
  '📥 Received Claude response',
  { messageCount: 3 }
);

// Debug (verbose internal state)
logger.debug(
  LOG_CATEGORIES.STREAM_PARSING,
  'stream_parsing.content_blocks',
  '📦 Content block delta',
  { blockIndex: 0, deltaLength: 45 }
);
```

### Zero Overhead When Disabled

When a category or subblock is disabled, the logger returns immediately **before** any string formatting or processing:

```javascript
// If TTS_VOICE category is disabled, this has ZERO overhead
logger.debug(
  LOG_CATEGORIES.TTS_VOICE,
  'tts_voice.chunk_scheduling',
  `Chunk ${i}: ${expensiveCalculation()}`,  // ← NEVER CALLED if disabled
  { largeObject }  // ← NEVER SERIALIZED if disabled
);
```

## Configuration Persistence

- **Frontend**: Configuration is saved to `localStorage`
- **Backend**: Configuration via environment variables or config file

### Environment Variables (Backend)

```bash
# Log level (ERROR, WARN, INFO, LOG, DEBUG)
LOG_LEVEL=INFO

# Comma-separated categories
LOG_CATEGORIES=connection,session_lifecycle,errors

# Comma-separated disabled subblocks
LOG_DISABLED_SUBBLOCKS=tts_voice.chunk_scheduling,stream_parsing.content_blocks

# Log output
LOG_TO_FILE=true
LOG_TO_CONSOLE=true
LOG_DIR=./logs
```

## Migration Guide

### Before
```javascript
console.log('[useServerConnections] ✅ SOCKET CONNECTED', { socketId });
```

### After
```javascript
logger.info(
  LOG_CATEGORIES.CONNECTION,
  'connection.socket_events',
  '✅ SOCKET CONNECTED',
  { socketId }
);
```

## Best Practices

1. **Use appropriate log levels**:
   - ERROR: System cannot continue (crashes, critical failures)
   - WARN: Something unexpected but recoverable
   - INFO: Major state changes (session start, model switch)
   - LOG: Normal debug tracking (message received, tool executed)
   - DEBUG: Verbose internal state (chunk data, metrics)

2. **Keep emoji prefixes** for visual scanning:
   - ✅ Success/completion
   - ❌ Errors/failures
   - 🔄 In progress/retrying
   - ⚠️ Warnings
   - 📦 Data/content
   - 🔍 Search/find
   - 💾 Save/store

3. **Use specific subblocks** instead of disabling entire categories

4. **Structure complex data as objects** for console.log expansion:
   ```javascript
   // Good
   logger.log(CAT, SUB, 'Message', { key1, key2, key3 })

   // Avoid
   logger.log(CAT, SUB, `Message: ${key1} ${key2} ${key3}`)
   ```

## Troubleshooting

**Logs not appearing?**
- Check if category is enabled: `logger.printConfig()`
- Check browser console filter level (should be "Verbose" for LOG/DEBUG)
- Verify log level is not too restrictive: `logger.setLevel(LOG_LEVELS.DEBUG)`

**Too much noise?**
- Use a preset: `logPresets.quiet()`
- Disable specific subblocks: `logger.setSubblock('app.lifecycle', false)`
- Increase log level: `logger.setLevel(LOG_LEVELS.WARN)`

**Reset everything?**
- `logger.resetConfig()` - Returns to defaults
- `localStorage.removeItem('logging_config')` - Complete reset
