import { randomUUID } from 'node:crypto'
import { EmulatorError } from '../../emulator/emulator-errors'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import type { EmulatorSessionState } from '../../emulator/emulator-bridge-types'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'

export class RuntimeEmulatorInputRepair {
  private readonly confirmations = new Map<
    string,
    { token: string; session: EmulatorSessionState }
  >()
  constructor(
    private readonly resolveWorkspace: (selector: string) => Promise<string>,
    private readonly requireBridge: () => EmulatorBridge,
    private readonly notify: (
      worktreeId: string,
      info: EmulatorSessionInfo,
      previousStreamUrl: string,
      repairError?: string
    ) => void
  ) {}

  async emulatorPrepareInputRepair(params: {
    worktree: string
    deviceUdid: string
    streamUrl: string
  }): Promise<{ token: string }> {
    const worktreeId = await this.resolveWorkspace(params.worktree)
    const session = this.requireBridge().captureInputRepair(
      worktreeId,
      params.deviceUdid,
      params.streamUrl
    )
    const token = randomUUID()
    this.confirmations.set(worktreeId, { token, session })
    return { token }
  }

  async emulatorRepairInput(params: { worktree: string; token: string }): Promise<{
    status: 'clear' | 'reconnected' | 'blocked' | 'unknown' | 'failed'
    message?: string
  }> {
    const worktreeId = await this.resolveWorkspace(params.worktree)
    const confirmation = this.confirmations.get(worktreeId)
    if (!confirmation || confirmation.token !== params.token) {
      throw new EmulatorError(
        'emulator_no_active',
        'The repair confirmation expired. Reopen the repair prompt.'
      )
    }
    this.confirmations.delete(worktreeId)
    const result = await this.requireBridge().repairInput(worktreeId, confirmation.session)
    if (result.info) {
      for (const id of result.worktreeIds) {
        this.notify(id, result.info, confirmation.session.streamUrl, result.message)
      }
    }
    return { status: result.status, ...(result.message ? { message: result.message } : {}) }
  }
}
