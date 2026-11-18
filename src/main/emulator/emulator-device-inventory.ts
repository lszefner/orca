import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { emulatorDevicePreference } from './emulator-opening-preference'
import type { EmulatorBackend, EmulatorDevice } from './backends/emulator-backend'

export async function listAvailableEmulatorDevices(
  backends: EmulatorBackend[]
): Promise<EmulatorDevice[]> {
  const perBackend = await Promise.all(
    backends.map(async (backend) => {
      if (!backend.isSupportedOnHost()) {
        return []
      }
      try {
        return await backend.listDevices()
      } catch {
        return []
      }
    })
  )
  return perBackend.flat()
}

export function applyRecentEmulatorDevices(
  devices: EmulatorDevice[],
  recent: NonNullable<GlobalSettings['mobileEmulatorRecentDevices']>
): EmulatorDevice[] {
  return devices.map((device) => {
    const identity = emulatorDevicePreference(device)
    const remembered = recent.find(
      (item) =>
        item.backend === identity?.backend && item.kind === identity.kind && item.id === identity.id
    )
    return remembered && (!device.lastUsedAt || remembered.lastUsedAt > device.lastUsedAt)
      ? { ...device, lastUsedAt: remembered.lastUsedAt }
      : device
  })
}
