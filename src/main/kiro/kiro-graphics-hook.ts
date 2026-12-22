import { parseAgentHookJson } from '../../shared/agent-hook-listener/request-body'
import { isRecord } from '../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type {
  IncomingAgentHookEvent,
  EnrichedAgentHookEventPayload
} from '../agent-hooks/server/server-types'

export type KiroGraphicsHook = {
  cwd: string
  prompt?: string
  markdown?: string
  transcriptPath?: string
}

export type KiroTurnObserver = (
  event: IncomingAgentHookEvent,
  row: EnrichedAgentHookEventPayload,
  hook: KiroGraphicsHook,
  generation: number,
  stillCurrent: () => boolean
) => void

/** Read only the live lead hook's stdin, never a tool snapshot or the status card's capped preview. */
export function readKiroGraphicsHook(
  body: unknown,
  event: IncomingAgentHookEvent
): KiroGraphicsHook | undefined {
  if (
    !isRecord(body) ||
    event.source !== 'kiro' ||
    event.connectionId !== null ||
    event.isReplay ||
    event.toolAgentId
  ) {
    return undefined
  }
  // The managed script posts raw JSON with pane headers, or the same stdin in a form envelope.
  const payload = typeof body.payload === 'string' ? parseAgentHookJson(body.payload) : body.payload
  if (
    !isRecord(payload) ||
    !event.providerSession ||
    payload.session_id !== event.providerSession.id ||
    payload.hook_event_name !== event.hookEventName ||
    typeof payload.cwd !== 'string' ||
    payload.agent_id ||
    payload.parent_agent_id ||
    payload.stop_hook_active === true
  ) {
    return undefined
  }
  const cwd = payload.cwd
  const transcriptPath =
    typeof payload.transcript_path === 'string' ? payload.transcript_path : undefined
  if (event.hookEventName === 'userPromptSubmit' || event.hookEventName === 'UserPromptSubmit') {
    return typeof payload.prompt === 'string' && payload.prompt.trim()
      ? { cwd, transcriptPath, prompt: payload.prompt }
      : undefined
  }
  if (event.hookEventName !== 'stop' && event.hookEventName !== 'Stop') {
    return undefined
  }
  // V2 uses assistant_response. V3 lead Stop generally carries neither field.
  const markdown = [payload.assistant_response, payload.last_assistant_message].find(
    (text): text is string => typeof text === 'string' && text.trim().length > 0
  )
  return { cwd, transcriptPath, markdown }
}
