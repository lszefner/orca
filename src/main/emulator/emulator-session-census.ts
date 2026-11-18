import type { EmulatorBackend, EmulatorBackendKind } from './backends/emulator-backend'
import type { EmulatorSessionRegistry } from './emulator-session-registry'
import type { EmulatorStartLeaseRegistry } from './emulator-start-lease-registry'
import type { EmulatorInputRepair } from './emulator-input-repair'
import type { EmulatorSessionState } from './emulator-bridge-types'

export class EmulatorSessionCensus {
  constructor(
    private readonly registry: EmulatorSessionRegistry,
    private readonly leases: EmulatorStartLeaseRegistry,
    private readonly inputRepair: EmulatorInputRepair,
    private readonly backendForKind: (kind: EmulatorBackendKind) => EmulatorBackend | null
  ) {}

  private readonly cleanup = (kind: EmulatorBackendKind, session: EmulatorSessionState): void => {
    const backend = this.backendForKind(kind)
    if (!backend || session.needsInputRecovery) {
      return
    }
    const info = this.registry.toSessionInfo(session)
    void this.inputRepair
      .withLifecycleOperation(async () => {
        this.inputRepair.assertDeviceNotRepairing(info.deviceUdid)
        await this.leases.cleanupWhenIdle(backend, info, () => false, {
          force: true,
          validate: () => {
            this.inputRepair.assertDeviceNotRepairing(info.deviceUdid)
            if (
              this.registry.getSession(info.deviceUdid) !== session ||
              session.needsInputRecovery
            ) {
              throw new Error('The emulator changed during device census.')
            }
            if (kind === 'android') {
              const owned = backend.ownedSessionInfo?.(info.deviceUdid)
              if (owned && (!info.instanceId || owned.instanceId !== info.instanceId)) {
                throw new Error('The Android emulator stream changed during device census.')
              }
              this.registry.clearIfUnchanged(info.deviceUdid, session)
              if (!owned) {
                throw new Error('The Android emulator stream is already gone.')
              }
              return
            }
            this.registry.clearIfUnchanged(info.deviceUdid, session)
          }
        })
      })
      .catch(() => {})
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
