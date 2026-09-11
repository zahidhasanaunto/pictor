import { Skia, type SkImage, type SkSurface } from '@shopify/react-native-skia'

/**
 * Which layer of the ring path retains graphics memory.
 *
 * ## Why a probe rather than another fix
 *
 * Three matched lifecycle controls put the growth in the ring-enabled path —
 * 709 MB after one mount cycle and about 81 MB per cycle, against 8 and 10 MB
 * for the production and composition stacks. That names the path, not the
 * layer. The ring allocates surfaces, takes snapshots of them, and publishes
 * those snapshots into a composition that caches recorded pictures; any of the
 * three could be the retainer, and two guesses at the snapshot layer have
 * already been measured and been worse — one of them by two gigabytes.
 *
 * So the layers are separated and measured one at a time, on the same GL
 * context, with the same dimensions, iteration count and teardown:
 *
 * 1. **Surfaces only.** Allocate four, draw into them repeatedly, release.
 *    Growth here is surface allocation or release.
 * 2. **Plus snapshots**, never published. Growth that appears only here is
 *    `makeImageSnapshot` and its copy-on-write.
 * 3. **Plus publication** into the composition path. Growth that appears only
 *    here is downstream: a cached picture or a held image reference.
 *
 * Each layer is a superset of the one before, so the first that grows is the
 * one to fix.
 *
 * @experimental
 */

/** @experimental */
export const RetentionLayer = {
  /** Surfaces allocated and drawn into; no snapshots taken. */
  SurfacesOnly: 1,
  /** Snapshots taken, kept locally, never handed to composition. */
  Snapshots: 2,
  /** Snapshots published, so a recorded picture may retain them. */
  Published: 3,
} as const

/** @experimental */
export type RetentionLayerValue = (typeof RetentionLayer)[keyof typeof RetentionLayer]

/** @experimental */
export interface RetentionCycleResult {
  layer: RetentionLayerValue
  surfacesCreated: number
  surfacesDisposed: number
  /** Snapshot calls made. */
  snapshotsTaken: number
  /**
   * Snapshots where Skia returned a *new* object rather than updating the one
   * passed in. The difference decides whether reuse is doing anything.
   */
  snapshotsReplaced: number
  imagesDisposed: number
  /** Handles still held when the cycle returned. Should be zero. */
  liveHandles: number
  iterations: number
  /** The last image published, so a caller can hand it to composition. */
  published: SkImage | null
  ok: boolean
}

/**
 * One cycle: allocate, work, release.
 *
 * Everything is created and destroyed inside the call, so a caller measuring
 * graphics memory between cycles is measuring what the cycle failed to give
 * back rather than what it is still legitimately using.
 *
 * @experimental
 */
export function runRetentionCycle(
  layer: RetentionLayerValue,
  width: number,
  height: number,
  iterations: number,
  /** Drawn into each surface. The external texture in the real path. */
  source: SkImage | null,
  /** Where a published snapshot goes, so layer 3 has a real downstream. */
  publish?: (image: SkImage | null) => void,
): RetentionCycleResult {
  'worklet'
  const surfaces: (SkSurface | null)[] = []
  const images: (SkImage | null)[] = []
  let surfacesCreated = 0
  let surfacesDisposed = 0
  let snapshotsTaken = 0
  let snapshotsReplaced = 0
  let imagesDisposed = 0

  for (let i = 0; i < 4; i += 1) {
    const surface = Skia.Surface.MakeOffscreen(width, height)
    if (surface === null) {
      for (const s of surfaces) if (s !== null) s.dispose()
      return {
        layer,
        surfacesCreated,
        surfacesDisposed,
        snapshotsTaken,
        snapshotsReplaced,
        imagesDisposed,
        liveHandles: 0,
        iterations: 0,
        published: null,
        ok: false,
      }
    }
    surfaces.push(surface)
    images.push(null)
    surfacesCreated += 1
  }

  for (let n = 0; n < iterations; n += 1) {
    const index = n % 4
    const surface = surfaces[index]!
    const canvas = surface.getCanvas()
    if (source !== null) {
      canvas.drawImage(source, 0, 0)
    } else {
      // No external texture to hand in: a clear is still a full-surface write,
      // which is what makes this a fair stand-in for the real draw.
      canvas.clear(Skia.Color(n % 2 === 0 ? 'black' : 'white'))
    }
    surface.flush()

    if (layer >= RetentionLayer.Snapshots) {
      const before = images[index] ?? null
      const snapshot = surface.makeImageSnapshot(undefined, before ?? undefined)
      snapshotsTaken += 1
      if (before !== null && snapshot !== before) {
        snapshotsReplaced += 1
        before.dispose()
        imagesDisposed += 1
      }
      images[index] = snapshot
      if (layer >= RetentionLayer.Published && publish !== undefined) publish(snapshot)
    }
  }

  // Teardown, in the order the ring uses: the readers before the storage.
  if (publish !== undefined) publish(null)
  for (let i = 0; i < images.length; i += 1) {
    const image = images[i] ?? null
    if (image !== null) {
      image.dispose()
      imagesDisposed += 1
      images[i] = null
    }
  }
  for (let i = 0; i < surfaces.length; i += 1) {
    const surface = surfaces[i] ?? null
    if (surface !== null) {
      surface.dispose()
      surfacesDisposed += 1
      surfaces[i] = null
    }
  }

  return {
    layer,
    surfacesCreated,
    surfacesDisposed,
    snapshotsTaken,
    snapshotsReplaced,
    imagesDisposed,
    // Every handle taken was given back, or this is not a teardown.
    liveHandles: surfacesCreated - surfacesDisposed,
    iterations,
    published: null,
    ok: true,
  }
}
