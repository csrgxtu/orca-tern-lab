import { createHash } from 'node:crypto'
import {
  appendFile,
  chmod,
  cp,
  link,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readKiroGraphicsJournal } from './kiro-graphics-journal'
import * as snapshots from './kiro-journal-snapshot'

const sessionId = 'sess_dc17e658-cf15-4822-80df-0f356f21879a'
const openedAt = Date.parse('2026-10-02T16:04:12.100Z')
const prompt = 'Show the graph\n  for this workspace.'
const reply = '  ```mermaid\ngraph LR\n A-->B\n```\n'
const executionId = 'execution-1'
const base = { sessionId, prompt, openedAt, stoppedAt: openedAt + 1000 }

function row(ms: number, type: string, fields: Record<string, unknown> = {}) {
  return { timestamp: new Date(openedAt + ms).toISOString(), payload: { type, ...fields } }
}

const user = row(4, 'user', { content: prompt, _meta: { kiro: { userMessageTag: 'prompt-1' } } })
const start = row(20, 'turn_start', { executionId, userMessageTag: 'prompt-1' })
const say = row(900, 'assistant', { executionId, operationType: 'Say', content: reply })
const plainSay = row(900, 'assistant', { operationType: 'Say', content: reply })
const usage = row(1008, 'usage_summary', { executionId, status: 'success' })
const native = [
  row(1, 'ContextualHookInvoked'),
  row(3, 'agent_note'),
  user,
  start,
  row(40, 'agent_note', { content: 'hook output' }),
  row(85, 'assistant', { executionId, operationType: 'Say', content: 'About to use a tool.' }),
  row(90, 'tool_call', { executionId, args: { path: 'untrusted' } }),
  row(200, 'tool_result', { executionId, content: 'not an assistant reply' }),
  row(750, 'session_metadata', { executionId: '', key: 'creditSplit' }),
  say,
  row(900, 'assistant', { executionId, operationType: 'Reasoning', content: 'not visible' }),
  row(901, 'session_metadata', { executionId, key: 'contextUsage' }),
  row(1005, 'ContextualHookInvoked', { executionId, status: 'completed' }),
  usage,
  row(1009, 'session_event', {
    category: 'session_pause',
    context: { executionId, status: 'success' }
  }),
  row(1007, 'turn_end', { executionId, turnId: executionId })
]

function lines(rows: unknown[]): string {
  return `${rows.map((value) => JSON.stringify(value)).join('\n')}\n`
}

let root: string
let home: string
let cwd: string
let session: string
let manifest: string
let messages: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-kiro-graphics-journal-')))
  cwd = join(root, 'Workspace')
  await mkdir(cwd)
  home = join(root, 'kiro-home')
  vi.stubEnv('KIRO_HOME', home)
  vi.stubEnv('ORCA_TERN_KIRO_JOURNAL_HOME', undefined)
  vi.stubEnv('VITE_ORCA_TERN_LAB', undefined)
  const key = process.platform === 'win32' ? cwd.replaceAll('\\', '/').toLowerCase() : cwd
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 16)
  session = join(home, 'sessions', hash, sessionId)
  manifest = join(session, 'session.json')
  messages = join(session, 'messages.jsonl')
  await mkdir(session, { recursive: true })
  await writeFile(manifest, JSON.stringify({ id: sessionId, workspacePaths: [cwd] }))
  await writeFile(messages, lines(native))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('readKiroGraphicsJournal', () => {
  it('reads only the final visible post-tool Say, with or without the exact path', async () => {
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBe(reply)
    await expect(readKiroGraphicsJournal({ ...base, cwd, transcriptPath: messages })).resolves.toBe(
      reply
    )
  })

  it.skipIf(process.platform !== 'darwin')(
    'accepts a system temporary-directory alias but no user-created alias',
    async () => {
      const alias = join(root, 'alias')
      await symlink(home, alias, 'dir')
      await expect(
        readKiroGraphicsJournal({ ...base, cwd, transcriptPath: messages.replace(home, alias) })
      ).resolves.toBeUndefined()
      if (/^\/private\/(tmp|var)\//.test(home)) {
        vi.stubEnv('KIRO_HOME', home.slice('/private'.length))
        await expect(
          readKiroGraphicsJournal({ ...base, cwd, transcriptPath: messages })
        ).resolves.toBe(reply)
        await expect(
          readKiroGraphicsJournal({
            ...base,
            cwd,
            transcriptPath: messages.slice('/private'.length)
          })
        ).resolves.toBe(reply)
      }
    }
  )

  it('preserves the scanner’s text blocks but requires completion evidence before using them', async () => {
    await writeFile(
      messages,
      lines([
        row(-10, 'session_start'),
        row(0, 'user', { content: [{ type: 'text', text: prompt }] }),
        row(8, 'turn_start', { executionId }),
        row(10, 'assistant', { operationType: 'Reasoning', content: 'hidden' }),
        row(30, 'tool_call', { executionId }),
        row(800, 'assistant', { operationType: 'Say', content: 'draft' }),
        row(950, 'assistant', {
          executionId,
          operationType: 'Say',
          content: [{ type: 'text', text: reply }]
        }),
        row(950, 'assistant', { operationType: 'Summary', content: 'summary' })
      ])
    )
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBeUndefined()
    await appendFile(messages, lines([usage]))
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBe(reply)
  })

  it('returns no framed prefix, then accepts the same Stop after the delayed completion write', async () => {
    await writeFile(messages, lines([user, start, say]))
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBeUndefined()
    await appendFile(
      messages,
      lines([row(1010, 'turn_end', { executionId, stopReason: 'end_turn' })])
    )
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBe(reply)
  })

  it('accepts UTC record times with seconds or fractional seconds and an independent successful pause', async () => {
    await writeFile(
      messages,
      lines([
        user,
        start,
        { ...say, timestamp: '2026-10-02T16:04:13Z' },
        {
          timestamp: '2026-10-02T16:04:13.109123456Z',
          payload: {
            type: 'session_event',
            category: 'session_pause',
            context: { executionId, status: 'success' }
          }
        }
      ])
    )
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBe(reply)
  })

  it.each([
    [
      'a tool result is the last action',
      [user, start, say, row(940, 'tool_result', { executionId, content: reply }), usage]
    ],
    [
      'a call is pending',
      [user, start, say, row(940, 'tool_call', { args: { path: 'not an image' } }), usage]
    ],
    [
      'a child agent completed',
      [user, start, say, row(940, 'sub_agent_complete', { response: reply }), usage]
    ],
    [
      'no assistant text',
      [
        user,
        start,
        row(940, 'assistant', { executionId, operationType: 'Reasoning', content: reply }),
        usage
      ]
    ],
    [
      'mixed Say content',
      [
        user,
        start,
        say,
        row(940, 'assistant', {
          executionId,
          operationType: 'Say',
          content: [{ type: 'tool_result', text: reply }]
        }),
        usage
      ]
    ],
    [
      'empty final Say',
      [
        user,
        start,
        say,
        row(940, 'assistant', { executionId, operationType: 'Say', content: ' ' }),
        usage
      ]
    ],
    ['a newer user is unmatched', [...native, row(1010, 'user', { content: 'newer' })]],
    ['a repeated prompt is unmatched', [...native, row(1010, 'user', { content: prompt })]],
    [
      'a changed prompt',
      [{ ...user, payload: { ...user.payload, content: `${prompt} ` } }, start, say, usage]
    ],
    [
      'a stale matching prompt',
      [{ ...user, timestamp: new Date(openedAt - 10_000).toISOString() }, start, say, usage]
    ],
    [
      'a post-Stop Say',
      [
        user,
        start,
        row(1001, 'assistant', { executionId, operationType: 'Say', content: reply }),
        usage
      ]
    ],
    [
      'a pre-prompt Say',
      [
        user,
        start,
        row(3, 'assistant', { executionId, operationType: 'Say', content: reply }),
        usage
      ]
    ],
    ['an unframed prefix', [user, plainSay]],
    ['a newer turn is incomplete', [...native, row(1010, 'turn_start', { executionId: 'next' })]],
    [
      'usage refers to a different execution',
      [user, start, say, row(1008, 'usage_summary', { executionId: 'other', status: 'success' })]
    ],
    [
      'a different prompt tag',
      [user, row(20, 'turn_start', { executionId, userMessageTag: 'other' }), say, usage]
    ],
    [
      'subexecution output',
      [
        user,
        start,
        row(900, 'assistant', {
          executionId,
          subExecutionId: 'child',
          operationType: 'Say',
          content: reply
        }),
        usage
      ]
    ],
    [
      'a cancelled turn',
      [user, start, say, row(1010, 'turn_end', { executionId, stopReason: 'cancelled' })]
    ],
    [
      'a synthetic user',
      [
        row(4, 'user', {
          content: prompt,
          _meta: { kiro: { syntheticUserMessageReason: 'steer' } }
        }),
        row(20, 'turn_start', { executionId }),
        say,
        usage
      ]
    ],
    ['a framed Say with no matching start', [user, say, usage]],
    ['a missing timestamp', [user, { payload: say.payload }]],
    ['a malformed timestamp', [user, { ...say, timestamp: 'yesterday' }]]
  ] as const)('rejects %s', async (_label, rows) => {
    await writeFile(messages, lines([...rows]))
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBeUndefined()
  })

  it('rejects torn records (including complete JSON without its record terminator) and invalid UTF-8', async () => {
    for (const end of ['{', '{bad}\n', JSON.stringify(usage), Buffer.from([0xff, 10])]) {
      await writeFile(messages, lines(native))
      await appendFile(messages, end)
      await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBeUndefined()
    }
  })

  it('can read a small complete turn from a large journal, but never invents a prompt outside its tail', async () => {
    const large = row(10, 'agent_note', { content: 'a'.repeat(4 * 1024 * 1024) })
    await writeFile(messages, lines([large, ...native]))
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBe(reply)
    await writeFile(messages, lines([user, start, large, say, usage]))
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBeUndefined()
  })

  it('does not use a claimed manifest, sibling, tool file, path alias, or V2 transcript', async () => {
    const paths = [
      manifest,
      join(session, 'tool-outputs', 'messages.jsonl'),
      join(root, 'messages.jsonl'),
      `${session}${sep}x${sep}..${sep}messages.jsonl`,
      join(home, 'sessions', 'cli', 'sample.jsonl'),
      'messages.jsonl',
      '',
      join(session, 'messages.jsonl.tmp')
    ]
    for (const transcriptPath of paths) {
      await expect(
        readKiroGraphicsJournal({ ...base, cwd, transcriptPath })
      ).resolves.toBeUndefined()
    }
  })

  it('does not discover a copied session in an unrelated bucket or other home', async () => {
    await rename(dirname(session), join(home, 'sessions', 'ffffffffffffffff'))
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBeUndefined()
    vi.stubEnv('KIRO_HOME', join(root, 'different-home'))
    await expect(
      readKiroGraphicsJournal({ ...base, cwd, transcriptPath: messages })
    ).resolves.toBeUndefined()
  })

  it('requires an intact matching root manifest, not a matching title, secondary workspace or cwd hint', async () => {
    for (const value of [
      '{',
      '',
      JSON.stringify({ id: sessionId, cwd }),
      JSON.stringify({ id: 'other', workspacePaths: [cwd] }),
      JSON.stringify({ id: sessionId, workspacePaths: [root, cwd] }),
      JSON.stringify({ id: sessionId, workspacePaths: [cwd], parentSessionId: 'parent' }),
      JSON.stringify({ id: sessionId, workspacePaths: [cwd], title: 'x'.repeat(256 * 1024) })
    ]) {
      await writeFile(manifest, value)
      await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBeUndefined()
    }
  })

  it.each(['home', 'sessions', 'bucket', 'session', 'manifest', 'messages'] as const)(
    'refuses a symlink at %s',
    async (part) => {
      const path = {
        home,
        sessions: dirname(dirname(session)),
        bucket: dirname(session),
        session,
        manifest,
        messages
      }[part]!
      const target = join(root, 'moved')
      await rename(path, target)
      await symlink(target, path, path === manifest || path === messages ? 'file' : 'dir')
      await expect(
        readKiroGraphicsJournal({ ...base, cwd, transcriptPath: messages })
      ).resolves.toBeUndefined()
      await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBeUndefined()
    }
  )

  it('refuses a multiply linked file, a non-regular file, and a missing transcript', async () => {
    await link(messages, join(root, 'unrelated'))
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBeUndefined()
    await rm(messages)
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBeUndefined()
    await mkdir(messages)
    await expect(readKiroGraphicsJournal({ ...base, cwd })).resolves.toBeUndefined()
  })

  it('requires a native session id and finite ordered host receipt times', async () => {
    for (const overrides of [
      { sessionId: `../${sessionId}` },
      { sessionId: sessionId.slice(5) },
      { openedAt: Number.NaN },
      { stoppedAt: Infinity },
      { stoppedAt: openedAt - 1 },
      { prompt: '' }
    ]) {
      await expect(readKiroGraphicsJournal({ ...base, cwd, ...overrides })).resolves.toBeUndefined()
    }
  })
})

describe('launcher-authorized Kiro journal home', () => {
  let primary: string
  let primaryManifest: string
  const override = 'ORCA_TERN_KIRO_JOURNAL_HOME'
  const read = (transcriptPath?: string) =>
    readKiroGraphicsJournal({ ...base, cwd, transcriptPath })

  beforeEach(async () => {
    // The invoking account's KIRO_HOME and the synthetic lab HOME are both temporary fixtures.
    const lab = join(root, 'lab-home')
    await mkdir(lab)
    vi.stubEnv('HOME', lab)
    vi.stubEnv('USERPROFILE', lab)
    primary = join(lab, '.kiro')
    vi.stubEnv('KIRO_HOME', primary)
    vi.stubEnv('VITE_ORCA_TERN_LAB', '1')
    vi.stubEnv(override, home)
    primaryManifest = join(primary, relative(home, manifest))
  })

  it('reads the authorized outside-lab KIRO_HOME with or without its exact transcript path', async () => {
    await expect(read()).resolves.toBe(reply)
    await expect(read(messages)).resolves.toBe(reply)
    await expect(read(join(primary, relative(home, messages)))).resolves.toBeUndefined()
    await expect(readKiroGraphicsJournal({ ...base, cwd: root })).resolves.toBeUndefined()
    await writeFile(manifest, JSON.stringify({ id: sessionId, cwd: root, workspacePaths: [cwd] }))
    await expect(read(messages)).resolves.toBeUndefined()
  })

  it('does not treat a hook path as opt-in or accept the launcher flag outside lab mode', async () => {
    for (const flag of [undefined, '', '0', 'true']) {
      vi.stubEnv('VITE_ORCA_TERN_LAB', flag)
      await expect(read(messages)).resolves.toBeUndefined()
    }
    vi.stubEnv('VITE_ORCA_TERN_LAB', '1')
    for (const path of [
      undefined,
      '',
      relative(root, home),
      `${home}${sep}..${sep}kiro-home`,
      cwd
    ]) {
      vi.stubEnv(override, path)
      await expect(read(messages)).resolves.toBeUndefined()
    }
  })

  it('accepts the primary alone and does not double-count the same root', async () => {
    await rename(home, primary)
    await expect(read()).resolves.toBe(reply)
    await expect(read(messages)).resolves.toBeUndefined()
    vi.stubEnv(override, `${primary}${sep}`)
    await expect(read()).resolves.toBe(reply)
  })

  it('rejects duplicate manifests even if the hook names one root or one copy is invalid', async () => {
    await cp(home, primary, { recursive: true })
    await expect(read()).resolves.toBeUndefined()
    await expect(read(messages)).resolves.toBeUndefined()
    await expect(read(join(primary, relative(home, messages)))).resolves.toBeUndefined()
    await writeFile(primaryManifest, '{')
    await expect(read(messages)).resolves.toBeUndefined()
  })

  it('distinguishes an absent primary manifest from a dangling link or non-directory ancestor', async () => {
    await mkdir(dirname(primaryManifest), { recursive: true })
    await expect(read()).resolves.toBe(reply)
    await symlink(join(root, 'absent'), primaryManifest, 'file')
    await expect(read()).resolves.toBeUndefined()
    await rm(primary, { recursive: true })
    await symlink(join(root, 'absent'), primary, 'dir')
    await expect(read()).resolves.toBeUndefined()
    await rm(primary)
    await writeFile(primary, '')
    await expect(read()).resolves.toBeUndefined()
  })

  it('rejects a symlinked alternate or a hook path through an untrusted alias', async () => {
    const alias = join(root, 'alias')
    await symlink(home, alias, 'dir')
    await expect(read(join(alias, relative(home, messages)))).resolves.toBeUndefined()
    vi.stubEnv(override, alias)
    await expect(read()).resolves.toBeUndefined()
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'does not treat an inaccessible primary as absent',
    async () => {
      await mkdir(primary, { mode: 0o700 })
      try {
        await chmod(primary, 0)
        await expect(read()).resolves.toBeUndefined()
      } finally {
        await chmod(primary, 0o700)
      }
    }
  )

  it('refuses a second manifest published while reading the selected journal', async () => {
    const original = snapshots.readSnapshot
    const spy = vi.spyOn(snapshots, 'readSnapshot').mockImplementationOnce(async (...args) => {
      const snapshot = await original(...args)
      await cp(home, primary, { recursive: true })
      return snapshot
    })
    try {
      await expect(read()).resolves.toBeUndefined()
      expect(spy).toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})
