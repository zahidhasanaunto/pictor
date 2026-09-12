import AsyncStorage from '@react-native-async-storage/async-storage'
import type { PreviewParts } from '@pictor-sdk/video-android'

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

/**
 * Which playback stack the shared-clock spike screen builds.
 *
 * Three matched configurations for the graphics-retention question, each
 * needing its own fresh process: mixing them in one process cannot say which
 * owner accumulated, and a counter returning to zero does not prove the GPU
 * gave the pages back.
 */
const LIFECYCLE_KEY = 'pictor.gate.spike-lifecycle'

/** @see LIFECYCLE_KEY */
export type SpikeLifecycle =
  /** The production player and surface. No CompositionPlayer, no ring. */
  | 'production'
  /** CompositionPlayer on the same surface path, ring disabled. */
  | 'composition'
  /** CompositionPlayer with the ring enabled. */
  | 'ring'

export async function readSpikeLifecycle(): Promise<SpikeLifecycle> {
  try {
    const raw = await AsyncStorage.getItem(LIFECYCLE_KEY)
    return raw === 'production' || raw === 'composition' ? raw : 'ring'
  } catch {
    return 'ring'
  }
}

export async function writeSpikeLifecycle(value: SpikeLifecycle): Promise<void> {
  try {
    await AsyncStorage.setItem(LIFECYCLE_KEY, value)
  } catch {
    // A configuration that cannot be persisted does not survive the restart,
    // and the run reports which one it actually used.
  }
}

/** @see MUSIC_PROBES */
export interface MusicProbe {
  id: number
  label: string
  /** Whether the preview audio hook runs at all. */
  previewEnabled: boolean
  /**
   * Withhold the hook's React state publications, keeping every native call.
   *
   * The isolation control, not a component of the feature: it separates what
   * the hook *does* from what it makes React *re-render*.
   */
  suppressPublications?: boolean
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
    parts: { driftCorrection: true, loadPlayer: false, startMix: false, positionPump: false, coordinator: false },
  },
  {
    id: 2,
    label: 'mix prepared, no player',
    previewEnabled: true,
    parts: { driftCorrection: true, loadPlayer: false, startMix: false, positionPump: false, coordinator: false },
  },
  {
    id: 3,
    label: 'player loaded, paused',
    previewEnabled: true,
    parts: { driftCorrection: true, loadPlayer: true, startMix: false, positionPump: false, coordinator: false },
  },
  {
    id: 4,
    label: 'mix playing',
    previewEnabled: true,
    parts: { driftCorrection: true, loadPlayer: true, startMix: true, positionPump: false, coordinator: false },
  },
  {
    id: 5,
    label: '+ position pump',
    previewEnabled: true,
    parts: { driftCorrection: true, loadPlayer: true, startMix: true, positionPump: true, coordinator: false },
  },
  {
    id: 6,
    label: '+ coordinator',
    previewEnabled: true,
    parts: { driftCorrection: true, loadPlayer: true, startMix: true, positionPump: true, coordinator: true },
  },
  {
    /*
      Everything on, with the renders taken away.

      Deliberately last and deliberately not a bisect step: 1..6 add pieces of
      the feature, and this one subtracts something no shipped build can
      subtract. Audio cannot play here, because a hook that never publishes
      readiness never reports it — which is the point. It answers whether the
      freeze needs the re-renders, and nothing else.
    */
    id: 7,
    label: 'all, publications suppressed',
    previewEnabled: true,
    suppressPublications: true,
    parts: { driftCorrection: true, loadPlayer: true, startMix: true, positionPump: true, coordinator: true },
  },
]

/** The configuration a build with no probe set behaves as. */
function productionProbe(): MusicProbe {
  return MUSIC_PROBES.find((p) => p.id === 6)!
}

export async function readMusicProbe(): Promise<MusicProbe> {
  try {
    const raw = await AsyncStorage.getItem(KEY)
    // Absent means the shipped configuration, which is 6 — not the isolation
    // control that happens to sit last in the list.
    const id = raw === null ? 6 : Number(raw)
    return MUSIC_PROBES.find((p) => p.id === id) ?? productionProbe()
  } catch {
    // Unreadable means production: everything on, publishing normally.
    return productionProbe()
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
