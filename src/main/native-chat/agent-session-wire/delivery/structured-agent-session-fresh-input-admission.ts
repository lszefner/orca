import { refuseLiveInput } from '../providers/structured-agent-session-dispatch-input'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  structuredAgentSessionPermissionRequiresAcquisition,
  type LaunchToolsRefresh,
  type StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import {
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitHostInput,
  type StructuredAgentSessionInputAdmission
} from './structured-agent-session-input-admission'

export async function accountSwitchRefreshDue(
  deps: Pick<StructuredAgentSessionDeliveryLoopDeps, 'childOnOtherAccount' | 'retainedWork'>,
  sessionId: string,
  next: AgentJournalSubmission,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted || !deps.childOnOtherAccount) {
    return false
  }
  try {
    const other = await waitForPromiseWithSignal(deps.childOnOtherAccount(sessionId, next), signal)
    if (!other || signal?.aborted) {
      return false
    }
    const retained = deps.retainedWork
      ? await waitForPromiseWithSignal(deps.retainedWork(sessionId, next.clientMessageId), signal)
      : false
    return retained !== true
  } catch (error) {
    if (signal?.aborted) {
      return false
    }
    throw error
  }
}

export function createFreshInputAdmission(
  deps: StructuredAgentSessionDeliveryLoopDeps,
  sessionId: string,
  next: AgentJournalSubmission,
  getBinding: () => StructuredAgentSessionProviderChild,
  validate: (signal?: AbortSignal) => Promise<void>,
  toolsRefresh: () => Promise<LaunchToolsRefresh>
): StructuredAgentSessionAdmitHostInput {
  return async (enqueue, signal, prepare, kind = 'fresh') => {
    let admission: StructuredAgentSessionInputAdmission | undefined
    const invoked = deps.serialize(sessionId, async () => {
      await validate(signal)
      const body = kind === 'fresh' ? await prepare(getBinding().fence) : undefined
      await validate(signal)
      const mode = deps.immediatePermission?.(sessionId)
      const needsPermission = () =>
        mode &&
        structuredAgentSessionPermissionRequiresAcquisition(
          deps.adapter,
          sessionId,
          getBinding().permissionMode,
          mode
        )
      if (needsPermission()) {
        return { kind: 'acquire' as const, reason: 'permission' as const }
      }
      const verifying = typeof kind === 'object'
      const outdated = verifying && deps.launchToolsRefreshDue?.outdated?.(sessionId)
      // A new turn after Orca changed the bot's tools starts a child that has them; a send that
      // joins work still owed goes to this child with the tools it has.
      // Pending too: an outgrown kept child gets no input until it can be replaced.
      if ((await toolsRefresh()) !== 'not-due') {
        return { kind: 'acquire' as const, reason: 'tools' as const }
      }
      const retained = await deps.retainedWork?.(sessionId, next.clientMessageId)
      if (retained !== true && (await deps.childOnOtherAccount?.(sessionId, next))) {
        return { kind: 'acquire' as const, reason: 'account' as const }
      }
      await validate(signal)
      if (verifying) {
        const child = getBinding()
        await kind.verify()
        // No more awaits: saved permissions and tool epochs can change during verification.
        signal?.throwIfAborted()
        if (child !== getBinding() || child.phase !== 'ready' || child.close) {
          throw new StructuredAgentSessionInputNotAdmitted()
        }
        if (mode !== deps.immediatePermission?.(sessionId) || needsPermission()) {
          return { kind: 'acquire' as const, reason: 'permission' as const }
        }
        if (deps.launchToolsRefreshDue?.outdated?.(sessionId)) {
          if (outdated && !retained) {
            // An unreadable list leaves the same idle child stale across reacquisition.
            refuseLiveInput()
          }
          if (!outdated) {
            return { kind: 'acquire' as const, reason: 'tools' as const }
          }
        }
      }
      admission = enqueue(mode ?? 'own', retained === true, body)
      return admission
    })
    try {
      return await waitForPromiseWithSignal(invoked, signal)
    } catch (error) {
      // Enqueue is synchronous; Promise delivery must not turn an actual write into a withdrawal.
      if (admission?.kind === 'sent') {
        return admission
      }
      await validate(signal)
      throw error
    }
  }
}
