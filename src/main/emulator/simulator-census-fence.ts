import { EmulatorError } from './emulator-errors'

export async function withSimulatorCensusFence<T>(
  operations: Map<string, Promise<void>>,
  udid: string,
  operation: () => Promise<T>
): Promise<T> {
  const key = udid.toUpperCase()
  if (operations.has(key)) {
    throw new EmulatorError('emulator_error', 'A simulator operation is already in progress.')
  }
  let finish!: () => void
  operations.set(
    key,
    new Promise<void>((resolve) => {
      finish = resolve
    })
  )
  try {
    return await operation()
  } finally {
    operations.delete(key)
    finish()
  }
}
