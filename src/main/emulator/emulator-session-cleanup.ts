import type { EmulatorBridge } from './emulator-bridge'
import type { EmulatorBackend, EmulatorBackendKind } from './backends/emulator-backend'
import { EmulatorError } from './emulator-errors'
import type { EmulatorSessionRegistry } from './emulator-session-registry'
import type { EmulatorStartLeaseRegistry } from './emulator-start-lease-registry'
import type { EmulatorInputRepair } from './emulator-input-repair'

export async function stopTargetSession(
  registry: EmulatorSessionRegistry,
  leases: EmulatorStartLeaseRegistry,
  backend: EmulatorBackend,
  udid: string,
  shutdown: boolean
): Promise<string> {
  const session = registry.getSession(udid)
  const shutdownDevice = shutdown && !session?.needsInputRecovery
  await leases.cleanupWhenIdle(backend, registry.sessionInfoOrTarget(udid), () => false, {
    includeOrphaned: true,
    shutdownDevice,
    force: true,
    validate: () => {
      if (
        registry.getSession(udid) !== session ||
        (shutdownDevice && session?.needsInputRecovery)
      ) {
        throw new EmulatorError(
          'emulator_attach_superseded',
          'The emulator changed before it could be stopped.'
        )
      }
    }
  })
  registry.clearIfUnchanged(udid, session)
  return udid
}

export async function destroySessions(
  registry: EmulatorSessionRegistry,
  leases: EmulatorStartLeaseRegistry,
  backendForKind: (kind: EmulatorBackendKind) => EmulatorBackend | null
): Promise<void> {
  const promises = registry
    .listSessions()
    .filter((session) => session.managed)
    .map(async (session) => {
      const backend = backendForKind(session.backend)
      if (!backend) {
        return
      }
      const shutdownDevice = !session.needsInputRecovery
      await leases.cleanupWhenIdle(backend, registry.toSessionInfo(session), () => false, {
        shutdownDevice,
        releaseOnShutdownFailure: shutdownDevice,
        force: true,
        validate: () => {
          if (
            registry.getSession(session.deviceUdid) !== session ||
            (shutdownDevice && session.needsInputRecovery)
          ) {
            throw new EmulatorError(
              'emulator_attach_superseded',
              'The emulator changed before shutdown.'
            )
          }
        }
      })
      registry.clearIfUnchanged(session.deviceUdid, session)
    })
  await Promise.allSettled(promises)
}

export async function stopForSwitch(
  bridge: EmulatorBridge,
  registry: EmulatorSessionRegistry,
  worktreeId: string,
  stop: (shutdownDevice: boolean) => Promise<string | null>,
  assertCurrent?: () => void
): Promise<string | null> {
  const key = registry.getActiveSessionKey(worktreeId)
  const session = key ? registry.getSession(key) : undefined
  const active = bridge.getActiveForWorktree(worktreeId)
  const shutdownDevice =
    !session?.needsInputRecovery &&
    active?.backend !== 'android' &&
    !!(await bridge.getReusableActiveForWorktree(worktreeId))
  assertCurrent?.()
  if (
    registry.getActiveSessionKey(worktreeId) !== key ||
    (key && registry.getSession(key) !== session)
  ) {
    throw new EmulatorError(
      'emulator_attach_superseded',
      'The active emulator changed during device selection.'
    )
  }
  return stop(shutdownDevice)
}

export async function stopActiveWorkspace(
  worktreeId: string,
  options: { shutdownDevice?: boolean; managedOnly?: boolean },
  registry: EmulatorSessionRegistry,
  inputRepair: EmulatorInputRepair,
  leases: EmulatorStartLeaseRegistry,
  backendForKind: (kind: EmulatorBackendKind) => EmulatorBackend | null
): Promise<string | null> {
  const key = registry.getActiveSessionKey(worktreeId)
  if (!key) {
    return null
  }
  inputRepair.assertDeviceNotRepairing(key)
  const session = registry.getSession(key)
  registry.unregisterWorktree(worktreeId)
  if (!session || (options.managedOnly && !session.managed)) {
    return null
  }
  if (registry.hasActiveWorktreeForSession(key)) {
    return session.deviceUdid
  }
  const backend = backendForKind(session.backend)
  if (!backend) {
    return null
  }
  const sessionInfo = registry.toSessionInfo(session)
  const shutdownDevice = options.shutdownDevice && !session.needsInputRecovery
  try {
    await leases.cleanupWhenIdle(
      backend,
      sessionInfo,
      (info) => registry.hasActiveWorktreeForSession(info.deviceUdid),
      {
        includeOrphaned: !options.managedOnly,
        shutdownDevice,
        validate: () => {
          if (
            registry.getSession(key) !== session ||
            (shutdownDevice && session.needsInputRecovery)
          ) {
            throw new EmulatorError(
              'emulator_attach_superseded',
              'The emulator changed before it could be stopped.'
            )
          }
        }
      }
    )
  } catch (error) {
    registry.restoreIfUnchanged(worktreeId, session)
    throw error
  }
  if (!registry.hasActiveWorktreeForSession(key)) {
    registry.clearIfUnchanged(key, session)
  }
  return session.deviceUdid
}
