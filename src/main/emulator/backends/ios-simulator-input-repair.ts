import { EmulatorError } from '../emulator-errors'
import { SimulatorInputRepairPartialError } from '../simulator-input-repair-error'
import type { EmulatorSessionInfo } from '../emulator-types'
import type { ServeSimOwnedSessions } from '../serve-sim-owned-session'
import { execServeSimCommand, type ServeSimExecutable } from '../serve-sim-execution'
import { listServeSimHelperProcessesForDevice } from '../serve-sim-helper-processes'
import { readDeviceHubInputState } from '../simulator-device-hub-input'
import { listSimulatorDevices } from '../simctl-simulator-devices'

export async function repairIosSimulatorInput(
  info: EmulatorSessionInfo,
  assertCurrent: () => void,
  sessions: ServeSimOwnedSessions,
  executable: () => ServeSimExecutable,
  ready: (endpoint: string) => Promise<boolean>
): Promise<EmulatorSessionInfo | null> {
  const state = await readDeviceHubInputState(info.deviceUdid)
  assertCurrent()
  if (!sessions.owns(info)) {
    throw new EmulatorError('emulator_no_active', 'The simulator helper changed before repair.')
  }
  if (state === 'clear') {
    return null
  }
  try {
    await sessions.pauseInput(info)
  } catch (error) {
    try {
      await sessions.resumeInput(info)
    } catch {
      throw new SimulatorInputRepairPartialError(
        'Could not resume simulator input. Connect again to restart its helper without shutting down the simulator.'
      )
    }
    throw error
  }
  let commandStarted = false
  try {
    assertCurrent()
    const currentState = await readDeviceHubInputState(info.deviceUdid)
    assertCurrent()
    if (currentState === 'clear') {
      return null
    }
    let result: unknown
    try {
      commandStarted = true
      result = await execServeSimCommand(executable(), ['repair-input', '-d', info.deviceUdid])
    } catch (error) {
      throw new SimulatorInputRepairPartialError(
        `Repair failed and simulator apps may have closed. Connect again to restart its helper without shutting down the simulator. ${error instanceof Error ? error.message : String(error)}`
      )
    }
    assertCurrent()
    if (typeof result === 'string' && result.includes('Input is not shadowed')) {
      commandStarted = false
      return null
    }
    if (typeof result !== 'string' || !result.startsWith('Input repaired.')) {
      throw new SimulatorInputRepairPartialError(
        'Repair returned an unknown result and simulator apps may have closed. Connect again to restart its helper without shutting down the simulator.'
      )
    }
    return await restartIosInputHelper(info, sessions, executable, ready, assertCurrent)
  } catch (error) {
    if (commandStarted && !(error instanceof SimulatorInputRepairPartialError)) {
      throw new SimulatorInputRepairPartialError(
        `Simulator apps may have closed. Connect again to restart its helper without shutting down the simulator. ${error instanceof Error ? error.message : String(error)}`
      )
    }
    throw error
  } finally {
    if (!commandStarted) {
      await sessions.resumeInput(info).catch(reportResumeFailure)
    }
  }
}

function reportResumeFailure(): never {
  throw new SimulatorInputRepairPartialError(
    'Simulator input could not be resumed. Connect again to restart its helper without shutting down the simulator.'
  )
}

export async function restartIosInputHelper(
  info: EmulatorSessionInfo,
  sessions: ServeSimOwnedSessions,
  executable: () => ServeSimExecutable,
  ready: (endpoint: string) => Promise<boolean>,
  assertCurrent: () => void = () => {}
): Promise<EmulatorSessionInfo> {
  try {
    assertCurrent()
    const devices = await listSimulatorDevices()
    assertCurrent()
    if (!devices.some((device) => device.udid === info.deviceUdid && device.state === 'Booted')) {
      throw new EmulatorError('emulator_no_active', 'The simulator is no longer booted.')
    }
    await sessions.stop(info.deviceUdid, info.helperPid)
    assertCurrent()
    const replacement = await sessions.start(
      info.deviceUdid,
      executable(),
      async () => {
        const existing = await listServeSimHelperProcessesForDevice(info.deviceUdid, {
          includeOrphaned: true
        })
        assertCurrent()
        if (existing.length > 0) {
          throw new EmulatorError(
            'emulator_helper_failed',
            'Another simulator helper appeared during recovery.'
          )
        }
      },
      (next) => ready(next.streamUrl),
      assertCurrent
    )
    try {
      assertCurrent()
    } catch (error) {
      await sessions.stop(replacement.deviceUdid, replacement.helperPid)
      throw error
    }
    return replacement
  } catch (error) {
    throw new SimulatorInputRepairPartialError(
      `Simulator apps may have closed, but its helper could not reconnect. Connect again to retry without shutting down the simulator. ${error instanceof Error ? error.message : String(error)}`
    )
  }
}
