// frontend/src/config/sessionPrompts.js
//
// WHAT AN AGENT IS SENT WHEN A SESSION STARTS OR RESUMES WITHOUT A MESSAGE OF
// THE USER'S OWN: Start new, Resume, restart, and a restart on a new model or
// effort. Only a request to say it is ready, so the user hears the session is
// up (Brett, 2026-12-14: keep the "Ready..." reply, drop the rest). One place,
// for every agent.

export const START_NEW_PROMPT = "Starting new session. Just acknowledge with 'Ready to start!'"
export const RESUME_PROMPT = "Resuming session. Just acknowledge with 'Ready...'"
