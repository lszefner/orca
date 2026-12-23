import { runProcess } from '@orca/process-host'
import { EmulatorError } from './emulator-errors'
import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'

// Xcode 27's Device Hub sets this in every booted simulator; while it is 1 the guest drops serve-sim's touch and keyboard HID.
const DEVICE_HUB_INPUT_KEY = 'com.apple.coredevice.dtuhidd.active'

export async function readDeviceHubInputState(udid: string): Promise<'blocked' | 'clear'> {
  const result = await runProcess({
    program: 'xcrun',
    args: ['simctl', 'spawn', udid, 'notifyutil', '-g', DEVICE_HUB_INPUT_KEY],
    timeoutMs: 5_000
  })
  const output = result.stdout.trim()
  if (result.code === 0 && !result.timedOut) {
    if (output === `${DEVICE_HUB_INPUT_KEY} 1`) {
      return 'blocked'
    }
    if (output === `${DEVICE_HUB_INPUT_KEY} 0`) {
      return 'clear'
    }
  }
  throw new EmulatorError(
    'emulator_error',
    'Could not determine whether Device Hub is blocking simulator input.'
  )
}

// Existing input checks allow unknown state so the input command can report its own failure.
async function isDeviceHubInputActive(udid: string): Promise<boolean> {
  try {
    return (await readDeviceHubInputState(udid)) === 'blocked'
  } catch {
    return false
  }
}

export async function assertSimulatorInputNotShadowedByDeviceHub(udid: string): Promise<void> {
  if (await isDeviceHubInputActive(udid)) {
    throw new EmulatorError('emulator_input_blocked', emulatorFailureText('deviceHubInputBlocked'))
  }
}
