import { beforeEach, describe, expect, it, vi } from 'vitest'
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

describe('EmulatorBridge helper ownership', () => {
  beforeEach(() => {
    execServeSimCommandMock.mockReset()
    execServeSimCommandMock.mockImplementation(async () => ({}))
    listSimulatorDevicesMock.mockReset()
    listSimulatorDevicesMock.mockImplementation(async () => [])
    killServeSimHelperProcessesForDeviceMock.mockReset()
    killServeSimHelperProcessesForDeviceMock.mockImplementation(async () => {})
    listServeSimHelperProcessesForDeviceMock.mockReset()
    listServeSimHelperProcessesForDeviceMock.mockImplementation(async () => [
      { pid: 1234, command: 'serve-sim-bin device-1' }
    ])
    hideNativeSimulatorAppMock.mockReset()
    hideNativeSimulatorAppMock.mockImplementation(async () => {})
    shutdownSimulatorDeviceMock.mockReset()
    shutdownSimulatorDeviceMock.mockImplementation(async () => {})
    netFetchMock.mockReset()
  })

  it('detaches but does not kill a terminal-started helper', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-external'))

    const stoppedUdid = await bridge.stopActiveManagedForWorktree('wt-1')

    expect(stoppedUdid).toBeNull()
    expect(execServeSimCommandMock).not.toHaveBeenCalled()
    expect(killServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
    expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
    expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
  })

  it('does not detach a newer selection when the previous session probe finishes late', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    const ios = bridge.listBackends().find((backend) => backend.kind === 'ios')!
    let finish!: (value: boolean) => void
    vi.spyOn(ios, 'isSessionReusable').mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve
        })
    )
    const stop = vi.spyOn(ios, 'stopHelperForDevice').mockResolvedValue()
    const switching = bridge.stopActiveForSwitch('wt-1')
    await vi.waitFor(() => expect(finish).toBeDefined())
    bridge.registerActiveEmulator('wt-1', session('device-2'), { managed: true })
    finish(true)
    await expect(switching).rejects.toMatchObject({ code: 'emulator_attach_superseded' })
    expect(bridge.getActiveForWorktree('wt-1')?.deviceUdid).toBe('device-2')
    expect(stop).not.toHaveBeenCalled()
  })

  it('checks the selection ticket after the probe before unregistering', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    const ios = bridge.listBackends().find((backend) => backend.kind === 'ios')!
    vi.spyOn(ios, 'isSessionReusable').mockResolvedValueOnce(true)
    await expect(
      bridge.stopActiveForSwitch('wt-1', () => {
        throw new Error('superseded')
      })
    ).rejects.toThrow('superseded')
    expect(bridge.getActiveForWorktree('wt-1')?.deviceUdid).toBe('device-1')
  })

  it('detaches a dead helper without shutting down a simulator another runtime may own', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    const ios = bridge.listBackends().find((backend) => backend.kind === 'ios')!
    vi.spyOn(ios, 'isSessionReusable').mockResolvedValueOnce(false)
    const stop = vi.spyOn(ios, 'stopHelperForDevice').mockResolvedValueOnce()
    await bridge.stopActiveForSwitch('wt-1')
    expect(stop).toHaveBeenCalledWith(
      'device-1',
      expect.objectContaining({ shutdownDevice: false })
    )
    expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
  })

  it('keeps the workspace association when stopping its owned helper fails', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    const ios = bridge.listBackends().find((backend) => backend.kind === 'ios')!
    const stop = vi
      .spyOn(ios, 'stopHelperForDevice')
      .mockRejectedValueOnce(new Error('ownership lost'))
    await expect(bridge.shutdown(undefined, 'wt-1')).rejects.toThrow('ownership lost')
    expect(bridge.getActiveForWorktree('wt-1')?.deviceUdid).toBe('device-1')
    stop.mockRestore()
  })

  it('does not restore a stale association over a newer selection', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    const ios = bridge.listBackends().find((backend) => backend.kind === 'ios')!
    let fail!: (error: Error) => void
    vi.spyOn(ios, 'stopHelperForDevice').mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject
        })
    )
    const stopping = bridge.shutdown(undefined, 'wt-1')
    await vi.waitFor(() => expect(fail).toBeDefined())
    bridge.registerActiveEmulator('wt-1', session('device-2'), { managed: true })
    fail(new Error('ownership lost'))
    await expect(stopping).rejects.toThrow('ownership lost')
    expect(bridge.getActiveForWorktree('wt-1')?.deviceUdid).toBe('device-2')
  })

  it('keeps a shared device alive when one registered workspace detaches', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    bridge.registerActiveEmulator('wt-2', session('device-1'), { managed: true })

    await bridge.shutdown(undefined, 'wt-1')

    expect(killServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
    expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
    expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
    expect(bridge.getActiveForWorktree('wt-2')).toMatchObject({ deviceUdid: 'device-1' })
  })
})

describe('RuntimeEmulatorCommands attach lifecycle', () => {
  beforeEach(() => {
    execServeSimCommandMock.mockReset()
    execServeSimCommandMock.mockImplementation(async () => ({}))
    killServeSimHelperProcessesForDeviceMock.mockReset()
    killServeSimHelperProcessesForDeviceMock.mockImplementation(async () => {})
    listServeSimHelperProcessesForDeviceMock.mockReset()
    listServeSimHelperProcessesForDeviceMock.mockImplementation(async () => [
      { pid: 1234, command: 'serve-sim-bin device-1' }
    ])
    hideNativeSimulatorAppMock.mockReset()
    hideNativeSimulatorAppMock.mockImplementation(async () => {})
    shutdownSimulatorDeviceMock.mockReset()
    shutdownSimulatorDeviceMock.mockImplementation(async () => {})
    netFetchMock.mockReset()
  })

  it('reports when the requested iOS device differs from the active session', async () => {
    listSimulatorDevicesMock.mockResolvedValue([
      {
        name: 'iPhone requested',
        udid: 'device-requested',
        state: 'Booted',
        runtime: 'iOS 26.0'
      }
    ])
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-active'), { managed: true })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: null
      })
    })

    await expect(
      commands.emulatorAx({ device: 'device-requested', worktree: 'wt-1' })
    ).rejects.toMatchObject({
      code: 'emulator_no_active',
      message: expect.stringContaining('active: device-active')
    })
    expect(netFetchMock).not.toHaveBeenCalled()
  })

  it('notifies every shared workspace when a dead helper is replaced', async () => {
    const bridge = new EmulatorBridge()
    const old = session('device-1')
    const replacement = {
      ...old,
      helperPid: 4321,
      streamUrl: 'http://127.0.0.1:3200/new',
      wsUrl: 'ws://127.0.0.1:3200/new'
    }
    bridge.registerActiveEmulator('wt-1', old, { managed: true })
    bridge.registerActiveEmulator('wt-2', old, { managed: true })
    const ios = bridge.listBackends().find((backend) => backend.kind === 'ios')!
    vi.spyOn(ios, 'isSessionReusable').mockResolvedValue(false)
    vi.spyOn(ios, 'startSession').mockResolvedValue(replacement)
    const send = vi.fn()
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send } }) as never,
      getSettings: () => ({ mobileEmulatorEnabled: true })
    })
    await commands.emulatorAttach({ worktree: 'wt-1', device: 'device-1', focus: true })
    expect(send).toHaveBeenCalledWith('ui:emulatorAutoAttach', {
      worktreeId: 'wt-2',
      info: replacement,
      previousStreamUrl: old.streamUrl,
      repairError: undefined
    })
    expect(send).toHaveBeenCalledWith('ui:emulatorAutoAttach', {
      worktreeId: 'wt-1',
      info: replacement,
      previousStreamUrl: undefined,
      repairError: undefined
    })
    expect(send).toHaveBeenCalledWith('emulator:pane-focus', { worktreeId: 'wt-1' })
    expect(send).not.toHaveBeenCalledWith('emulator:pane-focus', { worktreeId: 'wt-2' })
  })

  it('does not notify a shared workspace that detached before publication', async () => {
    const bridge = new EmulatorBridge()
    const old = session('device-1')
    const replacement = {
      ...old,
      helperPid: 4321,
      streamUrl: 'http://127.0.0.1:3200/new',
      wsUrl: 'ws://127.0.0.1:3200/new'
    }
    bridge.registerActiveEmulator('wt-1', old, { managed: true })
    bridge.registerActiveEmulator('wt-2', old, { managed: true })
    const register = bridge.registerActiveEmulator.bind(bridge)
    vi.spyOn(bridge, 'registerActiveEmulator').mockImplementation((...args) => {
      const affected = register(...args)
      bridge.unregisterActiveEmulator('wt-2')
      return affected
    })
    vi.spyOn(bridge, 'getReusableActiveForWorktree').mockResolvedValue(null)
    vi.spyOn(bridge, 'stopActiveForSwitch').mockResolvedValue(null)
    vi.spyOn(bridge, 'acquireHelperForDevice').mockResolvedValue({
      info: replacement,
      release: async () => {}
    })
    const send = vi.fn()
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send } }) as never,
      getSettings: () => ({ mobileEmulatorEnabled: true })
    })
    await commands.emulatorAttach({ worktree: 'wt-1', device: 'device-1' })
    expect(send).not.toHaveBeenCalledWith(
      'ui:emulatorAutoAttach',
      expect.objectContaining({ worktreeId: 'wt-2', info: replacement })
    )
  })

  it('publishes the shared replacement before a superseded requester releases its lease', async () => {
    listSimulatorDevicesMock.mockResolvedValue([
      { name: 'iPhone', udid: 'device-1', state: 'Booted', runtime: 'iOS' }
    ])
    const bridge = new EmulatorBridge()
    const old = session('device-1')
    const replacement = {
      ...old,
      helperPid: 4321,
      streamUrl: 'http://127.0.0.1:3200/new',
      wsUrl: 'ws://127.0.0.1:3200/new'
    }
    bridge.registerActiveEmulator('wt-1', old, { managed: true })
    bridge.registerActiveEmulator('wt-2', old, { managed: true })
    vi.spyOn(bridge, 'getReusableActiveForWorktree').mockResolvedValue(null)
    vi.spyOn(bridge, 'stopActiveForSwitch').mockResolvedValue(null)
    let finishRelease!: () => void
    vi.spyOn(bridge, 'acquireHelperForDevice').mockResolvedValue({
      info: replacement,
      release: () =>
        new Promise<void>((resolve) => {
          finishRelease = resolve
        })
    })
    const send = vi.fn()
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send } }) as never,
      getSettings: () => ({ mobileEmulatorEnabled: true })
    })
    const first = commands.emulatorAttach({
      worktree: 'wt-1',
      device: 'device-1',
      userInitiated: true,
      focus: true
    })
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        'ui:emulatorAutoAttach',
        expect.objectContaining({
          worktreeId: 'wt-2',
          info: replacement,
          previousStreamUrl: old.streamUrl
        })
      )
    )
    await commands.emulatorAttach({ worktree: 'wt-1', device: 'missing', userInitiated: true })
    finishRelease()
    await expect(first).rejects.toMatchObject({ code: 'emulator_attach_superseded' })
    expect(send).not.toHaveBeenCalledWith('emulator:pane-focus', { worktreeId: 'wt-1' })
  })

  it('keeps the live workspace device when reopened without a device', async () => {
    listSimulatorDevicesMock.mockImplementation(async () => [
      {
        udid: 'iphone-1',
        name: 'iPhone 16',
        state: 'Shutdown',
        runtime: 'iOS 18.0',
        isAvailable: true
      }
    ])
    vi.spyOn(IosEmulatorBackend.prototype, 'isSessionReusable').mockResolvedValueOnce(true)
    const bridge = new EmulatorBridge({ waitForEndpointReady: vi.fn(async () => true) })
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: 'iphone-1'
      })
    })

    await expect(commands.emulatorAttach({ worktree: 'wt-1' })).resolves.toEqual({
      attached: true,
      info: { ...session('device-1'), backend: 'ios' }
    })
    expect(execServeSimCommandMock).not.toHaveBeenCalled()
    expect(bridge.getActiveForWorktree('wt-1')?.deviceUdid).toBe('device-1')
  })
})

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
