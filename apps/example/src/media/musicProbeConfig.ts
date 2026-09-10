import AsyncStorage from '@react-native-async-storage/async-storage'
import type { PreviewParts } from '@pictor/video-android'

/**
 * The bisect configuration, persisted so a fresh process can apply it.
 *
 * The failure is intermittent, and re-measuring it inside a warm process is not
 * the same experiment: the second player, its pump and the coordinator all
 * start with the screen. So a configuration is chosen, written, and the process
 * restarted — the run that matters is the one after the restart.
 *
 * Diagnostics-only. Its own key, so neither persisted user session is touched.
 */

const KEY = 'pictor.gate.music-probe-config'

/** @see MUSIC_PROBES */
export interface MusicProbe {
  id: number
  label: string
  /** Whether the preview audio hook runs at all. */
  previewEnabled: boolean
  parts: PreviewParts
}

/**
 * One component added at a time.
 *
 * Source audio is muted in every one of them, including the controls, so the
 * only difference between adjacent rows is the component named.
 */
export const MUSIC_PROBES: MusicProbe[] = [
  {
    id: 1,
    label: 'video only',
    previewEnabled: false,
    parts: { loadPlayer: false, startMix: false, positionPump: false, coordinator: false },
  },
  {
    id: 2,
    label: 'mix prepared, no player',
    previewEnabled: true,
    parts: { loadPlayer: false, startMix: false, positionPump: false, coordinator: false },
  },
  {
    id: 3,
    label: 'player loaded, paused',
    previewEnabled: true,
    parts: { loadPlayer: true, startMix: false, positionPump: false, coordinator: false },
  },
  {
    id: 4,
    label: 'mix playing',
    previewEnabled: true,
    parts: { loadPlayer: true, startMix: true, positionPump: false, coordinator: false },
  },
  {
    id: 5,
    label: '+ position pump',
    previewEnabled: true,
    parts: { loadPlayer: true, startMix: true, positionPump: true, coordinator: false },
  },
  {
    id: 6,
    label: '+ coordinator',
    previewEnabled: true,
    parts: { loadPlayer: true, startMix: true, positionPump: true, coordinator: true },
  },
]

export async function readMusicProbe(): Promise<MusicProbe> {
  try {
    const raw = await AsyncStorage.getItem(KEY)
    const id = raw === null ? 6 : Number(raw)
    return MUSIC_PROBES.find((p) => p.id === id) ?? MUSIC_PROBES[MUSIC_PROBES.length - 1]!
  } catch {
    // Unreadable means production: everything on.
    return MUSIC_PROBES[MUSIC_PROBES.length - 1]!
  }
}

export async function writeMusicProbe(id: number): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, String(id))
  } catch {
    // A probe that cannot be persisted simply does not survive the restart,
    // which the next run's reported configuration will show.
  }
}
