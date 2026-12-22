import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { resolveKiroHomeDir } from '../../shared/agent-launch/environment/kiro-home'
import { readSnapshot, sameSnapshot } from './kiro-journal-snapshot'
import { asRecord } from '../ai-vault/parsing/session-record-fields'

type JournalInput = {
  sessionId: string
  cwd: string
  prompt: string
  openedAt: number
  stoppedAt: number
  transcriptPath?: string
}

const SESSION_ID = /^sess_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MANIFEST_BYTES = 256 * 1024
const JOURNAL_TAIL_BYTES = 4 * 1024 * 1024
// A prompt record can land on either side of hook receipt. Only bookkeeping may postdate Stop.
const HOOK_DELIVERY_MS = 2_000
const utf8 = new TextDecoder('utf-8', { fatal: true })

function systemPath(path: string): string {
  // Only Darwin's system-owned aliases, never aliases defined inside KIRO_HOME or the workspace.
  return process.platform === 'darwin' && /^\/(var|tmp)\//.test(path) ? `/private${path}` : path
}

function textOnly(content: unknown): string | undefined {
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return undefined
  }
  const parts: string[] = []
  for (const value of content) {
    const block = asRecord(value)
    if (block?.type !== 'text' || typeof block.text !== 'string') {
      return undefined
    }
    parts.push(block.text)
  }
  return parts.join('')
}

function recordTime(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value)) {
    return Number.NaN
  }
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19)
    ? time
    : Number.NaN
}

/** Work backwards from EOF. Never search past a newer user/turn to find one that fits. */
function completedReply(buffer: Buffer, offset: number, input: JournalInput): string | undefined {
  if (buffer.at(-1) !== 10) {
    return undefined
  }
  let execution: string | undefined
  let turnId: string | undefined
  let endedAt: number | undefined
  let startedAt: number | undefined
  let completion = false
  let userTag: unknown
  let say: { at: number; text: string } | undefined
  for (let end = buffer.length - 1; end > 0;) {
    const start = buffer.lastIndexOf(10, end - 1) + 1
    if (start === 0 && offset > 0) {
      return undefined
    } // Never parse a potentially cut first line.
    const record = asRecord(JSON.parse(utf8.decode(buffer.subarray(start, end))))
    end = start - 1
    const payload = asRecord(record?.payload)
    const at = recordTime(record?.timestamp)
    if (
      !payload ||
      typeof payload.type !== 'string' ||
      !Number.isFinite(at) ||
      at > input.stoppedAt + HOOK_DELIVERY_MS ||
      payload.subExecutionId != null
    ) {
      return undefined
    }
    // Kiro 3.8.2 writes session-wide creditSplit records with executionId: ''.
    // They cannot establish or change turn identity; displayError still fails below.
    const identity =
      payload.type === 'session_metadata'
        ? undefined
        : payload.type === 'session_event'
          ? asRecord(payload.context)
          : payload
    if (identity?.executionId != null) {
      if (
        typeof identity.executionId !== 'string' ||
        !identity.executionId ||
        (execution !== undefined && identity.executionId !== execution)
      ) {
        return undefined
      }
      execution = identity.executionId
    }
    if (identity?.turnId != null) {
      if (
        typeof identity.turnId !== 'string' ||
        !identity.turnId ||
        (turnId !== undefined && identity.turnId !== turnId)
      ) {
        return undefined
      }
      turnId = identity.turnId
    }

    switch (payload.type) {
      case 'user': {
        const meta = asRecord(asRecord(payload._meta)?.kiro)
        if (
          !say ||
          startedAt === undefined ||
          at > startedAt ||
          Math.abs(at - input.openedAt) > HOOK_DELIVERY_MS ||
          payload.source === 'steer' ||
          meta?.syntheticUserMessageReason != null ||
          meta?.steeringClearedIds != null ||
          (userTag != null && userTag !== meta?.userMessageTag) ||
          textOnly(payload.content) !== input.prompt
        ) {
          return undefined
        }
        return say.text
      }
      case 'turn_end':
        if (
          say ||
          endedAt !== undefined ||
          (payload.stopReason != null && payload.stopReason !== 'end_turn') ||
          !execution ||
          payload.executionId !== execution ||
          at < input.openedAt
        ) {
          return undefined
        }
        endedAt = at
        if (payload.stopReason === 'end_turn') {
          completion = true
        }
        break
      case 'turn_start':
        // Framed native logs can be a valid JSONL prefix ending at a pre-tool Say. Wait for
        // successful completion bookkeeping in this execution, not a particular turn_end row.
        if (
          !say ||
          !completion ||
          startedAt !== undefined ||
          !execution ||
          payload.executionId !== execution ||
          at > say.at
        ) {
          return undefined
        }
        startedAt = at
        userTag = payload.userMessageTag
        break
      case 'assistant': {
        if (startedAt !== undefined) {
          return undefined
        }
        if (payload.operationType === 'Reasoning' || payload.operationType === 'Summary' || say) {
          break
        }
        if (
          payload.operationType !== 'Say' ||
          !execution ||
          payload.executionId !== execution ||
          !completion ||
          at < input.openedAt ||
          at > input.stoppedAt ||
          (endedAt !== undefined && at > endedAt)
        ) {
          return undefined
        }
        const text = textOnly(payload.content)
        if (!text?.trim()) {
          return undefined
        }
        say = { at, text }
        break
      }
      case 'session_metadata':
        if (payload.key === 'displayError') {
          return undefined
        }
        break
      case 'usage_summary':
        if (payload.status != null && payload.status !== 'success') {
          return undefined
        }
        if (!say && payload.status === 'success' && typeof payload.executionId === 'string') {
          completion = true
        }
        break
      case 'session_event':
        if (payload.category === 'session_pause') {
          if (identity?.status !== 'success') {
            return undefined
          }
          if (!say && typeof identity.executionId === 'string') {
            completion = true
          }
        }
        break
      case 'session_start':
      case 'ContextualHookInvoked':
      case 'agent_note':
        break
      default:
        // A tool, interaction, subagent or unknown operation after the last Say bars that Say.
        if (!say || startedAt !== undefined) {
          return undefined
        }
        break
    }
  }
  return undefined
}

/**
 * Single read for an already accepted local lab Stop. The caller may retry after the hook
 * returns (Kiro can still be appending completion records), only for the same turn and receipt times.
 * No directory listing, cwd file access, alternate home, V2 fallback, or path from a payload.
 */
export async function readKiroGraphicsJournal(input: JournalInput): Promise<string | undefined> {
  try {
    if (
      !SESSION_ID.test(input.sessionId) ||
      !isAbsolute(input.cwd) ||
      !input.prompt.trim() ||
      !Number.isSafeInteger(input.openedAt) ||
      !Number.isSafeInteger(input.stoppedAt) ||
      input.openedAt < 0 ||
      input.openedAt > input.stoppedAt
    ) {
      return undefined
    }
    const home = resolveKiroHomeDir()
    if (!isAbsolute(home) || /^[\\/]{2}/.test(home) || home.split(/[\\/]/).includes('..')) {
      return undefined
    }
    // For a single CLI workspace, Kiro hashes its canonical path and uses the first 16 hex digits.
    const cwdKey =
      process.platform === 'win32' ? input.cwd.replaceAll('\\', '/').toLowerCase() : input.cwd
    const bucket = createHash('sha256').update(cwdKey).digest('hex').slice(0, 16)
    const session = systemPath(join(home, 'sessions', bucket, input.sessionId))
    const messages = join(session, 'messages.jsonl')
    if (input.transcriptPath !== undefined && systemPath(input.transcriptPath) !== messages) {
      return undefined
    }

    const manifest = await readSnapshot(join(session, 'session.json'), MANIFEST_BYTES)
    if (!manifest) {
      return undefined
    }
    const header = asRecord(JSON.parse(utf8.decode(manifest.buffer)))
    if (
      !header ||
      header.id !== input.sessionId ||
      header.parentSessionId != null ||
      header.parent_session_id != null ||
      (header.cwd != null && header.cwd !== input.cwd) ||
      !Array.isArray(header.workspacePaths) ||
      header.workspacePaths.length !== 1 ||
      header.workspacePaths[0] !== input.cwd
    ) {
      return undefined
    }
    const journal = await readSnapshot(messages, JOURNAL_TAIL_BYTES, true)
    if (!journal) {
      return undefined
    }
    const reply = completedReply(journal.buffer, journal.offset, input)
    if (reply === undefined) {
      return undefined
    }
    // Both named files must still be the snapshots which authorised and supplied these bytes.
    for (const file of [manifest, journal]) {
      if (
        (await realpath(file.path)) !== file.path ||
        !sameSnapshot(file.before, await lstat(file.path, { bigint: true }))
      ) {
        return undefined
      }
    }
    return reply
  } catch {
    // Missing files, replacement races, partial JSONL and undecodable records all fail closed.
    return undefined
  }
}
