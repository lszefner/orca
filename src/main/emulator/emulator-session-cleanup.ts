import type { EmulatorSessionRegistry } from './emulator-session-registry'
import type { EmulatorBackend, EmulatorTargetOpts } from './backends/emulator-backend'
import type { EmulatorBackendKind } from './emulator-types'
import type { EmulatorStartLeaseRegistry } from './emulator-start-lease-registry'

export async function destroyManagedEmulatorSessions(
  registry: EmulatorSessionRegistry,
  backendForKind: (kind: EmulatorBackendKind) => EmulatorBackend | null,
  leases: EmulatorStartLeaseRegistry
): Promise<void> {
  const promises: Promise<unknown>[] = []
  for (const session of registry.listSessions()) {
    if (!session.managed) {
      continue
    }
    const backend = backendForKind(session.backend)
    if (!backend) {
      continue
    }
    promises.push(
      leases
        .cleanupWhenIdle(backend, registry.toSessionInfo(session), () => false, {
          shutdownDevice: !session.needsInputRecovery
        })
        .catch(() => {})
    )
  }
  await Promise.allSettled(promises)
  registry.clear()
}

export async function stopEmulatorTarget(
  device: string | undefined,
  worktreeId: string | undefined,
  shutdown: boolean,
  registry: EmulatorSessionRegistry,
  resolve: (opts: EmulatorTargetOpts) => Promise<{ backend: EmulatorBackend; device: string }>,
  assertDevice: (udid: string) => void,
  stopWorkspace: (id: string, options: { shutdownDevice: boolean }) => Promise<string | null>
): Promise<string> {
  const target = await resolve({ device, worktreeId })
  const udid = await target.backend.resolveDeviceId(target.device)
  assertDevice(udid)
  if (!device && worktreeId) {
    return (await stopWorkspace(worktreeId, { shutdownDevice: shutdown })) ?? udid
  }
  const session = registry.getSession(udid)
  await target.backend.stopHelperForDevice(udid, {
    helperPid: session?.pid,
    includeOrphaned: true,
    shutdownDevice: shutdown && !session?.needsInputRecovery
  })
  registry.clearSessionAndWorktrees(udid)
  return udid
}
