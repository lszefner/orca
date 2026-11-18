import { describe, expect, it, vi } from 'vitest'
import type { EmulatorSessionInfo } from './emulator-types'
import type { SimulatorDevice } from './simctl-simulator-devices'
import type { ServeSimHelperProcess } from './serve-sim-helper-processes'
import type * as ServeSimExecution from './serve-sim-execution'

const {
  execServeSimCommandMock,
  hideNativeSimulatorAppMock,
  killServeSimHelperProcessesForDeviceMock,
  listSimulatorDevicesMock,
  listServeSimHelperProcessesForDeviceMock,
  shutdownSimulatorDeviceMock,
  netFetchMock,
  assertInputNotShadowedMock
} = vi.hoisted(() => ({
  assertInputNotShadowedMock: vi.fn(async (_udid: string) => {}),
  execServeSimCommandMock: vi.fn(async () => ({})),
  hideNativeSimulatorAppMock: vi.fn(async () => {}),
  killServeSimHelperProcessesForDeviceMock: vi.fn(async () => {}),
  listSimulatorDevicesMock: vi.fn(async (): Promise<SimulatorDevice[]> => []),
  listServeSimHelperProcessesForDeviceMock: vi.fn(async (): Promise<ServeSimHelperProcess[]> => []),
  shutdownSimulatorDeviceMock: vi.fn(async () => {}),
  netFetchMock: vi.fn()
}))

vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: netFetchMock }) }))

vi.mock('./serve-sim-execution', async (importOriginal) => ({
  execServeSimCommand: execServeSimCommandMock,
  parseServeSimCommandArgs: vi.fn(() => []),
  resolveServeSimExecutable: vi.fn(() => ({ command: '/serve-sim', env: {} })),
  serveSimKillArgs: (await importOriginal<typeof ServeSimExecution>()).serveSimKillArgs,
  stripEmulatorTargetArgs: vi.fn((args: string[]) => args)
}))

vi.mock('./simctl-simulator-devices', () => ({
  ensureSimulatorBooted: vi.fn(async () => {}),
  listSimulatorDevices: listSimulatorDevicesMock,
  resolveSimulatorUdid: vi.fn(async (device: string) => device),
  shutdownSimulatorDevice: shutdownSimulatorDeviceMock
}))

vi.mock('./serve-sim-helper-processes', () => ({
  killServeSimHelperProcessesForDevice: killServeSimHelperProcessesForDeviceMock,
  listServeSimHelperProcessesForDevice: listServeSimHelperProcessesForDeviceMock
}))

vi.mock('./simulator-device-hub-input', () => ({
  assertSimulatorInputNotShadowedByDeviceHub: assertInputNotShadowedMock,
  readDeviceHubInputState: vi.fn(async () => 'clear')
}))

vi.mock('./simulator-app-visibility', () => ({
  hideNativeSimulatorApp: hideNativeSimulatorAppMock
}))

// Keep the Android backend inert in these iOS-focused tests (no host SDK, no adb I/O).
vi.mock('./android/android-sdk-host-discovery', () => ({
  discoverAndroidSdkFromHost: () => null,
  setConfiguredAndroidSdkPath: () => {}
}))

vi.mock('os', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, platform: () => 'darwin' }
})
import { EmulatorBridge } from './emulator-bridge'
import { SimulatorInputRepairPartialError } from './simulator-input-repair-error'
import { IosEmulatorBackend } from './backends/ios-emulator-backend'
import { RuntimeEmulatorCommands } from '../runtime/emulator/runtime-emulator-commands'

function session(deviceUdid: string): EmulatorSessionInfo {
  return {
    deviceUdid,
    streamUrl: `http://127.0.0.1:3100/${deviceUdid}`,
    wsUrl: `ws://127.0.0.1:3100/${deviceUdid}`,
    axUrl: `http://127.0.0.1:3100/${deviceUdid}/ax`,
    helperPid: 1234,
    streamCodec: 'mjpeg'
  }
}

describe('input repair session ownership', () => {
  it('rejects a changed attachment and replaces all workspaces sharing the same session', async () => {
    const owns = vi.spyOn(IosEmulatorBackend.prototype, 'ownsSession').mockReturnValue(true)
    const replacement = { ...session('device-1'), streamUrl: 'http://new/stream.mjpeg' }
    const repair = vi
      .spyOn(IosEmulatorBackend.prototype, 'repairInput')
      .mockResolvedValue(replacement)
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    const stale = bridge.captureInputRepair('wt-1', 'device-1', 'http://127.0.0.1:3100/device-1')
    bridge.registerActiveEmulator(
      'wt-1',
      { ...session('device-1'), helperPid: 9876 },
      { managed: true }
    )
    await expect(bridge.repairInput('wt-1', stale)).rejects.toThrow('session changed')
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    expect(repair).not.toHaveBeenCalled()
    bridge.registerActiveEmulator('wt-2', session('device-1'), { managed: true })
    const current = bridge.captureInputRepair('wt-1', 'device-1', 'http://127.0.0.1:3100/device-1')
    await expect(bridge.repairInput('wt-1', current)).resolves.toMatchObject({
      status: 'reconnected',
      worktreeIds: ['wt-1', 'wt-2']
    })
    expect(bridge.getActiveForWorktree('wt-2')?.streamUrl).toBe('http://new/stream.mjpeg')
    owns.mockRestore()
    repair.mockRestore()
  })

  it('invalidates shared sessions when a replacement helper exits before publication', async () => {
    const owns = vi.spyOn(IosEmulatorBackend.prototype, 'ownsSession').mockReturnValue(true)
    const replacement = { ...session('device-1'), helperPid: 4567, streamUrl: 'http://new/stream' }
    const repair = vi
      .spyOn(IosEmulatorBackend.prototype, 'repairInput')
      .mockImplementation(async () => {
        owns.mockReturnValue(false)
        return replacement
      })
    try {
      const bridge = new EmulatorBridge()
      bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
      bridge.registerActiveEmulator('wt-2', session('device-1'), { managed: true })
      const target = bridge.captureInputRepair('wt-1', 'device-1', 'http://127.0.0.1:3100/device-1')
      const publish = vi.fn()
      await expect(bridge.repairInput('wt-1', target, publish)).resolves.toMatchObject({
        status: 'failed',
        worktreeIds: ['wt-1', 'wt-2']
      })
      expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
      expect(bridge.getActiveForWorktree('wt-2')).toBeNull()
      expect(publish).toHaveBeenCalledTimes(2)
    } finally {
      owns.mockRestore()
      repair.mockRestore()
    }
  })

  it('allows iOS repair while an unrelated Android census cleanup waits for its lease', async () => {
    const owns = vi.spyOn(IosEmulatorBackend.prototype, 'ownsSession').mockReturnValue(true)
    const repair = vi.spyOn(IosEmulatorBackend.prototype, 'repairInput').mockResolvedValue(null)
    const bridge = new EmulatorBridge()
    const ios = bridge.listBackends().find((backend) => backend.kind === 'ios')!
    const android = bridge.listBackends().find((backend) => backend.kind === 'android')!
    const androidInfo = {
      ...session('emulator-5554'),
      backend: 'android' as const,
      instanceId: 'android-old'
    }
    ios.listRunningDeviceIds = vi.fn().mockResolvedValue(['device-1'])
    vi.spyOn(android, 'listRunningDeviceIds').mockResolvedValue([])
    vi.spyOn(android, 'ownsDevice').mockResolvedValue(true)
    vi.spyOn(android, 'resolveDeviceId').mockResolvedValue('emulator-5554')
    vi.spyOn(android, 'startSession').mockResolvedValue(androidInfo)
    vi.spyOn(android, 'ownedSessionInfo').mockReturnValue(androidInfo)
    vi.spyOn(android, 'stopHelperForDevice').mockResolvedValue()
    try {
      bridge.registerActiveEmulator('ios', session('device-1'), { managed: true })
      bridge.registerActiveEmulator('android', androidInfo, { managed: true })
      const lease = await bridge.acquireHelperForDevice('emulator-5554')
      await bridge.hasLiveManagedSessions()
      const target = bridge.captureInputRepair('ios', 'device-1', 'http://127.0.0.1:3100/device-1')
      await expect(bridge.repairInput('ios', target)).resolves.toMatchObject({ status: 'clear' })
      await lease.release()
    } finally {
      owns.mockRestore()
      repair.mockRestore()
    }
  })

  it('keeps a same-device census fenced until its pending cleanup settles', async () => {
    const owns = vi.spyOn(IosEmulatorBackend.prototype, 'ownsSession').mockReturnValue(true)
    const bridge = new EmulatorBridge()
    const ios = bridge.listBackends().find((backend) => backend.kind === 'ios')!
    ios.listRunningDeviceIds = vi.fn().mockResolvedValue([])
    vi.spyOn(ios, 'ownsDevice').mockResolvedValue(true)
    vi.spyOn(ios, 'resolveDeviceId').mockResolvedValue('device-1')
    vi.spyOn(ios, 'startSession').mockResolvedValue(session('device-1'))
    vi.spyOn(ios, 'stopHelperForDevice').mockResolvedValue()
    try {
      bridge.registerActiveEmulator('ios', session('device-1'), { managed: true })
      const target = bridge.captureInputRepair('ios', 'device-1', 'http://127.0.0.1:3100/device-1')
      const lease = await bridge.acquireHelperForDevice('device-1')
      await bridge.hasLiveManagedSessions()
      await expect(bridge.repairInput('ios', target)).rejects.toThrow('operation is in progress')
      await lease.release()
    } finally {
      owns.mockRestore()
    }
  })

  it('fences the repaired device while leaving other sessions usable', async () => {
    const owns = vi.spyOn(IosEmulatorBackend.prototype, 'ownsSession').mockReturnValue(true)
    let release: ((value: null) => void) | undefined
    const repair = vi.spyOn(IosEmulatorBackend.prototype, 'repairInput').mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    try {
      const bridge = new EmulatorBridge()
      bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
      bridge.registerActiveEmulator('wt-2', session('device-2'), { managed: true })
      const target = bridge.captureInputRepair('wt-1', 'device-1', 'http://127.0.0.1:3100/device-1')
      const pending = bridge.repairInput('wt-1', target)
      expect(() => bridge.unregisterActiveEmulator('wt-1')).toThrow('repair is in progress')
      await expect(bridge.assertAttachAllowed('wt-2', 'device-1')).rejects.toThrow(
        'repair is in progress'
      )
      await expect(bridge.assertAttachAllowed('wt-2', 'device-2')).resolves.toBeUndefined()
      bridge.unregisterActiveEmulator('wt-2')
      await expect(bridge.repairInput('wt-1', target)).rejects.toThrow('operation is in progress')
      release?.(null)
      await expect(pending).resolves.toMatchObject({ status: 'clear' })
    } finally {
      owns.mockRestore()
      repair.mockRestore()
    }
  })

  it('closes repair admission immediately and keeps the device fenced until an in-flight repair settles', async () => {
    const owns = vi.spyOn(IosEmulatorBackend.prototype, 'ownsSession').mockReturnValue(true)
    const stop = vi.spyOn(IosEmulatorBackend.prototype, 'stopHelperForDevice').mockResolvedValue()
    const stopOwned = vi.spyOn(IosEmulatorBackend.prototype, 'stopOwnedHelpers').mockResolvedValue()
    let finish!: () => void
    const repair = vi.spyOn(IosEmulatorBackend.prototype, 'repairInput').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(null)
        })
    )
    try {
      const bridge = new EmulatorBridge()
      bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
      const target = bridge.captureInputRepair('wt-1', 'device-1', 'http://127.0.0.1:3100/device-1')
      const pending = bridge.repairInput('wt-1', target).catch((error: Error) => error.message)
      const destroying = bridge.destroyAllSessions()
      expect(() => bridge.captureInputRepair('wt-1', 'device-1', target.streamUrl)).toThrow(
        'shutdown'
      )
      expect(() => bridge.unregisterActiveEmulator('wt-1')).toThrow('repair is in progress')
      finish()
      expect(await pending).toContain('shutdown')
      await destroying
    } finally {
      owns.mockRestore()
      repair.mockRestore()
      stop.mockRestore()
      stopOwned.mockRestore()
    }
  })

  it('does not start teardown after its deadline expires while a repair is in flight', async () => {
    const owns = vi.spyOn(IosEmulatorBackend.prototype, 'ownsSession').mockReturnValue(true)
    const stop = vi.spyOn(IosEmulatorBackend.prototype, 'stopHelperForDevice').mockResolvedValue()
    const stopOwned = vi.spyOn(IosEmulatorBackend.prototype, 'stopOwnedHelpers').mockResolvedValue()
    let finish!: () => void
    const repair = vi.spyOn(IosEmulatorBackend.prototype, 'repairInput').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(null)
        })
    )
    try {
      const bridge = new EmulatorBridge()
      bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
      const target = bridge.captureInputRepair('wt-1', 'device-1', 'http://127.0.0.1:3100/device-1')
      const pending = bridge.repairInput('wt-1', target).catch((error: Error) => error.message)
      const destroying = bridge.destroyAllSessions({ deadline: performance.now() - 1 })
      const observed = destroying.catch((error: Error) => error.message)
      finish()
      expect(await pending).toContain('shutdown')
      expect(await observed).toContain('deadline expired')
      expect(stop).not.toHaveBeenCalled()
      expect(stopOwned).not.toHaveBeenCalled()
      expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
    } finally {
      owns.mockRestore()
      repair.mockRestore()
      stop.mockRestore()
      stopOwned.mockRestore()
    }
  })

  it('invalidates every shared attachment after a partial repair and reconnects without shutdown', async () => {
    const owns = vi.spyOn(IosEmulatorBackend.prototype, 'ownsSession').mockReturnValue(true)
    const repair = vi
      .spyOn(IosEmulatorBackend.prototype, 'repairInput')
      .mockRejectedValue(
        new SimulatorInputRepairPartialError('Apps may have closed. Connect again.')
      )
    const replacement = {
      ...session('device-1'),
      helperPid: 4567,
      streamUrl: 'http://new/stream.mjpeg'
    }
    const restart = vi
      .spyOn(IosEmulatorBackend.prototype, 'restartInputHelper')
      .mockRejectedValueOnce(new Error('already claimed by another runtime'))
      .mockResolvedValueOnce(replacement)
    const send = vi.fn()
    try {
      const bridge = new EmulatorBridge()
      bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
      bridge.registerActiveEmulator('wt-2', session('device-1'), { managed: true })
      const publicationFences: string[] = []
      send.mockImplementation((_channel, data) => {
        if (data.repairError || data.info?.helperPid === 4567) {
          try {
            bridge.unregisterActiveEmulator(data.worktreeId)
          } catch (error) {
            publicationFences.push(String(error))
          }
        }
      })
      const commands = new RuntimeEmulatorCommands({
        getEmulatorBridge: () => bridge,
        resolveEmulatorWorkspaceId: async (selector) => selector,
        resolveEmulatorCleanupWorkspaceId: async (selector) => selector,
        getAuthoritativeWindow: () => ({ webContents: { send } }) as never,
        getSettings: () => ({ mobileEmulatorEnabled: true })
      })
      const { token } = await commands.emulatorPrepareInputRepair({
        worktree: 'wt-1',
        deviceUdid: 'device-1',
        streamUrl: 'http://127.0.0.1:3100/device-1'
      })
      await expect(
        commands.emulatorRepairInput({ worktree: 'wt-1', token })
      ).resolves.toMatchObject({ status: 'failed' })
      expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
      expect(bridge.getActiveForWorktree('wt-2')).toBeNull()
      expect(() => bridge.registerActiveEmulator('wt-3', replacement, { managed: true })).toThrow(
        'needs reconnection'
      )
      expect(
        send.mock.calls.filter(([, data]) => data.repairError).map(([, data]) => data.worktreeId)
      ).toEqual(['wt-1', 'wt-2'])
      await expect(
        commands.emulatorAttach({ worktree: 'wt-1', device: 'device-1' })
      ).rejects.toThrow('already claimed by another runtime')
      expect(bridge.getActiveForWorktree('wt-2')).toBeNull()
      await expect(
        commands.emulatorAttach({ worktree: 'wt-1', device: 'device-1' })
      ).resolves.toMatchObject({ attached: true, info: replacement })
      expect(bridge.getActiveForWorktree('wt-2')?.helperPid).toBe(4567)
      expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
      expect(publicationFences).toHaveLength(4)
      expect(publicationFences.every((message) => message.includes('repair is in progress'))).toBe(
        true
      )
      expect(
        send.mock.calls
          .filter(([, data]) => data.info?.helperPid === 4567)
          .map(([, data]) => data.worktreeId)
      ).toEqual(['wt-1', 'wt-2'])
    } finally {
      owns.mockRestore()
      repair.mockRestore()
      restart.mockRestore()
    }
  })
})
