import { requireNative } from './player'

/**
 * The audio a preview plays.
 *
 * ## Preparation, not playback
 *
 * A preview mix is produced by the same code an export runs: every contributing
 * source is decoded, re-timed by its clip's speed, ramped, summed and saturated
 * once, then encoded. That takes real time proportional to the project, and no
 * amount of naming it "preview" makes it realtime. A caller has to show that it
 * is preparing and must not pretend otherwise.
 *
 * ## Why not mix in the player
 *
 * Because then there would be two definitions of what a project sounds like,
 * and the one a person hears while editing would be the one that was never
 * tested against an export. Gain, fades, trims, speed and overlap are decided
 * by `compileAudioMixProgram` and executed by `AudioMixer` — here and in the
 * exporter, from the same plan.
 *
 * ## Superseding
 *
 * One job at a time. A newer request cancels the one in flight, which unwinds
 * at its next checkpoint, deletes its partial and reports `superseded`. A
 * superseded result is not a failure and must never be published: it is the
 * answer to a question nobody is asking any more.
 *
 * @experimental
 */

/** A prepared mix. @experimental */
export interface PreparedMix {
  ok: true
  /** A `file://` URI in app-private storage. */
  uri: string
  /** The content key: mix program, sources and mixer configuration. */
  key: string
  /** True when nothing had to be encoded — the file was already there. */
  cached: boolean
  byteLength: number
  /**
   * Where the time went, when it was actually prepared.
   *
   * Milliseconds per stage and frames per source. Absent for a cached mix,
   * which did no work to attribute.
   */
  profile?: {
    stageMs: Record<string, number>
    counts: Record<string, number>
    sources: Record<string, Record<string, number>>
  }
}

/** @experimental */
export type PreviewMixResult =
  | PreparedMix
  /** A newer request replaced this one. Not a failure; never publish it. */
  | { ok: false; superseded: true; key: string }
  /** It ran and failed. The reason is diagnostic and may name a path. */
  | { ok: false; superseded?: false; key?: string; reason: string }

/**
 * Prepare the mix for a compiled program, or hand back the one already
 * prepared.
 *
 * `urisJson` maps span id to a resolved, durable source URI — the same
 * resolution an export performs, so the two agree about which file a span
 * means.
 *
 * Never rejects: a mix that cannot be produced is an outcome.
 *
 * @experimental
 */
export async function preparePreviewMix(
  jobId: string,
  programJson: string,
  urisJson: string,
): Promise<PreviewMixResult> {
  let raw: string
  try {
    raw = await requireNative().previewMixPrepare(jobId, programJson, urisJson)
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }

  let value: Record<string, unknown>
  try {
    value = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return { ok: false, reason: 'native returned unparseable JSON' }
  }

  if (value.ok === true) {
    return {
      ok: true,
      uri: String(value.uri ?? ''),
      key: String(value.key ?? ''),
      cached: value.cached === true,
      byteLength: Number(value.byteLength ?? 0),
      ...(value.profile ? { profile: value.profile as PreparedMix['profile'] } : {}),
    }
  }
  if (value.superseded === true) {
    return { ok: false, superseded: true, key: String(value.key ?? '') }
  }
  return {
    ok: false,
    ...(typeof value.key === 'string' ? { key: value.key } : {}),
    reason: typeof value.error === 'string' ? value.error : 'the mix could not be prepared',
  }
}

/**
 * Stop whatever is preparing.
 *
 * Safe to call when nothing is: cancelling twice, or cancelling after a job
 * already finished, is how a caller's teardown paths overlap on purpose.
 *
 * @experimental
 */
export function cancelPreviewMix(): void {
  try {
    requireNative().previewMixCancel()
  } catch {
    // Nothing to stop, or no adapter. Neither is worth raising during teardown.
  }
}

/**
 * The key a program would produce, without preparing it.
 *
 * Lets a caller ask "is this the mix I am already playing?" before starting a
 * job — which is what stops a selection change, or any edit that does not
 * change the sound, from rebuilding anything.
 *
 * @experimental
 */
export function previewMixKey(programJson: string, urisJson: string): string {
  try {
    return requireNative().previewMixKey(programJson, urisJson)
  } catch {
    return ''
  }
}

/** Drop one prepared mix. @experimental */
export function releasePreviewMix(key: string): boolean {
  try {
    const value = JSON.parse(requireNative().previewMixRelease(key)) as { removed?: boolean }
    return value.removed === true
  } catch {
    return false
  }
}

/**
 * Keep only these mixes; remove the rest and every partial.
 *
 * The bound on the cache. A sweep that cannot read its own result removes
 * nothing, rather than assuming the directory should be empty.
 *
 * @experimental
 */
export function sweepPreviewMixes(keepKeys: readonly string[]): {
  removed: number
  kept: number
  partials: number
  skipped: number
} {
  const none = { removed: 0, kept: 0, partials: 0, skipped: 0 }
  try {
    const value = JSON.parse(requireNative().previewMixSweep(JSON.stringify([...keepKeys]))) as {
      ok?: boolean
      removed?: number
      kept?: number
      partials?: number
      skipped?: number
    }
    if (value.ok !== true) return none
    return {
      removed: Number(value.removed ?? 0),
      kept: Number(value.kept ?? 0),
      partials: Number(value.partials ?? 0),
      skipped: Number(value.skipped ?? 0),
    }
  } catch {
    return none
  }
}

/** What is prepared, for assertions. @experimental */
export function previewMixLedger(): {
  count: number
  bytes: number
  items: { name: string; byteLength: number }[]
} {
  try {
    const value = JSON.parse(requireNative().previewMixLedger()) as {
      count?: number
      bytes?: number
      items?: { name: string; byteLength: number }[]
    }
    return {
      count: Number(value.count ?? 0),
      bytes: Number(value.bytes ?? 0),
      items: value.items ?? [],
    }
  } catch {
    return { count: 0, bytes: 0, items: [] }
  }
}
