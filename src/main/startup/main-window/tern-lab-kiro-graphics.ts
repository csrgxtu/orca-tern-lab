import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, type WebContents } from 'electron'
import {
  localKiroGraphicsChannel,
  type LocalKiroGraphics
} from '../../../shared/agent-status/contracts/local-kiro-graphics'
import { mainAgentState } from '../../../shared/agent-status/lifecycle/main-agent-status'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import { isEphemeralSetupTerminalWorktreeId } from '../../../shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { ownerWindowShowsAgentPane } from '../../agent-hooks/window/owner-window-agent-status'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { readKiroGraphicsJournal } from '../../kiro/kiro-graphics-journal'
import { loadKiroReplyImages } from '../../kiro/kiro-reply-images'
import { loadKiroNotebookFiles } from '../../kiro/kiro-notebook-files'
import { appWindowByKey } from '../../window/app-window-registry'
import { ownerOfTab } from '../../window/app-window-routing'
import { mainProcessState } from '../main-process-state'
import { installKiroGraphicsSubscriptions } from './tern-lab-kiro-subscriptions'

type Binding = {
  ptyId: string
  handle: string
  processIncarnation: string
  target: WebContents
  subscription: object
}

type OpenTurn = Binding & {
  sessionId: string
  worktreeId: string
  authorityId: string
  incarnation: number
  generation: number
  turnId: string
  openedAt: number
  prompt: string
  cwd: string
  transcriptPath?: string
  needsJournal: boolean
  claimed: boolean
}

/** Only live, admitted Kiro hooks take this path. Never publish transcript text or PNGs on a status feed. */
export function installTernLabKiroGraphics(server: AgentHookServer): void {
  if (
    process.env.VITE_ORCA_TERN_LAB !== '1' ||
    app.isPackaged ||
    mainProcessState.isServeMode ||
    server.onLocalKiroTurn
  ) {
    return
  }
  const subscriptionFor = installKiroGraphicsSubscriptions()
  const turns = new Map<string, OpenTurn>()
  server.subscribeStatusDrop((paneKey) => turns.delete(paneKey))
  server.subscribePaneStatusClear((clear) => {
    if ('paneKey' in clear) {
      turns.delete(clear.paneKey)
    }
  })

  server.onLocalKiroTurn = async (event, row, hook, generation, stillCurrent) => {
    const { paneKey, tabId, worktreeId } = event
    const sessionId = event.providerSession?.id
    const turnId = row.hostTurn?.currentTurnKey
    const observation = row.observation
    if (
      !sessionId ||
      !turnId?.startsWith('opened:') ||
      !tabId ||
      !worktreeId ||
      isFloatingWorkspaceId(worktreeId) ||
      isEphemeralSetupTerminalWorktreeId(worktreeId) ||
      event.source !== 'kiro' ||
      event.toolAgentId ||
      event.connectionId !== null ||
      event.isReplay ||
      row.paneKey !== paneKey ||
      row.worktreeId !== worktreeId ||
      row.tabId !== tabId ||
      row.source !== 'kiro' ||
      row.payload.agentType !== 'kiro' ||
      row.providerSession?.id !== sessionId ||
      row.hostTurn?.owner !== `kiro:${sessionId}` ||
      row.structuredHost ||
      row.executionHost === 'shared' ||
      row.executionHost === 'unverifiable' ||
      row.isReplay ||
      row.providerSessionOnly ||
      row.toolAgentId ||
      row.connectionId !== null ||
      observation?.origin !== 'hook' ||
      observation.kind !== 'transition'
    ) {
      return
    }
    const runtime = mainProcessState.core.runtime
    if (!runtime) {
      return
    }
    const getBinding = (): Binding | undefined => {
      if (
        mainProcessState.core.runtime !== runtime ||
        !ownerWindowShowsAgentPane(runtime, { paneKey, worktreeId })
      ) {
        return undefined
      }
      const pane = runtime.resolveTerminalPane(paneKey, worktreeId)
      if (
        !pane.connected ||
        !pane.ptyId ||
        pane.executionHostId !== 'local' ||
        pane.worktreeId !== worktreeId ||
        pane.tabId !== tabId ||
        makePaneKey(tabId, pane.leafId) !== paneKey ||
        (row.terminalHandle && row.terminalHandle !== pane.handle)
      ) {
        return undefined
      }
      const processIncarnation = runtime.getTerminalProcessIncarnation(pane.handle)
      const ws = runtime.resolveWorkspaceIdentity(worktreeId, { connectionId: null })
      const target = appWindowByKey(ownerOfTab(ws, tabId))?.window.webContents
      if (!processIncarnation || !target || target.isDestroyed()) {
        return undefined
      }
      const subscription = subscriptionFor(paneKey, target)
      return subscription
        ? { ptyId: pane.ptyId, handle: pane.handle, processIncarnation, target, subscription }
        : undefined
    }
    let pending: OpenTurn | undefined
    try {
      if (hook.prompt !== undefined) {
        const previous = turns.get(paneKey)
        turns.delete(paneKey)
        if (
          !row.turnStartedAt ||
          !event.hasExplicitPrompt ||
          mainAgentState(row.payload) !== 'working' ||
          !isAbsolute(hook.cwd) ||
          !stillCurrent()
        ) {
          return
        }
        const binding = getBinding()
        if (binding) {
          if (turns.size >= 256) {
            const oldest = turns.keys().next().value
            if (oldest !== undefined) {
              turns.delete(oldest)
            }
          }
          turns.set(paneKey, {
            ...binding,
            sessionId,
            worktreeId,
            turnId,
            generation,
            authorityId: observation.authorityId,
            incarnation: observation.incarnation,
            openedAt: row.turnStartedAt,
            prompt: hook.prompt,
            needsJournal: previous?.sessionId === sessionId && !previous.claimed,
            cwd: hook.cwd,
            transcriptPath: hook.transcriptPath,
            claimed: false
          })
        }
        return
      }
      const open = turns.get(paneKey)
      if (
        !open ||
        open.claimed ||
        open.sessionId !== sessionId ||
        open.turnId !== turnId ||
        open.worktreeId !== worktreeId ||
        open.incarnation !== observation.incarnation ||
        open.authorityId !== observation.authorityId ||
        open.generation !== generation
      ) {
        return
      }
      open.claimed = true
      pending = open
      if (
        open.cwd !== hook.cwd ||
        row.turnEndDisposition !== 'identified' ||
        row.hostTurn.completed?.turnKey !== turnId ||
        mainAgentState(row.payload) !== 'done' ||
        row.payload.interrupted ||
        row.payload.lastAssistantMessageIsToolOutput ||
        (row.payload.mainAgent?.outcome && row.payload.mainAgent.outcome !== 'success') ||
        (open.transcriptPath && hook.transcriptPath && open.transcriptPath !== hook.transcriptPath)
      ) {
        return
      }
      const current = () => {
        if (turns.get(paneKey) !== open || !stillCurrent()) {
          return false
        }
        const binding = getBinding()
        return (
          binding?.ptyId === open.ptyId &&
          binding.handle === open.handle &&
          binding.processIncarnation === open.processIncarnation &&
          binding.target === open.target &&
          binding.subscription === open.subscription
        )
      }
      if (!current()) {
        return
      }
      const workspacePath = await runtime.resolveStructuredAgentSessionLocalWorkspacePath(
        `id:${worktreeId}`
      )
      if (!workspacePath || !current()) {
        return
      }
      const workspaceRoot = await realpath(workspacePath)
      if (
        !isDescendantOrEqualExact(hook.cwd, workspacePath) &&
        !isDescendantOrEqualExact(hook.cwd, workspaceRoot)
      ) {
        return
      }
      const cwd = await realpath(hook.cwd)
      if (!isDescendantOrEqualExact(cwd, workspaceRoot) || !current()) {
        return
      }
      // With overlapping submissions a session-only Stop cannot identify which prompt its
      // inline response answers. Only matching native turn records can disambiguate it.
      let markdown = open.needsJournal ? undefined : hook.markdown
      if (markdown === undefined) {
        if (event.hookEventName !== 'Stop') {
          return
        }
        // The native writer may finish flushing after its Stop command returns.
        for (const wait of [0, 50, 150, 400, 800]) {
          if (wait) {
            await delay(wait)
          }
          if (!current()) {
            return
          }
          markdown = await readKiroGraphicsJournal({
            sessionId,
            cwd,
            prompt: open.prompt,
            openedAt: open.openedAt,
            stoppedAt: row.receivedAt,
            transcriptPath: hook.transcriptPath ?? open.transcriptPath
          })
          if (markdown !== undefined) {
            break
          }
        }
      }
      if (!markdown || markdown.length > 32 * 1024 || !current()) {
        return
      }
      // Snapshot files for this turn before sending it. Later overwrites of the same filename
      // must not change the artifact belonging to an earlier response. Text-only turns count too.
      const [images, files] = await Promise.all([
        loadKiroReplyImages(markdown, workspaceRoot, cwd),
        loadKiroNotebookFiles(markdown, workspaceRoot, cwd)
      ])
      if (!current()) {
        return
      }
      open.target.send(localKiroGraphicsChannel(paneKey), {
        ptyId: open.ptyId,
        sessionId,
        turnId,
        prompt: open.prompt.slice(0, 32 * 1024),
        startedAt: open.openedAt,
        markdown,
        images,
        files
      } satisfies LocalKiroGraphics)
    } catch {
      // Closing a pane, withdrawing a subscription, or losing a file must not affect Kiro.
    } finally {
      if (pending && turns.get(paneKey) === pending) {
        turns.delete(paneKey)
      }
    }
  }
}
