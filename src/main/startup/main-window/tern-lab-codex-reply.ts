import { app } from 'electron'
import type { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { ownerWindowShowsAgentPane } from '../../agent-hooks/window/owner-window-agent-status'
import {
  localCodexReplyChannel,
  type LocalCodexReply
} from '../../../shared/agent-status/contracts/local-codex-reply'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { ownerOfTab } from '../../window/app-window-routing'
import { appWindowByKey } from '../../window/app-window-registry'
import { mainProcessState } from '../main-process-state'

type OpenTurn = {
  ptyId: string
  handle: string
  incarnation: number
  sessionId: string
  turnId: string
}

/** Isolated main-owned desktop only. No status broadcast, persisted reply, or transcript read. */
export function installTernLabCodexReply(server: AgentHookServer): void {
  if (
    process.env.VITE_ORCA_TERN_LAB !== '1' ||
    app.isPackaged ||
    mainProcessState.isServeMode ||
    server.onLocalCodexTurn
  ) {
    return
  }
  // One outstanding opener per pane. Keep identity, never the prompt or its answer.
  const opened = new Map<string, OpenTurn>()
  server.subscribeStatusDrop((paneKey) => opened.delete(paneKey))
  server.subscribePaneStatusClear((clear) => {
    if ('paneKey' in clear) {
      opened.delete(clear.paneKey)
    }
  })
  server.onLocalCodexTurn = (event, row) => {
    const { paneKey, tabId, worktreeId, nativeTurnKey: turnId } = event
    const sessionId = event.providerSession?.id
    const observation = row.observation
    if (
      !sessionId ||
      !turnId ||
      !tabId ||
      !worktreeId ||
      event.source !== 'codex' ||
      event.toolAgentId ||
      event.isReplay ||
      event.connectionId !== null ||
      row.source !== 'codex' ||
      row.executionHost === 'shared' ||
      row.structuredHost ||
      row.providerSession?.id !== sessionId ||
      row.payload.agentType !== 'codex' ||
      observation?.origin !== 'hook' ||
      observation.kind !== 'transition' ||
      row.hostTurn?.owner !== `codex:${sessionId}` ||
      row.hostTurn.currentTurnKey !== `turn:${turnId}`
    ) {
      return
    }

    try {
      const runtime = mainProcessState.core.runtime
      if (!runtime || !ownerWindowShowsAgentPane(runtime, { paneKey, worktreeId })) {
        return
      }
      const pane = runtime.resolveTerminalPane(paneKey, worktreeId)
      if (
        !pane.connected ||
        !pane.ptyId ||
        pane.executionHostId !== 'local' ||
        pane.tabId !== tabId ||
        makePaneKey(pane.tabId, pane.leafId) !== paneKey ||
        (row.terminalHandle && row.terminalHandle !== pane.handle)
      ) {
        return
      }

      if (event.hookEventName === 'UserPromptSubmit') {
        if (row.payload.mainAgent?.state === 'working') {
          opened.delete(paneKey)
          if (opened.size >= 256) {
            const oldest = opened.keys().next().value
            if (oldest !== undefined) {
              opened.delete(oldest)
            }
          }
          opened.set(paneKey, {
            ptyId: pane.ptyId,
            handle: pane.handle,
            incarnation: observation.incarnation,
            sessionId,
            turnId
          })
        }
        return
      }
      const open = opened.get(paneKey)
      if (!open || open.sessionId !== sessionId || open.turnId !== turnId) {
        return
      }
      opened.delete(paneKey) // Exactly once, including a refused/late end or closed owner window.
      const markdown = event.replyCandidate
      const lead = row.payload.mainAgent
      if (
        open.ptyId !== pane.ptyId ||
        open.handle !== pane.handle ||
        open.incarnation !== observation.incarnation ||
        event.hookEventName !== 'Stop' ||
        row.turnEndDisposition !== 'identified' ||
        row.hostTurn.completed?.turnKey !== row.hostTurn.currentTurnKey ||
        lead?.state !== 'done' ||
        (lead.outcome !== undefined && lead.outcome !== 'success') ||
        row.payload.interrupted ||
        row.payload.lastAssistantMessageIsToolOutput ||
        !markdown ||
        markdown.length > 32 * 1024 ||
        row.acceptedReply?.text !== markdown
      ) {
        return
      }

      const ws = runtime.resolveWorkspaceIdentity(worktreeId, { connectionId: null })
      const target = appWindowByKey(ownerOfTab(ws, tabId))?.window.webContents
      if (!target || target.isDestroyed()) {
        return
      }
      target.send(localCodexReplyChannel(paneKey), {
        ptyId: pane.ptyId,
        sessionId,
        turnId,
        markdown
      } satisfies LocalCodexReply)
    } catch {
      // A vanished pane or window must never interfere with the live hook/PTY.
    }
  }
}
