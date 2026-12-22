import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { focusPanePreservingOverlays } from '@/lib/pane-manager/pane-focus/pane-overlay-focus'
import { createKiroDelivery } from '@/lib/pane-manager/terminal-rendering/tern-lab-kiro-delivery'
import {
  getTernLabPane,
  isDesktopTernLabEnabled
} from '@/lib/pane-manager/terminal-rendering/tern-lab-pane'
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
  if (
    session.executionHostId !== 'local' ||
    session.terminalOwnerUnresolved ||
    session.connectionOwnerHydrating ||
    session.runtimeEnvironmentId ||
    session.worktreeConnectionId ||
    isRemoteRuntimePtyId(session.restoredPtyIdForTransport) ||
    !isDesktopTernLabEnabled()
  ) {
    lab?.dispose()
    return
  }
  const acceptsReply = (ptyId: string): boolean =>
    isCurrent() &&
    deps.isVisibleRef.current &&
    !isRemoteRuntimePtyId(ptyId) &&
    session.activePanePtyBinding === ptyId &&
    session.transport.getPtyId() === ptyId
  const canInteract = (): boolean =>
    isCurrent() && deps.isVisibleRef.current && deps.isActiveRef.current
  const isActivePane = (): boolean => manager.getActivePane()?.terminal === pane.terminal
  const graphics = createKiroDelivery({
    host: pane.container,
    accepts: acceptsReply,
    focus() {
      if (canInteract() && isActivePane()) {
        focusPanePreservingOverlays(pane)
      }
    }
  })
  // Main admits a prompt against this registration. Switching renderers must not rotate its token.
  try {
    const off = window.api.agentStatus.onLocalKiroGraphics?.(session.cacheKey, graphics.receive)
    if (off) {
      session.onLabPtyOwnerChanged = graphics.setOwner
      session.waitTeardowns.push(() => {
        session.onLabPtyOwnerChanged = undefined
        graphics.dispose()
        try {
          off()
        } catch (error) {
          console.warn('[tern-lab] Could not unsubscribe from Kiro graphics:', error)
        }
      })
    }
  } catch (error) {
    graphics.dispose()
    console.warn('[tern-lab] Kiro graphics unavailable:', error)
  }
  if (lab) {
    session.waitTeardowns.push(lab.dispose)
    lab.mount({
      isCurrent,
      acceptsReply,
      canInteract,
      isActivePane,
      onUserInput: graphics.showLive,
      activate: () => manager.setActivePane(pane.id, { focus: false, interaction: 'user' }),
      listenForReplies: (receive) =>
        window.api.agentStatus.onLocalCodexReply?.(session.cacheKey, receive)
    })
  }
}
