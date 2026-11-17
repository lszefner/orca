import { EmulatorError } from './emulator-errors'
import type { EmulatorSessionInfo } from './emulator-types'
import type { EmulatorSessionState } from './emulator-bridge-types'
import type { EmulatorSessionRegistry } from './emulator-session-registry'
import type { IosEmulatorBackend } from './backends/ios-emulator-backend'
import type { EmulatorBackend } from './backends/emulator-backend'
import { readDeviceHubInputState } from './simulator-device-hub-input'

export class EmulatorInputRepair {
  private lifecycleOperations = 0
  readonly inputRepairs = new Map<string, Promise<void>>()
  private readonly finishInputRepairs = new Map<string, () => void>()

  constructor(
    private readonly registry: EmulatorSessionRegistry,
    private readonly ios: IosEmulatorBackend,
    private readonly backendForDevice: (device: string) => Promise<EmulatorBackend>
  ) {}

  async withLifecycleOperation<T>(operation: () => Promise<T>): Promise<T> {
    this.lifecycleOperations++
    try {
      return await operation()
    } finally {
      this.lifecycleOperations--
    }
  }

  hasLiveManagedSessions(census: () => Promise<boolean>): Promise<boolean> {
    return this.inputRepairs.size > 0 ? Promise.resolve(true) : this.withLifecycleOperation(census)
  }

  captureInputRepair(
    worktreeId: string,
    deviceUdid: string,
    streamUrl: string
  ): EmulatorSessionState {
    const key = this.registry.getActiveSessionKey(worktreeId)
    const session = key ? this.registry.getSession(key) : undefined
    if (
      !session ||
      !session.managed ||
      session.backend !== 'ios' ||
      session.deviceUdid !== deviceUdid ||
      session.streamUrl !== streamUrl ||
      !this.ios.ownsSession(this.registry.toSessionInfo(session))
    ) {
      throw new EmulatorError(
        'emulator_no_active',
        'The simulator session changed. Reopen the repair prompt.'
      )
    }
    return session
  }

  async repairInput(
    worktreeId: string,
    expected: EmulatorSessionState
  ): Promise<{
    status: 'clear' | 'reconnected' | 'blocked' | 'unknown'
    worktreeIds: string[]
    info?: EmulatorSessionInfo
  }> {
    if (this.inputRepairs.has(expected.deviceUdid.toUpperCase()) || this.lifecycleOperations) {
      throw new EmulatorError(
        'emulator_error',
        'A simulator operation is in progress. Try repair again when it finishes.'
      )
    }
    this.inputRepairs.set(
      expected.deviceUdid.toUpperCase(),
      new Promise<void>((resolve) => {
        this.finishInputRepairs.set(expected.deviceUdid.toUpperCase(), resolve)
      })
    )
    try {
      const assertCurrent = () => {
        if (
          this.registry.getActiveSessionKey(worktreeId) !== expected.deviceUdid ||
          this.registry.getSession(expected.deviceUdid) !== expected
        ) {
          throw new EmulatorError(
            'emulator_no_active',
            'The simulator session changed. Reopen the repair prompt.'
          )
        }
      }
      assertCurrent()
      const info = this.registry.toSessionInfo(expected)
      if (!this.ios.ownsSession(info)) {
        throw new EmulatorError(
          'emulator_no_active',
          'The simulator helper is no longer owned by this session.'
        )
      }
      const replacement = await this.ios.repairInput(info, assertCurrent)
      if (!replacement) {
        return { status: 'clear', worktreeIds: [] }
      }
      const worktreeIds = this.registry.replaceSession(expected, replacement)
      const state = await readDeviceHubInputState(expected.deviceUdid).catch(
        () => 'unknown' as const
      )
      return {
        status: state === 'blocked' ? 'blocked' : state === 'clear' ? 'reconnected' : 'unknown',
        worktreeIds,
        info: replacement
      }
    } finally {
      this.inputRepairs.delete(expected.deviceUdid.toUpperCase())
      this.finishInputRepairs.get(expected.deviceUdid.toUpperCase())?.()
      this.finishInputRepairs.delete(expected.deviceUdid.toUpperCase())
    }
  }

  assertDeviceNotRepairing(deviceUdid: string | undefined): void {
    if (deviceUdid && this.inputRepairs.has(deviceUdid.toUpperCase())) {
      throw new EmulatorError(
        'emulator_error',
        'Input repair is in progress for this simulator. Try again when it finishes.'
      )
    }
  }

  async assertAttachAllowed(worktreeId: string | undefined, device: string): Promise<void> {
    if (this.inputRepairs.size === 0) {
      return
    }
    this.assertDeviceNotRepairing(
      worktreeId ? (this.registry.getActiveSessionKey(worktreeId) ?? undefined) : undefined
    )
    const backend = await this.backendForDevice(device)
    if (backend.kind === 'android') {
      return
    }
    const resolved = await backend.resolveDeviceId(device).catch(() => null)
    if (!resolved) {
      throw new EmulatorError(
        'emulator_error',
        'Cannot resolve the emulator while input repair is in progress. Try again when it finishes.'
      )
    }
    this.assertDeviceNotRepairing(resolved)
  }
}
