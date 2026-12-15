// clarity-server/lib/routes/logLevel.js
//
// Turn the server's logging up, and back down, without restarting it.
//
// Restarting to raise the log level destroys the thing you were trying to
// observe: the session ends, the agent's process dies, and whatever it was
// about to send is gone. This endpoint exists so the sequence is instead
// "turn it up, reproduce it, turn it down, read the log".
//
// Read-only by default in effect: raising the level changes what is WRITTEN,
// never what the server does.

import express from 'express';
import {
  LOG_LEVELS,
  DEFAULT_LOG_LEVEL,
  getLogLevel,
  setLogLevel
} from '../../src/logLevel.js';

const router = express.Router();

router.get('/api/log-level', (req, res) => {
  res.json({
    level: getLogLevel(),
    levels: LOG_LEVELS,
    default: DEFAULT_LOG_LEVEL,
    // Said plainly here too, so anyone poking the API learns the cost before
    // they leave it on: trace writes conversation text to disk.
    note: 'debug adds one line per streamed agent event; trace adds their full payloads (includes conversation text)'
  });
});

router.post('/api/log-level', (req, res) => {
  const requested = req.body?.level;
  const result = setLogLevel(requested);
  if (!result.ok) {
    res.status(400).json({
      error: `Unknown log level: ${requested}`,
      levels: LOG_LEVELS,
      level: result.level
    });
    return;
  }
  res.json({ ok: true, level: result.level, previous: result.previous });
});

export default router;
