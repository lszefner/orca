import type { EmulatorBackend, EmulatorBackendKind } from './backends/emulator-backend'
import type { EmulatorSessionRegistry } from './emulator-session-registry'
import type { EmulatorStartLeaseRegistry } from './emulator-start-lease-registry'
import type { EmulatorInputRepair } from './emulator-input-repair'
import type { EmulatorSessionInfo } from './emulator-types'

export class EmulatorSessionCensus {
  constructor(
    private readonly registry: EmulatorSessionRegistry,
    private readonly leases: EmulatorStartLeaseRegistry,
    private readonly inputRepair: EmulatorInputRepair,
    private readonly backendForKind: (kind: EmulatorBackendKind) => EmulatorBackend | null
  ) {}

  private readonly cleanup = (kind: EmulatorBackendKind, info: EmulatorSessionInfo): void => {
    const backend = this.backendForKind(kind)
    if (backend) {
      void this.leases
        .cleanupWhenIdle(backend, info, (item) => !!this.registry.getSession(item.deviceUdid))
        .catch(() => {})
    }
  }

  listActiveSessions(worktreeId?: string) {
    return this.inputRepair.withLifecycleOperation(() =>
      this.registry.listLiveActive(
        worktreeId,
        this.backendForKind,
        this.inputRepair.inputRepairs.size > 0,
        this.cleanup
      )
    )
  }

  hasLiveManagedSessions(): Promise<boolean> {
    return this.inputRepair.hasLiveManagedSessions(() =>
      this.registry.pruneGoneManagedSessions(this.backendForKind, this.cleanup)
    )
  }
}
