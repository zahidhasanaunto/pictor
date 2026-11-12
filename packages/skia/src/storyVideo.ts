import type { EditorDocument, Layer, StickerLayerData } from '@pictor-sdk/core'
import { VIDEO_SCHEMA_VERSION, type Micros, type VideoOverlay, type VideoProject } from '@pictor-sdk/video-core'

/**
 * Turn a still story into a video project, once, without flattening it.
 *
 * The base is the background plus every layer below the lowest animated layer;
 * the app renders that subset with the existing `renderDocument`. Everything
 * from the lowest animated layer upward becomes an overlay in the same z-order:
 * an animated sticker is its own timed overlay, and each consecutive run of
 * static layers becomes one static raster overlay.
 *
 * Duration is 5 s (how long the viewer showed an image story), extended to the
 * longest loop when that is longer, and never over 15 s. Mixed loops each play
 * independently and may be cut mid-loop.
 *
 * The result is structural. No pixels are drawn here, so a story with no
 * animation never enters this path and keeps its JPEG export unchanged.
 *
 * @experimental
 */

/** @experimental */
export interface StoryVideoConversionOptions {
  /** Base duration. Defaults to 5 s. */
  minimumDurationUs?: Micros
  /** Hard cap. Defaults to 15 s. */
  maximumDurationUs?: Micros
}

/** @experimental */
export interface StoryStaticRun {
  /** One overlay, one raster, in document z-order. */
  overlayId: string
  layerIds: string[]
}

/** @experimental */
export interface StoryVideoConversion {
  project: VideoProject
  /** Background plus everything below the lowest animated layer. */
  baseDocument: EditorDocument
  /** Consecutive static layers above the base, each one raster overlay. */
  staticRuns: StoryStaticRun[]
  /** Animated layers, each its own overlay. */
  animatedLayerIds: string[]
  durationUs: Micros
}

const DEFAULT_MIN_US = 5_000_000
const DEFAULT_MAX_US = 15_000_000

function animatedFacts(layer: Layer): { loopDurationUs: number } | null {
  if (layer.type !== 'sticker') return null
  const data = layer.data as StickerLayerData
  if (data.animated !== true || !data.animation) return null
  return { loopDurationUs: data.animation.loopDurationUs }
}

/**
 * Convert `doc` into a photo-base video project.
 *
 * Throws when the document has no animated layer: the JPEG path is still the
 * correct export for it, and silently producing a video would change behaviour.
 *
 * @experimental
 */
export function storyDocumentToVideoProject(
  doc: EditorDocument,
  options: StoryVideoConversionOptions = {},
): StoryVideoConversion {
  const firstAnimated = doc.layers.findIndex((layer) => animatedFacts(layer) !== null)
  if (firstAnimated < 0) {
    throw new Error('storyDocumentToVideoProject: the document has no animated layer')
  }

  const minimum = options.minimumDurationUs ?? DEFAULT_MIN_US
  const maximum = options.maximumDurationUs ?? DEFAULT_MAX_US
  const longestLoop = doc.layers.reduce((longest, layer) => {
    const facts = animatedFacts(layer)
    return facts ? Math.max(longest, facts.loopDurationUs) : longest
  }, 0)
  const durationUs = Math.round(
    Math.min(maximum, Math.max(minimum, longestLoop)),
  ) as Micros

  const baseDocument: EditorDocument = {
    ...doc,
    layers: doc.layers.slice(0, firstAnimated),
  }

  const overlays: VideoOverlay[] = []
  const staticRuns: StoryStaticRun[] = []
  const animatedLayerIds: string[] = []

  let run: Layer[] = []
  const flushRun = () => {
    if (run.length === 0) return
    const overlayId = `story-run-${run[0]!.id}`
    staticRuns.push({ overlayId, layerIds: run.map((layer) => layer.id) })
    overlays.push({
      id: overlayId,
      type: 'story-static-run',
      start: 0,
      duration: durationUs,
      transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
      opacity: 1,
      data: { kind: 'story-static-run', layerIds: run.map((layer) => layer.id) },
    })
    run = []
  }

  for (const layer of doc.layers.slice(firstAnimated)) {
    if (layer.hidden === true) continue
    const facts = animatedFacts(layer)
    if (!facts) {
      run.push(layer)
      continue
    }
    flushRun()
    const data = layer.data as StickerLayerData
    animatedLayerIds.push(layer.id)
    overlays.push({
      id: layer.id,
      type: 'sticker',
      start: 0,
      duration: durationUs,
      transform: {
        x: layer.transform.x,
        y: layer.transform.y,
        scale: layer.transform.scale,
        rotation: layer.transform.rotation,
        ...(layer.transform.flipX === true ? { flipX: true } : {}),
        ...(layer.transform.flipY === true ? { flipY: true } : {}),
      },
      opacity: layer.opacity,
      data: {
        kind: 'story-animated-sticker',
        layerId: layer.id,
        animation: data.animation,
      } as never,
    })
  }
  flushRun()

  const project: VideoProject = {
    id: `${doc.id}-video`,
    size: { width: doc.size.width, height: doc.size.height },
    fps: 30,
    background:
      doc.background.kind === 'color'
        ? { kind: 'color', color: doc.background.color }
        : { kind: 'transparent' },
    clips: [
      {
        id: `${doc.id}-base`,
        kind: 'photo',
        source: { storyBase: true },
        metadata: {
          size: { width: doc.size.width, height: doc.size.height },
        },
        sourceIn: 0,
        // A photo's sourceOut is its on-screen duration.
        sourceOut: durationUs,
        speed: 1,
        transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
        opacity: 1,
      },
    ],
    overlays,
    audio: [],
    durationPolicy: 'sequence',
    schemaVersion: VIDEO_SCHEMA_VERSION,
  }

  return { project, baseDocument, staticRuns, animatedLayerIds, durationUs }
}
