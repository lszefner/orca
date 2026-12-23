import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'

function syncDirectory(path: string): void {
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function writeExclusive(path: string, content: string): void {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, content)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  syncDirectory(dirname(path))
}

export function androidOperationClaimRoot(): string {
  const home = userInfo().homedir
  if (!isAbsolute(home)) throw new Error('Cannot resolve account home for Android ownership')
  return join(home, '.orca-android-device-claims')
}

// Exclusive claims deliberately have no stale-owner recovery: a dead host process does not prove
// that an already dispatched guest command has settled.
export class AndroidOperationClaim {
  private readonly ownerPath: string
  private readonly operationPath: string
  private pending: string | undefined
  private unusable = false

  private constructor(
    private readonly directory: string,
    private readonly owner: string,
    private readonly generation: string
  ) {
    this.ownerPath = join(directory, 'owner.json')
    this.operationPath = join(directory, 'operation.json')
  }

  static acquire(serial: string, generation: string, root = androidOperationClaimRoot()): AndroidOperationClaim {
    if (!serial || !generation || !isAbsolute(root)) throw new Error('Invalid Android claim identity')
    mkdirSync(root, { recursive: true, mode: 0o700 })
    syncDirectory(dirname(root))
    const key = createHash('sha256').update(serial).digest('hex')
    const directory = join(root, key)
    mkdirSync(directory, { mode: 0o700 })
    syncDirectory(root)
    const claim = new AndroidOperationClaim(directory, randomUUID(), generation)
    writeExclusive(claim.ownerPath, JSON.stringify({ version: 1, owner: claim.owner, generation }))
    return claim
  }

  begin(category: string): string {
    this.assertOwner()
    if (this.pending) throw new Error('Android operation already in progress')
    if (!/^[a-z][a-z-]{0,63}$/.test(category)) throw new Error('Invalid Android operation category')
    const operation = randomUUID()
    try {
      writeExclusive(this.operationPath, JSON.stringify({ version: 1, owner: this.owner, generation: this.generation, operation, category }))
      this.pending = operation
      return operation
    } catch (error) {
      this.unusable = true
      throw error
    }
  }

  retainUnknown(operation: string): void {
    this.assertOwner()
    if (!this.pending || this.pending !== operation) throw new Error('Android operation is not current')
    this.unusable = true
  }

  complete(operation: string): void {
    this.assertOwner()
    if (!this.pending || this.pending !== operation) throw new Error('Android operation is not current')
    const record: unknown = JSON.parse(readFileSync(this.operationPath, 'utf8'))
    if (!record || typeof record !== 'object' || !('operation' in record) || record.operation !== operation || !('owner' in record) || record.owner !== this.owner || !('generation' in record) || record.generation !== this.generation) {
      this.unusable = true
      throw new Error('Android operation ownership is uncertain')
    }
    try {
      unlinkSync(this.operationPath)
      syncDirectory(this.directory)
      this.pending = undefined
    } catch (error) {
      this.unusable = true
      throw error
    }
  }

  release(): void {
    this.assertOwner()
    if (this.pending) throw new Error('Android operation outcome is unknown; ownership retained')
    try {
      unlinkSync(this.ownerPath)
      rmdirSync(this.directory)
      syncDirectory(dirname(this.directory))
    } catch (error) {
      this.unusable = true
      throw error
    }
  }

  private assertOwner(): void {
    if (this.unusable) throw new Error('Android ownership is uncertain')
    const record: unknown = JSON.parse(readFileSync(this.ownerPath, 'utf8'))
    if (!record || typeof record !== 'object' || !('owner' in record) || record.owner !== this.owner || !('generation' in record) || record.generation !== this.generation) {
      this.unusable = true
      throw new Error('Android ownership changed')
    }
  }
}
