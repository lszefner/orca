import { describe, expect, it, vi } from 'vitest'

const runProcess = vi.hoisted(() => vi.fn())
vi.mock('@orca/process-host', () => ({ runProcess }))

import { readDeviceHubInputState } from './simulator-device-hub-input'

describe('Device Hub input state for repair', () => {
  it('distinguishes blocked and clear from an unknown simulator state', async () => {
    runProcess.mockResolvedValueOnce({ code: 0, stdout: 'com.apple.coredevice.dtuhidd.active 1\n' })
    runProcess.mockResolvedValueOnce({ code: 0, stdout: 'com.apple.coredevice.dtuhidd.active 0\n' })
    runProcess.mockResolvedValueOnce({ code: 1, stdout: '' })

    await expect(readDeviceHubInputState('device-1')).resolves.toBe('blocked')
    await expect(readDeviceHubInputState('device-1')).resolves.toBe('clear')
    await expect(readDeviceHubInputState('device-1')).rejects.toThrow(
      'Could not determine whether Device Hub is blocking simulator input.'
    )
  })
})
