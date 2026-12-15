// shared/config/historyPage.js
//
// HOW MUCH HISTORY ONE ANSWER CARRIES. Opening a long
// session sent its whole history at once: Codex "SongSketch", 2000 entries, about
// 1.9 MB, a long wait on a slow link. A session now opens with its newest
// HISTORY_PAGE entries, and each older page, HISTORY_PAGE at a time, comes when
// the message list asks for it (Up past the oldest loaded message).
// The server reads pages from the END of what it keeps; the page asks for them.

export const HISTORY_PAGE = 50
