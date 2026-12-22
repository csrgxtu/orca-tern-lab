import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import {
  buildBody,
  LEAF_1,
  PANE,
  postHookEvent
} from '../../agent-hooks/server/testing/server.test-fixtures'
import { installTernLabKiroGraphics } from './tern-lab-kiro-graphics'
import {
  localKiroGraphicsChannel,
  type KiroReplyImage
} from '../../../shared/agent-status/contracts/local-kiro-graphics'

const lab = vi.hoisted(() => ({
  send: vi.fn(),
  owner: vi.fn(),
  pane: vi.fn(),
  process: vi.fn(),
  subscription: vi.fn(),
  workspace: vi.fn(),
  journal: vi.fn(),
  loadImages: vi.fn(),
  loadFiles: vi.fn(),
  packaged: false
}))
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return lab.packaged
    }
  }
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
vi.mock('../main-process-state', () => ({
  mainProcessState: {
    isServeMode: false,
    core: {
      runtime: {
        resolveTerminalPane: lab.pane,
        getTerminalProcessIncarnation: lab.process,
        resolveWorkspaceIdentity: () => ({}),
        resolveStructuredAgentSessionLocalWorkspacePath: lab.workspace
      }
    }
  }
}))
vi.mock('../../window/app-window-registry', () => ({ appWindowByKey: lab.owner }))
vi.mock('../../window/app-window-routing', () => ({ ownerOfTab: () => 'owner' }))
vi.mock('../../agent-hooks/window/owner-window-agent-status', () => ({
  ownerWindowShowsAgentPane: () => true
}))
vi.mock('./tern-lab-kiro-subscriptions', () => ({
  installKiroGraphicsSubscriptions: () => lab.subscription
}))
vi.mock('../../kiro/kiro-reply-images', () => ({ loadKiroReplyImages: lab.loadImages }))
vi.mock('../../kiro/kiro-notebook-files', () => ({ loadKiroNotebookFiles: lab.loadFiles }))
vi.mock('../../kiro/kiro-graphics-journal', () => ({ readKiroGraphicsJournal: lab.journal }))

const session = 'sess_11111111-1111-4111-8111-111111111111'
const images: KiroReplyImage[] = [{ alt: 'chart', png: Uint8Array.of(1, 2, 3) }]
const reply = `  ${'paragraph\n'.repeat(450)}\n![chart](images/chart.png)\n`

// Go through the same authenticated Kiro route as the managed poster; neither native event names a turn ID.
describe('lab-only Kiro graphics routing', () => {
  let root: string
  let server: AgentHookServer
  let pending: Promise<void>
  function post(hook_event_name: string, extra: Record<string, unknown> = {}) {
    return postHookEvent(
      server,
      buildBody({ hook_event_name, cwd: root, session_id: session, ...extra }),
      '/hook/kiro'
    )
  }
  beforeEach(async () => {
    vi.resetAllMocks()
    vi.stubEnv('VITE_ORCA_TERN_LAB', '1')
    root = await realpath(await mkdtemp(join(tmpdir(), 'kiro-graphics-routing-')))
    lab.owner.mockReturnValue({
      window: { webContents: { isDestroyed: () => false, send: lab.send } }
    })
    lab.pane.mockReturnValue({
      tabId: 'tab-1',
      leafId: LEAF_1,
      worktreeId: 'wt-1',
      ptyId: 'pty-1',
      handle: 'handle-1',
      executionHostId: 'local',
      connected: true
    })
    lab.workspace.mockResolvedValue(root)
    lab.process.mockReturnValue('process-1')
    lab.subscription.mockReturnValue({})
    lab.journal.mockResolvedValue(reply)
    lab.loadImages.mockResolvedValue(images)
    lab.loadFiles.mockResolvedValue([])
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath: join(root, 'orca') })
    installTernLabKiroGraphics(server)
    const observer = server.onLocalKiroTurn!
    pending = Promise.resolve()
    server.onLocalKiroTurn = (...args) => {
      pending = Promise.resolve(observer(...args))
    }
  })
  afterEach(async () => {
    server.stop()
    await rm(root, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })

  it('loads from the final journal once for a bare V3 Stop, not a tool response or a repeated Stop', async () => {
    await post('UserPromptSubmit', { prompt: 'draw' })
    await post('PostToolUse', { tool_name: 'shell', tool_response: '![wrong](output.png)' })
    expect(lab.loadImages).not.toHaveBeenCalled()
    await post('Stop')
    await pending
    await post('Stop')
    await pending
    expect(lab.journal).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: session, cwd: root, prompt: 'draw' })
    )
    expect(lab.loadImages).toHaveBeenCalledExactlyOnceWith(reply, root, root)
    expect(lab.send).toHaveBeenCalledExactlyOnceWith(localKiroGraphicsChannel(PANE), {
      sessionId: session,
      turnId: expect.stringMatching(/^opened:/),
      ptyId: 'pty-1',
      prompt: 'draw',
      startedAt: expect.any(Number),
      markdown: reply,
      images,
      files: []
    })
  })

  it('retains a concluded text-only turn even without attachments', async () => {
    lab.loadImages.mockResolvedValue([])
    lab.journal.mockResolvedValue('No changes today.')
    await post('UserPromptSubmit', { prompt: 'Status?' })
    await post('Stop')
    await pending
    expect(lab.send).toHaveBeenCalledExactlyOnceWith(
      localKiroGraphicsChannel(PANE),
      expect.objectContaining({
        prompt: 'Status?',
        markdown: 'No changes today.',
        images: [],
        files: []
      })
    )
  })

  it('preserves native assistant_response verbatim, including a path beyond the preview limit', async () => {
    await post('userPromptSubmit', { prompt: 'draw' })
    await post('stop', { assistant_response: reply })
    await pending
    expect(lab.journal).not.toHaveBeenCalled()
    expect(lab.loadImages).toHaveBeenCalledExactlyOnceWith(reply, root, root)
  })

  it('refuses ambiguous inline text when a second V2 submission precedes the first stop', async () => {
    await post('userPromptSubmit', { prompt: 'first' })
    await post('userPromptSubmit', { prompt: 'next' })
    await post('stop', { assistant_response: reply })
    await pending
    expect(lab.loadImages).not.toHaveBeenCalled()
    expect(lab.send).not.toHaveBeenCalled()
  })

  it.each(['unsubscribed', 'wrong-cwd', 'other-session', 'child-stop'])(
    'does not touch images for %s',
    async (reason) => {
      const cwd = reason === 'wrong-cwd' ? tmpdir() : root
      await post('UserPromptSubmit', { prompt: 'draw', cwd })
      if (reason === 'unsubscribed') {
        lab.subscription.mockReturnValue(undefined)
      }
      await post('Stop', {
        assistant_response: reply,
        cwd,
        ...(reason === 'other-session' ? { session_id: 'different' } : {}),
        ...(reason === 'child-stop' ? { agent_id: 'child' } : {})
      })
      await pending
      expect(lab.loadImages).not.toHaveBeenCalled()
      expect(lab.send).not.toHaveBeenCalled()
    }
  )

  it.each(['new-turn', 'new-process', 'new-window', 'new-subscription'])(
    'drops image IO overtaken by %s',
    async (reason) => {
      let finish!: (value: KiroReplyImage[]) => void
      lab.loadImages.mockReturnValue(
        new Promise<KiroReplyImage[]>((resolve) => {
          finish = resolve
        })
      )
      await post('UserPromptSubmit', { prompt: 'draw' })
      await post('Stop', { last_assistant_message: reply })
      const completing = pending
      await vi.waitFor(() => expect(lab.loadImages).toHaveBeenCalledOnce())
      if (reason === 'new-turn') {
        await post('UserPromptSubmit', { prompt: 'next' })
      }
      if (reason === 'new-process') {
        lab.process.mockReturnValue('process-2')
      }
      if (reason === 'new-window') {
        lab.owner.mockReturnValue(undefined)
      }
      if (reason === 'new-subscription') {
        lab.subscription.mockReturnValue({})
      }
      finish(images)
      await completing
      expect(lab.send).not.toHaveBeenCalled()
    }
  )
})
