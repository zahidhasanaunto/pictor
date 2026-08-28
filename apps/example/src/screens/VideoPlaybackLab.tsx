/**
 * Video Playback Lab — the Video M2B single-clip proof.
 *
 * One local H.264/AAC MP4, played by `@pictor/video-android` with its own audio
 * as the authoritative clock. The controls and the diagnostics live here; the
 * clock, frame selection, synchronisation and buffer ownership do not, and that
 * separation is the point of the milestone rather than a style preference — a
 * host that had to assemble those would be a second implementation of them.
 *
 * Everything this screen knows how to do is: call `tick()` once per frame, draw
 * what it is handed, and report the numbers the adapter already counted.
 */
import { AndroidVideoPlayer, frameToImage } from '@pictor/video-android'
import { Canvas, Image as SkiaImage, Skia, type SkImage } from '@shopify/react-native-skia'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'

const SOURCE = 'android.resource://dev.pictor.example/raw/clipa'
const SEC = 1_000_000

interface Readout {
  positionUs: number
  driftUs: number
  decoded: number
  dropped: number
  queueDropped: number
  late: number
  queued: number
  p50: number
  p90: number
  p95: number
  p99: number
  driftMaxUs: number
  shownPtsUs: number
  hasFrame: boolean
}

const EMPTY: Readout = {
  positionUs: 0, driftUs: 0, decoded: 0, dropped: 0, queueDropped: 0, late: 0,
  queued: 0, p50: 0, p90: 0, p95: 0, p99: 0, driftMaxUs: 0, shownPtsUs: 0, hasFrame: false,
}

export function VideoPlaybackLab() {
  const player = useRef<AndroidVideoPlayer | null>(null)
  const image = useRef<SkImage | null>(null)
  const shownSlot = useRef<number | null>(null)
  const driftMax = useRef(0)
  const raf = useRef<number | null>(null)

  const [frame, setFrame] = useState<SkImage | null>(null)
  const [readout, setReadout] = useState<Readout>(EMPTY)
  const [status, setStatus] = useState('idle')
  const [info, setInfo] = useState<string>('')

  /**
   * One displayed frame.
   *
   * The image made from a buffer is disposed before the frame is released,
   * because the image borrows the buffer the release hands back. Getting that
   * order wrong is a use-after-free on the compositor's own memory.
   */
  const step = useCallback(() => {
    const p = player.current
    if (!p) return
    try {
      const tick = p.tick()
      if (tick.frame && tick.frame.id !== shownSlot.current) {
        const next = frameToImage(Skia, tick.frame)
        const previous = image.current
        image.current = next
        setFrame(next)
        previous?.dispose()
        shownSlot.current = tick.frame.id
      }
      const stats = p.stats()
      driftMax.current = Math.max(driftMax.current, Math.abs(tick.driftUs))
      setReadout({
        positionUs: tick.positionUs,
        driftUs: tick.driftUs,
        shownPtsUs: tick.frame?.ptsUs ?? 0,
        hasFrame: tick.frame !== null,
        driftMaxUs: driftMax.current,
        decoded: stats.decoded,
        dropped: stats.dropped,
        queueDropped: stats.queueDropped,
        late: stats.late,
        queued: stats.queued,
        p50: stats.decodeP50Us,
        p90: stats.decodeP90Us,
        p95: stats.decodeP95Us,
        p99: stats.decodeP99Us,
      })
    } catch (error) {
      setStatus(`tick failed: ${String(error).slice(0, 120)}`)
      return
    }
    raf.current = requestAnimationFrame(step)
  }, [])

  const prepare = useCallback(() => {
    try {
      player.current?.release()
      const p = AndroidVideoPlayer.prepare(SOURCE)
      player.current = p
      driftMax.current = 0
      shownSlot.current = null
      setInfo(
        `${p.info.width}x${p.info.height} @${p.info.fps}fps · ${(p.info.durationUs / SEC).toFixed(2)}s · audio ${p.info.hasAudio ? `${p.info.sampleRate}Hz` : 'none'}`,
      )
      setStatus('prepared')
      if (raf.current === null) raf.current = requestAnimationFrame(step)
    } catch (error) {
      setStatus(`prepare failed: ${String(error).slice(0, 160)}`)
    }
  }, [step])

  const teardown = useCallback(() => {
    if (raf.current !== null) cancelAnimationFrame(raf.current)
    raf.current = null
    image.current?.dispose()
    image.current = null
    shownSlot.current = null
    setFrame(null)
    player.current?.release()
    player.current = null
  }, [])

  // Explicit teardown on unmount. Nothing native is left to a finalizer — the
  // crash this whole adapter was designed around came from exactly that.
  useEffect(() => teardown, [teardown])

  const act = (label: string, fn: () => void) => () => {
    try {
      fn()
      setStatus(label)
    } catch (error) {
      setStatus(`${label} failed: ${String(error).slice(0, 120)}`)
    }
  }

  /** Twenty create/release cycles, the leak and crash gate. */
  const cycle = useCallback(() => {
    try {
      for (let i = 0; i < 20; i++) {
        const p = AndroidVideoPlayer.prepare(SOURCE)
        p.play()
        p.tick()
        p.seek(2 * SEC)
        p.tick()
        p.release()
      }
      setStatus('20 create/release cycles completed')
    } catch (error) {
      setStatus(`cycle failed at: ${String(error).slice(0, 140)}`)
    }
  }, [])

  const ms = (us: number) => (us / 1000).toFixed(1)

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>Video Playback Lab</Text>
      <Text style={styles.note}>{info || 'not prepared'}</Text>

      <View style={styles.stage}>
        <Canvas style={styles.canvas}>
          {frame ? <SkiaImage image={frame} x={0} y={0} width={270} height={480} fit="contain" /> : null}
        </Canvas>
      </View>

      <View style={styles.buttons}>
        <Btn label="prepare" onPress={act('prepared', prepare)} />
        <Btn label="play" onPress={act('playing', () => player.current?.play())} />
        <Btn label="pause" onPress={act('paused', () => player.current?.pause())} />
        <Btn label="release" onPress={act('released', teardown)} />
      </View>
      <View style={styles.buttons}>
        <Btn label="−1s" onPress={act('seek back', () => player.current?.seek(Math.max(0, readout.positionUs - SEC)))} />
        <Btn label="+1s" onPress={act('seek fwd', () => player.current?.seek(readout.positionUs + SEC))} />
        <Btn label="0s" onPress={act('seek start', () => player.current?.seek(0))} />
        <Btn label="5s" onPress={act('seek 5s', () => player.current?.seek(5 * SEC))} />
      </View>
      <View style={styles.buttons}>
        <Btn label="1x" onPress={act('rate 1', () => player.current?.setRate(1))} />
        <Btn label="0.5x" onPress={act('rate 0.5', () => player.current?.setRate(0.5))} />
        <Btn label="2x" onPress={act('rate 2', () => player.current?.setRate(2))} />
        <Btn label="20 cycles" onPress={cycle} />
        <Btn label="reset drift" onPress={act('drift reset', () => { driftMax.current = 0 })} />
      </View>

      <Text style={styles.status}>{status}</Text>

      <Row label="position" value={`${(readout.positionUs / SEC).toFixed(3)}s`} />
      <Row label="frame pts" value={`${readout.hasFrame ? `${(readout.shownPtsUs / SEC).toFixed(3)}s` : 'no frame chosen'}`} />
      <Row label="drift" value={`${ms(readout.driftUs)} ms (max |${ms(readout.driftMaxUs)}|)`} />
      <Row label="decode p50/p90/p95/p99" value={`${ms(readout.p50)} / ${ms(readout.p90)} / ${ms(readout.p95)} / ${ms(readout.p99)} ms`} />
      <Row label="decoded" value={`${readout.decoded}`} />
      <Row label="dropped (native/queue)" value={`${readout.dropped} / ${readout.queueDropped}`} />
      <Row label="late" value={`${readout.late}`} />
      <Row label="queued" value={`${readout.queued}`} />
    </ScrollView>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  )
}

function Btn({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.button}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  content: { padding: 14, paddingTop: 88, paddingBottom: 50 },
  h1: { color: '#fff', fontSize: 20, fontWeight: '700' },
  note: { color: '#888', fontSize: 11, marginTop: 2, marginBottom: 10 },
  stage: { alignItems: 'center', marginBottom: 10 },
  canvas: { width: 270, height: 480, backgroundColor: '#111' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 },
  button: { backgroundColor: '#1e1e1e', borderRadius: 7, paddingVertical: 7, paddingHorizontal: 11 },
  buttonText: { color: '#fff', fontSize: 12 },
  status: { color: '#7c7', fontSize: 12, marginVertical: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 },
  rowLabel: { color: '#aaa', fontSize: 12 },
  rowValue: { color: '#fff', fontSize: 12, fontVariant: ['tabular-nums'] },
})
