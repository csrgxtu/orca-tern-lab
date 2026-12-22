import {
  isServerRow,
  type EnrichedAgentHookEventPayload,
  type IncomingAgentHookEvent
} from '../agent-hooks/server/server-types'
import type { AgentHookEventPayload } from '../../shared/agent-hook-listener/listener-event'

/** A duplicate receipt may restamp the same Stop but cannot supersede the original live read. */
export function stillKiroObservation(
  current: AgentHookEventPayload | undefined,
  enriched: EnrichedAgentHookEventPayload,
  event: IncomingAgentHookEvent
): boolean {
  if (!current || !isServerRow(current)) {
    return false
  }
  return (
    current.observation === enriched.observation ||
    (!current.isReplay &&
      current.source === 'kiro' &&
      current.turnEndDisposition === 'ambiguous' &&
      current.hookEventName === event.hookEventName &&
      current.observation?.authorityId === enriched.observation?.authorityId &&
      current.observation?.incarnation === enriched.observation?.incarnation &&
      current.hostTurn?.owner === enriched.hostTurn?.owner &&
      current.hostTurn?.currentTurnKey === enriched.hostTurn?.currentTurnKey &&
      current.hostTurn?.completed?.endedAt === enriched.turnEndedAt &&
      current.providerSession?.id === enriched.providerSession?.id &&
      current.worktreeId === enriched.worktreeId &&
      !current.paneSleep &&
      !current.structuredHost &&
      !current.payload.interrupted)
  )
}
