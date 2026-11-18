import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SimulatorDevice } from '../simctl-simulator-devices'
import type { ServeSimHelperProcess } from '../serve-sim-helper-processes'
import type * as ServeSimExecution from '../serve-sim-execution'
import type * as ProcessHost from '@orca/process-host'
import type * as OwnedProcess from '../serve-sim-owned-process'

const {
  ensureSimulatorBootedMock,
  execServeSimCommandMock,
  hideNativeSimulatorAppMock,
  killServeSimHelperProcessesForDeviceMock,
  listSimulatorDevicesMock,
  listServeSimHelperProcessesForDeviceMock,
  shutdownSimulatorDeviceMock,
  sendEmulatorGestureSequenceMock,
  parseServeSimDetachedSessionMock,
  netFetchMock,
  notifyutilState,
  ownershipRoot
} = vi.hoisted(() => ({
  notifyutilState: { stdout: 'com.apple.coredevice.dtuhidd.active 0\n' },
  ownershipRoot: { path: '' },
  ensureSimulatorBootedMock: vi.fn(async () => {}),
  execServeSimCommandMock: vi.fn(async (_executable?: unknown, _args?: string[]) => ({})),
  hideNativeSimulatorAppMock: vi.fn(async () => {}),
  killServeSimHelperProcessesForDeviceMock: vi.fn(async () => {}),
  listSimulatorDevicesMock: vi.fn(async (): Promise<SimulatorDevice[]> => []),
  listServeSimHelperProcessesForDeviceMock: vi.fn(async (): Promise<ServeSimHelperProcess[]> => []),
  shutdownSimulatorDeviceMock: vi.fn(async () => {}),
  sendEmulatorGestureSequenceMock: vi.fn(async () => {}),
  parseServeSimDetachedSessionMock: vi.fn(),
  netFetchMock: vi.fn()
}))

vi.mock('../serve-sim-owned-process', async (importOriginal) => ({
  ...(await importOriginal<typeof OwnedProcess>()),
  simulatorOwnershipRoot: () => ownershipRoot.path
}))

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: vi.fn(async () => ({ code: 0, stdout: notifyutilState.stdout, stderr: '' }))
}))

vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: netFetchMock })
}))

vi.mock('../serve-sim-execution', async (importOriginal) => ({
  execServeSimCommand: execServeSimCommandMock,
  parseServeSimCommandArgs: vi.fn((input: string) => input.split(' ').filter(Boolean)),
  resolveServeSimExecutable: vi.fn(() => ({
    command: '/node',
    baseArgs: ['/serve-sim.js'],
    usesElectronAsNode: false
  })),
  serveSimKillArgs: (await importOriginal<typeof ServeSimExecution>()).serveSimKillArgs,
  stripEmulatorTargetArgs: vi.fn((args: string[]) => args)
}))

vi.mock('../simctl-simulator-devices', () => ({
  ensureSimulatorBooted: ensureSimulatorBootedMock,
  listSimulatorDevices: listSimulatorDevicesMock,
  resolveSimulatorUdid: vi.fn(async (device: string) => device),
  shutdownSimulatorDevice: shutdownSimulatorDeviceMock
}))

vi.mock('../serve-sim-helper-processes', () => ({
  killServeSimHelperProcessesForDevice: killServeSimHelperProcessesForDeviceMock,
  listServeSimHelperProcessesForDevice: listServeSimHelperProcessesForDeviceMock
}))

vi.mock('../simulator-app-visibility', () => ({
  hideNativeSimulatorApp: hideNativeSimulatorAppMock
}))

vi.mock('../emulator-gesture-sender', () => ({
  sendEmulatorGestureSequence: sendEmulatorGestureSequenceMock
}))

vi.mock('../serve-sim-detached-session', () => ({
  parseServeSimDetachedSession: parseServeSimDetachedSessionMock
}))

import { IosEmulatorBackend } from './ios-emulator-backend'
import { ServeSimOwnedSessions } from '../serve-sim-owned-session'

describe('IosEmulatorBackend', () => {
  beforeEach(() => {
    ownershipRoot.path = mkdtempSync(join(tmpdir(), 'orca-ios-ownership-test-'))
    ensureSimulatorBootedMock.mockReset()
    ensureSimulatorBootedMock.mockImplementation(async () => {})
    execServeSimCommandMock.mockReset()
    execServeSimCommandMock.mockImplementation(async () => ({}))
    listSimulatorDevicesMock.mockReset()
    listSimulatorDevicesMock.mockImplementation(async () => [])
    listServeSimHelperProcessesForDeviceMock.mockReset()
    listServeSimHelperProcessesForDeviceMock.mockImplementation(async () => [
      { pid: 1234, command: 'serve-sim-bin device-1' }
    ])
    killServeSimHelperProcessesForDeviceMock.mockReset()
    killServeSimHelperProcessesForDeviceMock.mockImplementation(async () => {})
    hideNativeSimulatorAppMock.mockReset()
    hideNativeSimulatorAppMock.mockImplementation(async () => {})
    shutdownSimulatorDeviceMock.mockReset()
    shutdownSimulatorDeviceMock.mockImplementation(async () => {})
    sendEmulatorGestureSequenceMock.mockReset()
    sendEmulatorGestureSequenceMock.mockImplementation(async () => {})
    parseServeSimDetachedSessionMock.mockReset()
    netFetchMock.mockReset()
    notifyutilState.stdout = 'com.apple.coredevice.dtuhidd.active 0\n'
  })

  afterEach(() => {
    rmSync(ownershipRoot.path, { recursive: true, force: true })
  })

  it('refuses touch and keyboard input instead of reporting success while Device Hub holds it', async () => {
    notifyutilState.stdout = 'com.apple.coredevice.dtuhidd.active 1\n'
    const backend = new IosEmulatorBackend()
    const points = [
      { type: 'begin' as const, x: 0.1, y: 0.1 },
      { type: 'end' as const, x: 0.2, y: 0.2 }
    ]
    const blocked = { code: 'emulator_input_blocked' }
    await expect(backend.tap('device-1', 0.5, 0.5)).rejects.toMatchObject(blocked)
    await expect(backend.type('device-1', 'hi')).rejects.toMatchObject(blocked)
    await expect(
      backend.gesture('device-1', points, 'ws://127.0.0.1:3100/x')
    ).rejects.toMatchObject(blocked)
    expect(execServeSimCommandMock).not.toHaveBeenCalled()
    expect(sendEmulatorGestureSequenceMock).not.toHaveBeenCalled()
  })

  it('refuses an externally owned helper without stopping it or booting its device', async () => {
    const backend = new IosEmulatorBackend()
    await expect(
      backend.startSession('A0000000-0000-0000-0000-000000000001')
    ).rejects.toMatchObject({
      code: 'emulator_helper_failed',
      message: expect.stringContaining('external serve-sim helper')
    })
    expect(ensureSimulatorBootedMock).not.toHaveBeenCalled()
    expect(killServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
    expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
  })
  it('does not restart a clear simulator and reports a partial command failure', async () => {
    const info = {
      deviceUdid: 'device-1',
      streamUrl: 'http://stream',
      wsUrl: 'ws://control',
      helperPid: 123
    }
    const owns = vi.spyOn(ServeSimOwnedSessions.prototype, 'owns').mockReturnValue(true)
    const pause = vi.spyOn(ServeSimOwnedSessions.prototype, 'pauseInput').mockResolvedValue()
    const resume = vi.spyOn(ServeSimOwnedSessions.prototype, 'resumeInput').mockResolvedValue()
    const stop = vi.spyOn(ServeSimOwnedSessions.prototype, 'stop').mockResolvedValue()
    try {
      const backend = new IosEmulatorBackend()
      await expect(backend.repairInput(info, () => {})).resolves.toBeNull()
      expect(pause).not.toHaveBeenCalled()
      expect(execServeSimCommandMock).not.toHaveBeenCalled()
      notifyutilState.stdout = 'com.apple.coredevice.dtuhidd.active 1\n'
      execServeSimCommandMock.mockRejectedValueOnce(new Error('kickstart failed'))
      await expect(backend.repairInput(info, () => {})).rejects.toThrow('apps may have closed')
      expect(pause).toHaveBeenCalledOnce()
      expect(resume).not.toHaveBeenCalled()
      expect(stop).not.toHaveBeenCalled()
      expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
    } finally {
      owns.mockRestore()
      pause.mockRestore()
      resume.mockRestore()
      stop.mockRestore()
    }
  })

  it('does not restart a helper when shutdown begins during the repair command', async () => {
    notifyutilState.stdout = 'com.apple.coredevice.dtuhidd.active 1\n'
    const info = {
      deviceUdid: 'device-1',
      streamUrl: 'http://old',
      wsUrl: 'ws://old',
      helperPid: 123
    }
    const owns = vi.spyOn(ServeSimOwnedSessions.prototype, 'owns').mockReturnValue(true)
    const pause = vi.spyOn(ServeSimOwnedSessions.prototype, 'pauseInput').mockResolvedValue()
    const resume = vi.spyOn(ServeSimOwnedSessions.prototype, 'resumeInput').mockResolvedValue()
    const stop = vi.spyOn(ServeSimOwnedSessions.prototype, 'stop').mockResolvedValue()
    const start = vi.spyOn(ServeSimOwnedSessions.prototype, 'start')
    let finish!: (result: string) => void
    let open = true
    execServeSimCommandMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    try {
      const pending = new IosEmulatorBackend().repairInput(info, () => {
        if (!open) {
          throw new Error('shutdown is in progress')
        }
      })
      await vi.waitFor(() => expect(finish).toBeDefined())
      open = false
      finish('Input repaired.')
      await expect(pending).rejects.toThrow('apps may have closed')
      expect(stop).not.toHaveBeenCalled()
      expect(start).not.toHaveBeenCalled()
      expect(resume).not.toHaveBeenCalled()
      expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
    } finally {
      owns.mockRestore()
      pause.mockRestore()
      resume.mockRestore()
      stop.mockRestore()
      start.mockRestore()
    }
  })

  it('restarts an owned helper on a booted device without shutting it down', async () => {
    const info = {
      deviceUdid: 'device-1',
      streamUrl: 'http://old',
      wsUrl: 'ws://old',
      helperPid: 123
    }
    const replacement = { ...info, streamUrl: 'http://new', helperPid: 456 }
    listSimulatorDevicesMock.mockResolvedValue([
      { udid: 'device-1', name: 'test', state: 'Booted', runtime: 'iOS', isAvailable: true }
    ])
    const stop = vi.spyOn(ServeSimOwnedSessions.prototype, 'stop').mockResolvedValue()
    const start = vi.spyOn(ServeSimOwnedSessions.prototype, 'start').mockResolvedValue(replacement)
    try {
      await expect(new IosEmulatorBackend().restartInputHelper(info)).resolves.toEqual(replacement)
      expect(stop).toHaveBeenCalledWith('device-1', 123)
      expect(start).toHaveBeenCalledOnce()
      expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
    } finally {
      stop.mockRestore()
      start.mockRestore()
    }
  })
})
