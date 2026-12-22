import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { getTernLabPane } from '@/lib/pane-manager/terminal-rendering/tern-lab-pane'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import { installPtyInputForward } from './input/pty-input-forward'
import { installPtyResizeForward } from './geometry/pty-resize-forward'
import { installPtyResizeGeometry } from './geometry/pty-resize-geometry'

export function bindPanePtyView(session: ConnectPanePtySession, isCurrent: () => boolean): void {
  installPtyInputForward(session)
  installPtyResizeForward(session)
  installPtyResizeGeometry(session)
  if (!import.meta.env.DEV) {
    return
  }
  const { pane, manager, deps } = session
  const lab = getTernLabPane(pane.terminal)
  if (!lab) {
    return
  }
  if (
    session.executionHostId !== 'local' ||
    session.terminalOwnerUnresolved ||
    session.connectionOwnerHydrating ||
    session.runtimeEnvironmentId ||
    session.worktreeConnectionId ||
    isRemoteRuntimePtyId(session.restoredPtyIdForTransport)
  ) {
    lab.dispose()
    return
  }
  session.waitTeardowns.push(lab.dispose)
  lab.mount({
    isCurrent,
    acceptsReply: (ptyId) =>
      isCurrent() &&
      deps.isVisibleRef.current &&
      session.activePanePtyBinding === ptyId &&
      session.transport.getPtyId() === ptyId,
    listenForReplies: (receive) =>
      window.api.agentStatus.onLocalCodexReply?.(session.cacheKey, receive),
    listenForKiroGraphics: (receive) =>
      window.api.agentStatus.onLocalKiroGraphics?.(session.cacheKey, receive),
    canInteract: () => isCurrent() && deps.isVisibleRef.current && deps.isActiveRef.current,
    isActivePane: () => manager.getActivePane()?.terminal === pane.terminal,
    activate: () => manager.setActivePane(pane.id, { focus: false, interaction: 'user' })
  })
}
