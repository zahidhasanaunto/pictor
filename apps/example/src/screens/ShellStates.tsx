import { VideoProvider, createVideoProject } from '@pictor-sdk/video-core'
import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { ReelsEditor } from './ReelsEditor'

/**
 * The editor over a throwaway document, for capturing states.
 *
 * The empty state is the one state that cannot be photographed on the real
 * session without destroying it: reaching it means deleting every clip, and a
 * screenshot is not worth putting someone's project through six removals and six
 * undos on the hope that all twelve land.
 *
 * So this screen mounts its **own** `VideoProvider` over an empty project. The
 * session provider above navigation is untouched — a nested provider shadows it
 * for this subtree only — and nothing here reads or writes the persisted
 * session, so leaving this screen leaves the real document exactly as it was.
 *
 * **A diagnostics screen, not the production editor.** Development-only,
 * reachable from the example's menu, and with no place in a host application.
 * It exists so the state gallery can be complete without the gallery being
 * dangerous to produce — and so device gates have somewhere to run that cannot
 * reach the saved session. Nothing added here is written to it.
 */
export function ShellStatesEmpty() {
  return (
    <View style={styles.root}>
      <VideoProvider initialProject={createVideoProject()}>
        <ReelsEditor />
      </VideoProvider>
      <View style={styles.banner} pointerEvents="none">
        <Text style={styles.bannerText}>
          Diagnostics screen — throwaway session, nothing is saved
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
