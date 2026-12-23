import type { EmulatorBridge } from './emulator-bridge'
import type {
  EmulatorBackend,
  EmulatorBackendKind,
  EmulatorTargetOpts
} from './backends/emulator-backend'
import { EmulatorError } from './emulator-errors'
import type { EmulatorSessionRegistry } from './emulator-session-registry'
import type {
  EmulatorStartLease,
  EmulatorStartLeaseRegistry
} from './emulator-start-lease-registry'
import type { EmulatorInputRepair } from './emulator-input-repair'
import type { EmulatorSessionInfo } from './emulator-types'

export async function stopTargetSession(
  registry: EmulatorSessionRegistry,
  leases: EmulatorStartLeaseRegistry,
  backend: EmulatorBackend,
  udid: string,
  shutdown: boolean
): Promise<string> {
  const session = registry.getSession(udid)
  if (shutdown && session?.needsInputRecovery) {
    throw new EmulatorError('emulator_error', 'Simulator input needs reconnection before shutdown.')
  }
  const shutdownDevice = shutdown && !session?.needsInputRecovery
  const info = session
    ? registry.toSessionInfo(session)
    : (backend.ownedSessionInfo?.(udid) ?? registry.sessionInfoOrTarget(udid))
  await leases.cleanupWhenIdle(backend, info, () => false, {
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
  backendForKind: (kind: EmulatorBackendKind) => EmulatorBackend | null,
  backends: EmulatorBackend[],
  options: { deadline?: number; signal?: AbortSignal } = {}
): Promise<void> {
  await leases.closeAndDrain(options)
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
  const results = await Promise.allSettled(promises)
  for (const result of results) {
    if (result.status === 'rejected') {
      console.warn(
        '[emulator] Session shutdown incomplete; ownership may be retained:',
        result.reason
      )
    }
  }
  const remaining = await Promise.allSettled(
    backends.map((backend) => backend.stopOwnedHelpers?.())
  )
  const failure = remaining.find((result) => result.status === 'rejected')
  if (failure?.status === 'rejected') {
    throw failure.reason
  }
  const shutdownFailure = results.find((result) => result.status === 'rejected')
  if (shutdownFailure?.status === 'rejected') {
    throw shutdownFailure.reason
  }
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
  if (options.shutdownDevice && session?.needsInputRecovery) {
    throw new EmulatorError('emulator_error', 'Simulator input needs reconnection before shutdown.')
  }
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

export async function reusableForWorkspace(
  registry: EmulatorSessionRegistry,
  backendForKind: (kind: EmulatorBackendKind) => EmulatorBackend | null,
  worktreeId: string,
  device?: string
): Promise<EmulatorSessionInfo | null> {
  const active = registry.getActiveForWorktree(worktreeId)
  if (!active) {
    return null
  }
  const backend = backendForKind(active.backend ?? 'ios')
  if (!backend) {
    return null
  }
  const generation = registry.generationForDevice(active.deviceUdid)
  const assertOwner = () => {
    if (!registry.isCurrentOwner(worktreeId, active.deviceUdid, generation)) {
      throw new EmulatorError(
        'emulator_attach_superseded',
        'The active emulator changed during the connection check.'
      )
    }
  }
  if (device) {
    const resolved = await backend.resolveDeviceId(device).catch(() => null)
    assertOwner()
    if (resolved !== active.deviceUdid) {
      return null
    }
  }
  const reusable = await backend.isSessionReusable(active)
  assertOwner()
  return reusable ? active : null
}

export async function stopEmulatorTarget(
  bridge: EmulatorBridge,
  registry: EmulatorSessionRegistry,
  leases: EmulatorStartLeaseRegistry,
  inputRepair: EmulatorInputRepair,
  resolve: (opts: EmulatorTargetOpts) => Promise<{ backend: EmulatorBackend; device: string }>,
  device: string | undefined,
  worktreeId: string | undefined,
  shutdown: boolean
): Promise<string> {
  if (!device && worktreeId) {
    const stopped = await bridge.stopActiveForWorktree(worktreeId, { shutdownDevice: shutdown })
    if (!stopped) {
      throw new EmulatorError(
        'emulator_no_active',
        'No active emulator for this worktree — use orca emulator attach or open the pane'
      )
    }
    return stopped
  }
  const target = await resolve({ device, worktreeId })
  const udid = await target.backend.resolveDeviceId(target.device)
  inputRepair.assertDeviceNotRepairing(udid)
  return stopTargetSession(registry, leases, target.backend, udid, shutdown)
}

export async function acquireEmulatorHelper(
  leases: EmulatorStartLeaseRegistry,
  registry: EmulatorSessionRegistry,
  inputRepair: EmulatorInputRepair,
  backendForDevice: (device: string) => Promise<EmulatorBackend>,
  device: string
): Promise<EmulatorStartLease> {
  const backend = await backendForDevice(device)
  if (
    backend.kind === 'ios' &&
    (inputRepair.inputRepairs.size ||
      registry.listSessions().some((session) => session.needsInputRecovery))
  ) {
    const udid = await backend.resolveDeviceId(device)
    inputRepair.assertDeviceUsable(udid)
  }
  return leases.acquire(backend, device, (info) =>
    registry.hasActiveWorktreeForSession(info.deviceUdid)
  )
}

export function closeAndDestroyEmulatorSessions(
  registry: EmulatorSessionRegistry,
  leases: EmulatorStartLeaseRegistry,
  inputRepair: EmulatorInputRepair,
  backendForKind: (kind: EmulatorBackendKind) => EmulatorBackend | null,
  backends: EmulatorBackend[],
  options: { deadline?: number; signal?: AbortSignal }
): Promise<void> {
  const repairs = inputRepair.closeAndDrain()
  const starts = leases.closeAndDrain(options)
  return Promise.all([repairs, starts]).then(() => {
    if (options.signal?.aborted || performance.now() >= (options.deadline ?? Infinity)) {
      throw new EmulatorError(
        'emulator_error',
        'Emulator shutdown deadline expired; ownership retained.'
      )
    }
    return destroySessions(registry, leases, backendForKind, backends, options)
  })
}
