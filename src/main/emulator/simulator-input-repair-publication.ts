import type { EmulatorSessionRegistry } from './emulator-session-registry'
import type { EmulatorSessionInfo } from './emulator-types'
import type { InputRepairPublication } from './emulator-input-repair'

export function createInputRepairPublisher(
  registry: EmulatorSessionRegistry,
  isClosed: () => boolean
) {
  return (
    worktreeIds: string[],
    info: EmulatorSessionInfo,
    previousStreamUrl: string,
    publish?: InputRepairPublication,
    repairError?: string
  ): void => {
    if (!publish || isClosed()) {
      return
    }
    const generation = registry.generationForDevice(info.deviceUdid)
    for (const id of worktreeIds) {
      if (registry.isCurrentOwner(id, info.deviceUdid, generation)) {
        publish(id, info, previousStreamUrl, repairError)
      }
    }
  }
}
