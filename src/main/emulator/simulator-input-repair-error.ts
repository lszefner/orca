import { EmulatorError } from './emulator-errors'

export class SimulatorInputRepairPartialError extends EmulatorError {
  constructor(message: string) {
    super('emulator_helper_failed', message)
  }
}
