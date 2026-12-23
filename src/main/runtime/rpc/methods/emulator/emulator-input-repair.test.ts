import { expect, it, vi } from 'vitest'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { EMULATOR_METHODS } from './emulator'

it('allows input repair only from the local desktop renderer, not agents or paired clients', async () => {
  const prepare = vi.fn(async () => ({ token: 'token' }))
  const repair = vi.fn(async () => ({ status: 'clear' }))
  const callers: Partial<RpcContext>[] = [
    { caller: { kind: 'local-cli' } },
    { caller: { kind: 'paired-device', deviceId: 'paired' } },
    { caller: { kind: 'desktop' }, plugin: { key: 'plugin', name: 'Plugin' } },
    {}
  ]
  for (const method of eraseRpcMethods(EMULATOR_METHODS).filter((item) =>
    ['emulator.prepareInputRepair', 'emulator.repairInput'].includes(item.name)
  )) {
    for (const caller of callers) {
      // SAFETY: the rejected path inspects only caller and plugin.
      await expect(method.handler({}, caller as RpcContext)).rejects.toThrow(
        'only from this computer'
      )
    }
    const params =
      method.name === 'emulator.prepareInputRepair'
        ? { worktree: 'wt', deviceUdid: 'device', streamUrl: 'stream' }
        : { worktree: 'wt', token: 'token' }
    // SAFETY: these handlers use only the two injected runtime methods.
    const context = {
      caller: { kind: 'desktop' },
      runtime: { emulatorPrepareInputRepair: prepare, emulatorRepairInput: repair }
    } as unknown as RpcContext
    await expect(method.handler(params, context)).resolves.toBeDefined()
  }
  expect(prepare).toHaveBeenCalledOnce()
  expect(repair).toHaveBeenCalledOnce()
})
