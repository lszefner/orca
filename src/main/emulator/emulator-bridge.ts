import { platform } from 'node:os'
import { EmulatorError } from './emulator-errors'
import type { EmulatorActiveSession, EmulatorSessionInfo } from './emulator-types'
import type { SimulatorDevice } from './simctl-simulator-devices'
import type { EmulatorBridgeOptions, EmulatorSessionState } from './emulator-bridge-types'
import { EmulatorInputRepair } from './emulator-input-repair'
import { destroyManagedEmulatorSessions, stopEmulatorTarget } from './emulator-session-cleanup'
import type { EmulatorGesturePoint } from './emulator-gesture-sender'
import { EmulatorSessionRegistry, shouldShutdownOnSwitch } from './emulator-session-registry'
import {
  EmulatorStartLeaseRegistry,
  type EmulatorStartLease
} from './emulator-start-lease-registry'
import { listAvailableEmulatorDevices } from './emulator-device-inventory'
import { EmulatorControls } from './emulator-controls'
import { IosEmulatorBackend } from './backends/ios-emulator-backend'
import { AndroidEmulatorBackend } from './backends/android-emulator-backend'
import type {
  EmulatorBackend,
  EmulatorBackendCapabilities,
  EmulatorBackendKind,
  EmulatorDevice,
  EmulatorTargetOpts
} from './backends/emulator-backend'

export class EmulatorBridge {
  private readonly sessionRegistry = new EmulatorSessionRegistry()
  private readonly controls: EmulatorControls
  private readonly inputRepair: EmulatorInputRepair
  private readonly startLeases = new EmulatorStartLeaseRegistry()
  private readonly backends: EmulatorBackend[]
  private readonly iosBackend: IosEmulatorBackend
  private readonly androidBackend: AndroidEmulatorBackend

  constructor(options: EmulatorBridgeOptions = {}) {
    this.iosBackend = new IosEmulatorBackend(options)
    this.androidBackend = new AndroidEmulatorBackend()
    this.inputRepair = new EmulatorInputRepair(this.sessionRegistry, this.iosBackend, (device) =>
      this.backendForDevice(device)
    )
    // Register all backends so explicit targets reach their own host-support errors.
    this.controls = new EmulatorControls(
      this.sessionRegistry,
      (opts) => this.resolveTarget(opts),
      (udid) => this.inputRepair.assertDeviceUsable(udid),
      () =>
        this.inputRepair.inputRepairs.size > 0 ||
        this.sessionRegistry.listSessions().some((session) => session.needsInputRecovery)
    )
    this.backends = [this.iosBackend, this.androidBackend]
  }

  withLifecycleOperation<T>(operation: () => Promise<T>): Promise<T> {
    return this.inputRepair.withLifecycleOperation(operation)
  }

  captureInputRepair(
    worktreeId: string,
    deviceUdid: string,
    streamUrl: string
  ): EmulatorSessionState {
    return this.inputRepair.captureInputRepair(worktreeId, deviceUdid, streamUrl)
  }

  repairInput(worktreeId: string, expected: EmulatorSessionState) {
    return this.inputRepair.repairInput(worktreeId, expected)
  }

  recoverInputSession(worktreeId: string, device: string) {
    return this.inputRepair.recoverInputSession(worktreeId, device)
  }

  assertAttachAllowed(worktreeId: string | undefined, device: string): Promise<void> {
    return this.inputRepair.assertAttachAllowed(worktreeId, device)
  }

  listBackends(): EmulatorBackend[] {
    return this.backends
  }

  async listAllDevices(): Promise<EmulatorDevice[]> {
    return listAvailableEmulatorDevices(this.backends)
  }

  async listSimulators(): Promise<SimulatorDevice[]> {
    return this.iosBackend.listSimulators()
  }

  async listActiveSessions(worktreeId?: string): Promise<EmulatorActiveSession[]> {
    return this.withLifecycleOperation(() =>
      this.sessionRegistry.listLiveActive(
        worktreeId,
        (kind) => this.backendForKind(kind),
        this.inputRepair.inputRepairs.size > 0
      )
    )
  }

  async checkServeSimAvailable(): Promise<void> {
    return this.iosBackend.checkServeSimAvailable()
  }

  registerActiveEmulator(
    worktreeId: string,
    info: EmulatorSessionInfo,
    options: { managed?: boolean; backend?: EmulatorBackendKind } = {}
  ): { worktreeId: string; previousStreamUrl: string }[] {
    this.inputRepair.assertDeviceNotRepairing(
      this.sessionRegistry.getActiveSessionKey(worktreeId) ?? undefined
    )
    this.inputRepair.assertDeviceUsable(info.deviceUdid)
    return this.sessionRegistry.registerActive(worktreeId, info, options)
  }

  unregisterActiveEmulator(worktreeId: string): void {
    this.inputRepair.assertDeviceNotRepairing(
      this.sessionRegistry.getActiveSessionKey(worktreeId) ?? undefined
    )
    this.sessionRegistry.unregisterWorktree(worktreeId)
  }

  getActiveForWorktree(worktreeId?: string): EmulatorSessionInfo | null {
    return this.sessionRegistry.getActiveForWorktree(worktreeId)
  }

  // Keep slow-booting Android devices alive across switches for fast reattachment.
  async stopActiveForSwitch(worktreeId: string): Promise<string | null> {
    const key = this.sessionRegistry.getActiveSessionKey(worktreeId)
    const needsRecovery = key && this.sessionRegistry.getSession(key)?.needsInputRecovery === true
    const shutdownDevice = !needsRecovery && (await shouldShutdownOnSwitch(this, worktreeId))
    return this.stopActiveForWorktreeInternal(worktreeId, { shutdownDevice })
  }

  getReusableActiveForWorktree(
    worktreeId: string,
    device?: string
  ): Promise<EmulatorSessionInfo | null> {
    return this.sessionRegistry.getReusableActiveForWorktree(worktreeId, device, (kind) =>
      this.backendForKind(kind)
    )
  }

  async stopActiveForWorktree(
    worktreeId: string,
    options: { shutdownDevice?: boolean } = {}
  ): Promise<string | null> {
    return this.stopActiveForWorktreeInternal(worktreeId, options)
  }

  async stopActiveManagedForWorktree(
    worktreeId: string,
    options: { shutdownDevice?: boolean } = {}
  ): Promise<string | null> {
    return this.stopActiveForWorktreeInternal(worktreeId, { ...options, managedOnly: true })
  }

  private async stopActiveForWorktreeInternal(
    worktreeId: string,
    options: { shutdownDevice?: boolean; managedOnly?: boolean } = {}
  ): Promise<string | null> {
    const key = this.sessionRegistry.getActiveSessionKey(worktreeId)
    if (!key) {
      return null
    }
    this.inputRepair.assertDeviceNotRepairing(key)
    const session = this.sessionRegistry.getSession(key)
    this.sessionRegistry.unregisterWorktree(worktreeId)
    if (!session || (options.managedOnly && !session.managed)) {
      return null
    }
    if (this.sessionRegistry.hasActiveWorktreeForSession(key)) {
      return session.deviceUdid
    }
    const backend = this.backendForKind(session.backend)
    if (!backend) {
      return null
    }
    const sessionInfo = this.sessionRegistry.toSessionInfo(session)
    try {
      await this.startLeases.cleanupWhenIdle(
        backend,
        sessionInfo,
        (info) => this.sessionRegistry.hasActiveWorktreeForSession(info.deviceUdid),
        {
          includeOrphaned: !options.managedOnly,
          shutdownDevice: options.shutdownDevice && !session.needsInputRecovery
        }
      )
    } catch (error) {
      this.sessionRegistry.restoreIfUnchanged(worktreeId, session)
      throw error
    }
    if (!this.sessionRegistry.hasActiveWorktreeForSession(key)) {
      this.sessionRegistry.clearSessionAndWorktrees(key)
    }
    return session.deviceUdid
  }

  async shutdownActiveManagedForWorktree(worktreeId: string): Promise<string | null> {
    return this.stopActiveManagedForWorktree(worktreeId, { shutdownDevice: true })
  }

  tap(x: number, y: number, opts?: EmulatorTargetOpts) {
    return this.controls.tap(x, y, opts)
  }
  gesture(points: EmulatorGesturePoint[], opts?: EmulatorTargetOpts) {
    return this.controls.gesture(points, opts)
  }
  type(text: string, opts?: EmulatorTargetOpts) {
    return this.controls.type(text, opts)
  }
  button(name: string, opts?: EmulatorTargetOpts) {
    return this.controls.button(name, opts)
  }
  rotate(orientation: string, opts?: EmulatorTargetOpts) {
    return this.controls.rotate(orientation, opts)
  }
  exec(command: string, opts?: EmulatorTargetOpts) {
    return this.controls.exec(command, opts)
  }
  accessibilityTree(opts?: EmulatorTargetOpts) {
    return this.controls.accessibilityTree(opts)
  }
  getIosVideoStreamUrl(deviceUdid: string) {
    return this.controls.getIosVideoStreamUrl(deviceUdid)
  }
  runCapability<T>(
    capability: keyof EmulatorBackendCapabilities,
    opts: EmulatorTargetOpts | undefined,
    run: (backend: EmulatorBackend, device: string) => Promise<T>
  ) {
    return this.controls.runCapability(capability, opts, run)
  }

  async acquireHelperForDevice(device: string): Promise<EmulatorStartLease> {
    const backend = await this.backendForDevice(device)
    if (
      backend.kind === 'ios' &&
      (this.inputRepair.inputRepairs.size ||
        this.sessionRegistry.listSessions().some((session) => session.needsInputRecovery))
    ) {
      const udid = await backend.resolveDeviceId(device)
      this.inputRepair.assertDeviceUsable(udid)
    }
    return this.startLeases.acquire(backend, device, (info) =>
      this.sessionRegistry.hasActiveWorktreeForSession(info.deviceUdid)
    )
  }

  async kill(device?: string, worktreeId?: string): Promise<string> {
    return this.stopTarget(device, worktreeId, false)
  }

  async shutdown(device?: string, worktreeId?: string): Promise<string> {
    return this.stopTarget(device, worktreeId, true)
  }

  private stopTarget(
    device: string | undefined,
    worktreeId: string | undefined,
    shutdown: boolean
  ): Promise<string> {
    return stopEmulatorTarget(
      device,
      worktreeId,
      shutdown,
      this.sessionRegistry,
      (opts) => this.resolveTarget(opts),
      (udid) => this.inputRepair.assertDeviceNotRepairing(udid),
      (id, options) => this.stopActiveForWorktree(id, options)
    )
  }

  hasLiveManagedSessions(): Promise<boolean> {
    return this.inputRepair.hasLiveManagedSessions(() =>
      this.sessionRegistry.pruneGoneManagedSessions((kind) => this.backendForKind(kind))
    )
  }

  async destroyAllSessions(): Promise<void> {
    return this.withLifecycleOperation(async () => {
      await Promise.all(this.inputRepair.inputRepairs.values())
      await destroyManagedEmulatorSessions(
        this.sessionRegistry,
        (kind) => this.backendForKind(kind),
        this.startLeases
      )
    })
  }

  private async resolveTarget(
    opts?: EmulatorTargetOpts
  ): Promise<{ backend: EmulatorBackend; device: string }> {
    const explicit = opts?.device ?? opts?.emulator
    if (explicit) {
      return { backend: await this.backendForDevice(explicit), device: explicit }
    }
    if (opts?.worktreeId) {
      const active = this.getActiveForWorktree(opts.worktreeId)
      const backend = this.backendForActiveWorktree(opts.worktreeId)
      if (active && backend) {
        return { backend, device: active.deviceUdid }
      }
    }
    throw new EmulatorError(
      'emulator_no_active',
      'No active emulator for this worktree — use orca emulator attach or open the pane'
    )
  }

  private backendForKind(kind: EmulatorBackendKind): EmulatorBackend | null {
    return this.backends.find((backend) => backend.kind === kind) ?? null
  }

  private backendForActiveWorktree(worktreeId: string): EmulatorBackend | null {
    const key = this.sessionRegistry.getActiveSessionKey(worktreeId)
    const session = key ? this.sessionRegistry.getSession(key) : undefined
    return session ? this.backendForKind(session.backend) : null
  }

  private async backendForDevice(device: string): Promise<EmulatorBackend> {
    const registered = this.sessionRegistry.getSession(device)
    for (const backend of this.backends) {
      if (registered ? backend.kind === registered.backend : await backend.ownsDevice(device)) {
        return backend
      }
    }
    // Choose the host's backend so unknown devices produce the relevant setup error.
    return (
      this.backends.find((backend) => backend.isSupportedOnHost()) ??
      (platform() === 'darwin' ? this.iosBackend : this.androidBackend)
    )
  }
}
