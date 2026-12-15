/**
 * conversationStore — a project's latest Claude Code conversation id, kept on disk.
 *
 * WHY (2026-10-17, the locked SampleApp project): two projects share the
 * SampleApp folder. `--continue` reopens whichever conversation was most recent
 * IN THE FOLDER, so Resume on the locked project would reopen the unlocked one —
 * bringing back exactly the habits the lock exists to remove. Turning `--continue`
 * off alone over-corrected: every Resume then started fresh, and only a crash
 * relaunch kept the conversation, because only that path knew the exact id.
 *
 * So for a project with `continue: false`, remember ITS OWN latest conversation
 * id, and resume by that exact id with `--resume <id>`. On disk, so a Clarity
 * restart does not cost the conversation — the id used to live only in memory.
 *
 * Kept in its own file under ~/.clarity-server, never in projects.json: that
 * file is hand-edited, and writing it triggers a project reload.
 */

import fs from 'fs'
import path from 'path'
import { getConfigDir } from '../lib/config.js'

let storeFileOverride = null

function storeFile() {
  return storeFileOverride || path.join(getConfigDir(), 'conversations.json')
}

function readAll() {
  try {
    const parsed = JSON.parse(fs.readFileSync(storeFile(), 'utf-8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}   // missing or unreadable: nothing remembered, which means "start fresh"
  }
}

function writeAll(all) {
  const file = storeFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  // Write-then-rename, so a crash mid-write cannot leave a truncated file that
  // silently forgets every project's conversation.
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2))
  fs.renameSync(tmp, file)
}

/** The project's last conversation id, or null. */
export function getConversationId(projectId) {
  if (!projectId) return null
  const id = readAll()[projectId]?.conversationId
  return typeof id === 'string' && id ? id : null
}

/** Remember the project's latest conversation. "New" overwrites it, as it should. */
export function setConversationId(projectId, conversationId) {
  if (!projectId || !conversationId) return
  try {
    const all = readAll()
    if (all[projectId]?.conversationId === conversationId) return   // nothing to write
    all[projectId] = { conversationId, savedAt: new Date().toISOString() }
    writeAll(all)
  } catch (error) {
    // Never let bookkeeping take a session down. The cost is a fresh start on
    // the next Resume, which is the safe direction.
    console.warn(`[conversationStore] could not save conversation for ${projectId}: ${error.message}`)
  }
}

/** Forget it — used when the saved conversation no longer exists. */
export function clearConversationId(projectId) {
  if (!projectId) return
  try {
    const all = readAll()
    if (!(projectId in all)) return
    delete all[projectId]
    writeAll(all)
  } catch { /* the next save overwrites it anyway */ }
}

/** Test-only: point the store at a scratch file. */
export function __setStoreFileForTests(file) {
  storeFileOverride = file
}
