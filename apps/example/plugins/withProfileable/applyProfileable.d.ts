/** The xml2js manifest tree `withAndroidManifest` passes around. */
export interface ManifestTree {
  manifest?: {
    application?: {
      $?: Record<string, string>
      profileable?: { $?: Record<string, string> }[]
      [key: string]: unknown
    }[]
  }
}

/** Add `<profileable android:shell="true"/>`. Idempotent. */
export declare function applyProfileable<T extends ManifestTree>(manifest: T): T

/** Whether the tree already carries the marker. */
export declare function hasProfileable(manifest: ManifestTree): boolean
