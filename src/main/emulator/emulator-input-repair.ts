import { EmulatorError } from './emulator-errors'
import {
  SimulatorInputRepairPartialError,
  assertSimulatorReplacementOwned
} from './simulator-input-repair-error'
import type { EmulatorSessionInfo } from './emulator-types'
import type { EmulatorSessionState } from './emulator-bridge-types'
import type { EmulatorSessionRegistry } from './emulator-session-registry'
import type { IosEmulatorBackend } from './backends/ios-emulator-backend'
import type { EmulatorBackend } from './backends/emulator-backend'
import { readDeviceHubInputState } from './simulator-device-hub-input'
import { createInputRepairPublisher } from './simulator-input-repair-publication'
import { withSimulatorCensusFence } from './simulator-census-fence'

export type InputRepairPublication = (
  worktreeId: string,
  info: EmulatorSessionInfo,
  previousStreamUrl: string,
  repairError?: string
) => void

export class EmulatorInputRepair {
  private lifecycleOperations = 0
  private closed = false
  private readonly publishCurrentOwners: ReturnType<typeof createInputRepairPublisher>
  readonly inputRepairs = new Map<string, Promise<void>>()
  private readonly finishInputRepairs = new Map<string, () => void>()

  constructor(
    private readonly registry: EmulatorSessionRegistry,
    private readonly ios: IosEmulatorBackend,
    private readonly backendForDevice: (device: string) => Promise<EmulatorBackend>,
    private readonly assertRuntimeOpen: () => void
  ) {
    this.publishCurrentOwners = createInputRepairPublisher(registry, () => this.closed)
  }

  private assertOpen = (): void => {
    if (this.closed) {
      throw new EmulatorError('emulator_error', 'Emulator shutdown is in progress.')
    }
    this.assertRuntimeOpen()
  }

  closeAndDrain(): Promise<void> {
    this.closed = true
    return Promise.all(this.inputRepairs.values()).then(() => {})
  }

  async withLifecycleOperation<T>(operation: () => Promise<T>): Promise<T> {
    this.assertOpen()
    this.lifecycleOperations++
    try {
      return await operation()
    } finally {
      this.lifecycleOperations--
    }
  }

  withDeviceCensus<T>(udid: string, operation: () => Promise<T>): Promise<T> {
    this.assertOpen()
    return withSimulatorCensusFence(this.inputRepairs, udid, operation)
  }

  hasLiveManagedSessions(census: () => Promise<boolean>): Promise<boolean> {
    return this.inputRepairs.size > 0 ? Promise.resolve(true) : this.withLifecycleOperation(census)
  }

  captureInputRepair(
    worktreeId: string,
    deviceUdid: string,
    streamUrl: string
  ): EmulatorSessionState {
    this.assertOpen()
    const key = this.registry.getActiveSessionKey(worktreeId)
    const session = key ? this.registry.getSession(key) : undefined
    if (
      !session ||
      !session.managed ||
      session.needsInputRecovery ||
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
    expected: EmulatorSessionState,
    publish?: InputRepairPublication
  ): Promise<{
    status: 'clear' | 'reconnected' | 'blocked' | 'unknown' | 'failed'
    message?: string
    worktreeIds: string[]
    info?: EmulatorSessionInfo
  }> {
    this.assertOpen()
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
        this.assertOpen()
        if (
          this.registry.getActiveSessionKey(worktreeId) !== expected.deviceUdid ||
          this.registry.getSession(expected.deviceUdid) !== expected ||
          expected.needsInputRecovery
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
      let replacement: EmulatorSessionInfo | null
      try {
        replacement = await this.ios.repairInput(info, assertCurrent)
        if (replacement) {
          try {
            assertCurrent()
            assertSimulatorReplacementOwned(this.ios.ownsSession(replacement))
          } catch (error) {
            try {
              await this.ios.stopHelperForDevice(replacement.deviceUdid, {
                helperPid: replacement.helperPid
              })
            } catch (stopError) {
              throw new SimulatorInputRepairPartialError(
                `Could not stop the replacement helper. ${String(stopError)}`
              )
            }
            throw new SimulatorInputRepairPartialError(
              `Simulator apps may have closed. ${String(error)}`
            )
          }
        }
      } catch (error) {
        if (!(error instanceof SimulatorInputRepairPartialError)) {
          throw error
        }
        const worktreeIds = this.registry.invalidateInputSession(expected)
        this.publishCurrentOwners(worktreeIds, info, expected.streamUrl, publish, error.message)
        return { status: 'failed', worktreeIds, info, message: error.message }
      }
      if (!replacement) {
        assertCurrent()
        return { status: 'clear', worktreeIds: [] }
      }
      const worktreeIds = this.registry.replaceSession(expected, replacement)
      this.publishCurrentOwners(worktreeIds, replacement, expected.streamUrl, publish)
      const state = await readDeviceHubInputState(expected.deviceUdid).catch(
        () => 'unknown' as const
      )
      this.assertOpen()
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

  assertDeviceUsable(deviceUdid: string): void {
    this.assertDeviceNotRepairing(deviceUdid)
    const session = this.registry
      .listSessions()
      .find((item) => item.deviceUdid.toUpperCase() === deviceUdid.toUpperCase())
    if (session?.needsInputRecovery) {
      throw new EmulatorError(
        'emulator_no_active',
        'Simulator input needs reconnection. Connect again to restart its helper without shutting down the simulator.'
      )
    }
  }

  async recoverInputSession(
    worktreeId: string,
    device: string,
    publish?: InputRepairPublication
  ): Promise<{
    info: EmulatorSessionInfo
    worktreeIds: string[]
    previousStreamUrl: string
  } | null> {
    this.assertOpen()
    const key = this.registry.getActiveSessionKey(worktreeId)
    const session = key ? this.registry.getSession(key) : undefined
    if (!session?.needsInputRecovery) {
      return null
    }
    const repairKey = session.deviceUdid.toUpperCase()
    if (this.inputRepairs.has(repairKey) || this.lifecycleOperations > 1) {
      throw new EmulatorError(
        'emulator_error',
        'A simulator operation is in progress. Try connecting again.'
      )
    }
    this.inputRepairs.set(
      repairKey,
      new Promise<void>((resolve) => this.finishInputRepairs.set(repairKey, resolve))
    )
    const assertCurrent = () => {
      this.assertOpen()
      if (
        this.registry.getActiveSessionKey(worktreeId) !== key ||
        this.registry.getSession(session.deviceUdid) !== session ||
        !session.needsInputRecovery
      ) {
        throw new EmulatorError(
          'emulator_no_active',
          'The simulator session changed. Connect again.'
        )
      }
    }
    try {
      const backend = await this.backendForDevice(device)
      assertCurrent()
      if (backend.kind !== 'ios') {
        return null
      }
      const resolved = await this.ios.resolveDeviceId(device)
      assertCurrent()
      if (resolved.toUpperCase() !== session.deviceUdid.toUpperCase()) {
        return null
      }
      const oldInfo = this.registry.toSessionInfo(session)
      const info = await this.ios.restartInputHelper(oldInfo, assertCurrent)
      try {
        assertCurrent()
      } catch (error) {
        await this.ios.stopHelperForDevice(info.deviceUdid, { helperPid: info.helperPid })
        throw error
      }
      if (!this.ios.ownsSession(info)) {
        throw new EmulatorError(
          'emulator_helper_failed',
          'The replacement simulator helper exited.'
        )
      }
      const worktreeIds = this.registry.replaceSession(session, info)
      this.publishCurrentOwners(worktreeIds, info, oldInfo.streamUrl, publish)
      return { info, worktreeIds, previousStreamUrl: oldInfo.streamUrl }
    } finally {
      this.inputRepairs.delete(repairKey)
      this.finishInputRepairs.get(repairKey)?.()
      this.finishInputRepairs.delete(repairKey)
    }
  }

  async assertAttachAllowed(worktreeId: string | undefined, device: string): Promise<void> {
    this.assertOpen()
    if (
      this.inputRepairs.size === 0 &&
      !this.registry.listSessions().some((session) => session.needsInputRecovery)
    ) {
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
    this.assertDeviceUsable(resolved)
  }
}
