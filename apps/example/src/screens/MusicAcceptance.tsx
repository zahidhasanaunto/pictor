import { VideoProvider } from '@pictor/video-core'
import {
  muteSourceAudio,
  previewCodecLedger,
  previewFramePipeline,
  setPreviewParts,
} from '@pictor/video-android'
import React, { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { createMusicAcceptanceProject } from '../media/musicAcceptanceFixture'
import { MUSIC_PROBES, readMusicProbe, writeMusicProbe, type MusicProbe } from '../media/musicProbeConfig'
import { MUSIC_TRACE, MusicTraceStrip } from './MusicTraceStrip'
import { ReelsEditor } from './ReelsEditor'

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
    The probe is read once, at mount, and applied before anything else runs.

    Read rather than chosen here: the configuration belongs to the *process*,
    and the run that matters is the one after a restart.
  */
  useEffect(() => {
    let cancelled = false
    void readMusicProbe().then((p) => {
      if (cancelled) return
      setPreviewParts(p.parts)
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
      {MUSIC_PROBE ? <ProbeStrip probe={probe} /> : null}
    </View>
  )
}

function ProbeStrip(props: { probe: MusicProbe | null }) {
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
        accessibilityLabel="Count"
        onPress={() => {
          const c = previewFramePipeline()
          const l = previewCodecLedger()
          console.log('FRAMES ' + JSON.stringify(c))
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
            `taken=${c.taken} calls=${c.takeCalls} live=${l.live} peak=${l.peakLive}`,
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
