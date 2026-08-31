/** One line of a Gradle properties file, as `withGradleProperties` models it. */
export interface GradleProperty {
  type: string
  key?: string
  value?: string
}

/** The oldest Android this adapter is known to run on. */
export declare const MIN_SDK_VERSION: number
export declare const MIN_SDK_KEY: string

/** The effective minimum SDK, or null when absent or unparseable. */
export declare function readMinSdkVersion(properties: GradleProperty[]): number | null

/** Ensure the minimum SDK is at least `required`. Raises, never lowers. */
export declare function withMinSdkVersion(
  properties: GradleProperty[],
  required?: number,
): GradleProperty[]
