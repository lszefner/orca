import { EmulatorError } from '../emulator-errors'
import type { EmulatorSessionInfo } from '../emulator-types'
import type { ServeSimOwnedSessions } from '../serve-sim-owned-session'
import { execServeSimCommand, type ServeSimExecutable } from '../serve-sim-execution'
import { listServeSimHelperProcessesForDevice } from '../serve-sim-helper-processes'
import { readDeviceHubInputState } from '../simulator-device-hub-input'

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
      throw new EmulatorError(
        'emulator_helper_failed',
        'Could not resume simulator input. Reattach the simulator.'
      )
    }
    throw error
  }
  try {
    assertCurrent()
    if ((await readDeviceHubInputState(info.deviceUdid)) === 'clear') {
      return null
    }
    assertCurrent()
    let result: unknown
    try {
      result = await execServeSimCommand(executable(), ['repair-input', '-d', info.deviceUdid])
    } catch (error) {
      throw new EmulatorError(
        'emulator_error',
        `Repair failed and simulator apps may have closed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
    if (typeof result === 'string' && result.includes('Input is not shadowed')) {
      return null
    }
    if (typeof result !== 'string' || !result.startsWith('Input repaired.')) {
      throw new EmulatorError(
        'emulator_error',
        'Repair returned an unknown result. Simulator apps may have closed; check the simulator before retrying.'
      )
    }
    try {
      await sessions.stop(info.deviceUdid, info.helperPid)
      return await sessions.start(
        info.deviceUdid,
        executable(),
        async () => {
          const existing = await listServeSimHelperProcessesForDevice(info.deviceUdid, {
            includeOrphaned: true
          })
          if (existing.length > 0) {
            throw new EmulatorError(
              'emulator_helper_failed',
              'Another simulator helper appeared during repair.'
            )
          }
        },
        (next) => ready(next.streamUrl)
      )
    } catch (error) {
      throw new EmulatorError(
        'emulator_helper_failed',
        `Simulator apps may have closed, but its helper could not reconnect: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  } finally {
    await sessions.resumeInput(info).catch(reportResumeFailure)
  }
}

function reportResumeFailure(): never {
  throw new EmulatorError(
    'emulator_helper_failed',
    'Simulator apps may have closed and input could not be resumed. Reattach the simulator.'
  )
}
