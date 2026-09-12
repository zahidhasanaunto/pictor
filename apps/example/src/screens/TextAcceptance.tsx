import { VideoProvider } from '@pictor-sdk/video-core'
import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { createTextAcceptanceProject } from '../media/textAcceptanceFixture'
import { ReelsEditor } from './ReelsEditor'

/**
 * The Text acceptance run, over an isolated document.
 *
 * Mounts its **own** `VideoProvider`, so the session provider above navigation
 * is shadowed for this subtree only and neither persisted user project is read
 * or written. The acceptance gate ends in a real export, a save to MediaStore
 * and a share — none of which may touch someone's actual work.
 *
 * Development-only, and with no place in a host application.
 */
export function TextAcceptance() {
  return (
    <View style={styles.root}>
      <VideoProvider initialProject={createTextAcceptanceProject()}>
        <ReelsEditor />
      </VideoProvider>
      <View style={styles.banner} pointerEvents="none">
        <Text style={styles.bannerText}>
          Diagnostics screen — Text acceptance fixture, nothing is saved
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
