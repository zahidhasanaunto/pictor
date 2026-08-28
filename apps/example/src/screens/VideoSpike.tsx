/**
 * Video M2 spike — THROWAWAY. Delete before the Video Playback Lab lands.
 *
 * Answers the questions `docs/research/video-playback.md` marked
 * [UNVERIFIED], which no amount of source reading can settle. It reaches
 * straight for `@shopify/react-native-skia`'s video API on purpose: this is
 * measurement, not architecture, and nothing here is a proposal for where the
 * real code lives.
 *
 * Results are drawn on screen because a release build strips `console.*`, and
 * a release build is the only honest place to measure any of this.
 */
import { Skia, type SkImage } from '@shopify/react-native-skia'
import React, { useState } from 'react'
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'

/** RN provides `performance` at runtime; its types are not in this tsconfig's lib. */
declare const performance: { now(): number }

/**
 * Fixtures ride in the APK as raw resources.
 *
 * The first attempt pushed them to the app's external files directory with
 * `adb push`, which creates them owned by `shell` — `MediaExtractor` then failed
 * with `Permission denied` on every source, valid or not, and the failure looked
 * exactly like "Skia cannot open this file". A resource URI is read through the
 * app's own ContentResolver, so it cannot be a permissions question.
 */
const RES = 'android.resource://dev.pictor.example/raw'
const CLIP_A = `${RES}/clipa`
const CLIP_B = `${RES}/clipb`
const CLIP_LONG_GOP = `${RES}/clipa_gop300`

type Line = { label: string; value: string }

/** Milliseconds for one call, measured directly rather than averaged away. */
function time(fn: () => void): number {
  const start = performance.now()
  fn()
  return performance.now() - start
}

function stats(samples: number[]): string {
  if (samples.length === 0) return 'no samples'
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length
  return `n=${samples.length} med=${at(0.5).toFixed(1)} p90=${at(0.9).toFixed(1)} max=${sorted[sorted.length - 1]!.toFixed(1)} mean=${mean.toFixed(1)} ms`
}

async function openVideo(url: string) {
  const made = Skia.Video(url)
  return made instanceof Promise ? await made : made
}

export function VideoSpike() {
  const [lines, setLines] = useState<Line[]>([])
  const [busy, setBusy] = useState(false)
  const push = (label: string, value: string) => setLines((l) => [...l, { label, value }])

  async function guard(label: string, fn: () => Promise<void>) {
    try {
      await fn()
    } catch (error) {
      push(`${label} FAILED`, String(error).slice(0, 160))
    }
  }

  /**
   * S6 — the one that decides whether a Pictor-owned decoder is possible.
   *
   * `MakeImageFromNativeBuffer` takes a BigInt holding a raw pointer, so a
   * native decoder could hand Skia an `AHardwareBuffer*` directly. Proving that
   * seam needs no native code: `NativeBuffer.MakeFromImage` produces exactly
   * such a pointer, so a round trip through it exercises the same path.
   */
  const s6 = () =>
    guard('S6 nativebuffer', async () => {
      const surface = Skia.Surface.MakeOffscreen(64, 64)!
      const canvas = surface.getCanvas()
      const paint = Skia.Paint()
      paint.setColor(Skia.Color('#3366ff'))
      canvas.drawRect({ x: 0, y: 0, width: 64, height: 64 }, paint)
      surface.flush()
      const source = surface.makeImageSnapshot()

      const buffer = Skia.NativeBuffer.MakeFromImage(source)
      push('S6 buffer type', `${typeof buffer}`)
      const roundTripped = Skia.Image.MakeImageFromNativeBuffer(buffer)
      push(
        'S6 round trip',
        `OK — ${roundTripped.width()}x${roundTripped.height()}; a native decoder can hand Skia a pointer`,
      )
      roundTripped.dispose()
      Skia.NativeBuffer.Release(buffer)
      source.dispose()
      surface.dispose()
    })

  /** S1 — can `nextImage()` keep pace with 1080p inside one vsync (16.7 ms)? */
  const s1 = () =>
    guard('S1 decode pace', async () => {
      const video = await openVideo(CLIP_A)
      push('S1 source', `${video.size().width}x${video.size().height} @${video.framerate()}fps dur=${video.duration()}ms`)
      const samples: number[] = []
      const copies: number[] = []
      for (let i = 0; i < 120; i++) {
        let img: SkImage | null = null
        samples.push(time(() => { img = video.nextImage() }))
        if (img) {
          // Android invalidates the texture, so a cache must hold copies.
          copies.push(time(() => { const c = (img as SkImage).makeNonTextureImage(); c.dispose() }))
          ;(img as SkImage).dispose()
        }
      }
      push('S1 nextImage', stats(samples))
      push('S1 makeNonTextureImage', stats(copies))
      video.dispose()
    })

  /** S2 — how much does `seek()` cost, and does GOP length drive it? */
  const s2 = () =>
    guard('S2 seek cost', async () => {
      for (const [name, url] of [['gop30', CLIP_A], ['gop300', CLIP_LONG_GOP]] as const) {
        const video = await openVideo(url)
        const samples: number[] = []
        for (const target of [0, 1500, 4500, 9000, 2500, 7000, 300, 8500]) {
          samples.push(time(() => video.seek(target)))
        }
        push(`S2 seek ${name}`, stats(samples))
        video.dispose()
      }
    })

  /** S3 — video time against wall clock. The audio half needs an observer. */
  const s3 = (seconds: number) =>
    guard('S3 drift', async () => {
      const video = await openVideo(CLIP_A)
      video.setVolume(0)
      video.play()
      const startedAt = performance.now()
      let videoTime = 0
      const frameMs = 1000 / (video.framerate() || 30)
      let last = startedAt
      let pulled = 0
      let dropped = 0
      // Drive it the way useVideo does: wall-clock deltas, pull at nominal rate.
      await new Promise<void>((resolve) => {
        const step = () => {
          const now = performance.now()
          if (now - last >= frameMs) {
            const img = video.nextImage()
            if (img) { pulled++; img.dispose() } else dropped++
            videoTime += now - last
            last = now
          }
          if (now - startedAt < seconds * 1000) requestAnimationFrame(step)
          else resolve()
        }
        requestAnimationFrame(step)
      })
      const wall = performance.now() - startedAt
      push(
        `S3 ${seconds}s`,
        `wall=${(wall / 1000).toFixed(2)}s videoTime=${(videoTime / 1000).toFixed(2)}s drift=${(videoTime - wall).toFixed(0)}ms pulled=${pulled} empty=${dropped} (expected ~${Math.round((wall / 1000) * (video.framerate() || 30))})`,
      )
      video.pause()
      video.dispose()
    })

  /** S4 — memory ceiling for a bounded cache of frame copies. */
  const s4 = () =>
    guard('S4 cache memory', async () => {
      const video = await openVideo(CLIP_A)
      const cache: SkImage[] = []
      for (let i = 0; i < 24; i++) {
        const img = video.nextImage()
        if (img) { cache.push(img.makeNonTextureImage()); img.dispose() }
      }
      push('S4 held', `${cache.length} copies of ${video.size().width}x${video.size().height} — read EGL via adb now`)
      await new Promise<void>((r) => setTimeout(() => r(), 2500))
      for (const img of cache) img.dispose()
      push('S4 released', 'disposed; read EGL again')
      video.dispose()
    })

  /** S5 — can two videos be live at once? A seam handover depends on it. */
  const s5 = () =>
    guard('S5 two videos', async () => {
      const a = await openVideo(CLIP_A)
      const b = await openVideo(CLIP_B)
      const fa = a.nextImage()
      const fb = b.nextImage()
      push('S5 concurrent', `A=${fa ? 'frame' : 'null'} B=${fb ? 'frame' : 'null'} — ${fa && fb ? 'both live, seam prefetch is possible' : 'NOT both live'}`)
      fa?.dispose()
      fb?.dispose()
      a.dispose()
      b.dispose()
    })

  /** Failure paths the lab must handle. */
  const s7 = () =>
    guard('S7 bad sources', async () => {
      for (const [name, url] of [
        ['missing', `${RES}/nope`],
        ['not a video', `${RES}/photo`],
        ['remote', 'https://example.invalid/x.mp4'],
      ] as const) {
        try {
          const v = await openVideo(url)
          push(`S7 ${name}`, `opened: dur=${v.duration()} size=${JSON.stringify(v.size())}`)
          v.dispose()
        } catch (error) {
          push(`S7 ${name}`, `threw: ${String(error).slice(0, 90)}`)
        }
      }
    })

  async function runAll() {
    setBusy(true)
    setLines([{ label: 'platform', value: `${Platform.OS} ${Platform.Version}` }])
    await s6()
    await s1()
    await s2()
    await s5()
    await s7()
    await s3(20)
    setBusy(false)
  }

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>Video spike</Text>
      <Text style={styles.note}>Throwaway. Measures what the research could not read off source.</Text>
      <View style={styles.buttons}>
        <Btn label={busy ? '…' : 'run all'} onPress={runAll} disabled={busy} />
        <Btn label="S6 buffer" onPress={s6} disabled={busy} />
        <Btn label="S2 seek" onPress={s2} disabled={busy} />
        <Btn label="S4 memory" onPress={s4} disabled={busy} />
        <Btn label="S3 5min" onPress={() => s3(300)} disabled={busy} />
        <Btn label="clear" onPress={() => setLines([])} disabled={busy} />
      </View>
      {lines.map((l, i) => (
        <View key={i} style={styles.row}>
          <Text style={styles.label}>{l.label}</Text>
          <Text style={styles.value}>{l.value}</Text>
        </View>
      ))}
    </ScrollView>
  )
}

function Btn({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[styles.button, disabled && styles.off]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  content: { padding: 16, paddingTop: 90, paddingBottom: 60 },
  h1: { color: '#fff', fontSize: 20, fontWeight: '700' },
  note: { color: '#888', fontSize: 11, marginTop: 2, marginBottom: 10 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 14 },
  button: { backgroundColor: '#1e1e1e', borderRadius: 7, paddingVertical: 7, paddingHorizontal: 11 },
  off: { opacity: 0.4 },
  buttonText: { color: '#fff', fontSize: 12 },
  row: { marginBottom: 8, borderLeftWidth: 2, borderLeftColor: '#2a4', paddingLeft: 8 },
  label: { color: '#7c7', fontSize: 11, fontWeight: '600' },
  value: { color: '#ddd', fontSize: 12, fontVariant: ['tabular-nums'] },
})
