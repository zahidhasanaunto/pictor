import { VideoProvider } from '@pictor-sdk/video-core'
import {
  muteSourceAudio,
  Media3,
  previewAudioDiagnostics,
  previewCodecLedger,
  previewFramePipeline,
  setPreviewParts,
} from '@pictor-sdk/video-android'
import { frameLoopTransitions } from '@pictor-sdk/video-skia'
import React, { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { createMusicAcceptanceProject } from '../media/musicAcceptanceFixture'
import { useFrameRuntimeProbe, type FrameRuntimeProbe } from '../media/frameRuntimeProbe'
import { MUSIC_PROBES, readMusicProbe, writeMusicProbe, type MusicProbe } from '../media/musicProbeConfig'
import { MUSIC_TRACE, MusicTraceStrip } from './MusicTraceStrip'
import { consumerCounters, ReelsEditor } from './ReelsEditor'

/**
 * The Music acceptance document, in an isolated session.
 *
 * The probe strip below is the bisect harness for the frozen-picture failure.
 * It is compiled in and switched off with {@link MUSIC_PROBE}; the trace strip
 * is separate and has its own flag.
 */

/**
 * Whether the bisect strip is shown.
 *
 * Off, and the shipped example is what this screen looks like with it off.
 */
export const MUSIC_PROBE = false

export function MusicAcceptance() {
  const [probe, setProbe] = useState<MusicProbe | null>(null)
  /*
    Started at this screen's mount, above the editor, so it outlives anything
    the editor does to itself. A liveness probe that shares a lifetime with its
    subject reports the subject's death as its own silence.
  */
  const runtime = useFrameRuntimeProbe()

  /*
    The probe is read once, at mount, and applied before anything else runs.

    Read rather than chosen here: the configuration belongs to the *process*,
    and the run that matters is the one after a restart.
  */
  useEffect(() => {
    let cancelled = false
    void readMusicProbe().then((p) => {
      if (cancelled) return
      setPreviewParts(p.parts)
      // Before the editor mounts, so no publication escapes the control.
      previewAudioDiagnostics.suppressPublications = p.suppressPublications === true
      previewAudioDiagnostics.logPublications = true
      setProbe(p)
      console.log('PROBE ' + JSON.stringify({ id: p.id, label: p.label, parts: p.parts }))
    })
    return () => {
      cancelled = true
    }
  }, [])

  /*
    Source audio is muted in every configuration, including the controls.

    Without this, configuration 1 would be the only one where clip audio is
    audible, and any difference between it and the rest would be confounded by
    an entire audio track that the others do not have.
  */
  useEffect(() => {
    if (!probe) return
    muteSourceAudio(true)
  }, [probe])

  return (
    <View style={styles.root}>
      <VideoProvider initialProject={createMusicAcceptanceProject()}>
        <ReelsEditor previewAudioEnabled={probe ? probe.previewEnabled : false} />
      </VideoProvider>
      {MUSIC_TRACE ? <MusicTraceStrip /> : null}
      {MUSIC_PROBE ? <ProbeStrip probe={probe} runtime={runtime} /> : null}
    </View>
  )
}

function ProbeStrip(props: { probe: MusicProbe | null; runtime: FrameRuntimeProbe }) {
  const [note, setNote] = useState('')
  return (
    <View style={styles.strip}>
      {MUSIC_PROBES.map((p) => (
        <Pressable
          key={p.id}
          style={[styles.button, props.probe?.id === p.id ? styles.active : null]}
          accessibilityLabel={`Probe ${p.id}`}
          onPress={() => {
            void writeMusicProbe(p.id)
            setNote(`probe ${p.id} set; restart the process`)
          }}
        >
          <Text style={styles.buttonText}>{p.id}</Text>
        </Pressable>
      ))}
      <Pressable
        style={styles.button}
        accessibilityLabel="Acquire"
        onPress={() => {
          /*
            The decisive test at a freeze: ask the owning thread to try one
            acquisition through the same latch the consumer uses.

            A newer timestamp means a buffer was queued and the consumer was
            never told — notification or pending bookkeeping. Nothing means the
            frame never reached the surface, and the fault is upstream of it.
          */
          const cc = consumerCounters.current
          if (!cc) {
            setNote('no consumer')
            return
          }
          const before = cc.probeTakes.value
          cc.probeRequests.value = before + 1
          const state = Media3.state()
          setTimeout(() => {
            const took = cc.probeTakes.value > before
            console.log(
              'ACQUIRE ' +
                JSON.stringify({
                  took,
                  stamp: cc.probeStamp.value,
                  latched: cc.frames.value,
                  displayTicks: cc.displayTicks.value,
                  decoder: state.decoderName,
                  inputFormats: state.inputFormats,
                  input: `${state.inputWidth}x${state.inputHeight}@${state.inputRotation}`,
                  decoderReuse: state.decoderReuse,
                  outputSizes: state.outputSizes,
                  output: `${state.outputWidth}x${state.outputHeight}`,
                  surfaceGeneration: state.liveSurfaceGeneration,
                  attached: state.attachedSurfaceGeneration,
                }),
            )
            console.log('ACQUIRE-FRAMES ' + JSON.stringify(previewFramePipeline()))
            setNote(
              took
                ? `probe stamp=${cc.probeStamp.value} ${state.decoderName}`
                : 'probe not taken (loop idle?)',
            )
          }, 400)
        }}
      >
        <Text style={styles.buttonText}>Acq</Text>
      </Pressable>
      <Pressable
        style={styles.button}
        accessibilityLabel="Count"
        onPress={() => {
          const c = previewFramePipeline()
          const l = previewCodecLedger()
          const r = props.runtime
          console.log('FRAMES ' + JSON.stringify(c))
          /*
            The discriminator. `raf` is an independent chain on the same UI
            runtime, so a flat `raf` beside flat frames means the runtime
            stopped scheduling, while a rising `raf` beside flat frames means
            it did not — and then `active`/`registered` say whether our
            callbacks are still in Reanimated's driver at all.
          */
          console.log(
            'RUNTIME ' +
              JSON.stringify({
                raf: r.rafTicks.value,
                active: r.activeCallbacks.value,
                registered: r.registeredCallbacks.value,
                nextCallId: r.nextCallId.value,
                probeError: r.probeError.value,
                published: previewAudioDiagnostics.published,
                suppressed: previewAudioDiagnostics.suppressed,
              }),
          )
          console.log('ARMS ' + JSON.stringify(frameLoopTransitions()))
          /*
            Which idle branch the consumer is taking.

            `available` one ahead of `taken` says the consumer holds a frame it
            will not latch, and these four counters are the only things that
            say why: nothing pending, a generation that does not match, an
            inactive loop, or no surface. Without them the refusal and a loop
            that stopped running look identical.
          */
          const cc = consumerCounters.current
          console.log(
            'CONSUMER ' +
              (cc
                ? JSON.stringify({
                    displayTicks: cc.displayTicks.value,
                    latched: cc.frames.value,
                    latchAttempted: cc.latchAttempted.value,
                    idle: cc.idleTicks.value,
                    noPending: cc.idleNoPending.value,
                    genMismatch: cc.idleGenerationMismatch.value,
                    inactive: cc.idleInactive.value,
                    noSurface: cc.idleNoSurface.value,
                    arms: cc.arms.value,
                    pendingId: cc.observedPendingId.value,
                    generation: cc.observedGeneration.value,
                    controllerId: cc.observedControllerId.value,
                    backingId: cc.observedBackingId.value,
                    disagreements: cc.disagreements.value,
                  })
                : 'null'),
          )
          console.log(
            'CODECS ' +
              JSON.stringify({
                live: l.live,
                peakLive: l.peakLive,
                total: l.total,
                // Only the ones that matter for the question: what is still
                // holding a hardware instance, and anything that failed.
                stuck: l.entries.filter((e) => e.live === true || e.failure !== undefined),
              }),
          )
          setNote(
            `taken=${c.taken} calls=${c.takeCalls} raf=${props.runtime.rafTicks.value} ` +
              `act=${props.runtime.activeCallbacks.value}/${props.runtime.registeredCallbacks.value} ` +
              `live=${l.live} peak=${l.peakLive}`,
          )
        }}
      >
        <Text style={styles.buttonText}>Count</Text>
      </Pressable>
      <Text style={styles.note}>
        {props.probe ? `#${props.probe.id} ${props.probe.label}` : '…'} {note}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  strip: {
    position: 'absolute',
    left: 0,
    right: 0,
    // Clear of the system gesture inset, like the trace strip.
    bottom: 72,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 3,
    backgroundColor: '#1c1c1e',
  },
  button: {
    backgroundColor: '#2c2c2e',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  active: { backgroundColor: '#0a84ff' },
  buttonText: { color: '#f2f2f7', fontSize: 11 },
  note: { color: '#8ef58e', fontSize: 8, fontFamily: 'monospace', flexShrink: 1 },
})
