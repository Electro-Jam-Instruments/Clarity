// shared/config/wireVersion.js
//
// WHICH WIRE THIS BUILD SPEAKS (Brett, 2026-11-17). Builds rename socket events
// and fields, so a page from one build cannot drive a server of another - and
// it used to show only as a server that silently did not work. The server
// publishes this in /health (and with its project list); the page compares it
// with its own and leaves a server on another wire alone: no sockets, no
// sessions, and a row that says to open that server's own page.
//
// Raise it by one whenever a change means an older page could not drive this
// server, or this page an older server. 0.8.21 and earlier report none.

export const WIRE_VERSION = 2

/** Does a server that reported this wire_version (or none) speak this build's wire? */
export function speaksOurWire(wire_version) {
    return wire_version === WIRE_VERSION
}
