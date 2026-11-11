/**
 * @pictor-sdk/core — pure TypeScript. No react-native, no @shopify/react-native-skia.
 * This file is the contract, seeded from `editor-core.types.ts` (CLAUDE.md
 * invariant 7). Additive changes only; changing or removing existing shapes
 * requires explicit approval.
 *
 * The function signatures declared in the seed file (`reduce`,
 * `createDocument`, `serialize`, `deserialize`, hooks) are implemented in
 * sibling modules with identical signatures and re-exported from the package
 * entry point.
 */

// ─────────────────────────────────────────────────────────────
// Geometry
// ─────────────────────────────────────────────────────────────

export interface Size {
  width: number
  height: number
}
/**
 * A rectangle in **normalized** units — 0..1 of whatever it is relative to.
 *
 * Which thing it is relative to depends on the field: a crop is a window within
 * the *source image*, while a layout cell is a fraction of the *document*.
 */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * NORMALIZED SPACE. x/y/width/height are 0..1 relative to document size.
 * Never store pixels in the document. This is what makes preview and export
 * pixel-identical without a second code path.
 */
export interface Transform {
  x: number // 0..1, position of anchor within document
  y: number
  scale: number // 1 = layer's natural size at document width
  rotation: number // radians
  anchor?: { x: number; y: number } // 0..1 within the layer, default centre
  flipX?: boolean
  flipY?: boolean
}

/** An untouched layer: centred, unscaled, unrotated. */
export const IDENTITY: Transform = { x: 0.5, y: 0.5, scale: 1, rotation: 0 }

// ─────────────────────────────────────────────────────────────
// Colour pipeline
// ─────────────────────────────────────────────────────────────

/**
 * The colour adjustments every profile can offer.
 *
 * A closed union, unlike layer types: adding one means adding a render stage,
 * so it is not something a plugin can contribute. A profile picks a subset and
 * an order through {@link EditorProfile.adjustments}.
 */
export type AdjustmentKey =
  | 'brightness'
  | 'contrast'
  | 'saturation'
  | 'warmth'
  | 'tint'
  | 'exposure'
  | 'highlights'
  | 'shadows'
  | 'fade'
  | 'structure'
  | 'sharpen'
  | 'grain'
  | 'vignette'

/** All adjustments are -1..1 with 0 = untouched. Uniform range keeps UI generic. */
export type Adjustments = Partial<Record<AdjustmentKey, number>>

/**
 * A colour cast applied to one end of the tonal range.
 *
 * `tint` (the adjustment) is a green↔magenta white-balance shift; this is a
 * different thing — an arbitrary colour, which a single -1..1 number cannot
 * express, which is why tinting is not an `AdjustmentKey`.
 *
 * @experimental
 */
export interface ColorTint {
  /** `#rgb` or `#rrggbb`. */
  color: string
  /** 0..1. Zero is an exact no-op. */
  strength: number
}

/**
 * Split toning: independent colour casts for the dark and bright ends.
 *
 * Each is confined to its own tonal range by the same luminance masks the
 * effects pass already uses for the `shadows` and `highlights` adjustments, so
 * tinting the shadows provably cannot touch the highlights, or the reverse.
 *
 * @experimental
 */
export interface Tinting {
  shadows?: ColorTint
  highlights?: ColorTint
}

/**
 * A correction proposed by a Lux analyzer, normalized and serializable.
 *
 * Stored in the document rather than recomputed, so a later analyzer version,
 * a different decode or a resized preview cannot change an existing look.
 *
 * @experimental
 */
export interface LuxAnalysis {
  /** Offset applied through `brightness`, -1..1. Moves the contrast pivot onto the image's black point. */
  brightnessLift: number
  /** How much to lift the shadows, 0..1. */
  shadowLift: number
  /** How much to pull the highlights back, 0..1. */
  highlightRecovery: number
  /** Contrast correction, -1..1. Negative for an already-contrasty image. */
  contrastGain: number
  /** Saturation lift, 0..1. */
  saturationGain: number
}

/**
 * What the document stores for Lux: the proposal, and how far toward it to go.
 *
 * @experimental
 */
export interface LuxState {
  /** 0..1. Zero is an exact no-op. */
  intensity: number
  /** The analysis this intensity blends toward. */
  analysis: LuxAnalysis
}

/**
 * A LUT referenced **by id**, never by asset.
 *
 * LUTs are registered by a plugin and resolved through the registry, so a
 * document stays small and portable — it names a look rather than carrying it.
 */
export interface LutRef {
  id: string
  intensity: number // 0..1
}

/**
 * Everything colour about a layer, applied in a fixed documented order:
 * LUT, then the colour-matrix product, then the effects pass, then convolution.
 *
 * The order is part of the public contract (`ARCHITECTURE.md`) because changing
 * it changes rendered output. Every stage is a provable no-op at rest.
 */
export interface ColorPipeline {
  lut?: LutRef
  adjustments: Adjustments
  /**
   * Lux: an analysis of the image plus a 0..1 scalar blending toward it.
   *
   * Additive and optional — a document without it renders exactly as before,
   * so no schema bump is implied. The analysis is stored rather than recomputed
   * so that reopening or exporting cannot change the look. See `./lux`.
   *
   * @experimental
   */
  lux?: LuxState
  /**
   * Split toning — a colour cast on each end of the tonal range.
   *
   * Additive and optional, like `lux`: a document without it renders exactly as
   * before, so no schema bump is implied. See `./tinting`.
   *
   * @experimental
   */
  tinting?: Tinting
  /** Escape hatch: raw SkSL appended after the built-in chain. */
  customShader?: { source: string; uniforms: Record<string, number | number[]> }
}

/**
 * LUTs are registered, never bundled. Consumers ship their own .cube-derived
 * strips so the library stays small and nobody inherits your colour taste.
 */
export interface LutDefinition {
  id: string
  label: string
  /** 64³ LUT flattened to a 512×512 strip. Resolved by the host app. */
  source: unknown // require() result or remote URI — renderer resolves
  size?: 16 | 32 | 64 // default 64
}

// ─────────────────────────────────────────────────────────────
// Layers
// ─────────────────────────────────────────────────────────────

/** The Skia blend modes a layer may use. Defaults to `normal`. */
export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'colorDodge'
  | 'colorBurn'
  | 'softLight'
  | 'hardLight'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity'

/** In/out points on a timeline. Absent = always visible (still images). */
export interface TimeRange {
  start: number
  end: number
} // seconds

/**
 * What every layer has, whoever defined it.
 *
 * `TData` is opaque to core: the reducer copies and merges it but never
 * interprets it, which is what lets a plugin add a layer type without a reducer
 * branch. Geometry, opacity and blending stay here so selection, hit-testing
 * and z-order work the same for built-in and plugin layers alike.
 */
export interface LayerBase<TType extends string = string, TData = unknown> {
  id: string
  /**
   * Deliberately `string`, not a closed union. Plugins register new types.
   * Built-ins are namespaced bare ('image'); third-party should namespace
   * ('acme.poll') to avoid collisions.
   */
  type: TType
  name?: string
  transform: Transform
  opacity: number // 0..1
  blendMode: BlendMode
  locked?: boolean
  hidden?: boolean
  time?: TimeRange
  /** Type-specific payload. Opaque to core; owned by the layer's plugin. */
  data: TData
}

// ── Built-in layer data ──

/**
 * A photo: the source, the window taken from it, and how it is graded.
 *
 * Geometry that belongs to the *frame* — crop, straighten, perspective — lives
 * here rather than in `transform`, because it selects from the source image;
 * `transform` places the resulting picture on the canvas.
 */
export interface ImageLayerData {
  source: unknown // resolved by the renderer, not core
  intrinsic: Size // natural pixel size, needed for crop math
  crop?: Rect // normalized within the source image
  /**
   * Align the edges of an unrotated, centre-anchored image to output pixels.
   * Used by fixed-cell layouts to avoid antialiased seams between adjacent cells.
   * Optional: existing documents retain their original rendering.
   * @experimental
   */
  pixelSnap?: boolean
  straighten?: number // radians, applied before crop
  color: ColorPipeline
  /**
   * Keystone correction, -1..1 per axis. Applied before crop.
   *
   * Additive and optional. See `./perspective`.
   *
   * @experimental
   */
  perspective?: Perspective
  /**
   * Selective focus: sharp inside a region, blurred outside it.
   *
   * Additive and optional — a document without it renders exactly as before.
   * See `./tiltShift`.
   *
   * @experimental
   */
  tiltShift?: TiltShift
}

/**
 * Keystone correction — leaning the image plane away from the viewer.
 *
 * Normalized `-1..1` per axis rather than degrees, so the stored value keeps
 * its meaning if the supported range is ever retuned; the degree range lives in
 * `./perspective` as one constant.
 *
 * @experimental
 */
export interface Perspective {
  /** Lean about the horizontal axis: corrects a camera tilted up or down. */
  vertical: number
  /** Lean about the vertical axis: corrects a camera turned left or right. */
  horizontal: number
}

/**
 * Selective focus — the shape of the sharp region and how hard the blur is.
 *
 * Every value is normalized so the effect is resolution-independent by
 * construction: preview and export cannot disagree because neither knows its
 * own pixel size. `x`/`y` are fractions of the document; `radius`, `feather`
 * and `blur` are fractions of the **document width**, so an aspect change
 * cannot stretch a circle into an ellipse.
 *
 * @experimental
 */
export interface TiltShift {
  /** `radial` is a circle; `linear` is a band. */
  mode: 'radial' | 'linear'
  /** Focus centre, 0..1 of the document. Defaults to the centre. */
  x: number
  y: number
  /** Half-width of the fully sharp region, as a fraction of document width. */
  radius: number
  /** Width of the sharp→blurred transition, same units. Zero is a hard edge. */
  feather: number
  /** Band rotation in radians. Ignored when `mode` is `radial`. */
  rotation: number
  /** Blur amount as a fraction of document width. Zero skips the pass. */
  blur: number
}

/**
 * A run of text with one style.
 *
 * A layer holds an array of these so mixed styling is expressible, though the
 * default composer edits a single span and collapses on open.
 */
export interface TextSpan {
  text: string
  fontFamily: string
  /**
   * Stable identity of the face this span declares, when a catalog supplied it.
   *
   * Additive and optional, so every existing document and every host that never
   * heard of a font catalog keeps working unchanged.
   *
   * `fontFamily` is what a layout engine is asked for; it is not identity. Two
   * devices can resolve the same family name to different files, and a label
   * can be localised or renamed. An id that the reading device does not have
   * stays named and unresolved rather than being remapped to something
   * available — "this device cannot show your font" and "your font changed" are
   * different things to tell someone.
   */
  fontId?: string
  fontSize: number // relative to document width (0..1)
  fontWeight?: number
  color: string
  letterSpacing?: number
  lineHeight?: number
}

/** A text layer: its styled runs, how they wrap, and any decoration. */
export interface TextLayerData {
  spans: TextSpan[]
  align: 'left' | 'center' | 'right'
  maxWidth: number // 0..1
  /** The rounded-highlight treatment. Needs per-line run measurement. */
  fill?: { color: string; radius: number; padding: number; mode: 'solid' | 'perLine' }
  stroke?: { color: string; width: number }
  shadow?: { color: string; blur: number; dx: number; dy: number }
}

/**
 * One continuous drawn line.
 *
 * Points are normalized and `width` is a fraction of document width, so a
 * stroke drawn on a preview exports at full resolution without rescaling.
 */
export interface Stroke {
  points: Array<{ x: number; y: number; pressure?: number }>
  color: string
  width: number // 0..1 of document width
  brush: 'pen' | 'marker' | 'neon' | 'highlighter' | 'eraser'
}

/** A drawing: strokes in the order they were made. */
export interface DrawLayerData {
  strokes: Stroke[]
}

/**
 * The schedule facts a restored animated sticker needs.
 *
 * Deliberately facts, not decoded frames: frames are a rebuildable cache. The
 * timing rule lives in the shared animation helpers; this shape only carries
 * what must survive a save.
 */
export interface StickerAnimationFacts {
  frameCount: number
  /** Full loop duration in integer microseconds. */
  loopDurationUs: number
  /** Per-frame durations in integer microseconds, in file order. */
  frameDurationsUs: number[]
}

/** A sticker image. `tint` recolours a monochrome asset. */
export interface StickerLayerData {
  source: unknown
  animated?: boolean
  /** Present when `animated` is true; validated against D-021 on restore. */
  animation?: StickerAnimationFacts
  intrinsic: Size
  tint?: string
}

/** A vector shape. `path` is SVG path data in normalized coordinates. */
export interface ShapeLayerData {
  kind: 'rect' | 'ellipse' | 'path'
  path?: string // SVG path data, normalized
  fill?: string
  stroke?: { color: string; width: number }
  cornerRadius?: number
}

/** The layer types core ships renderers and measurement for. */
export type BuiltinLayer =
  | LayerBase<'image', ImageLayerData>
  | LayerBase<'text', TextLayerData>
  | LayerBase<'draw', DrawLayerData>
  | LayerBase<'sticker', StickerLayerData>
  | LayerBase<'shape', ShapeLayerData>

/**
 * Any layer, built-in or plugin-defined.
 *
 * The open arm is deliberate: an unknown type round-trips through
 * serialization untouched, so a document edited in an app with a plugin still
 * loads in one without it.
 */
export type Layer = BuiltinLayer | LayerBase<string, unknown>

// ─────────────────────────────────────────────────────────────
// Document
// ─────────────────────────────────────────────────────────────

/**
 * The entire editable state — serializable, and the only thing that is.
 *
 * Nothing here knows about pixels on screen, gestures or the renderer: `size`
 * is the *export* resolution and every layer is placed in normalized units, so
 * the same document renders identically at preview scale and at export scale.
 */
export interface EditorDocument {
  id: string
  /** Export resolution. Preview derives from this; nothing else knows pixels. */
  size: Size
  background:
    | { kind: 'color'; color: string }
    | { kind: 'gradient'; colors: string[]; angle: number }
    | { kind: 'transparent' }
  /** Bottom-first. Index is z-order. */
  layers: Layer[]
  schemaVersion: number
  meta?: Record<string, unknown>
}

// ─────────────────────────────────────────────────────────────
// Commands — the only way to mutate a document
// ─────────────────────────────────────────────────────────────

/**
 * Closed set on purpose. Plugins don't add reducers; they own the opaque
 * `data` blob on their layer type and update it via layer/patchData.
 * One reducer means history, persistence and collaboration stay trivial.
 */
export type Command =
  | { type: 'layer/add'; layer: Layer; at?: number }
  | { type: 'layer/remove'; id: string }
  | { type: 'layer/reorder'; id: string; to: number }
  | { type: 'layer/transform'; id: string; patch: Partial<Transform> }
  | { type: 'layer/patch'; id: string; patch: Partial<Omit<Layer, 'id' | 'type' | 'data'>> }
  | { type: 'layer/patchData'; id: string; patch: Record<string, unknown> }
  | { type: 'layer/duplicate'; id: string }
  | { type: 'doc/patch'; patch: Partial<Pick<EditorDocument, 'size' | 'background' | 'meta'>> }
  | { type: 'history/undo' }
  | { type: 'history/redo' }
  /** Wrap a gesture so drag → one undo step, not four hundred. */
  | { type: 'history/beginBatch'; label?: string }
  | { type: 'history/endBatch' }
  /** Discard every change made since the outermost beginBatch. */
  | { type: 'history/cancelBatch' }

/** Applies a command. The only way to change a document. */
export type Dispatch = (cmd: Command) => void

/**
 * One step in bringing an older serialized document up to date.
 *
 * Plugins ship migrations for their own layer data, so a document containing a
 * third-party layer can be upgraded without core knowing what it holds.
 */
export interface Migration {
  from: number
  to: number
  up(doc: any): any
}

// ─────────────────────────────────────────────────────────────
// Plugins
// ─────────────────────────────────────────────────────────────

/** Passed to a layer renderer. Renderer packages narrow `Node` to Skia's type. */
export interface LayerRenderContext<TData = unknown, TNode = unknown> {
  layer: LayerBase<string, TData>
  document: EditorDocument
  /** Multiply normalized units by this to get device pixels. */
  scale: number
  /** true during export — skip selection chrome, use full quality sampling. */
  isExport: boolean
  /** Current playhead in seconds, for time-bound layers. */
  time?: number
  resolveAsset: (source: unknown) => TNode | null
}

/**
 * @experimental The whole plugin API is experimental until 1.0.
 */
export interface LayerTypeDefinition<TData = unknown, TNode = unknown> {
  type: string
  defaultData: TData | (() => TData)
  render: (ctx: LayerRenderContext<TData, TNode>) => TNode
  /** Natural size in normalized units. Used for hit-testing and fit-to-canvas. */
  measure?: (data: TData, doc: EditorDocument) => Size
  /** Override the default bounding-box hit test (e.g. per-stroke for draw). */
  hitTest?: (data: TData, local: { x: number; y: number }) => boolean
  migrate?: Migration[]
}

/** What a tool panel receives. `close()` commits the tool session. */
export interface ToolPanelProps {
  document: EditorDocument
  selection: string[]
  dispatch: Dispatch
  close: () => void
}

/**
 * Which editor surface a tool belongs to.
 *
 * Open-ended — `(string & {})` keeps the built-in names autocompleting while
 * still allowing a host to define its own surface.
 */
export type SurfaceKind = 'post' | 'story' | 'reel' | (string & {})

/**
 * @experimental The whole plugin API is experimental until 1.0.
 */
export interface ToolDefinition {
  id: string
  label: string
  icon?: unknown // host supplies; core stays render-free
  surfaces?: SurfaceKind[] // omit = available everywhere
  Panel?: unknown // ComponentType<ToolPanelProps>
  /** Direct action tools (e.g. duplicate) skip the panel entirely. */
  onActivate?: (ctx: { document: EditorDocument; dispatch: Dispatch }) => void
  /** Grey out rather than hide when it doesn't apply to the selection. */
  isEnabled?: (ctx: { document: EditorDocument; selection: string[] }) => boolean
}

/**
 * @experimental The whole plugin API is experimental until 1.0.
 */
export interface EditorPlugin {
  id: string
  layerTypes?: LayerTypeDefinition<any, any>[]
  tools?: ToolDefinition[]
  luts?: LutDefinition[]
  fonts?: FontDefinition[]
}

/**
 * A font a plugin contributes to the editor.
 *
 * @experimental
 */
export interface FontDefinition {
  /** The family name text spans reference, and the name registered with Skia. */
  family: string
  /** Where the face is loaded from — a `require()` asset or a `{ uri }`. */
  source: unknown
  /**
   * What a font picker shows. Defaults to `family`, which is often a
   * file-derived name that reads badly in a pill.
   *
   * @experimental
   */
  label?: string
}

// ─────────────────────────────────────────────────────────────
// Profiles — how you get "post / story / reel" from one engine
// ─────────────────────────────────────────────────────────────

/**
 * How a document is encoded on export.
 *
 * `scale` multiplies `document.size`, so `1` is native resolution; the whole
 * point of storing normalized geometry is that any scale is exact.
 */
export interface ExportSpec {
  format: 'jpeg' | 'png' | 'webp'
  quality?: number // 0..1
  /** Multiplier on document.size. 1 = native. */
  scale?: number
  maxDimension?: number
}

/** How base media is sized against the canvas when first placed. */
export type MediaFit = 'width' | 'cover' | 'contain'

/**
 * Fill derived from the base media itself, drawn behind it wherever it does not
 * cover the canvas.
 */
export interface MediaBackground {
  /** Blur radius as a fraction of document width, so it is scale-invariant. */
  blur: number
  /** 0..1 — how far the fill is darkened toward black. */
  darken: number
  /** 0..1 — 0 keeps the source colour, 1 is fully greyscale. */
  desaturate: number
}

/**
 * @experimental Base-media (bottom photo) editing, for Story-like profiles.
 * Absent means the base photo is not directly editable — which is what Post
 * profiles want, since they position the photo with the crop tool instead.
 */
export interface ProfileMediaInteraction {
  fit?: MediaFit
  /** Multiplier on the fit scale giving the minimum. 1 pins the fit as floor. */
  minScaleFactor?: number
  maxScale?: number
  rotationEnabled?: boolean
  /** 0 clamps hard at the bounds, 1 applies no resistance. */
  resistance?: number
  /** Multiplier applied to the fit scale by a double tap. */
  doubleTapScale?: number
  /** Settle animation duration in ms. */
  settleMs?: number
  /** Derived background, or false to disable it. */
  background?: MediaBackground | false
}

/** @experimental Default direct-manipulation behavior for the bundled UI. */
export interface ProfileLayerInteraction {
  minScale?: number
  maxScale?: number
  rotationEnabled?: boolean
  centerSnap?: boolean
  rotationSnap?: boolean
  /** Snap engage distance to the centre guide, normalized. */
  centerSnapThreshold?: number
  /** Distance that breaks an engaged centre snap. */
  centerSnapRelease?: number
  /** Snap engage angle to the nearest right angle, radians. */
  rotationSnapThreshold?: number
  /** Angle that breaks an engaged rotation snap. */
  rotationSnapRelease?: number
  /** 0 clamps hard at the scale limits, 1 removes resistance. */
  scaleResistance?: number
  /** Circular drag-to-delete target, or false to disable it. */
  deleteTarget?: { x: number; y: number; radius: number } | false
  /** Layer types eligible for direct manipulation. Omit for all types. */
  movableTypes?: string[]
  /** Keep the bottom image layer out of overlay gestures. */
  excludeBaseImage?: boolean
  /** Show renderer selection chrome around manipulated layers. */
  selectionChrome?: boolean
}

/**
 * A profile *is* the editor's configuration — there are no feature flags.
 *
 * "Post", "story" and "reel" are not modes in the code; they are three values
 * of this type. The tool list is the toolbar, the LUT list is the filter strip,
 * and a host defines a fourth surface by writing a fourth profile.
 */
export interface EditorProfile {
  id: string
  canvas: Size
  /** Allowed aspect ratios, first is default. 'free' permits any. */
  aspects: Array<number | 'free'>
  /** Ordered tool ids. This *is* the toolbar — no boolean flags anywhere. */
  tools: string[]
  luts?: string[] // subset + ordering of registered LUTs
  adjustments?: AdjustmentKey[]
  export: ExportSpec
  timeline?: { enabled: boolean; maxDuration: number }
  /** @experimental Default interaction behavior for the bundled UI. */
  interaction?: {
    crop?: {
      fit?: 'contain' | 'cover'
      maxScale?: number
      rotationEnabled?: boolean
      grid?: 'never' | 'active' | 'always'
      doubleTapScale?: number
      resistance?: number
    }
    media?: ProfileMediaInteraction
    layers?: ProfileLayerInteraction
  }
}

/** The bundled square-ish photo-post editor: 1080x1350, JPEG. */
export const POST_PROFILE: EditorProfile = {
  id: 'post',
  canvas: { width: 1080, height: 1350 },
  aspects: [4 / 5, 1, 16 / 9, 'free'],
  tools: ['filter', 'lux', 'adjust', 'color', 'tilt', 'perspective', 'crop'],
  export: { format: 'jpeg', quality: 0.92 },
  interaction: {
    crop: {
      fit: 'contain',
      maxScale: 8,
      rotationEnabled: false,
      grid: 'active',
      doubleTapScale: 2,
      resistance: 0.35,
    },
  },
}

/** The bundled full-screen story editor: 1080x1920, overlays and drafts. */
export const STORY_PROFILE: EditorProfile = {
  id: 'story',
  canvas: { width: 1080, height: 1920 },
  aspects: [9 / 16],
  tools: ['media', 'addPhoto', 'sticker', 'text', 'draw', 'filter', 'lux', 'adjust', 'color', 'tilt', 'layout', 'layers'],
  export: { format: 'jpeg', quality: 0.9 },
  interaction: {
    media: {
      fit: 'width',
      /**
       * The base photo may shrink to 30% of its fitted size, exposing the
       * derived background around it — a Story is composed *around* the photo,
       * not only within it. The general default stays 1 (fit is the floor),
       * which is what the Post profile and any host that says nothing get.
       */
      minScaleFactor: 0.3,
      maxScale: 8,
      rotationEnabled: true,
      resistance: 0.35,
      doubleTapScale: 2,
      background: { blur: 0.05, darken: 0.25, desaturate: 0.35 },
    },
    layers: {
      minScale: 0.05,
      maxScale: 12,
      rotationEnabled: true,
      centerSnap: true,
      rotationSnap: true,
      scaleResistance: 0.35,
      deleteTarget: { x: 0.5, y: 0.88, radius: 0.11 },
      movableTypes: ['image', 'text', 'sticker', 'shape'],
      excludeBaseImage: true,
      selectionChrome: false,
    },
  },
}

// ─────────────────────────────────────────────────────────────
// Renderer contract (@pictor-sdk/skia implements this)
// ─────────────────────────────────────────────────────────────

/**
 * THE INVARIANT: preview and export call renderDocument with the same
 * document and differ only in `scale` and `isExport`. There is no second
 * drawing path. Enforce this with a snapshot test that renders at 1x and
 * 4x and compares downsampled output.
 */
export interface Renderer<TNode = unknown> {
  renderDocument(
    doc: EditorDocument,
    opts: {
      scale: number
      isExport: boolean
      time?: number
      selection?: string[]
      /**
       * Whether selection chrome may be drawn. Defaults to true; a profile with
       * `interaction.layers.selectionChrome: false` passes false. Export never
       * draws chrome regardless.
       */
      showSelectionChrome?: boolean
      /** Renderer-owned, preview-only interaction data. Never serialized/exported. */
      previewTransforms?: readonly unknown[]
    },
  ): TNode

  exportDocument(doc: EditorDocument, spec: ExportSpec): Promise<Uint8Array>

  /** Cheap thumbnails for the filter strip. Cache by (sourceId, lutId). */
  renderThumbnail(doc: EditorDocument, lut: LutRef | undefined, size: number): Promise<Uint8Array>
}

// ─────────────────────────────────────────────────────────────
// Headless API (@pictor-sdk/core react bindings implement this)
// ─────────────────────────────────────────────────────────────

/**
 * What `useEditor()` returns — the document, what is selected, and the ways to
 * change either.
 */
export interface EditorApi {
  document: EditorDocument
  profile: EditorProfile
  selection: string[]
  activeTool: string | null
  canUndo: boolean
  canRedo: boolean
  dispatch: Dispatch
  select: (ids: string[]) => void
  setActiveTool: (id: string | null) => void
  export: (spec?: Partial<ExportSpec>) => Promise<Uint8Array>
}
