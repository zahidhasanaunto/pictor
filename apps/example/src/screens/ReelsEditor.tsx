/**
 * The production editor, composed from published components only.
 *
 * This screen owns three things: getting media from the platform, a theme, and
 * which slots to fill. It contains no timeline arithmetic, no gesture state, no
 * history batching, no speed mapping, and no Media3 call beyond the published
 * playback hook and the one line that publishes the presentation surface. If any
 * of that had to be written here, the library would be incomplete — so the
 * absence is the point.
 *
 * The diagnostic Timeline Editor stays separate and development-only: this
 * screen shows no counters, and reads none.
 */
import {
  audioGainToPercent,
  type VideoCommand,
  acceptAudioSource,
  availablePreviewRates,
  clipDuration,
  createAudioItem,
  createVideoClip,
  formatMicros,
  layout,
  projectDuration,
  useVideoEditor,
  useVideoPlayhead,
  useVideoProject,
  useVideoSelection,
  type VideoOverlay,
  type VideoTransform,
  type OverlayTransformDraft,
  commitOverlaySpan,
  moveOverlaySpan,
  trimOverlayEnd,
  trimOverlayStart,
  type VideoProject,
} from '@pictor-sdk/video-core'
import {
  usePreviewAudio,
  Media3,
  createAndroidThumbnailProvider,
  useCompositionPlayback,
  useVideoSurface,
  videoSurfaceSlot,
} from '@pictor-sdk/video-android'
import {
  useComposedVideoFrame,
  useExternalTexture,
  type ExternalTextureSurface,
} from '@pictor-sdk/video-skia'
import {
  audioFadeCycleCommand,
  AUDIO_FADE_STEP_US,
  AUDIO_NUDGE_US,
  AUDIO_VOLUME_STEP,
  VideoAudioTrack,
  audioActionCommand,
  type AudioBarAction,
  type AudioTrackDraft,
  useAnimatedPlayhead,
  useTimelineGestures,
  reorderTarget,
  trimStep,
  focusAfterDelete,
  VideoCenteredTimeline,
  VideoClipList,
  VideoEditorShell,
  VideoPreviewStage,
  ADD_MEDIA,
  VideoAddMediaButton,
  VideoBarAction,
  VideoReorderSheet,
  VideoSpeedBand,
  VideoTimeRuler,
  VideoUtilityRow,
  VideoToolRail,
  VideoTopBar,
  VideoExportSheet,
  VideoTextSheet,
  VideoTextTrack,
  VideoTextSelectionLayer,
  overlayLabel,
  overlaySpanCommand,
  overlayTransformCommand,
  TEXT_NUDGE_US,
  type TextBarAction,
  type TextTrackDraft,
  useExportSession,
  IconAudio,
  IconChevronRight,
  IconClips,
  IconClose,
  IconDelete,
  IconDuplicate,
  IconPause,
  IconPlay,
  IconRedo,
  IconReorder,
  IconRateFast,
  IconRateNormal,
  IconRateSlow,
  IconSpeed,
  IconSplit,
  IconText,
  IconUndo,
  type GestureCounters as TimelineGestureCounters,
  type DrawnHandle,
  type GestureProbe as TimelineGestureProbe,
  type Rect,
  type TimelineTheme,
  createRevealCoordinator,
  monotonicNow,
  type VideoToolItem,
} from '@pictor-sdk/video-ui'
import { clampZoom } from '@pictor-sdk/video-core'
import {
  EMPHASIS,
  TYPE,
  editorLayout,
  rectStyle,
  transportLayout,
} from '@pictor-sdk/video-ui'
import { Canvas, Picture } from '@shopify/react-native-skia'
import { GestureDetector } from 'react-native-gesture-handler'
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  AppState,
  BackHandler,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'
import {
  createMedia3VideoExporter,
  createMediaStoreSaver,
  shareSavedMedia,
  sweepPendingMediaSaves,
} from '@pictor-sdk/video-android'
import { useVideoPicker } from '../media/useVideoPicker'
import { useAudioPicker } from '../media/useAudioPicker'
import { createTextEditing, releaseDeferredFace, type TextEditing } from '../media/textEditing'
import { createOverlayStagingSink, sweepOverlayStaging } from '@pictor-sdk/video-android'
import { prepareProgramOverlayExports } from '@pictor-sdk/video-skia'
import { GATE_DEFERRED, GATE_REJECTING } from '../media/textFaces'
import { createResourceOwner } from '../media/disposableGraph'
import {
  createTextDraft,
  createTextOverlay,
  duplicateTextOverlay,
  type TextDraft,
} from '@pictor-sdk/video-text'

/** The host's palette. Pictor's own colours; nothing sampled from anywhere. */
const THEME: TimelineTheme = {
  background: '#000000',
  clip: '#1c1c1e',
  clipSelected: '#f5c518',
  clipBorder: '#3a3a3c',
  playhead: '#ffffff',
  handle: '#f5c518',
  text: '#f2f2f7',
}

/** The surface's backing size. Frames are scaled into it, not the reverse. */
const SURFACE = { width: 1080, height: 1920 }
const PREVIEW_RATES = [0.5, 1, 2]
const PX_PER_SECOND = 40
/**
 * Android's gesture handle draws *over* the window, so no space is reserved.
 *
 * This was 24 dp of bottom inset, and it lifted the entire control stack by
 * that amount. Measured against the reference: the top bar sat correctly at
 * y 60.2 against 60, while Play, Undo, Redo, both utility rows and the
 * add-media button were every one of them 23.6 dp too high. A uniform shift of
 * the whole stack, from one number.
 *
 * The reference's own bottom inset is zero, and `REFERENCE_INSETS` says why:
 * the rail runs to the screen edge and the handle is drawn over it. Reserving
 * space for an overlay both moves everything and leaves a gap where the
 * reference has rail.
 *
 * Kept as a named zero rather than deleted, because "why is there no bottom
 * inset" is a question worth answering in place.
 */
const GESTURE_BAR = 0

/**
 * Whether to show the development instrumentation.
 *
 * **Off, and the release presentation is what this file looks like with it
 * off**: no overlay, no magenta handle probe, no counters, and no timers
 * reading them. Everything behind it answers a question a stream of coordinates
 * cannot — did the arena decide what I meant, is the consumer alive, are the two
 * halves holding the same object — and each of those questions recurs, so the
 * instruments are kept rather than deleted and rewritten.
 *
 * Flipped by hand for a diagnostic build and reverted before committing; it must
 * never be the shipped default. It costs four renders a second on its own.
 */
const DIAGNOSTICS = false

/**
 * Whether the diagnostics-only font faces exist.
 *
 * Two faces that put the sheet into `pending` and `missing` on demand. A
 * catalog whose only face is always ready cannot exercise either, and shipping
 * a real asset to create them would ship a font that might fail on someone
 * else's device for unrelated reasons.
 *
 * Flipped by hand for the text gate and reverted before committing.
 */
const TEXT_GATE = false

/**
 * Bundled clips, so the editor can be exercised without personal media.
 *
 * Behind the diagnostics flag: a shipped editor has no "add two arbitrary
 * videos" button. They are app resources rather than gallery files, so a gate
 * that uses them needs no picker, no permission, and captures nothing of the
 * user's.
 */
const FIXTURE_CLIPS = [
  // Durations measured from the files, not assumed: a wrong duration puts the
  // seam somewhere the media is not, and every seam test then measures the
  // mistake instead of the code.
  { uri: 'android.resource://dev.pictor.example/raw/clipa', durationUs: 10_000_000 },
  { uri: 'android.resource://dev.pictor.example/raw/clipb', durationUs: 6_000_000 },
]

type Tool = 'none' | 'reorder' | 'speed'

/**
 * The consumer's counters, as shared values.
 *
 * Read on the overlay's timer rather than subscribed to, so the diagnostics
 * cannot cause the renders they exist to measure.
 */
/**
 * A number, whatever the native side actually sent.
 *
 * A diagnostic overlay must never be able to kill the app. `m.requestedRate`
 * was `undefined` on a release build even though both the built defaults and the
 * native map declare it, and `undefined.toFixed(2)` is a fatal — so the editor
 * died the instant a player existed, and the failure looked like the button that
 * created the player.
 *
 * The cause of the absence is still open; this makes it a wrong number on screen
 * instead of a crash, which is the right trade for an instrument either way.
 */
function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** The identity probe's shape, as both runtimes report it. */
interface SlotIdentity {
  facadeId: number
  backingId: number
  factoryCount: number
  mutationSeq: number
  mutationThread: number
  readThread: number
  controllerId: number
  pendingId: number
  generation: number
}

interface ConsumerCounters {
  displayTicks: { value: number }
  frames: { value: number }
  idleTicks: { value: number }
  idleNoPending: { value: number }
  idleGenerationMismatch: { value: number }
  idleInactive: { value: number }
  idleNoSurface: { value: number }
  latchAttempted: { value: number }
  arms: { value: number }
  recordings: { value: number }
  reuses: { value: number }
  holds: { value: number }
  observedBackingId: { value: number }
  observedFactoryCount: { value: number }
  observedMutationSeq: { value: number }
  observedMutationThread: { value: number }
  observedReadThread: { value: number }
  observedControllerId: { value: number }
  observedPendingId: { value: number }
  observedGeneration: { value: number }
  disagreements: { value: number }
  /** The diagnostics-only acquisition probe. @see useExternalTexture */
  probeRequests: { value: number }
  probeTakes: { value: number }
  probeStamp: { value: number }
  /** Ticks that declined to latch because the frame was not due yet. */
  heldForSchedule: { value: number }
  scheduleRejected: { value: number }
}

/**
 * The last published consumer counters, for a harness that must not re-render.
 *
 * `onCounters` is the supported path and it feeds `DiagnosticsOverlay`, which
 * costs four renders a second — acceptable when the overlay is the subject,
 * disqualifying when renders are. This holder is written once per mount from
 * the same effect and read on demand, so a probe can ask what the consumer is
 * doing without becoming part of the answer.
 */
export const consumerCounters: { current: ConsumerCounters | null } = { current: null }

/**
 * The editor screen.
 *
 * No provider here. The session is owned above navigation by
 * `VideoSessionProvider`, so a remount of this screen — a navigation, an error
 * boundary recovering, a `key` change — cannot discard the document. Owning the
 * store here is what lost two clips to a system gesture during the first
 * real-finger gate.
 */
/** @see ReelsEditorProps */
export interface ReelsEditorProps {
  /**
   * Whether preview audio runs at all.
   *
   * A bisect knob, not a product option: the frozen-picture investigation needs
   * a configuration with no music preview whatsoever, and the difference has to
   * be exactly that. Defaults to on, so every other caller is unchanged.
   */
  previewAudioEnabled?: boolean
}

export function ReelsEditor(props: ReelsEditorProps = {}) {
  return <Editor previewAudioEnabled={props.previewAudioEnabled ?? true} />
}

function Editor(props: { previewAudioEnabled: boolean }) {
  /**
   * How often React re-renders this screen.
   *
   * Incremented in the component body, so it counts *renders* and not effects
   * or commits — the two differ, and an effect-based count misses a render that
   * produced identical output. Derived from display ticks it would be worthless
   * here: the playhead lives on the UI thread precisely so that it does not
   * render React, and inferring one from the other assumes the answer.
   *
   * A ref rather than state, because counting renders must not cause one.
   */
  const renders = useRef(0)
  renders.current += 1

  const project = useVideoProject()
  const editor = useVideoEditor()

  /*
    The exporter, built once for this screen.

    A host constructs it explicitly — the library ships no default — and this is
    the whole of that construction: a resolver that turns the project's own
    source descriptors into something Android can open. The screen learns
    nothing about Media3, and the adapter learns nothing about the host's media
    library beyond what this returns.
  */
  /*
    The export raster sink, from the adapter that reads the sidecars back.

    Created once and swept on mount: a previous process that died mid-export
    leaves orphans, and the run that failed is exactly the one nobody comes back
    to tidy. The sweep is scoped by native to its own directory and suffix.
  */
  const rasterSink = useMemo(() => {
    try {
      sweepOverlayStaging()
      return createOverlayStagingSink()
    } catch {
      // A host without the adapter installed still edits text; it just cannot
      // export it, and the exporter says so by name.
      return undefined
    }
  }, [])

  /*
    The renderer graph the exporter rasterises through.

    Read from a ref rather than captured: the exporter is built once, and the
    text graph is published by an effect a moment later. Capturing it would bind
    the exporter to `null` for the life of the screen.
  */
  const textEditingRef = useRef<TextEditing | null>(null)

  const exporter = useMemo(
    () =>
      createMedia3VideoExporter({
        resolveSource: (source) => {
          const descriptor = source as { kind?: string; uri?: string } | null
          return descriptor?.kind === 'uri' && typeof descriptor.uri === 'string'
            ? descriptor.uri
            : null
        },
        /*
          Rasterise every overlay the compiled program names.

          `prepareProgramOverlayExports` walks the program, collects each
          distinct overlay once and prepares it once — a caption spanning three
          segments produces one sidecar, not three. Pending and missing faces
          come back as `pending` and `invalid`, so a font that has not resolved
          refuses the export before a single raster is written.
        */
        prepareOverlays: (program, projectSize, rasterScale) => {
          const graph = textEditingRef.current
          if (!graph) {
            return {
              resources: [],
              pending: [],
              invalid: [{ overlayId: '*', kind: 'text', reason: 'the text renderer is not ready' }],
            }
          }
          const plan = prepareProgramOverlayExports(
            program as never,
            projectSize,
            graph.overlays,
            graph.renderer.resources(),
            rasterScale,
            // Rolls back an attempt that cannot complete, so a refused or
            // changed batch never leaves sidecars behind it.
            (file) => rasterSink?.remove(file),
          )
          /*
            What the export actually staged, by overlay.

            One line per run, naming each resource once: "prepared twice" and
            "prepared once and drawn twice" are otherwise indistinguishable from
            outside, and the first is a defect while the second is the point.
          */
          /*
            What the program actually asked for, beside what was staged.

            A staged raster and a drawn segment are not the same as an overlay
            whose span covers the frames anyone looks at. One interactive export
            staged a resource, logged a draw, and produced pixels identical to
            its source — which the plan alone could not explain.
          */
          console.log(
            'OVERLAYSPANS ' +
              JSON.stringify(
                project.overlays.map((o) => ({
                  id: o.id,
                  start: o.start,
                  durationUs: (o as { durationUs?: number }).durationUs,
                })),
              ),
          )
          console.log(
            'OVERLAYPLAN ' +
              JSON.stringify({
                resources: plan.resources.map((r) => ({
                  overlayId: (r as { overlayId?: string }).overlayId,
                  bytes: (r as { byteLength?: number }).byteLength,
                  checksum: (r as { checksum?: number }).checksum,
                })),
                pending: plan.pending,
                invalid: plan.invalid,
                segments: (program as { segments: readonly unknown[] }).segments.length,
              }),
          )
          return plan
        },
        /*
          Sidecars are export-working files, not part of the result.

          Called on every outcome — refusal, cancellation, failure and success —
          so a finished video never leaves rasters behind it.
        */
        releaseResources: (files) => {
          for (const file of files) rasterSink?.remove(file)
          /*
            The sink's own accounting, after every outcome.

            `created = released + live` is the whole invariant, and `live` after
            a settled export is the number that says whether a refusal, a
            cancellation or a failure left anything behind.
          */
          const ledger = rasterSink?.ledger()
          if (ledger) console.log('SINKLEDGER ' + JSON.stringify({ releasedNow: files.length, ...ledger }))
        },
      }),
    [rasterSink],
  )
  const [playheadUs, seek] = useVideoPlayhead()
  const [selection, select] = useVideoSelection()
  const [tool, setTool] = useState<Tool>('none')
  const [clipListOpen, setClipListOpen] = useState(false)


  const durationUs = useMemo(() => projectDuration(project), [project])

  /**
   * The one programmatic seek, wired to all three representations.
   *
   * Built through refs because the clock and the player are created further
   * down this component and the coordinator has to outlive every render — a
   * `useMemo` on `[project]` would hand each render a new coordinator and throw
   * away the pending epoch, which is the one piece of state that makes a rapid
   * sequence of selections finish on the last one.
   */
  const projectRef = useRef(project)
  projectRef.current = project
  const seekRef = useRef(seek)
  seekRef.current = seek
  const setClockRef = useRef<(timeUs: number) => void>(() => {})
  const seekPlayerRef = useRef<(timeUs: number) => void>(() => {})
  const rateRef = useRef(1)
  const reveal = useMemo(
    () =>
      createRevealCoordinator({
        targets: {
          seekStore: (timeUs) => seekRef.current(timeUs),
          setClock: (timeUs) => setClockRef.current(timeUs),
          seekPlayer: (timeUs) => seekPlayerRef.current(timeUs),
        },
        // `layout` is the authority for where a clip begins; the coordinator
        // computes no placement of its own.
        startOf: (clipId) =>
          layout(projectRef.current).find((p) => p.clip.id === clipId)?.start ?? null,
        durationUs: () => projectDuration(projectRef.current),
        // Monotonic, so the deadline measures elapsed time rather than however
        // many samples the poll rate happened to deliver.
        now: monotonicNow,
        rate: () => rateRef.current,
      }),
    [],
  )
  /*
    Re-resolve a reveal that is still in flight when the project changes.

    A reorder or a delete under a pending seek would otherwise leave the
    playhead heading for wherever that clip used to start.
  */
  useEffect(() => {
    reveal.revise()
  }, [project, reveal])



  /*
    The font graph, built once.

    One store backs the sheet's catalog, paragraph preparation, measurement and
    both rasterisation paths — so `ready` in the picker and `drawable` in the
    renderer are the same fact rather than two lists that agree until they do
    not. Built here, at the screen, never during render and never per edit.

    Created inside the effect and *published*, never read during render. React
    replays `setup → cleanup → setup` with no render in between, so a value
    captured while rendering is taken before the cleanup: after the replay every
    prop and callback built from that render points at a disposed object, and no
    later read helps because no later render happened.

    Publishing means consumers hold `null` until a live graph exists. That is an
    initialising instant the UI has to show honestly — the Text control waits —
    rather than a dead object it cannot tell apart from a working one.
  */
  const [textEditing, setTextEditing] = useState<TextEditing | null>(null)
  /*
    The catalog's revision, tracked at the screen.

    The font list used to be memoised on a draft tick, which only moves while a
    sheet is open and something in it changes. A face that finished loading
    before the sheet was opened therefore left the picker showing the state it
    had when the memo last ran — measured on the device as "Gate Deferred,
    pending" against a catalog that said ready.

    The revision is the contract's own answer to "has anything about the faces
    changed", so it is what the list depends on.
  */
  textEditingRef.current = textEditing
  const [catalogRevision, setCatalogRevision] = useState(0)
  useEffect(() => {
    if (!textEditing) return
    const read = () => setCatalogRevision(textEditing.catalog.snapshot().revision)
    read()
    return textEditing.catalog.subscribe(read)
  }, [textEditing])
  /*
    A face moved, so everything laid out before it is suspect.

    `setFonts` discards every prepared paragraph and bumps the renderer's
    resource generation. That is heavier than re-laying out only the overlays
    using the face that changed, and it is deliberate: a paragraph built while a
    face was missing keeps the *fallback's* metrics, and nothing about the
    overlay, the project size or the font id changes when the real face arrives.
    There is no cheaper key that can see the difference.
  */
  useEffect(() => {
    if (!textEditing) return
    textEditing.renderer.setFonts(textEditing.provider)
  }, [textEditing, catalogRevision])
  /*
    Lay out on the JS runtime, whenever anything that decides a layout moves.

    Runs after the effect above, so a font arrival discards first and re-lays
    out second — which is what makes the catalog revision, the renderer revision
    and the prepared entry's identity all advance together for the same overlay
    object.
  */
  const [rendererRevision, setRendererRevision] = useState(0)
  useEffect(() => {
    if (!textEditing) return
    textEditing.renderer.prepare(project.overlays, project.size)
    /*
      Published as state, not read back off the renderer's own revision.

      That revision is a shared value, and a shared value written from the JS
      runtime does not read back on the JS runtime in the same tick — the UI
      runtime sees it, which is what `measure` needs, but a React render here
      would keep observing the previous number. This counter advances exactly
      once per prepare on the runtime that renders.
    */
    setRendererRevision((r) => r + 1)
  }, [textEditing, catalogRevision, project.overlays, project.size])
  useEffect(
    () =>
      createResourceOwner(
        () => createTextEditing({ diagnosticsFaces: TEXT_GATE, rasterSink }),
        setTextEditing,
      ).setup(),
    // The sink is memoised for the screen's life, so this rebuilds the graph
    // only if it ever became recreatable — which is the behaviour that would be
    // wanted, since a new sink means the old one's tokens are gone.
    [rasterSink],
  )

  const provider = useMemo(() => createAndroidThumbnailProvider(), [])
  useEffect(() => () => provider.release(), [provider])

  /**
   * The presentation surface, and which generation of it is live.
   *
   * The whole handshake belongs to the adapter: creating the texture on the UI
   * runtime, reporting readiness from inside that worklet rather than beside it,
   * marking the surface unavailable when the app backgrounds for the picker, and
   * rebuilding on return. A host that had to remember any of that would forget
   * one — and the symptom is two clips on the timeline and a player holding
   * nothing, with no error anywhere.
   */
  const {
    surface,
    generation: surfaceGeneration,
    error: surfaceError,
  } = useVideoSurface({
    width: SURFACE.width,
    height: SURFACE.height,
  })

  /*
    The audio program, prepared before the composition that carries it.

    Declared above the transport because the transport now consumes it: the
    composition is built from the video playlist and this mix together, and a
    hook cannot read a binding declared below it.
  */
  const previewAudio = usePreviewAudio({
    enabled: props.previewAudioEnabled,
    project,
    resolveSource: (source) => {
      const descriptor = source as { kind?: string; uri?: string } | null
      return descriptor?.kind === 'uri' && typeof descriptor.uri === 'string'
        ? descriptor.uri
        : null
    },
  })

  const playback = useCompositionPlayback({
    project,
    playheadUs,
    /*
      The prepared audio program, carried by the composition rather than played
      beside it.

      One clock: the mix is an audio-only sequence next to the video sequence,
      so there is nothing for the picture to drift against. What used to be a
      second player and a drift correction is now a file name.
    */
    mix: previewAudio.mix,
    resolveSource: (source) => {
      const descriptor = source as { kind?: string; uri?: string } | null
      return descriptor?.kind === 'uri' && typeof descriptor.uri === 'string'
        ? descriptor.uri
        : null
    },
    // The generation, not a boolean: the playlist is reconciled against the
    // surface that is live now, whenever either side moves.
    surfaceGeneration,
    enabled: true,
    // Deliberately no `onPositionUs`: the position drives a shared value, not
    // React. The store is told where the playhead ended up when playback stops
    // or a gesture starts, which is when its value is actually read.
  })

  /*
    Saving, and a sweep at mount.

    A pending MediaStore row left by a killed process is invisible to the
    gallery and still occupies storage, so nothing will ever prompt the user to
    remove one. Scoped natively to this app's own still-pending rows under its
    own folder.
  */
  const saver = useMemo(() => createMediaStoreSaver(), [])
  useEffect(() => {
    const swept = sweepPendingMediaSaves()
    if (swept.swept > 0) {
      console.log('[pictor.host] swept ' + swept.swept + ' stale pending media rows')
    }
  }, [])

  const [exportState, exportSession] = useExportSession({
    exporter,
    saver,
    shareSaved: shareSavedMedia,
    // Preview and the export both want a decoder and a surface; letting the
    // player keep one while an encode starts makes them compete for it.
    pausePlayback: () => playback.pause(),
    onReleaseFailed: (error: unknown) => {
      // Logged, never surfaced. The file was produced and the user has it; a
      // cache delete that failed does not undo a finished export.
      console.log('[pictor.host] temporary release failed: ' + String(error).slice(0, 80))
    },
  })
  /*
    The timeline's accessible actions, each one dispatch.

    The same commands the gestures end in — `clip/trim`, `clip/reorder`,
    `clip/remove` — so an action produces one history entry and one Undo
    reverses it, exactly as a drag does. The arithmetic lives in
    `timelineSemantics`; this only chooses the command and moves focus.
  */
  const onClipAction = useCallback(
    (clipId: string, action: string) => {
      const clip = project.clips.find((c) => c.id === clipId)
      if (clip === undefined) return
      if (action === 'select') {
        select([clipId])
        /*
          Reveal it on the canvas, too.

          Spatial context after the fact, not the reachability mechanism — the
          list is what makes every clip reachable. This is so that closing the
          list leaves the canvas showing the clip the person was working on.

          One call, because a store seek on its own does not reach the canvas:
          it is drawn from the animated clock. Measured — the selection landed
          and the clip stayed off screen.
        */
        reveal.reveal(clipId)
        return
      }
      if (action === 'delete') {
        // Chosen before the command, because afterwards the clip is gone and
        // there is nothing to compute a neighbour from.
        const next = focusAfterDelete(project, clipId)
        editor.remove(clipId)
        select(next === null ? [] : [next])
        return
      }
      if (action === 'moveEarlier' || action === 'moveLater') {
        const to = reorderTarget(project, clipId, action === 'moveEarlier' ? 'earlier' : 'later')
        if (to === null) return
        editor.reorder(clipId, to)
        return
      }
      const edge = action.startsWith('trimStart') ? 'start' : 'end'
      const direction = action.endsWith('Earlier') ? 'earlier' : 'later'
      const patch = trimStep(clip, edge, direction, { minDurationUs: 100_000 })
      // Null means the edge is already at its limit: no command, and nothing
      // announced, rather than a value that did not change.
      if (patch === null) return
      editor.trim(clipId, patch)
    },
    [project, editor, select, reveal],
  )

  /*
    The failure's own words, in the log.

    The sheet shows one sentence a person can act on; the reason underneath it —
    which overlay, which font, which file — is what a developer needs and does
    not belong on screen. A host logging its own failures is not a diagnostics
    flag.
  */
  useEffect(() => {
    const failure = exportState.failure
    if (failure) console.log('EXPORTFAIL ' + JSON.stringify(failure))
  }, [exportState.failure])

  const exportBusy = exportState.busy
  const startExport = useCallback(() => {
    exportSession.start(project)
  }, [exportSession, project])

  /*
    Back and backgrounding both cancel.

    There is no foreground-service contract, so an export that outlives the
    screen — or the app being visible — is an encode nobody can see, stop, or
    collect the result of. Back is intercepted only while a job is active, so
    ordinary navigation is untouched.
  */
  useEffect(() => {
    if (!exportBusy) return undefined
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      exportSession.cancel()
      // Handled: leaving now would strand the job. The sheet shows
      // "Cancelling…" until settlement, and Back works again after it.
      return true
    })
    const app = AppState.addEventListener('change', (next) => {
      if (next !== 'active') exportSession.cancel()
    })
    return () => {
      back.remove()
      app.remove()
    }
  }, [exportBusy, exportSession])

  /**
   * The playhead, advanced on the UI thread between measured samples.
   *
   * This is what keeps the editor from re-rendering ten times a second to move
   * a line. The rate passed here is the composed one — clip speed times preview
   * rate — so the line and the picture count at the same speed.
   */
  /**
   * Seeded from the store, which outlives this screen.
   *
   * A remount starts a fresh clock. Starting it at zero and then committing
   * that back overwrote a playhead the store had correctly preserved — the
   * document survived and the position did not, which reads as the hoist having
   * failed when it had not.
   */
  const mountedAtUs = useRef(playheadUs)
  const clock = useAnimatedPlayhead({
    /*
      Filtered through the reveal, not taken raw.

      For a few hundred milliseconds after a programmatic seek the player is
      still answering from where it was, and re-anchoring the clock to that
      drags the canvas back to the previous clip — the reveal would land and
      then visibly undo itself.
    */
    sample: () => reveal.accept(playback.positionUs()),
    playing: playback.playing,
    rate: playback.effectiveRate,
    durationUs,
    initialUs: mountedAtUs.current,
    enabled: surfaceGeneration > 0,
  })

  // The two writers the coordinator could not be handed at construction. Both
  // are stable objects; assigning per render keeps the closure honest without
  // rebuilding the coordinator and losing its pending epoch.
  setClockRef.current = clock.set
  seekPlayerRef.current = playback.seek
  // The composed rate, so a reveal during 2× playback still recognises a player
  // that arrived and kept going as having arrived.
  rateRef.current = playback.effectiveRate

  /*
    One draft at a time, held here rather than inside the sheet.

    The sheet is presentational so that closing it cannot commit anything; the
    draft outlives a re-render and dies only when Save or Cancel says so.
  */
  /*
    Which text overlay is selected, if any.

    Screen state, deliberately: selecting is not an edit, so it dispatches
    nothing, makes no history entry and cannot be undone. The document does not
    record what someone is looking at.
  */
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null)
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null)
  /** Which overlay the sheet is editing, or `null` when it is creating one. */
  const [textDraftSubject, setTextDraftSubject] = useState<string | null>(null)
  /*
    A counter whose value nothing reads.

    The draft is the truth and it is mutable, so React has no way to notice a
    keystroke or a font arriving on its own. Bumping this is what asks for a
    render; the number itself is never used, and naming it `_` says so rather
    than leaving a reader hunting for the consumer.
  */
  const [, bumpTextDraft] = useReducer((n: number) => n + 1, 0)
  const textRailRef = useRef<View | null>(null)

  /**
   * Open the sheet on a new overlay, or on one that already exists.
   *
   * The draft is built here, from the catalog the host already owns. Nothing
   * about opening the sheet touches the project.
   */
  const openTextSheet = useCallback(
    (overlay: VideoOverlay | null) => {
      // No graph yet means no fonts yet: opening now would show a picker with
      // nothing in it and a Save that could never be enabled.
      if (!textEditing) return
      const draft = createTextDraft({
        catalog: textEditing.catalog,
        overlay: overlay ?? undefined,
        start: overlay ? undefined : clock.read(),
        // Re-render on every keystroke and on a font arriving. The draft is the
        // truth; this only asks React to look at it again.
        onChange: bumpTextDraft,
      })
      setTextDraft(draft)
      setTextDraftSubject(overlay?.id ?? null)
    },
    [textEditing, clock],
  )

  /*
    The selected overlay, or null.

    Looked up from the project rather than stored, so a selection that outlives
    its overlay — deleted from the timeline, or scrolled out of its own time
    range — resolves to nothing instead of naming an id that is gone.
  */
  const selectedTextOverlay = useMemo(
    () => project.overlays.find((o) => o.id === selectedOverlayId && o.type === 'text') ?? null,
    [project.overlays, selectedOverlayId],
  )

  /*
    The measured box of a prepared overlay, straight from the renderer.

    Recreated when the renderer prepares, because that is when the answer can
    change; the identity of this function is what tells the selection layer to
    re-measure its boxes.
  */
  const preparedSizeOf = useMemo(
    () => (overlayId: string) => textEditing?.renderer.measuredSize(overlayId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [textEditing, rendererRevision],
  )
  /*
    A JS-runtime playhead for selection geometry.

    The compositor follows `clock.value` on the UI runtime at the display rate,
    which React cannot read. Selection needs a number on this side to resolve a
    scene against, and it only has to be right when someone is looking at a
    still frame and reaching for an overlay — so it is sampled on a seek and on
    a pause rather than every frame, which would re-render the tree at 60 Hz to
    move outlines nobody can tap mid-playback.
  */
  const [playheadForSelection, setPlayheadForSelection] = useState(0)
  /*
    The live gesture's placement, read by the resolver on the UI runtime.

    `null` whenever nothing is being dragged, so the committed document is what
    gets drawn the rest of the time — including every frame of an export.
  */
  const overlayDraft = useSharedValue<OverlayTransformDraft | null>(null)
  /**
   * One patch, on release, only when the gesture changed something.
   *
   * `overlay/patch` is the existing command — a transform gesture adds no
   * reducer branch, per invariant 3. The decision about whether to dispatch at
   * all was already made on the UI runtime by `commitOverlayTransform`; a
   * cancellation, a reversal to the anchor and a no-op never reach here.
   */
  const textOverlays = useMemo(
    () => project.overlays.filter((o) => o.type === 'text'),
    [project.overlays],
  )
  /** A live retime, drawn on the dragged bar only. */
  const textTrackDraft = useSharedValue<TextTrackDraft | null>(null)

  /**
   * The deterministic timing actions, so a drag is not the only path.
   *
   * Each one is a whole command through the existing reducer branches —
   * `overlay/move` for a move, `overlay/trim` for an edge, `overlay/add` for a
   * duplicate, `overlay/remove` for a delete. The clamps come from
   * `@pictor-sdk/video-core`, which is also what the gestures use, so a nudge and a
   * drag cannot disagree about where a boundary is.
   */
  const nudgeTextOverlay = useCallback(
    (overlayId: string, action: TextBarAction) => {
      const overlay = project.overlays.find((o) => o.id === overlayId)
      if (!overlay) return
      const span = { start: overlay.start, duration: overlay.duration }

      if (action === 'duplicate') {
        // The established rule: a new id, everything else identical.
        const copy = duplicateTextOverlay(overlay)
        editor.dispatch({ type: 'overlay/add', overlay: copy })
        setSelectedOverlayId(copy.id)
        return
      }
      if (action === 'delete') {
        editor.dispatch({ type: 'overlay/remove', id: overlayId })
        // Selection must not survive the thing it pointed at.
        setSelectedOverlayId(null)
        return
      }

      const next =
        action === 'move-earlier'
          ? moveOverlaySpan(span, span.start - TEXT_NUDGE_US)
          : action === 'move-later'
            ? moveOverlaySpan(span, span.start + TEXT_NUDGE_US)
            : action === 'start-earlier'
              ? trimOverlayStart(span, span.start - TEXT_NUDGE_US)
              : action === 'start-later'
                ? trimOverlayStart(span, span.start + TEXT_NUDGE_US)
                : action === 'end-earlier'
                  ? trimOverlayEnd(span, span.start + span.duration - TEXT_NUDGE_US)
                  : trimOverlayEnd(span, span.start + span.duration + TEXT_NUDGE_US)

      // Nothing to say when the clamp already held.
      const settled = commitOverlaySpan({ anchor: span, draft: next })
      if (settled === null) return
      editor.dispatch(overlaySpanCommand(overlayId, span, settled) as never)
    },
    [project.overlays, editor],
  )

  /**
   * One command per released retime, chosen by what actually changed.
   *
   * `overlay/move` when only the start moved, `overlay/trim` when the duration
   * did — the existing branches, not a new one. The decision about whether to
   * dispatch at all was already made on the UI runtime; a cancellation, a
   * reversal and a clamp that was already in force never reach here.
   */
  const commitTextSpan = useCallback(
    (overlayId: string, span: { start: number; duration: number }) => {
      const overlay = project.overlays.find((o) => o.id === overlayId)
      if (!overlay) return
      editor.dispatch(
        overlaySpanCommand(
          overlayId,
          { start: overlay.start, duration: overlay.duration },
          span,
        ) as never,
      )
    },
    [project.overlays, editor],
  )

  const commitOverlayTransformPatch = useCallback(
    (overlayId: string, next: VideoTransform) => {
      // The command is built by the library; the host only owns the store it
      // is dispatched into.
      editor.dispatch(overlayTransformCommand(overlayId, next) as never)
    },
    [editor],
  )

  const closeTextSheet = useCallback(
    (draft: TextDraft | null) => {
      draft?.dispose()
      setTextDraft(null)
      setTextDraftSubject(null)
    },
    [],
  )

  /**
   * Save: exactly one command, then the draft is gone.
   *
   * `commit` refuses blank text, a pending or missing face and an inconsistent
   * identity, so reaching a dispatch here means all four conditions held.
   */
  const saveTextSheet = useCallback(() => {
    if (!textDraft) return
    const result = textDraft.commit()
    if (result === null) return
    if (result.kind === 'create') {
      editor.dispatch({ type: 'overlay/add', overlay: result.overlay })
      select([result.overlay.id])
    } else {
      editor.dispatch({ type: 'overlay/patch', id: result.id, patch: result.patch })
    }
    closeTextSheet(textDraft)
  }, [textDraft, editor, select, closeTextSheet])

  /*
    Read once per render, so the sheet's props are one consistent view of the
    draft rather than eleven separate reads that could straddle a change.
  */
  const textDraftData = textDraft?.data() ?? null
  const textDraftEditing = textDraft !== null && textDraftSubject !== null
  const textFaces = useMemo(
    () => {
      if (!textEditing) return []
      // One snapshot, read for every face: two snapshots could straddle a
      // change and describe a catalog that never existed.
      const snapshot = textEditing.catalog.snapshot()
      return snapshot.faces.map((face) => ({
        id: face.id,
        label: face.label,
        status: snapshot.status(face.id),
      }))
    },
    // The revision is the dependency: a face changing state is exactly when
    // this list means something different. It is deliberately not read in the
    // body — it is the signal that the body's answer has changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [textEditing, catalogRevision],
  )

  /** Cancel, Back and the scrim. No command, ever. */
  const cancelTextSheet = useCallback(() => {
    textDraft?.cancel()
    closeTextSheet(textDraft)
  }, [textDraft, closeTextSheet])
  const openListRef = useRef<View | null>(null)
  const [previewRate, setPreviewRate] = useState(1)

  /** Put the store back in step with the clock, for the code that reads it. */
  const commit = useCallback(() => seek(clock.read()), [clock, seek])

  /**
   * Commit only after playback has actually run.
   *
   * On mount `playing` is already false, so an unguarded effect committed the
   * clock's starting value immediately — which is the store's own playhead on a
   * remount, but zero if the clock was not seeded. Committing is for *after*
   * playback stops, and this makes that literal.
   */
  const hasPlayed = useRef(false)
  useEffect(() => {
    if (playback.playing) {
      hasPlayed.current = true
      return
    }
    if (hasPlayed.current) commit()
  }, [playback.playing, commit])

  const frameWidth = playback.state?.width || SURFACE.width
  const frameHeight = playback.state?.height || SURFACE.height
  const sourceAspect = frameHeight > 0 ? frameWidth / frameHeight : undefined

  /**
   * The shell's viewport, measured rather than assumed.
   *
   * `VideoEditorShell` falls back to the whole window, and this screen does not
   * get the whole window — the example's menu chrome takes the top of it. The
   * measured rect is the honest one, and without it the tool rail is laid out
   * below the bottom of the container and simply never seen.
   */
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)

  /**
   * The shell's own layout, recomputed here.
   *
   * `editorLayout` is pure and exported, so asking it the same question the
   * shell asks costs nothing and avoids a callback that would have to set state
   * during render. It is needed because one control — the add-media `+` — has to
   * be positioned *at* the track and rendered *outside* it.
   */
  const shellInsets = useMemo(
    () => ({ top: 0, bottom: GESTURE_BAR, left: 0, right: 0 }),
    [],
  )
  const shellLayout = useMemo(
    () =>
      size
        ? editorLayout({ width: size.width, height: size.height, insets: shellInsets })
        : null,
    [size, shellInsets],
  )

  const [trackWidth, setTrackWidth] = useState(0)
  const [pxPerSecond, setPxPerSecond] = useState(PX_PER_SECOND)

  /**
   * The handle rects the timeline drew, shared with the gesture arena.
   *
   * One computation of where a handle is, published by whoever painted it.
   */
  const drawnHandles = useSharedValue<DrawnHandle[]>([])

  /**
   * The timeline's gesture arena.
   *
   * The host supplies the shared playhead and four callbacks. It does not
   * decide what a touch means, where the slop threshold is, or which of scrub,
   * trim, tap and zoom a given drag turns out to be — all of that is
   * `@pictor-sdk/video-ui`'s, which is the point of the package.
   */
  const gestures = useTimelineGestures({
    widthPx: trackWidth,
    pxPerSecond,
    // The whole clock, not its value: a scrub has to claim ownership of the
    // playhead for the length of the drag, or the clock's own frame callback
    // overwrites every update from a stale anchor.
    playhead: clock,
    onSeek: playback.seek,
    onScrubStart: () => {
      // Measured: the track pauses on touch and does not resume on release.
      playback.pause()
    },
    onZoom: (next) => setPxPerSecond(clampZoom(next)),
    drawnHandles,
  })

  /**
   * Whether a trim is in progress, in React.
   *
   * The measured readout swaps from `position / duration` to the clip's live
   * length in the accent colour for the length of the drag, so the screen needs
   * the gesture mode — which lives on the UI thread.
   *
   * `useAnimatedReaction` rather than reading the shared value during render:
   * it fires on *transitions*, so this costs two renders per trim rather than
   * one per finger sample. A screen that re-rendered per sample would undo the
   * reason the playhead is on the UI thread at all.
   */
  const [trimming, setTrimming] = useState(false)
  useAnimatedReaction(
    () => gestures.mode.value === 'trim',
    (isTrimming, was) => {
      if (isTrimming !== was) runOnJS(setTrimming)(isTrimming)
    },
    [],
  )

  /*
    The clock, sampled coarsely onto the JS runtime for selection geometry.

    The store's playhead is not usable for this: it parks during playback while
    the canvas follows the animated clock, so outlines derived from it would sit
    where the video no longer is. Both the outlines and the hit test have to
    resolve their scene at the instant the compositor drew.

    Quantised to 100 ms because the alternative is a React render per display
    tick to move a rectangle nobody can tap mid-playback, which would undo the
    reason the playhead lives on the UI thread. Selection happens on a still
    frame, and after a seek settles this is exact.
  */
  useAnimatedReaction(
    () => Math.round(clock.value.value / 100_000),
    (quantum, previous) => {
      if (quantum !== previous) runOnJS(setPlayheadForSelection)(quantum * 100_000)
    },
    [],
  )

  /**
   * Acquisition, through the one shared host helper.
   *
   * The system picker, not a gallery browser — `expo-image-picker` copies the
   * chosen media into the app's cache and hands back a `file://` URI, so the
   * app needs no broad media permission and never sees anything the user did
   * not choose. Normalisation from the platform's asset shape to Pictor's
   * `{ kind: 'uri', uri }` happens in `pickVideos`, at the host boundary: no
   * `@pictor-sdk/*` package may depend on a picker.
   *
   * Failures are shown rather than swallowed. A press awaits and routes the
   * outcome; there is no path where a rejected promise leaves a dead button.
   */
  /**
   * The render rate, sampled on the diagnostics timer.
   *
   * Measured over the interval rather than since mount: a rate that averages in
   * a quiet minute hides a burst, and bursts are what a per-frame render looks
   * like.
   */
  const [rendersPerSecond, setRendersPerSecond] = useState(0)
  const rendersAtLastTick = useRef(0)
  useEffect(() => {
    if (!DIAGNOSTICS) return
    const started = Date.now()
    let last = started
    const id = setInterval(() => {
      const now = Date.now()
      const elapsed = (now - last) / 1000
      last = now
      const since = renders.current - rendersAtLastTick.current
      rendersAtLastTick.current = renders.current
      setRendersPerSecond(elapsed > 0 ? since / elapsed : 0)
    }, 1000)
    return () => clearInterval(id)
  }, [])

  /** The consumer's counters, published upward by the preview. */
  const [consumer, setConsumer] = useState<ConsumerCounters | null>(null)

  /**
   * The same identity probe, read on the JS thread.
   *
   * Both runtimes have to answer for the comparison to mean anything: a single
   * reading proves only that *someone* can see a slot.
   */
  const [jsIdentity, setJsIdentity] = useState<SlotIdentity | null>(null)
  useEffect(() => {
    if (!DIAGNOSTICS) return
    const id = setInterval(() => {
      const slot = videoSurfaceSlot() as { identity?: () => SlotIdentity } | undefined
      setJsIdentity(slot?.identity ? slot.identity() : null)
    }, 250)
    return () => clearInterval(id)
  }, [])

  const [pickerError, setPickerError] = useState<string | null>(null)
  const picker = useVideoPicker({
    onPicked: (videos) => {
      setPickerError(null)
      editor.transact(() => {
        for (const video of videos) {
          editor.dispatch({
            type: 'clip/add',
            clip: createVideoClip('video', { kind: 'uri', uri: video.uri }, video.metadata),
          })
        }
      })
    },
    onError: setPickerError,
  })

  /**
   * Adding music, at the playhead.
   *
   * The host acquires and probes; `acceptAudioSource` decides. That split is
   * the same one drawn everywhere else here — a screen does not get its own
   * copy of what counts as a usable sound, and the refusals it shows are the
   * library's words rather than this file's.
   *
   * One transaction, so one successful pick is one Undo step. A refusal
   * dispatches nothing at all, which is why the check happens before the
   * transaction rather than inside it: an empty transact would still be a step
   * for Undo to walk back over.
   */
  /**
   * The selected sound, and its live retime.
   *
   * Separate from the overlay selection: a person can have a caption and a song
   * in mind at once, and one shared slot would make selecting a bar on one
   * track silently deselect the other.
   */
  const [selectedAudioId, setSelectedAudioId] = useState<string | null>(null)
  const audioTrackDraft = useSharedValue<AudioTrackDraft | null>(null)

  /**
   * One command, one history entry.
   *
   * The track has already decided there is something to say — a drag that
   * changed nothing, reversed itself or spent its length against a clamp comes
   * back `null` and never reaches here.
   */
  const applyAudioCommand = useCallback(
    (command: VideoCommand) => {
      editor.transact(() => {
        editor.dispatch(command)
      })
    },
    [editor],
  )

  /** An adjustment action, through the same rules a drag goes through. */
  const adjustAudio = useCallback(
    (audioId: string, action: AudioBarAction) => {
      const item = project.audio.find((a) => a.id === audioId)
      if (!item) return
      const command = audioActionCommand(item, action, {
        nudgeUs: AUDIO_NUDGE_US,
        volumePercent: AUDIO_VOLUME_STEP,
        fadeUs: AUDIO_FADE_STEP_US,
      })
      if (command === null) return
      // Deleting the selected sound leaves nothing selected, rather than a
      // selection pointing at an item that is gone.
      if (command.type === 'audio/remove') setSelectedAudioId(null)
      applyAudioCommand(command)
    },
    [project.audio, applyAudioCommand],
  )

  /**
   * Preview audio, when the project has music.
   *
   * The mix is produced by the same code an export runs, from the same compiled
   * program — so what a person hears while editing is what they will get. It is
   * prepared, not streamed: see `usePreviewAudio`, and the transport below,
   * which says "Preparing audio" rather than pretending otherwise.
   *
   * The same resolver the exporter is given, so both agree about which file a
   * span means.
   */

  /*
    The preview mix's own words, in the log.

    The transport says "Music unavailable"; the reason underneath — which sound,
    which file — is what a developer needs and does not belong on screen. A host
    logging its own failures is not a diagnostics flag.
  */
  /*
    The transport's own position, sampled on a timer.

    Diagnostics only. The on-screen readout is driven by a shared value and its
    accessibility node updates on its own schedule — a dump takes seconds and
    reports a playhead that has already moved, which is indistinguishable from
    one that never moved at all.
  */
  const readPosition = playback.positionUs
  useEffect(() => {
    if (!DIAGNOSTICS) return
    /*
      Depends on the reader, not on the binding.

      `playback` is a fresh object every render, so an interval keyed on it was
      cleared and rebuilt before it could ever tick and the log stayed empty —
      which reads exactly like a transport that never moved. `positionUs` is a
      stable callback.
    */
    const id = setInterval(() => {
      console.log('PREVIEWPOS ' + JSON.stringify({ at: readPosition() }))
    }, 500)
    return () => clearInterval(id)
  }, [readPosition])

  useEffect(() => {
    if (!DIAGNOSTICS) return
    console.log(
      'PREVIEWPATH ' +
        JSON.stringify({
          surfaceGeneration,
          items: playback.items.length,
          unsupported: playback.unsupported.length,
          mix: previewAudio.mix === null ? null : previewAudio.mix.uri.slice(-20),
          ready: playback.state?.ready ?? null,
          position: playback.state?.positionUs ?? null,
        }),
    )
  }, [surfaceGeneration, playback.items.length, playback.unsupported.length, previewAudio.mix, playback.state])

  useEffect(() => {
    console.log(
      'PREVIEWAUDIO ' +
        JSON.stringify({
          status: previewAudio.status,
          error: previewAudio.error,
          prepareMs: previewAudio.lastPrepareMs,
          profile: previewAudio.lastProfile,
        }),
    )
  }, [
    previewAudio.status,
    previewAudio.error,
    previewAudio.lastPrepareMs,
    previewAudio.lastProfile,
  ])

  /*
    Watch the two players while they run.

    The drift check is cheap — two volatile reads and a subtraction, natively —
    and it corrects only past its tolerance, so a half-second tick is plenty.
    Measured without it: crossing a clip seam left the mix about 240 ms ahead
    of the picture and it stayed there, because the video player stalls through
    the decoder switch and the mix does not.

    Gone, with the second player it corrected. The composition carries the mix
    as a sequence beside the video on one clock; the seam still costs a picture
    — 119 to 168 ms of held frame, watched and accepted for v1 — but the sound
    does not run away from it, because there is no second clock to run on.
  */
  /*
    Editing while playing stops playback.

    An edit that changes the sound invalidates the mix, and there is no mix for
    the new document yet. Carrying on would play the previous edit's audio over
    the current picture — the most convincing kind of wrong, because nothing
    looks broken.
  */
  const previewCanPlay = previewAudio.canPlay
  useEffect(() => {
    if (!previewCanPlay && playback.playing) {
      playback.pause()
    }
  }, [previewCanPlay, playback, previewAudio])

  /** Step one fade to the next preset, through the same clamp a drag uses. */
  const cycleAudioFade = useCallback(
    (audioId: string, side: 'in' | 'out') => {
      const item = project.audio.find((a) => a.id === audioId)
      if (!item) return
      const command = audioFadeCycleCommand(item, side)
      if (command !== null) applyAudioCommand(command)
    },
    [project.audio, applyAudioCommand],
  )

  const audioPicker = useAudioPicker({
    onProbed: ({ source, probe, managed }) => {
      const outcome = acceptAudioSource(project, source, probe, {
        atUs: Math.round(clock.value.value),
      })
      if (outcome.status === 'rejected') {
        // The copy was made before the decision could be taken — the probe has
        // to read the durable file, not the pick. A refusal therefore has to
        // take its own copy back, and `unwind` releases only what this pick
        // created, so a duplicate of a song already in the project leaves the
        // original alone.
        managed.unwind()
        setPickerError(outcome.reason)
        return
      }
      setPickerError(null)
      editor.transact(() => {
        editor.dispatch({ type: 'audio/add', item: outcome.item })
      })
    },
    onError: setPickerError,
  })

  const selectedId = selection[0]
  const selectedClip = project.clips.find((clip) => clip.id === selectedId)

  /**
   * Which preview rates are honest for this clip.
   *
   * Clip speed and preview rate multiply, and the player's range is finite —
   * a 5× clip previewed at 2× is 10×, and at 2.5× it is not playable at all.
   * `availablePreviewRates` filters the buttons rather than letting one be
   * tapped and quietly do something else, which is the only way the timeline
   * and the picture cannot end up counting differently.
   */
  const rates = useMemo(
    () => availablePreviewRates(selectedClip?.speed ?? 1, PREVIEW_RATES),
    [selectedClip?.speed],
  )

  const applyRate = useCallback(
    (rate: number) => {
      setPreviewRate(rate)
      playback.setRate(rate)
    },
    [playback],
  )

  useEffect(() => {
    // A speed edit can make the current preview rate unreachable. Falling back
    // to 1× is visible; leaving a rate the player has silently clamped is not.
    if (!rates.includes(previewRate)) applyRate(1)
  }, [rates, previewRate, applyRate])

  /*
    A bundled music bed, for gates that need sound without a picker.

    Diagnostics only, like the video fixtures beside it and for the same
    reasons: it is an app resource rather than a gallery file, so a check that
    needs audio needs no picker, no permission and captures nothing of anyone's.
    Without it the mix, the fade rebuilds and the mixed export cannot be
    exercised at all on this screen.
  */
  const addMusicFixture = useCallback(() => {
    editor.dispatch({
      type: 'audio/add',
      item: createAudioItem(
        'music',
        { kind: 'uri', uri: 'android.resource://dev.pictor.example/raw/music_a' },
        { duration: 30_000_000 as never, hasAudio: true },
        { start: 0, sourceIn: 0, sourceOut: 16_000_000, gain: 0.6, fadeIn: 1_000_000, fadeOut: 2_000_000 },
      ),
    })
  }, [editor])

  const addFixtures = useCallback(() => {
    editor.transact(() => {
      for (const fixture of FIXTURE_CLIPS) {
        editor.dispatch({
          type: 'clip/add',
          clip: createVideoClip(
            'video',
            { kind: 'uri', uri: fixture.uri },
            { duration: fixture.durationUs },
          ),
        })
      }
    })
  }, [editor])

  /**
   * The rails, with Pictor's own glyphs.
   *
   * Both sets keep the rail's measured geometry — same pitch, same item width —
   * so a shared action does not move between the tap that selects a clip and the
   * tap that acts on it.
   */
  const icon = (node: React.ReactNode) => node

  /**
   * The dial for a preview rate.
   *
   * Below unity reads slow, above unity reads fast, and unity is upright — so a
   * host that offered 0.25× or 4× would still get a sensible needle rather than
   * a glyph chosen from a hard-coded list of three.
   */
  const rateIcon = (rate: number) => {
    if (rate < 1) return <IconRateSlow size={20} color={THEME.text} />
    if (rate > 1) return <IconRateFast size={20} color={THEME.text} />
    return <IconRateNormal size={20} color={THEME.text} />
  }

  /*
    A stable number for "is this the same prepared object as last time".

    Diagnostics only. Object identity is the fact the gate needs — a font
    arriving must produce a *new* entry for the same overlay id, not a mutated
    one — and identity cannot cross the logcat boundary, so it is interned here
    into something that can.
  */
  const entryIds = useRef(new WeakMap<object, number>())
  const entryNext = useRef(1)
  const entryIdentity = (entry: unknown): number | null => {
    if (entry === null || entry === undefined || typeof entry !== 'object') return null
    const seen = entryIds.current.get(entry as object)
    if (seen !== undefined) return seen
    const assigned = entryNext.current
    entryNext.current += 1
    entryIds.current.set(entry as object, assigned)
    return assigned
  }

  /*
    Overlays naming a face that is pending or missing.

    The sheet cannot author these — it refuses to save exactly this state, which
    is the 2a behaviour — but a document can still arrive holding one: written
    on a device where the font existed, opened on one where it does not, or
    opened before a slow face has finished loading. That is the case the
    renderer has to answer for, so the gate imports it directly rather than
    going through the editor.
  */
  const authorGateOverlay = (face: { id: string; family: string }) => {
    // Through the library's constructor, like any other overlay: a diagnostics
    // path that assembled one by hand would be a second implementation of what
    // `createTextOverlay` decides, and would drift from it silently.
    const overlay = {
      ...createTextOverlay({
        text: `via ${face.family}`,
        start: 0,
        durationUs: 5_000_000,
        span: {
          // Authoritative: the renderer must honour this id or refuse, and must
          // never quietly resolve it to a face that happens to work.
          fontId: face.id,
          fontFamily: face.family,
          fontSize: 0.08,
          fontWeight: 700,
        },
      }),
      id: `gate_${face.id}_${project.overlays.length}`,
    }
    editor.dispatch({ type: 'overlay/add', overlay: overlay as never })
  }

  const textGateTools: VideoToolItem[] = TEXT_GATE
    ? [
        // Diagnostics, but still rail items: an entry with no icon renders as
        // a bare rounded rectangle, which is what the reference comparison
        // flagged. They borrow the text glyph rather than inventing artwork.
        {
          id: 'tg-pending',
          label: '·pend',
          icon: icon(<IconText size={20} color={THEME.text} />),
          onPress: () => authorGateOverlay(GATE_DEFERRED),
        },
        {
          id: 'tg-missing',
          label: '·miss',
          icon: icon(<IconText size={20} color={THEME.text} />),
          onPress: () => authorGateOverlay(GATE_REJECTING),
        },
        {
          id: 'tg-release',
          label: '·rel',
          icon: icon(<IconText size={20} color={THEME.text} />),
          onPress: () => {
            releaseDeferredFace()
            console.log('TGRELEASE {}')
          },
        },
        {
          id: 'tg-dump',
          label: '·tg',
          icon: icon(<IconText size={20} color={THEME.text} />),
          onPress: () => {
            const snapshot = textEditing?.catalog.snapshot()
            console.log(
              'TGSTATE ' +
                JSON.stringify({
                  catalogRevision: snapshot?.revision ?? null,
                  storeRevision: textEditing?.fonts.revision ?? null,
                  faces: snapshot
                    ? snapshot.faces.map((f) => ({
                        id: f.id,
                        family: f.family,
                        label: f.label,
                        status: snapshot.status(f.id),
                        cause: textEditing?.fonts.causeOf(f.id) ?? null,
                        resource: textEditing?.fonts.resourceOf(f.id) ?? null,
                      }))
                    : [],
                  overlayIds: project.overlays.map((o) => o.id),
                  overlayData: project.overlays.map((o) => o.data),
                  /*
                    What the renderer actually prepared, per overlay.

                    `prepared` is the identity of the entry itself — a counter
                    the host assigns each distinct object it observes — so the
                    gate can assert that a face arriving *replaces* the entry for
                    the same overlay id rather than merely bumping a number
                    beside it.
                  */
                  rendererRevision,
                  preparedCount: textEditing?.renderer.preparedCount ?? null,
                  layoutCount: textEditing?.renderer.layoutCount ?? null,
                  fontGeneration: textEditing?.renderer.fontGeneration ?? null,
                  prepared: project.overlays.map((o) => ({
                    id: o.id,
                    size: textEditing?.renderer.measuredSize(o.id) ?? null,
                    entry: entryIdentity(textEditing?.renderer.resources()[o.id]),
                    /*
                      The overlay's own `data` reference, interned the same way.

                      Separates two very different faults that look identical
                      from outside: a prepared entry replaced because the
                      document handed the renderer a new `data` object, versus
                      one replaced by the renderer despite being given the same.
                    */
                    dataRef: entryIdentity(o.data),
                    overlayRef: entryIdentity(o),
                  })),
                  selectedOverlayId,
                  /*
                    The clips' own timing, so a text operation can be shown to
                    leave them alone. Project duration staying put is weaker
                    evidence: a trim that shortened one clip and lengthened
                    another would keep the total and still be a defect.
                  */
                  clips: project.clips.map((c) => ({
                    id: c.id,
                    sourceIn: c.sourceIn,
                    sourceOut: c.sourceOut,
                    speed: c.speed,
                  })),
                  /* Overlay timing, for the retime gates. */
                  spans: project.overlays.map((o) => ({
                    id: o.id,
                    start: o.start,
                    duration: o.duration,
                  })),
                  draftOpen: textDraft !== null,
                  draftText: textDraft?.text() ?? null,
                  draftFace: textDraft?.face().id ?? null,
                  draftBlocked: textDraft?.blockedReason() ?? null,
                  draftCanSave: textDraft?.canSave() ?? false,
                }),
            )
          },
        },
      ]
    : []

  const globalTools: VideoToolItem[] = [
    ...textGateTools,
    {
      id: 'add',
      label: picker.pending ? 'Opening…' : 'Add clip',
      icon: icon(<IconClips size={20} color={THEME.text} />),
      disabled: picker.pending,
      onPress: picker.onPress,
    },
    /*
      The way in to the accessible timeline.

      A visible control rather than a hidden affordance: the canvas serves
      anyone who can see and drag it, and this serves everyone else — including
      people who simply find a list easier than a 54 dp track.
    */
    {
      id: 'cliplist',
      label: 'Clips',
      icon: <IconClips size={20} color={THEME.text} />,
      onPress: () => setClipListOpen(true),
    },
    ...(DIAGNOSTICS
      ? [
          { id: 'fixtures', label: 'Fixtures', onPress: addFixtures },
          { id: 'music', label: 'Music', onPress: addMusicFixture },
        ]
      : []),
    // Audio and text are rail placeholders for the same reason the utility rows
    // are: their absence changes the rail's shape, and a shipped editor that
    // grows two icons later looks like a different product. Off, and honest.
    {
      id: 'audio',
      label: 'Audio',
      icon: icon(<IconAudio size={20} color={THEME.text} />),
      disabled: true,
    },
    {
      id: 'text',
      /*
        Context-sensitive, so a selected overlay has a reachable edit action.

        Tapping selected text opens it too, but that gesture is awkward under a
        screen reader — this is the same operation as a labelled control.
      */
      label: selectedTextOverlay ? 'Edit text' : 'Text',
      icon: <IconText size={20} color={THEME.text} />,
      // Waits for the font graph rather than opening an empty picker.
      disabled: textEditing === null,
      onPress: () => openTextSheet(selectedTextOverlay ?? null),
    },
    /*
      Duplicate and delete, reachable by touch.

      They existed only as accessibility actions on a bar, which is a path a
      screen-reader user has and a sighted one does not — the inverse of the
      usual omission, and just as much a missing affordance. They appear only
      with a selection, because both act on one.
    */
    ...(selectedTextOverlay
      ? [
          {
            id: 'text-duplicate',
            label: 'Duplicate',
            icon: icon(<IconText size={20} color={THEME.text} />),
            onPress: () => nudgeTextOverlay(selectedTextOverlay.id, 'duplicate'),
          },
          {
            id: 'text-delete',
            label: 'Delete text',
            icon: icon(<IconDelete size={20} color={THEME.text} />),
            onPress: () => nudgeTextOverlay(selectedTextOverlay.id, 'delete'),
          },
        ]
      : []),
    /*
      One dial per rate, at three needle angles.
      They shared a single gauge glyph before, which made the three
      indistinguishable at a glance — the label was doing all the work. The
      family is deliberately one shape: a rate is a position on a dial, and
      three unrelated drawings would not read as three settings of one control.
    */
    ...rates.map((rate) => ({
      id: `rate-${rate}`,
      label: `${rate}×`,
      icon: icon(rateIcon(rate)),
      selected: rate === previewRate,
      onPress: () => applyRate(rate),
    })),
  ]

  /**
   * The rail for a selected sound.
   *
   * Volume and fades need somewhere visible: a bar at 20% looks exactly like
   * one at 100%, and a fade is not something a bar can show at any useful size.
   * Each control reads its current value, so the rail is also where a person
   * checks what a sound is set to without turning on a screen reader.
   *
   * Every item routes through `adjustAudio`, so these and the accessibility
   * actions and a drag all settle through the same rules.
   */
  const selectedAudio = project.audio.find((a) => a.id === selectedAudioId)
  const audioTools: VideoToolItem[] = selectedAudio
    ? [
        {
          id: 'audio-done',
          label: 'Done',
          icon: icon(<IconClose size={20} color={THEME.text} />),
          onPress: () => setSelectedAudioId(null),
        },
        {
          id: 'volume-down',
          // Short labels: the rail fits about six, and a long one costs a slot.
          label: `${audioGainToPercent(selectedAudio.gain)}%`,
          icon: icon(<IconAudio size={20} color={THEME.text} />),
          onPress: () => adjustAudio(selectedAudio.id, 'volume-down'),
        },
        {
          id: 'volume-up',
          label: 'Louder',
          icon: icon(<IconAudio size={20} color={THEME.text} />),
          onPress: () => adjustAudio(selectedAudio.id, 'volume-up'),
        },
        /*
          One control per fade, cycling through explicit presets.

          A longer/shorter pair was tried first. It put nine items in a rail
          that fits six and pushed Duplicate and Delete off the right-hand edge,
          reachable only by discovering that the rail scrolls — measured on the
          device. The finer steps are still there as accessibility actions,
          where they cost no space.
        */
        {
          id: 'fade-in',
          label: `In ${formatMicros((selectedAudio.fadeIn ?? 0) as never)}`,
          icon: icon(<IconAudio size={20} color={THEME.text} />),
          onPress: () => cycleAudioFade(selectedAudio.id, 'in'),
        },
        {
          id: 'fade-out',
          label: `Out ${formatMicros((selectedAudio.fadeOut ?? 0) as never)}`,
          icon: icon(<IconAudio size={20} color={THEME.text} />),
          onPress: () => cycleAudioFade(selectedAudio.id, 'out'),
        },
        /*
          Delete before Duplicate, deliberately.

          The rail fits six items on the reference device and this is the
          seventh; whichever is last needs a scroll to reach. Losing a sound you
          meant to remove is the worse of the two to hide, and Duplicate remains
          on the bar's accessibility actions either way.
        */
        {
          id: 'audio-delete',
          label: 'Delete',
          icon: icon(<IconClose size={20} color={THEME.text} />),
          onPress: () => adjustAudio(selectedAudio.id, 'delete'),
        },
        {
          id: 'audio-duplicate',
          label: 'Duplicate',
          icon: icon(<IconDuplicate size={20} color={THEME.text} />),
          onPress: () => adjustAudio(selectedAudio.id, 'duplicate'),
        },
      ]
    : []

  const clipTools: VideoToolItem[] = selectedId
    ? [
        {
          id: 'back',
          label: 'Done',
          icon: icon(<IconClose size={20} color={THEME.text} />),
          onPress: () => select([]),
        },
        {
          id: 'split',
          label: 'Split',
          icon: icon(<IconSplit size={20} color={THEME.text} />),
          onPress: () => editor.splitAtPlayhead(),
        },
        {
          id: 'speed',
          label: 'Speed',
          icon: icon(<IconSpeed size={20} color={THEME.text} />),
          onPress: () => setTool('speed'),
        },
        {
          id: 'duplicate',
          label: 'Duplicate',
          icon: icon(<IconDuplicate size={20} color={THEME.text} />),
          onPress: () => editor.duplicate(selectedId),
        },
        ...(project.clips.length > 1
          ? [
              {
                id: 'reorder',
                label: 'Reorder',
                icon: icon(<IconReorder size={20} color={THEME.text} />),
                onPress: () => setTool('reorder'),
              },
            ]
          : []),
        {
          id: 'delete',
          label: 'Delete',
          icon: icon(<IconDelete size={20} color={THEME.text} />),
          onPress: () => editor.remove(selectedId),
        },
      ]
    : []

  return (
    <View
      style={styles.root}
      onLayout={(event) =>
        setSize({
          width: event.nativeEvent.layout.width,
          height: event.nativeEvent.layout.height,
        })
      }
    >
      {size ? (
    <VideoEditorShell
      theme={THEME}
      size={size}
      // The status bar is already accounted for by the container above; what is
      // left is Android's gesture bar, which draws over the window's bottom.
      insets={shellInsets}
      topBar={(rect) => (
        <VideoTopBar
          rect={rect}
          theme={THEME}
          leading={
            <VideoBarAction
              label="Close"
              theme={THEME}
              icon={<IconClose size={18} color={THEME.text} />}
              onPress={() => select([])}
            />
          }
          trailing={
            <VideoBarAction
              label="Next"
              theme={THEME}
              icon={<IconChevronRight size={18} color={THEME.text} />}
              // Off while a job is active, and off with an empty timeline. The
              // session refuses a second start anyway; disabling is what makes
              // the refusal visible rather than a press that does nothing.
              disabled={exportBusy || project.clips.length === 0}
              disabledHint={
                exportBusy ? 'An export is already running' : 'Add a clip to export'
              }
              onPress={startExport}
            />
          }
        />
      )}
      preview={(rect) => (
        <VideoPreviewStage rect={rect} theme={THEME} sourceAspect={sourceAspect}>
          {(fitted: Rect) => (
            <>
              <Preview
                surface={surface as ExternalTextureSurface | undefined}
                frameWidth={frameWidth}
                frameHeight={frameHeight}
                fitted={fitted}
                surfaceGeneration={surfaceGeneration}
                project={project}
                playheadUs={clock.value}
                textEditing={textEditing}
                rendererRevision={rendererRevision}
                overlayDraft={overlayDraft}
                onCounters={DIAGNOSTICS ? setConsumer : undefined}
              />
              {textEditing ? (
                <VideoTextSelectionLayer
                  project={project}
                  playheadUs={playheadForSelection}
                  fitted={fitted}
                  sizeOf={preparedSizeOf}
                  rendererRevision={rendererRevision}
                  selectedId={selectedOverlayId}
                  draft={overlayDraft}
                  onCommitTransform={commitOverlayTransformPatch}
                  onSelect={setSelectedOverlayId}
                  onDeselect={() => setSelectedOverlayId(null)}
                  onEdit={(id) => {
                    const overlay = project.overlays.find((o) => o.id === id)
                    if (overlay) openTextSheet(overlay)
                  }}
                />
              ) : null}
            </>
          )}
        </VideoPreviewStage>
      )}
      transport={(rect) => {
        /*
          Absolute, measured positions rather than a flex row.
          Play is flush left at 56 dp filling the row's height; undo and redo
          are 32 dp anchored from the right at the measured pitch; the readout
          spans the full width and centres its own text. A flex row would
          re-solve when the readout's text changed length — `0:02 / 0:07` and
          `0:28.810 / 0:58.395` are different widths — and nudge the controls
          between the glance and the tap.
        */
        const t = transportLayout(rect)
        return (
          <View style={StyleSheet.absoluteFill}>
            {/* Under the controls, and untouchable, so it cannot take a press. */}
            <View style={[styles.readoutBox, rectStyle(t.readout)]} pointerEvents="none">
              {/*
                Position over duration, except during a trim.
                Measured: the readout switches to the dragged clip's live length
                in the accent colour and ticks down as the handle moves — the
                only number that matters mid-gesture, and it replaces the pair
                rather than joining them.
              */}
              {trimming && selectedClip ? (
                <Text
                  style={[styles.time, styles.timeTrim]}
                  accessibilityLabel="Clip length"
                >
                  {formatMicros(clipDuration(selectedClip))}
                </Text>
              ) : (
                <Text style={styles.time} accessibilityLabel="Position and length">
                  {formatMicros(playheadUs)} / {formatMicros(durationUs)}
                </Text>
              )}
            </View>

            <Glyph
              /*
                The label says why it cannot start.

                There is no `disabledHint` on this control, and a disabled play
                button with no explanation is indistinguishable from a broken
                one. A screen reader reads this; the state is otherwise
                invisible.
              */
              label={
                playback.playing
                  ? 'Pause'
                  : previewAudio.status === 'preparing'
                    ? 'Preparing audio'
                    : previewAudio.status === 'failed'
                      ? 'Music unavailable'
                      : 'Play'
              }
              style={rectStyle(t.play)}
              icon={
                playback.playing ? (
                  <IconPause size={24} color={THEME.text} />
                ) : (
                  <IconPlay size={24} color={THEME.text} />
                )
              }
              disabled={!previewAudio.canPlay && !playback.playing}
              onPress={() => {
                if (playback.playing) {
                  playback.pause()
                  return
                }
                // Refused rather than played without its music. An old or
                // partial mix is never what starts here.
                if (!previewAudio.canPlay) return
                // Replaying from the end is the adapter's decision, not this
                // screen's: `play()` seeks to zero itself when there is nothing
                // left. The playhead is told so the line goes back with it —
                // otherwise it sits at the end until the first poll catches up.
                const intent = playback.play()
                if (intent.seekToUs !== null) clock.set(intent.seekToUs)
              }}
            />
            <Glyph
              label="Undo"
              style={rectStyle(t.undo)}
              // Measured at 32 dp, which is under the 44 dp a finger needs. The
              // icon keeps its size and the target grows around it.
              hitSlop={t.historyHitSlop}
              icon={<IconUndo size={20} color={THEME.text} />}
              disabled={!editor.canUndo}
              onPress={editor.undo}
            />
            <Glyph
              label="Redo"
              style={rectStyle(t.redo)}
              hitSlop={t.historyHitSlop}
              icon={<IconRedo size={20} color={THEME.text} />}
              disabled={!editor.canRedo}
              onPress={editor.redo}
            />
          </View>
        )
      }}
      ruler={(rect) => (
        <VideoTimeRuler
          rect={rect}
          theme={THEME}
          durationUs={durationUs}
          pxPerSecond={pxPerSecond}
          // The same clock the track scrolls from, so the ticks and the clip
          // boundaries cannot disagree.
          playheadValue={clock.value}
          playheadUs={playheadUs}
        />
      )}
      utilityRow={(rect, index) =>
        index === 0 ? (
          project.audio.length > 0 ? (
            /*
              The track replaces the placeholder once there is a sound, exactly
              as the text row does. An empty track would be a row of nothing
              where the `Add audio` affordance used to be.

              Adding more music stays reachable from the selected bar's actions
              and from the tool rail, so the affordance is not lost with the
              placeholder.
            */
            <VideoAudioTrack
              project={project}
              theme={THEME}
              // The live scale, not the constant it starts from — the mistake
              // that has now appeared three times in this component.
              pxPerSecond={pxPerSecond}
              playheadUs={clock.value}
              selectedId={selectedAudioId}
              draft={audioTrackDraft}
              height={rect.height}
              viewportWidth={rect.width}
              onSelect={setSelectedAudioId}
              onCommand={applyAudioCommand}
              onAdjust={adjustAudio}
            />
          ) : (
            <VideoUtilityRow
              rect={rect}
              theme={THEME}
              label={audioPicker.pending ? 'Opening…' : 'Add audio'}
              icon={<IconAudio size={18} color={THEME.text} />}
              disabled={audioPicker.pending || project.clips.length === 0}
              disabledHint={
                project.clips.length === 0
                  ? 'Add a clip before adding music'
                  : 'A picker is already open'
              }
              onPress={audioPicker.onPress}
            />
          )
        ) : textOverlays.length > 0 ? (
          /*
            The track replaces the placeholder once there is something to show.

            An empty track would be a row of nothing where the `Add text`
            affordance used to be — worse than the placeholder, which at least
            says what the row is for.
          */
          /*
            No positioning here: the shell already wraps every utility row in
            its measured rect. Placing it again put the track at twice the row's
            offset — off the bottom of the screen, still in the accessibility
            tree, and reported by the dumper as an invisible child.
          */
          <VideoTextTrack
              project={project}
              theme={THEME}
              /*
                The live scale, not the constant it starts from.

                `pxPerSecond` is state and zooms; the constant is only its
                initial value. A track given the constant would stay at the
                default scale while the clip track zoomed away from it — bars
                still self-consistent, still wrong against the video, which is
                the third time that shape has appeared in this component.
              */
              pxPerSecond={pxPerSecond}
              playheadUs={clock.value}
              selectedId={selectedOverlayId}
              draft={textTrackDraft}
              height={rect.height}
              viewportWidth={rect.width}
              labelOf={(id) => overlayLabel(project, id)}
              onSelect={setSelectedOverlayId}
              onEdit={(id) => {
                const overlay = project.overlays.find((o) => o.id === id)
                if (overlay) openTextSheet(overlay)
              }}
              onNudge={nudgeTextOverlay}
              onCommitSpan={commitTextSpan}
            />
        ) : (
          <VideoUtilityRow
            rect={rect}
            theme={THEME}
            label="Add text"
            icon={<IconText size={18} color={THEME.text} />}
            disabledHint="Text tools are not available yet"
          />
        )
      }
      track={(rect) => (
        // The stationary arena bounds, outside the detector and outside anything
        // the timeline transforms. Its origin is a property of the layout, not of
        // the scroll — measuring a node inside the translated track gives an
        // origin that moves with the content, and subtracting that from an
        // absolute coordinate cancels the very offset being measured.
        <Animated.View ref={gestures.viewportRef} style={StyleSheet.absoluteFill}>
        <GestureDetector gesture={gestures.gesture}>
          <Animated.View
            style={StyleSheet.absoluteFill}
            collapsable={false}
            onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
          >
            <VideoCenteredTimeline
              onClipAction={onClipAction}
              trim={gestures.trim}
              trimStrip={gestures.trimStrip}
              rect={rect}
              pxPerSecond={pxPerSecond}
              playheadUs={playheadUs}
              playheadValue={clock.value}
              provider={provider}
              theme={THEME}
              handleRects={drawnHandles}
              // Behind the flag with everything else. The release presentation
              // has no magenta line and no overlay.
              showHandleProbe={DIAGNOSTICS}
            />
          </Animated.View>
        </GestureDetector>
        </Animated.View>
      )}
      rail={(rect) =>
        tool === 'speed' ? (
          <VideoSpeedBand rect={rect} theme={THEME} onClose={() => setTool('none')} />
        ) : (
          <VideoToolRail
            rect={rect}
            theme={THEME}
            /*
              A selected sound takes the rail. Clip selection and audio
              selection are separate slots, so the order here is the tie-break:
              the thing most recently chosen on the audio track wins, and
              `Done` returns to whatever the clip selection was.
            */
            items={
              selectedAudio ? audioTools : selectedId ? clipTools : globalTools
            }
          />
        )
      }
    >
      {/*
        Above the track, not inside it.
        It began as a child of the `track` slot, which put it inside the
        `GestureDetector` — and Gesture Handler's pan, which knows nothing about
        a plain `Pressable` in its subtree, took every touch. The button was
        exactly where `uiautomator` said it was, reported enabled, and did
        nothing when tapped at its own centre: a control can be present,
        correctly placed and completely unreachable.
        Rendering it as a sibling of the shell's regions removes it from that
        subtree entirely, which is a structural fix rather than a priority
        negotiation between two gesture systems.
      */}
      {shellLayout ? (
        <View
          pointerEvents="box-none"
          style={[
            styles.addMedia,
            { top: shellLayout.track.y + 3, right: 0, width: ADD_MEDIA.size },
          ]}
        >
          <VideoAddMediaButton
            theme={THEME}
            pending={picker.pending}
            onPress={picker.onPress}
            accessibilityLabel="Add media"
          />
        </View>
      ) : null}

      {DIAGNOSTICS ? (
        <DiagnosticsOverlay
          counters={gestures.counters}
          probe={gestures.probe}
          drawnHandles={drawnHandles}
          playhead={clock.value}
          canUndo={editor.canUndo}
          canRedo={editor.canRedo}
          selected={selection.length}
          surfaceGeneration={surfaceGeneration}
          surfaceError={surfaceError}
          consumer={consumer}
          renders={renders.current}
          rendersPerSecond={rendersPerSecond}
          jsIdentity={jsIdentity}
          playback={playback}
          pxPerSecond={pxPerSecond}
        />
      ) : null}

      {pickerError ? (
        <View style={styles.error} pointerEvents="none">
          <Text style={styles.errorText}>{pickerError}</Text>
        </View>
      ) : null}

      {exportState.phase !== 'idle' ? (
        <View style={styles.exportSheet} pointerEvents="box-none">
          <VideoExportSheet
            state={exportState}
            theme={THEME}
            onCancel={() => exportSession.cancel()}
            onRetry={() => exportSession.retry(project)}
            onDone={() => exportSession.dismiss()}
            onSave={() => exportSession.save()}
            onCancelSave={() => exportSession.cancelSave()}
            onShare={() => exportSession.share()}
          />
        </View>
      ) : null}

      {tool === 'reorder' ? (
        <View style={StyleSheet.absoluteFill}>
          <VideoReorderSheet
            theme={THEME}
            provider={provider}
            onDone={() => setTool('none')}
          />
        </View>
      ) : null}
    </VideoEditorShell>
      ) : null}
      {/*
        Its own window, so the editor behind it leaves the accessibility tree
        without leaving the screen — the player and its surface are untouched.
      */}
      {/*
        The sheet reads the draft; the draft is the only state.

        `textDraftTick` is in the dependency list of nothing — it exists to make
        React look at the draft again after a keystroke or a font arriving. The
        sheet itself stays presentational, so no path through it can commit.
      */}
      <VideoTextSheet
        visible={textDraft !== null}
        theme={THEME}
        editing={textDraftEditing}
        text={textDraft?.text() ?? ''}
        faces={textFaces}
        selectedFaceId={textDraft?.face().id ?? ''}
        fontSize={textDraftData?.spans[0]?.fontSize ?? 0.08}
        color={textDraftData?.spans[0]?.color ?? '#ffffff'}
        align={textDraftData?.align ?? 'center'}
        maxWidth={textDraftData?.maxWidth ?? 0.8}
        hasFill={Boolean(textDraftData?.fill)}
        hasStroke={Boolean(textDraftData?.stroke)}
        hasShadow={Boolean(textDraftData?.shadow)}
        blockedReason={textDraft?.blockedReason() ?? null}
        canSave={textDraft?.canSave() ?? false}
        onChangeText={(next) => textDraft?.setText(next)}
        onSelectFace={(id) => textDraft?.setFace(id)}
        onChangeSize={(next) => textDraft?.setSize(next)}
        onChangeColor={(next) => textDraft?.setColor(next)}
        onChangeAlign={(next) => textDraft?.setAlign(next)}
        onChangeMaxWidth={(next) => textDraft?.setMaxWidth(next)}
        onToggleFill={(on) =>
          textDraft?.setDecoration({
            fill: on ? { color: '#000000', radius: 8, padding: 8, mode: 'perLine' } : null,
          })
        }
        onToggleStroke={(on) =>
          textDraft?.setDecoration({ stroke: on ? { color: '#000000', width: 0.004 } : null })
        }
        onToggleShadow={(on) =>
          textDraft?.setDecoration({
            shadow: on ? { color: '#000000aa', blur: 0.006, dx: 0, dy: 0.004 } : null,
          })
        }
        onSave={saveTextSheet}
        onCancel={cancelTextSheet}
        returnFocusRef={textRailRef}
      />

      <VideoClipList
        visible={clipListOpen}
        theme={THEME}
        onAction={onClipAction}
        visibleClipIds={project.clips.map((c) => c.id)}
        openControlRef={openListRef}
        onClose={() => setClipListOpen(false)}
      />
    </View>
  )
}

/**
 * The composition. The only place this screen touches Skia.
 *
 * Opaque, and nothing is layered over it: a transparent Skia canvas is backed by
 * a TextureView whose own `SurfaceTexture` RNSkia then updates once per rendered
 * frame from an unattached thread. Overlays belong inside this canvas.
 */
function Preview(props: {
  surface?: ExternalTextureSurface
  frameWidth: number
  frameHeight: number
  fitted: Rect
  surfaceGeneration: number
  /** Handed to the driver, which resolves a scene from it per latched frame. */
  project: VideoProject
  /** Project time on the UI runtime. */
  playheadUs: SharedValue<number>
  /** The host's text graph, or `null` while it is being built. */
  textEditing: TextEditing | null
  /**
   * The renderer's own revision, so a font arrival re-reads `resources()`.
   *
   * `resources()` returns a new record each time `prepare` changes anything,
   * but nothing about React's render would otherwise know that happened.
   */
  rendererRevision: number
  /** The live gesture placement, handed to the resolver. */
  overlayDraft: SharedValue<OverlayTransformDraft | null>
  onCounters?: (counters: ConsumerCounters) => void
}) {
  const { fitted } = props
  const {
    image,
    transform,
    timestampUs,
    windowIndex,
    displayTicks,
    frames,
    idleTicks,
    idleNoPending,
    idleGenerationMismatch,
    idleInactive,
    idleNoSurface,
    latchAttempted,
    arms,
    observedBackingId,
    observedFactoryCount,
    observedMutationSeq,
    observedMutationThread,
    observedReadThread,
    observedControllerId,
    observedPendingId,
    observedGeneration,
    disagreements,
    probeRequests,
    probeTakes,
    probeStamp,
    heldForSchedule,
    scheduleRejected,
  } = useExternalTexture(props.surface, {
      width: props.frameWidth,
      height: props.frameHeight,
      displayWidth: Math.round(fitted.width),
      displayHeight: Math.round(fitted.height),
    surfaceGeneration: props.surfaceGeneration,
  })
  /*
    One composition path, per invariant 1.

    This used to be a `<Group transform>` wrapping an `<Image fit="fill">`, which
    made the example screen the definition of what a Pictor video frame looks
    like — so an exporter would have had nothing to share and would have become a
    second renderer that merely agreed with this one on the easy cases.

    `composeVideoFrame` is now that definition, and preview reaches it through
    `useComposedVideoFrame`. An exporter calls the same function against its own
    canvas. The target differs; the drawing does not.
  */
  // Re-read whenever the renderer says it prepared something new. The revision
  // is not read in the body for the same reason as above: it is the signal, not
  // the value.
  const overlayResources = useMemo(
    () => props.textEditing?.renderer.resources() ?? {},
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.textEditing, props.rendererRevision],
  )
  const { picture, recordings, reuses, holds } = useComposedVideoFrame({
    width: fitted.width,
    height: fitted.height,
    image,
    transform,
    timestampUs,
    windowIndex,
    project: props.project,
    playheadUs: props.playheadUs,
    background: THEME.background ?? '#000000',
    surfaceGeneration: props.surfaceGeneration,
    /*
      The host's own renderer and the resources it prepared.

      `@pictor-sdk/video-skia` never looks inside either: it finds the renderer that
      claims `'text'` and hands back the resource the scene named. That is what
      keeps the text renderer opt-in and this screen's choice.
    */
    overlayRenderers: props.textEditing?.overlays,
    overlayResources: overlayResources,
    overlayDraft: props.overlayDraft,
  })
  // Published in an effect, not during render. Calling a parent's setState while
  // rendering is a side effect in render: React recovers by re-rendering the
  // whole root synchronously and warns each time, which is a diagnostics overlay
  // degrading the thing it is measuring.
  const { onCounters } = props
  useEffect(() => {
    const published: ConsumerCounters = {
      displayTicks,
      frames,
      idleTicks,
      idleNoPending,
      idleGenerationMismatch,
      idleInactive,
      idleNoSurface,
      latchAttempted,
      arms,
      recordings,
      reuses,
      holds,
      observedBackingId,
      observedFactoryCount,
      observedMutationSeq,
      observedMutationThread,
      observedReadThread,
      observedControllerId,
      observedPendingId,
      observedGeneration,
      disagreements,
      probeRequests,
      probeTakes,
      probeStamp,
      heldForSchedule,
      scheduleRejected,
    }
    consumerCounters.current = published
    onCounters?.(published)
  }, [
    onCounters,
    displayTicks,
    frames,
    idleTicks,
    idleNoPending,
    idleGenerationMismatch,
    idleInactive,
    idleNoSurface,
    latchAttempted,
    arms,
    recordings,
    reuses,
    holds,
    observedBackingId,
    observedFactoryCount,
    observedMutationSeq,
    observedMutationThread,
    observedReadThread,
    observedControllerId,
    observedPendingId,
    observedGeneration,
    disagreements,
    probeRequests,
    probeTakes,
    probeStamp,
    heldForSchedule,
    scheduleRejected,
  ])
  return (
    <Canvas
      style={{
        position: 'absolute',
        left: fitted.x,
        top: fitted.y,
        width: fitted.width,
        height: fitted.height,
      }}
      opaque
    >
      <Picture picture={picture} />
    </Canvas>
  )
}

/**
 * A control that is 44 dp to a finger and its measured size to the eye.
 *
 * The touch target is the padding, not the layout: the glyph keeps the size the
 * reference gave it and the region around it is what grew.
 */
function Glyph(props: {
  label: string
  /** Absolute placement, from the measured transport layout. */
  style?: StyleProp<ViewStyle>
  /** Extra hit area per side, for controls smaller than 44 dp. */
  hitSlop?: number
  /** Pictor's own vector glyph. Preferred over `mark`. */
  icon?: React.ReactNode
  /** A character, for the few places a shape would be less clear than a symbol. */
  mark?: string
  size?: number
  disabled?: boolean
  onPress?: () => void
}) {
  return (
    <Pressable
      accessibilityLabel={props.label}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      hitSlop={props.hitSlop ?? 8}
      onPress={props.onPress}
      style={[styles.target, props.style, props.disabled ? styles.dim : null]}
    >
      {props.icon ?? (
        <Text style={[styles.glyph, props.size ? { fontSize: props.size } : null]}>
          {props.mark}
        </Text>
      )}
    </Pressable>
  )
}

/**
 * Everything a gesture pass needs to read off one screen.
 *
 * Gesture recognitions, history, the playhead, the Media3 window and the latch
 * counters, sampled together on one timer so the numbers on a given frame of a
 * screen recording describe the same instant. Correlating a video against
 * separately-sampled sources is how a tap that registered as a scrub gets
 * mistaken for a scrub that seeked wrongly.
 *
 * Reads shared values rather than deriving from them, so the overlay cannot
 * cause the renders it exists to diagnose — and it costs four renders a second
 * while it is on, which is why it is off.
 */
function DiagnosticsOverlay(props: {
  counters: TimelineGestureCounters
  probe: TimelineGestureProbe
  drawnHandles: { value: { contentX: number; width: number }[] }
  playhead: { value: number }
  canUndo: boolean
  canRedo: boolean
  selected: number
  surfaceGeneration: number
  surfaceError: string
  consumer: ConsumerCounters | null
  /** Component-body render count and rate. Measured, never inferred. */
  renders: number
  rendersPerSecond: number
  /** The same probe, read on the JS thread. */
  jsIdentity: SlotIdentity | null
  playback: { lastSeek: { globalUs: number; windowIndex: number; localUs: number } | null }
  pxPerSecond: number
}) {
  const [lines, setLines] = useState<string[]>([])
  useEffect(() => {
    const id = setInterval(() => {
      const c = props.counters
      const p = props.probe
      const m = Media3.state()
      setLines([
        `tap ${c.taps.value}  scrub ${c.scrubStarts.value}/${c.scrubEnds.value}  ` +
          `trim ${c.trimStarts.value}/${c.trimEnds.value}  ` +
          `pinch ${c.pinchStarts.value}/${c.pinchEnds.value}  ?${c.unrecognised.value}`,
        `head ${(props.playhead.value / 1000).toFixed(0)}ms  sel ${props.selected}  ` +
          `undo ${props.canUndo ? 'Y' : 'n'}${props.canRedo ? 'R' : ''}`,
        // One namespace: `create()` returns what `VideoSurface.register` got
        // from `SurfaceAttachment.surfaceLive()`, and `liveSurfaceGeneration`
        // *is* `SurfaceAttachment.live`. So these three must agree once a
        // player exists, and `att` trailing `live` means the player is
        // rendering into a surface nobody is watching.
        `surf hook${props.surfaceGeneration} live${m.liveSurfaceGeneration} att${m.attachedSurfaceGeneration}` +
          (props.surfaceGeneration !== m.liveSurfaceGeneration && m.liveSurfaceGeneration > 0
            ? ' MISMATCH'
            : '') +
          (props.surfaceError ? ` ERR ${props.surfaceError}` : ''),
        // What the app actually asked for, beside what the player reports. A
        // player at an unexpected position is either being sent the wrong thing
        // or mishandling the right thing, and only this tells them apart.
        props.playback.lastSeek
          ? `seek g${(props.playback.lastSeek.globalUs / 1000).toFixed(0)} → ` +
            `w${props.playback.lastSeek.windowIndex}@` +
            `${(props.playback.lastSeek.localUs / 1000).toFixed(0)}ms`
          : 'seek —',
        `win ${m.windowIndex}/${m.windowCount} @${(m.windowPositionUs / 1000).toFixed(0)}ms  ` +
          `state ${m.playbackState}${m.playing ? ' play' : ''}${m.buffering ? ' buf' : ''}`,
        // Scale and rate, kept apart on purpose: a pinch may move the first and
        // must never move the second. `req` beside `eff` says whether a ceiling
        // was selected or merely reached, and `stale` catches a window index
        // with no speed behind it.
        `scale ${num(props.pxPerSecond).toFixed(1)}px/s  ` +
          `rate req ${num(m.requestedRate).toFixed(2)} eff ${num(m.effectiveRate).toFixed(2)} ` +
          `clamp ${num(m.rateConstrained)} stale ${num(m.staleWindowSpeeds)} ` +
          `spd ${num(m.windowSpeedCount)}`,
        // Which declared fields the native side did not send. Empty is healthy;
        // anything listed is a field the type promises and the device does not
        // have, which is the shape that killed the app.
        (() => {
          const absent = [
            'requestedRate',
            'effectiveRate',
            'rateConstrained',
            'staleWindowSpeeds',
            'windowSpeedCount',
            'pendingDepth',
            'pendingGeneration',
            'controllerId',
            'pendingId',
          ].filter((key) => typeof (m as unknown as Record<string, unknown>)[key] !== 'number')
          if (absent.length > 0) {
            // The arriving type, not just the absence. "undefined" is a field
            // the bridge dropped; anything else is a field it converted to
            // something a diagnostic cannot format.
            console.log(
              `[pictor.state] missing ${absent
                .map((k) => `${k}=${typeof (m as unknown as Record<string, unknown>)[k]}`)
                .join(' ')}`,
            )
          }
          return absent.length === 0
            ? `state ${Object.keys(m).length} keys, all present`
            : `state MISSING ${absent.join(',')}`
        })(),
        // The consumer half. `disp` is the UI frame callback's own heartbeat and
        // `used` the ticks that found a frame; `idle` is the rest, which is most
        // of them and entirely normal.
        // React renders, counted in the component body. Deliberately beside the
        // UI-thread tick count, because the whole design is that the second
        // moves without the first.
        `react ${props.renders} renders  ${num(props.rendersPerSecond).toFixed(1)}/s`,
        props.consumer
          ? `disp ${props.consumer.displayTicks.value} try ${props.consumer.latchAttempted.value} ` +
            `used ${props.consumer.frames.value} arms ${props.consumer.arms.value}` +
            ` | rec ${props.consumer.recordings.value} reuse ${props.consumer.reuses.value}` +
            ` hold ${props.consumer.holds.value}`
          : 'disp — (no canvas)',
        // Why a tick did nothing. `gen` must stay zero: a frame pending for a
        // generation the consumer is not asking about is one nobody will ever
        // take, and under a single idle count it is indistinguishable from
        // "nothing arrived".
        props.consumer
          ? `idle ${props.consumer.idleTicks.value} = none ${props.consumer.idleNoPending.value} ` +
            `gen ${props.consumer.idleGenerationMismatch.value} ` +
            `off ${props.consumer.idleInactive.value} ` +
            `nosurf ${props.consumer.idleNoSurface.value}`
          : 'idle —',
        // The invariant, checked on screen rather than inferred: every display
        // tick either attempted a latch or recorded exactly one idle reason.
        // Identity, recorded by the worklet, against the producer's own. Equal
        // ids mean the two halves are holding the same object; unequal means a
        // stale closure, which no count of ticks can reveal because a stale
        // object answers every question consistently and wrongly.
        // The identity probe, both runtimes on one line. `ui` is what the frame
        // callback resolved through; `js` is what this thread sees of the same
        // slot. Façade addresses may legitimately differ — a clone is harmless —
        // but the **backing** address must match, and `fac` above 1 means a
        // second host object was constructed and the two halves are looking at
        // different state.
        props.consumer && props.jsIdentity
          ? `ui f${props.consumer.observedBackingId.value} g${props.consumer.observedGeneration.value} ` +
            `| js f${props.jsIdentity.backingId} g${props.jsIdentity.generation} ` +
            `fac${props.jsIdentity.factoryCount} seq${props.jsIdentity.mutationSeq}`
          : 'ids —',
        props.consumer && props.jsIdentity
          ? props.consumer.observedBackingId.value === props.jsIdentity.backingId
            ? 'backing MATCH'
            : 'backing SPLIT — two states'
          : 'backing —',
        props.consumer
          ? `ctrl ${props.consumer.observedControllerId.value}/${m.controllerId} ` +
            `pend ${props.consumer.observedPendingId.value}/${m.pendingId} ` +
            // Which thread wrote last, and which read. Different read threads
            // with one backing address is the healthy case.
            `thr w${props.consumer.observedMutationThread.value}` +
            `r${props.consumer.observedReadThread.value}`
          : 'ctrl —',
        props.consumer
          ? (props.consumer.latchAttempted.value + props.consumer.idleTicks.value ===
            props.consumer.displayTicks.value
              ? 'inv ok'
              : 'inv BROKEN: ticks unaccounted') +
            (props.consumer.disagreements.value > 0
              ? `  DISAGREE ${props.consumer.disagreements.value}`
              : '') +
            (props.consumer.observedControllerId.value > 0 &&
            m.controllerId > 0 &&
            props.consumer.observedControllerId.value !== m.controllerId
              ? '  STALE OBJECT'
              : '')
          : 'inv —',
        // The producer half. `avail` is onFrameAvailable; `offer` is Media3
        // announcing a frame. If avail rises while disp is flat the consumer
        // died; if disp rises while avail is flat, the listener did.
        `avail ${m.framesAvailable} offer ${m.framesOffered} orph ${m.orphaned} ` +
          `pend ${m.pendingDepth}@g${m.pendingGeneration}` +
          `${m.framesRejected ? ` rej ${m.framesRejected}` : ''}`,
        `latch ${m.updatesSucceeded}/${m.updatesAttempted} skip ${m.updatesSkipped} ` +
          `fail ${m.updatesFailed} miss ${m.missedLatches}`,
        // Classification inputs from the last touch-down, as the worklet saw
        // them. `down` is where the finger landed, `content` the same point in
        // the track's own coordinates, and the two rects are where the selected
        // clip's handles are. If `down` sits inside a rect and the mode is not
        // trim, the fault is in the arena; if it does not, the fault is in the
        // rects.
        // The last completed gesture, not the current one: preserved on
        // release so a classification can be read after the finger has gone.
        p.activations.value === 0
          ? 'touch — (no gesture yet)'
          : `#${p.activations.value} abs ${p.absoluteX.value.toFixed(0)} ` +
            `orig ${p.originX.value.toFixed(0)} hit ${p.hitX.value.toFixed(0)} ` +
            `shift ${p.translateX.value.toFixed(0)} → ${p.chosen.value}` +
            // The two failures this line exists to name. `HIT ZERO` is a touch
            // away from the origin still resolving to zero; `ORIG MOVES` is the
            // origin tracking the content instead of the viewport, which is
            // what measuring a transformed node looks like.
            (p.hitX.value === 0 && p.absoluteX.value !== 0 ? '  HIT ZERO' : '') +
            (Math.abs(p.originX.value - p.translateX.value) < 1 && p.translateX.value > 1
              ? '  ORIG MOVES'
              : ''),
        p.activations.value === 0
          ? `handles ${props.drawnHandles.value.length} drawn (no gesture yet)`
          : p.handleCount.value === 0
            ? `handles 0 at activation (${props.drawnHandles.value.length} drawn now)`
            : `handles L[${p.startHandle.value.left.toFixed(0)}..${p.startHandle.value.right.toFixed(0)}] ` +
              `R[${p.endHandle.value.left.toFixed(0)}..${p.endHandle.value.right.toFixed(0)}]`,
        // The right handle, and whether the arena is holding the very objects
        // the renderer painted from. `same 2` is both entries by identity;
        // anything less is a copy boundary, whatever the coordinates say.
        p.activations.value === 0
          ? 'R —'
          : `R drawn[${p.drawnEnd.value.left.toFixed(0)}..${p.drawnEnd.value.right.toFixed(0)}]` +
            `#${p.drawnEnd.value.seq} arena[${p.arenaEnd.value.left.toFixed(0)}..` +
            `${p.arenaEnd.value.right.toFixed(0)}]#${p.arenaEnd.value.seq} ` +
            `Δ${(p.arenaEnd.value.left - p.drawnEnd.value.left).toFixed(0)}  ` +
            `same ${p.identical.value}`,
        m.errorCount > 0
          ? `ERR ${m.errorCount} ${m.errorCode} ${m.errorMessage}`.slice(0, 70)
          : `seeks ${m.seeksAccepted}/${m.seeksRequested}  seams ${m.transitions}`,
      ])
    }, 250)
    return () => clearInterval(id)
  }, [props])
  return (
    <View style={styles.counters} pointerEvents="none">
      {/*
        Labelled on screen because a diagnostic APK and a normal one are
        otherwise indistinguishable, and a measurement taken from the wrong
        build is worse than no measurement.
      */}
      <Text style={styles.countersBanner}>DIAGNOSTIC BUILD — not for release</Text>
      {lines.map((line, index) => (
        <Text key={index} style={styles.countersText}>
          {line}
        </Text>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  counters: {
    position: 'absolute',
    left: 8,
    right: 8,
    top: 56,
    backgroundColor: '#0009',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  countersText: { color: '#8f8', fontSize: 10, fontVariant: ['tabular-nums'] },
  countersBanner: { color: '#fc6', fontSize: 10, fontWeight: '700', marginBottom: 2 },
  exportSheet: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 24,
  },
  error: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 8,
    backgroundColor: '#3a1216',
    borderRadius: 8,
    padding: 8,
  },
  errorText: { color: '#ffb4b4', fontSize: 12 },
  /**
   * Absolutely placed by `transportLayout`, so a control's position is a
   * measured number rather than the result of its neighbours' widths.
   */
  target: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  readoutBox: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  glyph: { color: THEME.text, fontSize: 16 },
  dim: { opacity: EMPHASIS.disabled },
  time: { color: THEME.text, ...TYPE.readout, textAlign: 'center' },
  /** The accent the reference uses for a live trim length. */
  timeTrim: { color: THEME.clipSelected, fontVariant: ['tabular-nums'] },
  /**
   * Measured at 363,645 within a track band that starts at y 642 — so the
   * button is 3 dp down from the track's top and 48 from its right edge.
   */
  /**
   * Flush with the row's right edge, as measured: 363 + 48 = 411.
   *
   * It was in a 56 dp box that centred a 48 dp button, which left it 3.4 dp
   * short of the edge — visible only once every other row was in the right
   * place.
   */
  addMedia: { position: 'absolute', alignItems: 'center' },
})
