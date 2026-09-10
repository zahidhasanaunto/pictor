import { VideoProvider } from '@pictor/video-core'
import React from 'react'
import { StyleSheet, View } from 'react-native'
import { createMusicAcceptanceProject } from '../media/musicAcceptanceFixture'
import { MUSIC_TRACE, MusicTraceStrip } from './MusicTraceStrip'
import { ReelsEditor } from './ReelsEditor'

/**
 * The Music acceptance document, in an isolated session.
 *
 * The harness strip is compiled in but switched off; see `MusicTraceStrip`.
 */
export function MusicAcceptance() {
  return (
    <View style={styles.root}>
      <VideoProvider initialProject={createMusicAcceptanceProject()}>
        <ReelsEditor />
      </VideoProvider>
      {MUSIC_TRACE ? <MusicTraceStrip /> : null}
    </View>
  )
}

const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: '#000000' } })
