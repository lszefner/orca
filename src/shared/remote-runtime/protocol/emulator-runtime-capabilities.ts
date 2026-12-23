export const EMULATOR_OPENING_PREFERENCES_CAPABILITY = 'emulator.opening-preferences.v1' as const
export const EMULATOR_INPUT_REPAIR_CAPABILITY = 'emulator.input-repair.v1' as const
export const EMULATOR_RUNTIME_CAPABILITIES = [
  EMULATOR_OPENING_PREFERENCES_CAPABILITY,
  EMULATOR_INPUT_REPAIR_CAPABILITY
] as const
