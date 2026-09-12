import { requireNative } from './player'

/**
 * Where an export's overlay rasters are written.
 *
 * ## Why the adapter owns this
 *
 * `OverlayResources.kt`, in this package, is what reads these files back and
 * checks their length and CRC. The writer belongs beside the reader: a host
 * that produced the bytes *and* chose where they lived would need a filesystem
 * dependency and a path convention, and the two ends of one format would be
 * maintained apart.
 *
 * It also keeps the promise the rest of the library makes. `@pictor-sdk/video-core`,
 * `@pictor-sdk/video-text` and the example app acquire no filesystem package for
 * this; they receive a structural sink and never learn a path.
 *
 * ## Why it is synchronous
 *
 * `OverlayRasterSink.stage` must return a descriptor before the renderer can
 * continue building its preparation, and React Native has no synchronous
 * filesystem. The bytes are written by a JSI host function, which runs on the
 * calling thread and returns a value like any other function — no bridge round
 * trip, no second event loop, no waiting on a promise that cannot be awaited.
 *
 * That is a real cost: the JS thread is blocked for the write. Measured on a
 * Pixel 7, release build, at roughly 5 ms per megabyte:
 *
 * | raster        | bytes  | stall    |
 * |---------------|--------|----------|
 * | 671 x 114     | 299 KB | 2 ms     |
 * | 1080 x 400    | 1.7 MB | 7 ms     |
 * | 1080 x 1920   | 8.1 MB | 36–48 ms |
 * | 3240 x 5760   | 71 MB  | 357 ms   |
 *
 * The first three are the operating point: a raster covers the overlay's own
 * bounds at export scale, not the project, and the two overlays in the Text
 * acceptance document staged 426 KB and 306 KB. A full-bleed overlay in a
 * 1080x1920 export is the realistic worst case at ~40 ms. The last row is the
 * pessimistic bound — a project-sized raster at 3x — and it is what the note
 * below is about.
 *
 * All of it is paid once per overlay during preparation, before the export
 * begins and before there is a progress bar to stutter. It is not a per-frame
 * cost. So the synchronous contract stands at these sizes; see
 * `measureStagingStall` for when it should not.
 *
 * @experimental
 */

/** What native returns for one staged raster. */
interface StagedDescriptor {
  /** Opaque ownership handle. The only thing that may be released. */
  token: string
  /** Where it went. Read by the export reader; not shown to anyone. */
  file: string
  byteLength: number
  checksum: number
}

interface StagingHost {
  stage(bytes: ArrayBuffer, width: number, height: number): StagedDescriptor
  release(token: string): boolean
  releaseAll(): number
  sweep(): number
  ledger(): { created: number; released: number; live: number }
}

declare const global: { __pictorOverlayStaging?: StagingHost }

let installed = false

/**
 * Install the staging primitive, once.
 *
 * Idempotent, and safe to call before an export rather than at module load: a
 * host that never exports an overlay never pays for it.
 */
export function installOverlayStaging(): boolean {
  if (installed && global.__pictorOverlayStaging !== undefined) return true
  installed = requireNative().installOverlayStaging()
  return installed && global.__pictorOverlayStaging !== undefined
}

function host(): StagingHost {
  const h = global.__pictorOverlayStaging
  if (h === undefined) {
    throw new Error('@pictor-sdk/video-android: overlay staging is not installed')
  }
  return h
}

/** What a sink hands back, plus the token that owns it. @experimental */
export interface StagedRaster {
  file: string
  byteLength: number
  checksum: number
}

/**
 * A sink, and the tokens it is holding.
 *
 * The token list is the whole point of the wrapper: the structural
 * `OverlayRasterSink` contract identifies a staged raster by its file, and a
 * caller that released by path would be naming something it was never given
 * authority over. Every release here goes through the token native issued.
 *
 * @experimental
 */
export interface OverlayStagingSink {
  stage(
    bytes: Uint8Array,
    meta: { overlayId: string; resourceId: string; rasterWidth: number; rasterHeight: number },
  ): StagedRaster
  /** Discard one staged raster, by the file the descriptor carried. */
  remove(file: string): void
  /** Discard everything this sink still holds. Idempotent. */
  releaseAll(): number
  /** For assertions: created, released and still live. */
  ledger(): { created: number; released: number; live: number }
}

/**
 * Remove sidecars a previous process left behind.
 *
 * Scoped by native to this module's own directory and file suffix, so it cannot
 * take a cache file belonging to anything else. Returns how many it removed.
 *
 * @experimental
 */
export function sweepOverlayStaging(): number {
  if (!installOverlayStaging()) return 0
  return host().sweep()
}

/** @experimental */
export function createOverlayStagingSink(): OverlayStagingSink {
  if (!installOverlayStaging()) {
    throw new Error('@pictor-sdk/video-android: overlay staging could not be installed')
  }
  /** file → token, so a structural `remove(file)` can release exactly. */
  const tokens = new Map<string, string>()

  return {
    stage(bytes, meta) {
      /*
        A view over a larger buffer is copied rather than passed whole.

        `Uint8Array` may be a window onto a bigger `ArrayBuffer`, and handing
        native the underlying buffer would stage the whole thing — the right
        length by accident when the view happens to cover it, and silently wrong
        when it does not.
      */
      const exact =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? (bytes.buffer as ArrayBuffer)
          : (bytes.slice().buffer as ArrayBuffer)

      const staged = host().stage(exact, meta.rasterWidth, meta.rasterHeight)
      tokens.set(staged.file, staged.token)
      return {
        file: staged.file,
        byteLength: staged.byteLength,
        checksum: staged.checksum,
      }
    },

    remove(file) {
      const token = tokens.get(file)
      // Releasing something never staged, or already released, is not an error:
      // the caller's cleanup paths overlap on purpose, and each must be safe to
      // run after the others.
      if (token === undefined) return
      tokens.delete(file)
      host().release(token)
    },

    releaseAll() {
      tokens.clear()
      return host().releaseAll()
    },

    ledger() {
      return host().ledger()
    },
  }
}

/**
 * How long a synchronous stage blocks the JS thread, for a raster this size.
 *
 * Exists because the synchronous contract is only defensible if the number is
 * small. If a maximum-size raster stalls long enough to drop frames in the
 * export sheet, the answer is to make `OverlayRasterSink.stage` asynchronous —
 * not to keep a blocking write behind a synchronous signature because it is
 * convenient.
 *
 * @experimental
 */
export function measureStagingStall(
  sink: OverlayStagingSink,
  width: number,
  height: number,
): { ms: number; bytes: number } {
  const bytes = new Uint8Array(width * height * 4)
  const at = Date.now()
  const staged = sink.stage(bytes, {
    overlayId: 'measure',
    resourceId: 'measure',
    rasterWidth: width,
    rasterHeight: height,
  })
  const ms = Date.now() - at
  sink.remove(staged.file)
  return { ms, bytes: bytes.byteLength }
}
