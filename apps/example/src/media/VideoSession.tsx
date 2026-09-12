import {
  VideoProvider,
  createVideoProject,
  deserializeSession,
  serializeSession,
  useVideoPlayhead,
  useVideoProject,
  type SessionRestore,
  type VideoProject,
} from '@pictor-sdk/video-core'
import AsyncStorage from '@react-native-async-storage/async-storage'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AppState, type AppStateStatus } from 'react-native'

/**
 * The editing session, owned above every screen.
 *
 * Two different losses have to be survived, and they need different answers.
 *
 * **A screen remount in the same process.** Navigating away and back, an error
 * boundary recovering, a re-render that changes a `key`. The store lives above
 * navigation, so nothing is lost and nothing has to be written down.
 *
 * **Activity or process recreation.** Android reclaiming a backgrounded app, a
 * configuration change, or — as measured — a system navigation gesture taking
 * the user to the launcher. The JavaScript heap is gone; only what was
 * serialized comes back. Hoisting alone does nothing here, which is why it is
 * not the whole fix.
 *
 * The document and the playhead are persisted. The selection, the active
 * gesture and any open history batch are not: see `session.ts` in
 * `@pictor-sdk/video-core` for why each of those is deliberately dropped.
 *
 * ## Restore happens before the first render of an editor
 *
 * The store is created *from* the restored project, not created empty and then
 * filled. Filling afterwards means the playlist reconciles twice — once against
 * nothing, once against the real document — which is two `setPlaylist` calls,
 * two decoder initialisations, and a visible stall.
 */

/**
 * Where a session is kept. Injected so a test can supply its own.
 *
 * Asynchronous, because durable storage is: a synchronous interface would force
 * either a blocking read on the JS thread at launch or a lie about when the data
 * arrived.
 */
export interface SessionStorage {
  read(): Promise<string | null>
  /** Replace the stored session. Must not leave a partial value behind. */
  write(json: string): Promise<void>
  /** Remove it. Called when the project becomes empty. */
  clear(): Promise<void>
}

/** The one key. Versioned in the envelope, not in the key. */
const SESSION_KEY = 'pictor.example.session.v1'

/**
 * Durable storage for the example.
 *
 * `@react-native-async-storage/async-storage` belongs to **this app**, not to
 * any `@pictor-sdk/*` package: persistence is a host's decision, and a library that
 * chose one would force it on every consumer. The abstraction above is the
 * seam — a host swapping in MMKV, a file, or its own document store changes
 * nothing else.
 *
 * ## Atomicity
 *
 * `setItem` on a single key is the atomic unit here: it either replaces the
 * value or leaves the previous one. There is no read-modify-write and no second
 * key that could disagree with the first, which is why the envelope is one
 * string rather than a project here and a playhead there.
 *
 * ## What a stored URI is worth
 *
 * The example persists picker-produced `file://` URIs, which are stable
 * identifiers: `expo-image-picker` copies the chosen media into the app's cache
 * and hands back a path. Stable is not permanent — **Android may evict the cache
 * under storage pressure**, and a restored project can then reference a file
 * that is gone. The document is still correct; the media behind it is not.
 * Pictor surfaces that as an unsupported source rather than pretending, and a
 * production host would copy media somewhere it owns instead of trusting a cache
 * path to outlive a session.
 */
export const defaultSessionStorage: SessionStorage = {
  async read() {
    try {
      return await AsyncStorage.getItem(SESSION_KEY)
    } catch {
      // Unreadable storage is the same situation as a corrupt session: an empty
      // editor with a reason beats a crash on launch.
      return null
    }
  },
  async write(json) {
    await AsyncStorage.setItem(SESSION_KEY, json)
  },
  async clear() {
    await AsyncStorage.removeItem(SESSION_KEY)
  },
}

export interface VideoSessionProps {
  storage?: SessionStorage
  /** Surfaced so a host can tell a first run from a failed restore. */
  onRestore?: (result: SessionRestore) => void
  children?: React.ReactNode
}

/**
 * Restore, then provide.
 *
 * @experimental
 */
export function VideoSessionProvider(props: VideoSessionProps) {
  const storage = props.storage ?? defaultSessionStorage

  /**
   * The restore, and whether it has finished.
   *
   * Nothing below renders until it has. Reading is asynchronous, and mounting an
   * editor against an empty project while the real one is still in flight is the
   * double-reconciliation this exists to avoid: a playlist for nothing, then a
   * playlist for the document, two decoder initialisations, and a visible stall.
   *
   * The wait is a storage read on a cold launch — well under a frame in
   * practice, and correctness here is worth more than saving it.
   */
  const [restored, setRestored] = useState<SessionRestore | null>(null)

  /**
   * Whether the restore seek has happened, for this session.
   *
   * Held here because this component is the session: it lives above navigation
   * and is not remounted by anything below it.
   */
  const restoredOnce = useRef(false)

  const onRestore = useRef(props.onRestore)
  onRestore.current = props.onRestore

  useEffect(() => {
    let cancelled = false
    void storage
      .read()
      .then((json) => deserializeSession(json))
      .catch((error: unknown) => ({
        status: 'unreadable' as const,
        message: error instanceof Error ? error.message : String(error),
      }))
      .then((result) => {
        if (cancelled) return
        setRestored(result)
        onRestore.current?.(result)
      })
    return () => {
      cancelled = true
    }
  }, [storage])

  const initialProject = useMemo<VideoProject>(
    () =>
      restored && restored.status === 'restored' ? restored.project : createVideoProject(),
    [restored],
  )

  if (!restored) return null

  return (
    <VideoProvider initialProject={initialProject}>
      <SessionWriter
        storage={storage}
        initialPlayheadUs={restored.status === 'restored' ? restored.playheadUs : 0}
        restored={restoredOnce}
      />
      {props.children}
    </VideoProvider>
  )
}

/**
 * Writes the session down, and restores the playhead once.
 *
 * Inside the provider because it needs the store; separate from it because a
 * component that both owns a store and subscribes to it re-renders its whole
 * subtree on every change.
 */
function SessionWriter(props: {
  storage: SessionStorage
  initialPlayheadUs: number
  /** Shared with the provider, so a remount of this component cannot rerun it. */
  restored: { current: boolean }
}) {
  const project = useVideoProject()
  const [playheadUs, seek] = useVideoPlayhead()

  /**
   * The restore seek, at most once per session.
   *
   * The flag belongs to the *provider*, not to this component: a ref here would
   * reset if this ever remounted, and a second restore would drag the playhead
   * back to where the process started however far the user had since moved.
   *
   * A fresh session issues no seek at all. Seeking to zero when the playhead is
   * already zero is a no-op that still counts as the editor having placed it,
   * and "nobody has moved the playhead yet" is worth being able to distinguish.
   */
  const { restored } = props
  useEffect(() => {
    if (restored.current) return
    restored.current = true
    if (props.initialPlayheadUs > 0) seek(props.initialPlayheadUs)
  }, [props.initialPlayheadUs, seek, restored])

  const latest = useRef({ project, playheadUs })
  latest.current = { project, playheadUs }

  /**
   * Written when the app leaves the foreground, and on unmount.
   *
   * Not on every edit: serializing a project on each finger sample of a trim is
   * work in the middle of a gesture, which is where this app can least afford
   * it. Backgrounding is the moment recreation becomes possible, so it is the
   * moment the record has to be current.
   */
  useEffect(() => {
    const write = () => {
      const { project: current, playheadUs: at } = latest.current
      // An empty project deletes the session rather than storing emptiness.
      // Otherwise a user who cleared their timeline would find it restored as an
      // empty document forever, and "no session" and "a session with nothing in
      // it" would be indistinguishable on the next launch.
      if (current.clips.length === 0) {
        void props.storage.clear().catch(() => {})
        return
      }
      try {
        void props.storage.write(serializeSession(current, at)).catch(() => {})
      } catch {
        // A project that cannot be serialized is a bug worth surfacing, but not
        // by crashing on the way to the background.
      }
    }
    const subscription = AppState.addEventListener('change', (status: AppStateStatus) => {
      if (status !== 'active') write()
    })
    return () => {
      write()
      subscription.remove()
    }
  }, [props.storage])

  return null
}
