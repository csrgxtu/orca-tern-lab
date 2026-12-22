import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  localCodexReplyChannel,
  type LocalCodexReply
} from '../../../shared/agent-status/contracts/local-codex-reply'
import {
  LOCAL_KIRO_GRAPHICS_SUBSCRIBE,
  LOCAL_KIRO_GRAPHICS_UNSUBSCRIBE,
  localKiroGraphicsChannel,
  type LocalKiroGraphics
} from '../../../shared/agent-status/contracts/local-kiro-graphics'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  AGENT_STATUS_BACKEND_READY,
  type AgentStatusClearIpcPayload,
  type AgentStatusIpcPayload,
  type MigrationUnsupportedPtyEntry
} from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentInterruptInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-interrupt-intent'
import type { AgentQuestionAnsweredInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-question-answered-intent'
import type { AgentListVerdictUpdate } from '../../../shared/agent-status/presentation/agent-list-status'
import type { PreloadApi } from '../../api-types'

export const agentStatusApi = {
  onLocalCodexReply: (paneKey: string, callback: (reply: LocalCodexReply) => void) =>
    subscribeToIpc(localCodexReplyChannel(paneKey), (_event, reply: LocalCodexReply) =>
      callback(reply)
    ),
  onLocalKiroGraphics: (paneKey: string, callback: (graphics: LocalKiroGraphics) => void) => {
    if (typeof paneKey !== 'string' || paneKey.length > 200 || !parsePaneKey(paneKey)) {
      throw new TypeError('Expected a terminal pane key')
    }
    if (typeof callback !== 'function') {
      throw new TypeError('Expected a graphics listener')
    }
    const id = crypto.randomUUID()
    let admitted = false
    let closed = false
    const detach = subscribeToIpc(
      localKiroGraphicsChannel(paneKey),
      (_event, message: LocalKiroGraphics | string) => {
        // The acknowledgement precedes new graphics on this channel. Ignore anything
        // already in flight from an earlier mount, including its acknowledgement.
        if (typeof message === 'string') {
          if (message === id) {
            admitted = true
          }
        } else if (admitted && !closed) {
          callback(message)
        }
      }
    )
    try {
      ipcRenderer.send(LOCAL_KIRO_GRAPHICS_SUBSCRIBE, paneKey, id)
    } catch (error) {
      detach()
      throw error
    }
    return () => {
      if (!closed) {
        closed = true
        detach()
        ipcRenderer.send(LOCAL_KIRO_GRAPHICS_UNSUBSCRIBE, id)
      }
    }
  },
  onSet: (callback: (data: AgentStatusIpcPayload) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: AgentStatusIpcPayload) =>
      callback(data)
    return subscribeToIpc('agentStatus:set', listener)
  },
  onClear: (callback: (data: AgentStatusClearIpcPayload) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: AgentStatusClearIpcPayload) =>
      callback(data)
    return subscribeToIpc('agentStatus:clear', listener)
  },
  getSnapshot: (): Promise<AgentStatusIpcPayload[]> =>
    ipcRenderer.invoke('agentStatus:getSnapshot'),
  inferInterrupt: (request: AgentInterruptInferenceRequest): Promise<boolean> =>
    ipcRenderer.invoke('agentStatus:inferInterrupt', request),
  hasVerifiableAgentProcess: (paneKey: string): Promise<boolean> =>
    ipcRenderer.invoke('agentStatus:hasVerifiableAgentProcess', paneKey),
  inferQuestionAnswered: (request: AgentQuestionAnsweredInferenceRequest): Promise<boolean> =>
    ipcRenderer.invoke('agentStatus:inferQuestionAnswered', request),
  onMigrationUnsupported: (
    callback: (entry: MigrationUnsupportedPtyEntry) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, entry: MigrationUnsupportedPtyEntry) =>
      callback(entry)
    return subscribeToIpc('agentStatus:migrationUnsupported', listener)
  },
  onMigrationUnsupportedClear: (callback: (data: { ptyId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { ptyId: string }) => callback(data)
    return subscribeToIpc('agentStatus:migrationUnsupportedClear', listener)
  },
  onLegacyWorkerTerminalRecovery: (
    callback: (data: {
      paneKey: string
      resolution: 'adopted' | 'exited' | 'rolled_back'
      ptyId?: string
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        paneKey: string
        resolution: 'adopted' | 'exited' | 'rolled_back'
        ptyId?: string
      }
    ) => callback(data)
    return subscribeToIpc('agentStatus:legacyWorkerTerminalRecovery', listener)
  },
  onRestartOffersChanged: (callback: () => void): (() => void) => {
    const listener = () => callback()
    return subscribeToIpc('agentStatus:restartOffersChanged', listener)
  },
  hasRestartOffers: (): Promise<boolean> => ipcRenderer.invoke('agentStatus:hasRestartOffers'),
  getMigrationUnsupportedSnapshot: (): Promise<MigrationUnsupportedPtyEntry[]> =>
    ipcRenderer.invoke('agentStatus:getMigrationUnsupportedSnapshot'),
  drop: (paneKey: string): void => {
    ipcRenderer.send('agentStatus:drop', paneKey)
  },
  publishListVerdicts: (update: AgentListVerdictUpdate | null): void => {
    ipcRenderer.send('agentStatus:listVerdicts', update)
  },
  reconcileEndedProcess: (paneKey: string): void => {
    ipcRenderer.send('agentStatus:reconcileEndedProcess', paneKey)
  },
  dropByTabPrefix: (tabId: string): void => {
    ipcRenderer.send('agentStatus:dropByTabPrefix', tabId)
  },
  retirePaneAuthority: (paneKey: string, retirementId?: string): void => {
    ipcRenderer.send('agentStatus:retirePaneAuthority', paneKey, retirementId)
  },
  restorePaneAuthority: (paneKey: string): void => {
    ipcRenderer.send('agentStatus:restorePaneAuthority', paneKey)
  },
  transferPaneAuthority: (args: {
    fromPaneKey: string
    toPaneKey: string
    ptyId?: string
  }): void => {
    ipcRenderer.send('agentStatus:transferPaneAuthority', args)
  },
  onBackendReady: (callback: (incarnation: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, incarnation: string) =>
      callback(incarnation)
    return subscribeToIpc(AGENT_STATUS_BACKEND_READY, listener)
  }
} satisfies PreloadApi['agentStatus']
