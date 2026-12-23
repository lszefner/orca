import { EmulatorError } from './emulator-errors'

export class SimulatorInputRepairPartialError extends EmulatorError {
  constructor(message: string) {
    super('emulator_helper_failed', message)
  }
}

export function assertSimulatorReplacementOwned(owned: boolean): void {
  if (!owned) {
    throw new EmulatorError('emulator_helper_failed', 'The replacement simulator helper exited.')
  }
}
