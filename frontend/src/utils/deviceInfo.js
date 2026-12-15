// Lightweight client-side device/platform detection.
// The user agent is stable for the life of the page, so these are evaluated once.

const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
const maxTouch = (typeof navigator !== 'undefined' && navigator.maxTouchPoints) || 0

// iPhone / iPod always identify themselves in the UA.
const isIPhone = /iPhone|iPod/.test(ua)

// iPad on iPadOS 13+ reports a desktop "Macintosh" UA, so detect it via touch support.
const isIPad = /iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouch > 1)

// iOS = iPhone or iPad.
export const isIOS = isIPhone || isIPad
