import { StatusBar } from 'expo-status-bar'
import React, { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { VideoSessionProvider } from './src/media/VideoSession'
import { Headless } from './src/screens/Headless'
import { Media3Lab } from './src/screens/Media3Lab'
import { TimelineEditor } from './src/screens/TimelineEditor'
import { HeadlessVideo } from './src/screens/HeadlessVideo'
import { PipelineCheck } from './src/screens/PipelineCheck'
import { PostEditor } from './src/screens/PostEditor'
import { ReelsEditor } from './src/screens/ReelsEditor'
import { ShellStatesEmpty } from './src/screens/ShellStates'
import { TextTrackFixture } from './src/screens/TextTrackFixture'
import { TextAcceptance } from './src/screens/TextAcceptance'
import { MusicAcceptance } from './src/screens/MusicAcceptance'
import { SharedClockSpike } from './src/screens/SharedClockSpike'
import { RenderLab } from './src/screens/RenderLab'
import { StoryEditor } from './src/screens/StoryEditor'
import { LayoutCheck } from './device-tests/LayoutCheck'
import { TextMeasureCheck } from './device-tests/TextMeasureCheck'

const SCREENS = {
  textMeasureCheck: { title: 'Text Measurement Check', component: TextMeasureCheck },
  layoutCheck: { title: 'Layout Check', component: LayoutCheck },
  reels: { title: 'Reels Editor', component: ReelsEditor },
  // Development only: the editor over a throwaway empty document, so the empty
  // state can be captured without deleting the saved project to reach it.
  reelsEmpty: { title: 'Reels Editor (empty state)', component: ShellStatesEmpty },
  textFixture: { title: 'Text track fixture', component: TextTrackFixture },
  textAcceptance: { title: 'Text acceptance', component: TextAcceptance },
  musicAcceptance: { title: 'Music acceptance', component: MusicAcceptance },
  // Diagnostic scaffolding, like the lab screens below: its controls refuse
  // unless the native diagnostics boundary was compiled in.
  sharedClockSpike: { title: 'Shared-clock spike', component: SharedClockSpike },
  postEditor: { title: 'Post Editor (default UI)', component: PostEditor },
  storyEditor: { title: 'Story Editor', component: StoryEditor },
  renderLab: { title: 'Render Lab', component: RenderLab },
  headless: { title: 'Headless (core hooks only)', component: Headless },
  headlessVideo: { title: 'Headless Video (timeline only)', component: HeadlessVideo },
  pipelineCheck: { title: 'Pipeline Check', component: PipelineCheck },
  media3: { title: 'Media3 One-Clip', component: Media3Lab },
  // Diagnostic scaffolding: counters, fixtures and probes. Not the product.
  timeline: { title: 'Timeline Editor (dev)', component: TimelineEditor },
} as const

type ScreenKey = keyof typeof SCREENS

/**
 * Shows a render error instead of killing the process.
 *
 * A red-box in a release build is a bundle offset and nothing else; the message
 * is what says which call was undefined.
 */
class Boundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  override render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <View style={{ flex: 1, backgroundColor: '#200', padding: 20, paddingTop: 80 }}>
        <Text selectable style={{ color: '#f88', fontSize: 13, marginBottom: 10 }}>
          {String(error.message)}
        </Text>
        <Text selectable style={{ color: '#caa', fontSize: 10 }}>
          {String(error.stack).slice(0, 1400)}
        </Text>
      </View>
    )
  }
}

/**
 * The session sits above navigation, and above the error boundary.
 *
 * Everything below can unmount — a screen change, a boundary catching a render
 * error — without the document going with it. What it cannot survive on its own
 * is Android recreating the process, which is why the session also persists; see
 * `VideoSession.tsx`.
 */
export default function App() {
  return (
    <VideoSessionProvider>
      <Screens />
    </VideoSessionProvider>
  )
}

function Screens() {
  const [screen, setScreen] = useState<ScreenKey | null>(null)

  if (screen) {
    const Active = SCREENS[screen].component
    return (
      <GestureHandlerRootView style={styles.root}>
        <View style={styles.container}>
          <Pressable onPress={() => setScreen(null)} style={styles.back}>
            <Text style={styles.backText}>‹ back</Text>
          </Pressable>
          <Boundary>
            <Active />
          </Boundary>
          <StatusBar style="light" />
        </View>
      </GestureHandlerRootView>
    )
  }

  return (
    <View style={[styles.container, styles.menu]}>
      <Text style={styles.title}>Pictor</Text>
      {(Object.keys(SCREENS) as ScreenKey[]).map((key) => (
        <Pressable key={key} onPress={() => setScreen(key)} style={styles.item}>
          <Text style={styles.itemText}>{SCREENS[key].title}</Text>
        </Pressable>
      ))}
      <StatusBar style="light" />
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  container: { flex: 1, backgroundColor: '#000', paddingTop: 60 },
  menu: { alignItems: 'center', justifyContent: 'center' },
  title: { color: '#fff', fontSize: 32, fontWeight: '700', marginBottom: 24 },
  item: { padding: 14, backgroundColor: '#1a1a1a', borderRadius: 10, marginVertical: 6, minWidth: 220 },
  itemText: { color: '#fff', textAlign: 'center', fontSize: 16 },
  back: { position: 'absolute', top: 48, left: 14, zIndex: 10, padding: 8 },
  backText: { color: '#4af', fontSize: 16 },
})
