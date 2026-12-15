// frontend/src/utils/projectDirectory.js
//
// A project's folder name from the name a person typed (mirrors the server's own rule in
// lib/projectCreate.js, which checks it again). One copy, for the Settings form and the
// rail's "Add project".

const INVALID_CHARS = /[<>:"/\\|?*\x00-\x1f]/g
const MAX_DIR_LENGTH = 100

export function sanitizeDirectoryName(name) {
  return String(name || '')
    .replace(INVALID_CHARS, '-')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .replace(/\s+/g, '-')
    .trim()
    .substring(0, MAX_DIR_LENGTH)
}
