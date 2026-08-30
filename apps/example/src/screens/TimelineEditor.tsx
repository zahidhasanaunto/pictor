/**
 * The multi-clip timeline editor, composed from public API only.
 *
 * This screen does three things and nothing else: acquire media from the host
 * platform, normalise it into Pictor's shape, and compose the published
 * components. There is no timeline geometry here, no Media3 call, no gesture
 * handler, no history bookkeeping and no thumbnail decoding — all of that is in
 * the packages, which is the point. If any of it had to be written here, the
 * public API would be incomplete.
 *
 * The custom theme and the `renderClip` override are the demonstration that the
 * default UI is optional: a host replaces one piece without giving up
 * transactions, snapping or the strip.
 */
import {
  createVideoClip,
  createVideoProject,
  formatMicros,
  MICROS_PER_SECOND,
  useVideoEditor,
  useVideoPlayhead,
  useVideoProject,
  VideoProvider,
  type MediaMetadata,
} from '@pictor/video-core'
import {
  AndroidVideoPlayer,
  createAndroidThumbnailProvider,
  thumbnailCounters,
  useMedia3Playback,
} from '@pictor/video-android'
import { useExternalTexture, type ExternalTextureSurface } from '@pictor/video-skia'
import {
  VideoThumbnailStrip,
  VideoTimeline,
  VideoTransport,
  type TimelineTheme,
} from '@pictor/video-ui'
import { Canvas, Group, Image as SkiaImage } from '@shopify/react-native-skia'
import * as ImagePicker from 'expo-image-picker'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { runOnUI, useSharedValue } from 'react-native-reanimated'

/** A host's own palette, to show the components take one. */
const THEME: TimelineTheme = {
  background: '#0d1117',
  clip: '#1f2933',
  clipSelected: '#2f6f4f',
  clipBorder: '#30363d',
  playhead: '#ffcc66',
  handle: '#ffcc66',
  text: '#adbac7',
}

const STAGE = { width: 236, height: 420 }
const PREVIEW_FRAME = { width: 1080, height: 1920 }

/** Fixtures, so the screen is usable without granting gallery access. */
const FIXTURES = [
  // Quadrant fixtures: TL red, TR teal, BL navy, BR sand, each labelled. Any
  // orientation error is unmistakable rather than a matter of interpretation.
  { uri: 'android.resource://dev.pictor.example/raw/quad0', durationUs: 6 * MICROS_PER_SECOND },
  { uri: 'android.resource://dev.pictor.example/raw/quad90', durationUs: 6 * MICROS_PER_SECOND },
  { uri: 'android.resource://dev.pictor.example/raw/quad180', durationUs: 6 * MICROS_PER_SECOND },
  { uri: 'android.resource://dev.pictor.example/raw/quad270', durationUs: 6 * MICROS_PER_SECOND },
  {
    uri: 'android.resource://dev.pictor.example/raw/clipodd',
    durationUs: 10 * MICROS_PER_SECOND,
  },
  { uri: 'android.resource://dev.pictor.example/raw/clipa', durationUs: 10 * MICROS_PER_SECOND },
  {
    uri: 'android.resource://dev.pictor.example/raw/cliplandscape',
    durationUs: 10 * MICROS_PER_SECOND,
  },
  { uri: 'android.resource://dev.pictor.example/raw/cliplong', durationUs: 300 * MICROS_PER_SECOND },
]

/**
 * A remote clip, served from a controlled endpoint over `adb reverse`.
 *
 * Exercises the network path — thumbnails, playback, seeking and failure —
 * without depending on the public internet, and lets the server be stopped on
 * purpose.
 */
const REMOTE_FIXTURE = {
  uri: 'http://127.0.0.1:8099/cliplandscape.mp4',
  durationUs: 10 * MICROS_PER_SECOND,
}

export function TimelineEditor() {
  return (
    <VideoProvider initialProject={createVideoProject()}>
      <Editor />
    </VideoProvider>
  )
}

function Editor() {
  /**
   * How often React re-renders this screen.
   *
   * The invariant the video path is built on is that a displayed frame never
   * costs a React render: frames reach the texture on the UI runtime and Skia
   * composes them there. If this tracks the frame rate, that has been broken —
   * and the symptom would be jank, not an error, so it needs counting rather
   * than assuming. Incremented in the body, so it counts renders and not
   * effects.
   */
  const renders = useRef(0)
  renders.current += 1
  const [rendersPerSecond, setRendersPerSecond] = useState(0)

  const project = useVideoProject()
  const editor = useVideoEditor()
  const [playheadUs, seek] = useVideoPlayhead()
  const [status, setStatus] = useState('idle')

  // Created once, released on unmount. The provider is injected into the
  // timeline rather than constructed by it — that is what keeps @pictor/video-ui
  // free of native code.
  const provider = useMemo(() => createAndroidThumbnailProvider(), [])
  useEffect(() => () => provider.release(), [provider])

  const [surface, setSurface] = useState<ExternalTextureSurface | undefined>(undefined)
  const textureId = useSharedValue(0)

  const playback = useMedia3Playback({
    project,
    playheadUs,
    onPositionUs: seek,
    enabled: surface !== undefined,
  })

  const frameWidth = playback.state?.width || PREVIEW_FRAME.width
  const frameHeight = playback.state?.height || PREVIEW_FRAME.height
  const scale = Math.min(STAGE.width / frameWidth, STAGE.height / frameHeight)
  const fitWidth = Math.round(frameWidth * scale)
  const fitHeight = Math.round(frameHeight * scale)
  const fitX = Math.round((STAGE.width - fitWidth) / 2)
  const fitY = Math.round((STAGE.height - fitHeight) / 2)

  const { image, transform, timestampUs, frames } = useExternalTexture(surface, {
    width: frameWidth,
    height: frameHeight,
    displayWidth: fitWidth,
    displayHeight: fitHeight,
  })

  /** The one native step a host must take: publish the presentation surface. */
  const createSurface = useCallback(() => {
    if (!AndroidVideoPlayer.installVideoSurface()) {
      setStatus('installVideoSurface failed')
      return
    }
    const published = (globalThis as unknown as { __pictorVideoSurface?: ExternalTextureSurface })
      .__pictorVideoSurface
    if (!published) {
      setStatus('__pictorVideoSurface missing')
      return
    }
    runOnUI(() => {
      'worklet'
      const created = (
        published as unknown as {
          create: (w: number, h: number) => { textureId: number; ok: boolean }
        }
      ).create(PREVIEW_FRAME.width, PREVIEW_FRAME.height)
      textureId.value = created.textureId
    })()
    setSurface(published)
    setStatus('surface ready')
  }, [textureId])

  /**
   * Normalisation: the host's media descriptor becomes Pictor's.
   *
   * Every adapter expects `{ kind: 'uri', uri }` and says so loudly when it does
   * not get it. Doing this once, here, is the host's job — the packages do not
   * guess at a platform's asset shapes.
   */
  const addClip = useCallback(
    (uri: string, metadata: MediaMetadata) => {
      editor.transact(() => {
        editor.dispatch({
          type: 'clip/add',
          clip: createVideoClip('video', { kind: 'uri', uri }, metadata),
        })
      })
    },
    [editor],
  )

  /**
   * What a picked URI is, without saying which one.
   *
   * Scheme, MIME and length only. A picker URI embeds an id and sometimes a
   * display name, and neither belongs in a log, a screenshot or a bug report —
   * the shape is what matters for diagnosis, not the identity.
   */
  const describeUri = useCallback((uri: string, mime?: string | null) => {
    const scheme = uri.slice(0, Math.max(0, uri.indexOf(':')))
    const authority = uri.replace(/^[a-z]+:\/\//i, '').split('/')[0] ?? ''
    return `${scheme}://${authority} · ${mime ?? 'mime?'} · ${uri.length} chars`
  }, [])

  const pick = useCallback(async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['videos'],
      allowsMultipleSelection: true,
      selectionLimit: 8,
    })
    if (result.canceled) return
    const shapes = result.assets.map((a) => describeUri(a.uri, a.mimeType))
    setStatus(shapes.join(' | '))
    editor.transact(() => {
      for (const asset of result.assets) {
        editor.dispatch({
          type: 'clip/add',
          clip: createVideoClip(
            'video',
            { kind: 'uri', uri: asset.uri },
            {
              duration: asset.duration ? Math.round(asset.duration * 1000) : undefined,
              size:
                asset.width && asset.height
                  ? { width: asset.width, height: asset.height }
                  : undefined,
            },
          ),
        })
      }
    })
  }, [editor, describeUri])

  // Throttled read of the renderer's own counters, to tell "the frame never
  // arrived" apart from "the frame arrived and was not painted".
  const [rendered, setRendered] = useState({ ptsUs: 0, frames: 0 })
  /**
   * Engineering counters, off by default.
   *
   * The matrix readout earned its place while orientation was being diagnosed
   * and has no business in an editor. It stays reachable — the next texture
   * question will want it — behind an explicit switch rather than on screen.
   */
  const [diagnostics, setDiagnostics] = useState(false)
  const [matrix, setMatrix] = useState<number[]>([])
  const rendersAtLastTick = useRef(0)
  const [thumbs, setThumbs] = useState({
    decoded: 0,
    cancelled: 0,
    failed: 0,
    running: 0,
    retrievers: 0,
  })
  useEffect(() => {
    const id = setInterval(() => {
      setRendered({ ptsUs: timestampUs.value, frames: frames.value })
      // The full SurfaceTexture matrix. Cached floats, no allocation on the
      // render path — this reads what update() already stored.
      if (diagnostics) {
        const host = surface as unknown as { matrix?: () => number[] } | undefined
        if (host?.matrix) setMatrix(host.matrix())
      }
      // Throttled, like everything else read for display. Counting decodes is
      // how "cancellation actually happens" stops being an assertion.
      setThumbs(thumbnailCounters())
    }, 250)
    return () => clearInterval(id)
  }, [timestampUs, frames, surface, diagnostics])

  // Sampled once a second so the measurement costs one render per second and
  // is trivially subtracted from the result.
  useEffect(() => {
    const id = setInterval(() => {
      setRendersPerSecond(renders.current - rendersAtLastTick.current)
      rendersAtLastTick.current = renders.current
    }, 1000)
    return () => clearInterval(id)
  }, [])

  const clipCount = project.clips.length

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>Timeline Editor</Text>

      <View style={styles.stage}>
        {/*
          Why the picture is missing, where the picture would be.
          A refusal reported only in a counter far down the page is not an
          explicit policy — it is a black rectangle and a puzzle. This is the
          host's job: the adapter supplies the reason, the UI decides where a
          person will actually look for it.
        */}
        {playback.unsupported.length > 0 ? (
          <View style={styles.notice}>
            <Text style={styles.noticeTitle}>Playback not loaded</Text>
            <Text style={styles.noticeBody}>
              {playback.unsupported.length} clip
              {playback.unsupported.length === 1 ? '' : 's'} cannot play, so the timeline would
              run {formatMicros(playback.divergenceUs)} longer than the video. Remove{' '}
              {playback.unsupported.length === 1 ? 'it' : 'them'} to play.
            </Text>
            <Text style={styles.noticeReason}>{playback.unsupported[0]?.message}</Text>
          </View>
        ) : null}
        {playback.state?.error ? (
          <View style={styles.notice}>
            <Text style={styles.noticeTitle}>Source failed</Text>
            <Text style={styles.noticeReason}>{playback.state.error}</Text>
          </View>
        ) : null}
        {/*
          Opaque on purpose, and it is a correctness fix rather than a style
          choice. A transparent Skia canvas is backed by a TextureView, and
          RNSkia then calls updateTexImage on that TextureView's own
          SurfaceTexture on every rendered frame — from a thread where it is not
          attached. It throws, RNSkia catches and logs it, and the rate scales
          with our frame rate: 207 exceptions in 10 s of playback. Opaque takes
          the ANativeWindow directly and the call never happens.
        */}
        <Canvas style={styles.canvas} opaque>
          <Group transform={[{ translateX: fitX }, { translateY: fitY }]}>
            <Group transform={transform}>
              <SkiaImage image={image} x={0} y={0} width={fitWidth} height={fitHeight} fit="fill" />
            </Group>
          </Group>
        </Canvas>
      </View>

      <View style={styles.row}>
        <Chip label="surface" onPress={createSurface} />
        <Chip label="pick videos" onPress={() => void pick()} />
        {FIXTURES.map((fixture, index) => (
          <Chip
            key={fixture.uri}
            label={`fixture ${index + 1}`}
            onPress={() => addClip(fixture.uri, { duration: fixture.durationUs })}
          />
        ))}
        {/*
          A photo, to exercise the unsupported-source policy end to end. Media3
          1.9.4 schedules stills on the right clock but delivers them as Bitmaps
          rather than to the video Surface, so playback refuses to load a
          timeline it cannot reproduce. See docs/research/media3-photo-clips.md.
        */}
        <Chip
          label="remote"
          onPress={() => addClip(REMOTE_FIXTURE.uri, { duration: REMOTE_FIXTURE.durationUs })}
        />
        <Chip
          label={diagnostics ? 'diag on' : 'diag off'}
          onPress={() => setDiagnostics((on) => !on)}
        />
        <Chip
          label="photo (unsupported)"
          onPress={() =>
            editor.transact(() =>
              editor.dispatch({
                type: 'clip/add',
                clip: createVideoClip('photo', { kind: 'uri', uri: 'file:///still.jpg' }, {}),
              }),
            )
          }
        />
      </View>

      {/*
        The published timeline, with a host palette and a host clip body. Every
        gesture, transaction and thumbnail request below this line belongs to
        the packages.
      */}
      <VideoTimeline
        provider={provider}
        theme={THEME}
        heightPx={64}
        // 12 px/s so a multi-clip project is reachable without zooming: at 40
        // only the first ten-second clip fitted on screen, which quietly made a
        // "cross-window seek" test seek inside one window.
        pxPerSecond={12}
        snapThresholdUs={120_000}
        onSeek={playback.seek}
        renderClip={({ placement, selected, x, width }) => (
          // Composed, not replaced: the host supplies the chrome and keeps the
          // published strip. Replacing the whole body — which an earlier version
          // of this screen did — silently drops the thumbnails, and the timeline
          // then looks like flat colour with no error anywhere.
          <View
            key={placement.clip.id}
            style={[
              styles.customClip,
              {
                left: x,
                width,
                borderColor: selected ? THEME.playhead : THEME.clipBorder,
                backgroundColor: selected ? THEME.clipSelected : THEME.clip,
              },
            ]}
          >
            <VideoThumbnailStrip
              clip={placement.clip}
              widthPx={Math.max(0, width - 2)}
              heightPx={62}
              provider={provider}
            />
            <Text style={styles.clipLabel} numberOfLines={1}>
              {formatMicros(placement.end - placement.start)}
            </Text>
          </View>
        )}
      />

      <VideoTransport
        theme={THEME}
        playing={playback.playing}
        rate={playback.state?.rate ?? 1}
        onPlay={playback.play}
        onPause={playback.pause}
        onRate={playback.setRate}
        style={styles.transport}
      />

      <Text style={styles.status}>{status}</Text>
      <Row label="clips" value={String(clipCount)} />
      <Row label="windows" value={`${playback.items.length}`} />
      <Row label="playhead" value={formatMicros(playheadUs)} />
      <Row
        label="player window"
        value={`${playback.state?.windowIndex ?? 0} / ${playback.state?.windowCount ?? 0}`}
      />
      <Row label="seams crossed" value={`${playback.state?.transitions ?? 0}`} />
      <Row
        label="latch att/ok/skip/fail"
        value={`${playback.state?.updatesAttempted ?? 0} / ${
          playback.state?.updatesSucceeded ?? 0
        } / ${playback.state?.updatesSkipped ?? 0} / ${playback.state?.updatesFailed ?? 0}`}
      />
      <Row
        label="seeks req/acc"
        value={`${playback.state?.seeksRequested ?? 0} / ${playback.state?.seeksAccepted ?? 0}${
          playback.state?.pendingSeek ? ' PENDING' : ''
        }`}
      />
      <Row
        label="state / paired pts"
        value={`${playback.state?.playbackState ?? 0} · ${formatMicros(
          Math.max(0, playback.state?.lastPairedPtsUs ?? 0),
        )}`}
      />
      <Row label="frames pulled" value={`${rendered.frames}`} />
      <Row label="React renders/s" value={`${rendersPerSecond}`} />
      <Row label="displayed pts" value={formatMicros(rendered.ptsUs)} />
      <Row
        label="offered/available/orph"
        value={`${playback.state?.framesOffered ?? 0} / ${playback.state?.framesAvailable ?? 0} / ${
          playback.state?.orphaned ?? 0
        }`}
      />
      <Row
        label="surf attach/live"
        value={`${playback.state?.attachedSurfaceGeneration ?? 0} / ${
          playback.state?.liveSurfaceGeneration ?? 0
        } · ${playback.state?.surfaceAttachments ?? 0}`}
      />
      <Row label="format" value={playback.state?.videoFormat || '-'} />
      {diagnostics ? (
        <>
          <Row
            label="tex matrix r0"
            value={matrix.length === 16 ? matrix.slice(0, 4).map((v) => v.toFixed(2)).join(' ') : '-'}
          />
          <Row
            label="tex matrix r1"
            value={matrix.length === 16 ? matrix.slice(4, 8).map((v) => v.toFixed(2)).join(' ') : '-'}
          />
          <Row
            label="tex matrix r3"
            value={matrix.length === 16 ? matrix.slice(12, 16).map((v) => v.toFixed(2)).join(' ') : '-'}
          />
        </>
      ) : null}
      <Row
        label="decoder / surfGen"
        value={`${playback.state?.decoderName || '-'} · ${playback.state?.surfaceGeneration ?? 0}`}
      />
      <Row
        label="video size"
        value={`${playback.state?.width ?? 0}x${playback.state?.height ?? 0}`}
      />
      <Row
        label="thumbs dec/can/fail"
        value={`${thumbs.decoded} / ${thumbs.cancelled} / ${thumbs.failed}`}
      />
      <Row
        label="thumbs run/sources"
        value={`${thumbs.running} / ${thumbs.retrievers}`}
      />
      <Row label="adapter error" value={playback.state?.error || 'none'} />
      <Row
        label="unsupported"
        value={
          playback.unsupported.length === 0
            ? 'none'
            : `${playback.unsupported.length} · ${playback.unsupported[0]?.reason}`
        }
      />
      <Row label="timeline - playable" value={formatMicros(playback.divergenceUs)} />
      <Row
        label="source errors"
        value={
          !playback.state || playback.state.errorCount === 0
            ? 'none'
            : `${playback.state.errorCount} · ${playback.state.errorMessage}`
        }
      />
    </ScrollView>
  )
}

function Chip(props: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={props.onPress} style={styles.chip}>
      <Text style={styles.chipText}>{props.label}</Text>
    </Pressable>
  )
}

function Row(props: { label: string; value: string }) {
  return (
    <View style={styles.dataRow}>
      <Text style={styles.dataLabel}>{props.label}</Text>
      <Text style={styles.dataValue}>{props.value}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  content: { padding: 12, gap: 8 },
  h1: { color: '#fff', fontSize: 20, fontWeight: '600' },
  stage: {
    width: STAGE.width,
    height: STAGE.height,
    alignSelf: 'center',
    backgroundColor: '#111',
  },
  canvas: { width: STAGE.width, height: STAGE.height },
  notice: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 1,
    padding: 12,
    justifyContent: 'center',
    backgroundColor: '#1a1206',
    borderWidth: 1,
    borderColor: '#8a6d3b',
    gap: 6,
  },
  noticeTitle: { color: '#ffcc66', fontSize: 14, fontWeight: '600' },
  noticeBody: { color: '#e6edf3', fontSize: 12 },
  noticeReason: { color: '#adbac7', fontSize: 10 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { paddingHorizontal: 10, paddingVertical: 6, backgroundColor: '#1f2933', borderRadius: 6 },
  chipText: { color: '#adbac7', fontSize: 12 },
  customClip: {
    position: 'absolute',
    top: 0,
    height: 64,
    borderWidth: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  clipLabel: {
    color: '#e6edf3',
    fontSize: 10,
    position: 'absolute',
    left: 3,
    bottom: 2,
    // Over the thumbnails, so the label stays readable on any frame.
    textShadowColor: '#000',
    textShadowRadius: 3,
  },
  transport: { marginTop: 4 },
  status: { color: '#7fd67f', fontSize: 12, marginTop: 4 },
  dataRow: { flexDirection: 'row', justifyContent: 'space-between' },
  dataLabel: { color: '#8b949e', fontSize: 12 },
  dataValue: { color: '#e6edf3', fontSize: 12 },
})
