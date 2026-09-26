import { TurboModuleRegistry } from 'react-native'
import type { Spec } from './NativePictorVideoIos'

/**
 * The iOS decoder, or `null` where it is not installed.
 *
 * `get`, not `getEnforcing`: a host may install this package on a project that
 * also builds for Android, and asking for the module there must not throw at
 * import time. The caller decides what to do about its absence.
 *
 * @experimental
 */
export function nativeVideoIos(): Spec | null {
  return TurboModuleRegistry.get<Spec>('PictorVideoIos') ?? null
}

export type { Spec as NativeVideoIos } from './NativePictorVideoIos'
