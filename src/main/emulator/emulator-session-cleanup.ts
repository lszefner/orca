import type { EmulatorSessionRegistry } from './emulator-session-registry'
import type { EmulatorBackend, EmulatorTargetOpts } from './backends/emulator-backend'
import type { EmulatorBackendKind } from './emulator-types'

export async function destroyManagedEmulatorSessions(
  registry: EmulatorSessionRegistry,
  backendForKind: (kind: EmulatorBackendKind) => EmulatorBackend | null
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
      backend
        .stopHelperForDevice(session.deviceUdid, { helperPid: session.pid })
        .then(() =>
          session.needsInputRecovery ? undefined : backend.shutdownDevice(session.deviceUdid)
        )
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
  await target.backend.stopHelperForDevice(udid, {
    helperPid: registry.getSession(udid)?.pid,
    includeOrphaned: true
  })
  if (shutdown) {
    await target.backend.shutdownDevice(udid)
  }
  registry.clearSessionAndWorktrees(udid)
  return udid
}
