// frontend/src/utils/messageLimit.js
//
// HOW MANY MESSAGES A VIEW KEEPS, AND HOW MANY IT DRAWS (docs/research/020 M6,
// Brett 2026-10-23). A long-open view used to keep - and draw - every message of
// every session for good.
//   MESSAGE_LIMIT  - a view keeps at most this many; older ones drop off for good
//                    (the server only keeps the most recent part of a session).
//   MESSAGE_WINDOW - the message list draws only the newest this-many rows and
//                    brings earlier ones in this-many at a time, as you arrow or
//                    scroll up (UnifiedMessageDisplay). Positions are read out
//                    against the whole list.

export const MESSAGE_LIMIT = 1000
export const MESSAGE_WINDOW = 20

// OLDER HISTORY, A PAGE AT A TIME: a session opens with its newest page
// (shared/config/historyPage.js); Up past the oldest loaded message asks for the
// next one. What the message list says about it - once each, never for a page's
// own messages (they are history: never said).
// Reading Up within this many of the oldest loaded messages asks for the page
// before them ahead of time, unsaid, so it is there when Up reaches the top.
export const PREFETCH_ROWS = 10

export const HISTORY_WORDS = Object.freeze({
  loading: 'Loading older messages',
  top: 'start of loaded messages, Up for older',
  failed: 'Could not load older messages'
})

/**
 * Can a view ask for an older page? Only while the server has some it has not
 * shown, and the view holds fewer than MESSAGE_LIMIT (more would drop off again).
 */
export function canLoadOlder(older, shown) {
  return older > 0 && shown < MESSAGE_LIMIT
}

/** The newest MESSAGE_LIMIT of a message list (the same array when within it). */
export function keepRecent(list) {
  return Array.isArray(list) && list.length > MESSAGE_LIMIT ? list.slice(-MESSAGE_LIMIT) : list
}
