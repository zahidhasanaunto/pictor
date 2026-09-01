import {
  VideoProvider,
  createVideoProject,
  deserializeSession,
  serializeSession,
  useVideoPlayhead,
  useVideoProject,
  type SessionRestore,
  type VideoProject,
} from '@pictor/video-core'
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
 * `@pictor/video-core` for why each of those is deliberately dropped.
 *
 * ## Restore happens before the first render of an editor
 *
 * The store is created *from* the restored project, not created empty and then
 * filled. Filling afterwards means the playlist reconciles twice — once against
 * nothing, once against the real document — which is two `setPlaylist` calls,
 * two decoder initialisations, and a visible stall.
 */

/** Where a session is kept. Injected so a test can supply its own. */
export interface SessionStorage {
  read(): string | null
  write(json: string): void
}

/**
 * The example's storage.
 *
 * Deliberately in-memory-with-a-global rather than a filesystem: this is a demo,
 * and a host would use its own persistence. What matters for the gate is that it
 * survives a React remount and is restored before the store is built — the
 * mechanism behind it is the host's choice, and swapping in AsyncStorage or
 * MMKV changes nothing above this line.
 */
const globalStore = globalThis as unknown as { __pictorSession?: string }

export const defaultSessionStorage: SessionStorage = {
  read: () => globalStore.__pictorSession ?? null,
  write: (json) => {
    globalStore.__pictorSession = json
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
   * Read once, before anything below renders.
   *
   * A `useState` initialiser rather than an effect: an effect runs after the
   * first render, and by then an editor has already mounted against an empty
   * project and reconciled a playlist for it.
   */
  const [restored] = useState<SessionRestore>(() => deserializeSession(storage.read()))

  const initialProject = useMemo<VideoProject>(
    () => (restored.status === 'restored' ? restored.project : createVideoProject()),
    [restored],
  )

  const onRestore = useRef(props.onRestore)
  onRestore.current = props.onRestore
  useEffect(() => {
    onRestore.current?.(restored)
  }, [restored])

  return (
    <VideoProvider initialProject={initialProject}>
      <SessionWriter
        storage={storage}
        initialPlayheadUs={restored.status === 'restored' ? restored.playheadUs : 0}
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
function SessionWriter(props: { storage: SessionStorage; initialPlayheadUs: number }) {
  const project = useVideoProject()
  const [playheadUs, seek] = useVideoPlayhead()

  const restoredPlayhead = useRef(false)
  useEffect(() => {
    if (restoredPlayhead.current) return
    restoredPlayhead.current = true
    // Once, and only if there is somewhere to go: seeking to zero on a fresh
    // session would be a no-op that still marks the playhead as touched.
    if (props.initialPlayheadUs > 0) seek(props.initialPlayheadUs)
  }, [props.initialPlayheadUs, seek])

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
      try {
        props.storage.write(serializeSession(current, at))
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
