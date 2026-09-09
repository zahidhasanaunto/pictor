import { VideoProvider } from '@pictor/video-core'
import React from 'react'
import { StyleSheet, View } from 'react-native'
import { createMusicAcceptanceProject } from '../media/musicAcceptanceFixture'
import { ReelsEditor } from './ReelsEditor'

/** The Music acceptance document, in an isolated session. */
export function MusicAcceptance() {
  return (
    <View style={styles.root}>
      <VideoProvider initialProject={createMusicAcceptanceProject()}>
        <ReelsEditor />
      </VideoProvider>
    </View>
  )
}

const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: '#000000' } })
