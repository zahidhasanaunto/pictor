import { VideoProvider } from '@pictor-sdk/video-core'
import { createTextTrackFixture } from '../media/textTrackFixture'
import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { ReelsEditor } from './ReelsEditor'

/**
 * A clip-bearing fixture for the text-track gates.
 *
 * ## Why a second isolated screen
 *
 * The empty-state screen cannot settle anything about seams, project duration
 * or gesture arbitration against real video, because it has no video. Every
 * remaining 2c gate needs clips — an overlay crossing one seam, an overlay
 * crossing two, text gestures competing with a real scrub — and none of them
 * may run against a persisted user project.
 *
 * So this mounts its **own** `VideoProvider` over a project built here, from
 * the two bundled fixture clips. The session provider above navigation is
 * untouched: a nested provider shadows it for this subtree only, and nothing
 * here reads or writes the persisted session.
 *
 * ## What the fixture is arranged to exercise
 *
 * Two clips, 10 s and 6 s, so there is exactly one seam at 10 s and a project
 * that ends at 16 s. The overlays are placed to cover the cases the gate names,
 * and they are placed **here** rather than dragged into place on the device, so
 * every run starts from the same document rather than from wherever the last
 * synthetic gesture happened to land:
 *
 * | overlay  | span              | what it is for                        |
 * |----------|-------------------|---------------------------------------|
 * | `first`  | `[0, 2s)`         | at the project start; the left clamp   |
 * | `mid-a`  | `[3s, 6s)`        | wholly inside the first clip           |
 * | `mid-b`  | `[5s, 8s)`        | overlaps `mid-a`; forces a second lane |
 * | `seam`   | `[9s, 11s)`       | crosses the one seam at 10 s           |
 * | `adjacent`| `[11s, 12s)`     | touches `seam`'s end exactly           |
 * | `last`   | `[14s, 16s)`      | ends exactly at the project end        |
 *
 * `adjacent` starting at exactly `seam`'s end is the half-open case: the two
 * must share a lane, because at no instant are both on screen.
 *
 * **A diagnostics screen, not the production editor.** Development-only, and
 * with no place in a host application.
 */

export { createTextTrackFixture } from '../media/textTrackFixture'

export function TextTrackFixture() {
  return (
    <View style={styles.root}>
      <VideoProvider initialProject={createTextTrackFixture()}>
        <ReelsEditor />
      </VideoProvider>
      <View style={styles.banner} pointerEvents="none">
        <Text style={styles.bannerText}>
          Diagnostics screen — text-track fixture, nothing is saved
        </Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  banner: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingVertical: 4,
    backgroundColor: '#2c2c2e',
  },
  bannerText: { color: '#f2f2f7', fontSize: 10, textAlign: 'center' },
})
