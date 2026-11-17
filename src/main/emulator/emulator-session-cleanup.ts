import type { EmulatorSessionRegistry } from './emulator-session-registry'
import type { EmulatorBackend } from './backends/emulator-backend'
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
        .then(() => backend.shutdownDevice(session.deviceUdid))
        .catch(() => {})
    )
  }
  await Promise.allSettled(promises)
  registry.clear()
}
