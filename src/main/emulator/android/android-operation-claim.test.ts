import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AndroidOperationClaim } from './android-operation-claim'

const roots: string[] = []
function root(): string {
  const path = mkdtempSync(join(tmpdir(), 'orca-android-claim-test-'))
  roots.push(path)
  return path
}

afterEach(() => {
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe('Android operation claim', () => {
  it('retains an uncertain generation across another runtime while allowing a different device', () => {
    const path = root()
    const first = AndroidOperationClaim.acquire('emulator-5554', 'generation-a', path)
    first.begin('install')
    expect(() => first.release()).toThrow('outcome is unknown')
    expect(() => AndroidOperationClaim.acquire('emulator-5554', 'generation-b', path)).toThrow()
    const other = AndroidOperationClaim.acquire('emulator-5556', 'generation-c', path)
    other.release()
  })

  it('releases only the exact completed operation and permits a later generation', () => {
    const path = root()
    const first = AndroidOperationClaim.acquire('emulator-5554', 'generation-a', path)
    const operation = first.begin('tap')
    expect(() => first.complete('another-operation')).toThrow('not current')
    expect(() => first.release()).toThrow('outcome is unknown')
    first.complete(operation)
    first.release()
    const replacement = AndroidOperationClaim.acquire('emulator-5554', 'generation-b', path)
    replacement.release()
  })

  it('does not clear an operation after its outcome becomes unknown', () => {
    const path = root()
    const claim = AndroidOperationClaim.acquire('emulator-5554', 'generation-a', path)
    const operation = claim.begin('exec')
    claim.retainUnknown(operation)
    expect(() => claim.complete(operation)).toThrow('ownership is uncertain')
    expect(() => claim.release()).toThrow('ownership is uncertain')
    expect(() => AndroidOperationClaim.acquire('emulator-5554', 'generation-b', path)).toThrow()
  })

  it('does not clear a modified operation record', () => {
    const path = root()
    const claim = AndroidOperationClaim.acquire('emulator-5554', 'generation-a', path)
    const operation = claim.begin('exec')
    const directory = join(path, readdirSync(path)[0])
    writeFileSync(join(directory, 'operation.json'), '{"operation":"other"}')
    expect(() => claim.complete(operation)).toThrow('ownership is uncertain')
    expect(() => claim.release()).toThrow('ownership is uncertain')
    expect(() => AndroidOperationClaim.acquire('emulator-5554', 'generation-b', path)).toThrow()
  })
})
