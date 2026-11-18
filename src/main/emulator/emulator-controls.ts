import { EmulatorError } from './emulator-errors'
import type { EmulatorGesturePoint } from './emulator-gesture-sender'
import type { EmulatorSessionRegistry } from './emulator-session-registry'
import { deriveAxUrlFromStreamUrl } from './serve-sim-detached-session'
import type {
  EmulatorBackend,
  EmulatorBackendCapabilities,
  EmulatorTargetOpts
} from './backends/emulator-backend'

export class EmulatorControls {
  constructor(
    private readonly registry: EmulatorSessionRegistry,
    private readonly resolveTarget: (
      opts?: EmulatorTargetOpts
    ) => Promise<{ backend: EmulatorBackend; device: string }>,
    private readonly assertDeviceNotRepairing: (udid: string) => void,
    private readonly hasInputRepair: () => boolean
  ) {}

  async tap(x: number, y: number, opts?: EmulatorTargetOpts): Promise<void> {
    const { backend, device } = await this.resolveTarget(opts)
    if (this.hasInputRepair() && backend.kind === 'ios') {
      this.assertDeviceNotRepairing(await backend.resolveDeviceId(device))
    }
    await backend.tap(device, x, y)
  }

  async gesture(points: EmulatorGesturePoint[], opts?: EmulatorTargetOpts): Promise<void> {
    if (points.length === 0) {
      return
    }
    const { backend, device } = await this.resolveTarget(opts)
    const udid = await backend.resolveDeviceId(device)
    this.assertDeviceNotRepairing(udid)
    const wsUrl = this.registry.getSession(udid)?.wsUrl ?? null
    await backend.gesture(udid, points, wsUrl)
  }

  async type(text: string, opts?: EmulatorTargetOpts): Promise<void> {
    const { backend, device } = await this.resolveTarget(opts)
    if (this.hasInputRepair() && backend.kind === 'ios') {
      this.assertDeviceNotRepairing(await backend.resolveDeviceId(device))
    }
    await backend.type(device, text)
  }

  async button(name: string, opts?: EmulatorTargetOpts): Promise<void> {
    const { backend, device } = await this.resolveTarget(opts)
    if (this.hasInputRepair() && backend.kind === 'ios') {
      this.assertDeviceNotRepairing(await backend.resolveDeviceId(device))
    }
    await backend.button(device, name)
  }

  async rotate(orientation: string, opts?: EmulatorTargetOpts): Promise<void> {
    const { backend, device } = await this.resolveTarget(opts)
    if (this.hasInputRepair() && backend.kind === 'ios') {
      this.assertDeviceNotRepairing(await backend.resolveDeviceId(device))
    }
    await backend.rotate(device, orientation)
  }

  async exec(command: string, opts?: EmulatorTargetOpts): Promise<unknown> {
    const { backend, device } = await this.resolveTarget(opts)
    if (this.hasInputRepair() && backend.kind === 'ios') {
      this.assertDeviceNotRepairing(await backend.resolveDeviceId(device))
    }
    return backend.exec(device, command)
  }

  async accessibilityTree(opts?: EmulatorTargetOpts): Promise<unknown> {
    return this.runCapability('accessibilityTree', opts, async (backend, device) => {
      if (backend.kind !== 'ios') {
        return backend.accessibilityTree!(device)
      }
      const udid = await backend.resolveDeviceId(device)
      const worktreeId = opts?.worktreeId
      // Explicit device reads must work without an active workspace attachment.
      const session =
        (worktreeId ? this.registry.getActiveForWorktree(worktreeId) : null) ??
        this.registry.getSession(udid)
      if (worktreeId && session && session.deviceUdid !== udid) {
        throw new EmulatorError(
          'emulator_no_active',
          `iOS simulator ${udid} is not active for this worktree (active: ${session.deviceUdid}); attach the requested simulator first.`
        )
      }
      // Older registered sessions may lack the AX URL derived for fresh sessions.
      const axUrl = session?.axUrl ?? deriveAxUrlFromStreamUrl(session?.streamUrl)
      return backend.accessibilityTree!(udid, axUrl)
    })
  }

  /** Renderers name only a device; main resolves its registered helper so they cannot pick hosts. */
  getIosVideoStreamUrl(deviceUdid: string): string | null {
    return this.registry.getIosVideoStreamUrl(deviceUdid)
  }

  async runCapability<T>(
    capability: keyof EmulatorBackendCapabilities,
    opts: EmulatorTargetOpts | undefined,
    run: (backend: EmulatorBackend, deviceId: string) => Promise<T>
  ): Promise<T> {
    const { backend, device } = await this.resolveTarget(opts)
    if (this.hasInputRepair() && backend.kind === 'ios') {
      this.assertDeviceNotRepairing(await backend.resolveDeviceId(device))
    }
    if (!backend.capabilities[capability]) {
      throw new EmulatorError(
        'emulator_unsupported',
        `${capability} is not supported by the ${backend.kind} emulator backend`
      )
    }
    return run(backend, device)
  }
}
