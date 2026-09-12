import {
  hitTestDocument,
  snapCenter,
  snapRotation,
  type EditorStore,
  type Transform,
} from '@pictor-sdk/core'

/** The fitted canvas's size in dp, for turning touches into document units. */
export interface GestureMetrics {
  /** canvas size in dp (the fitted preview) */
  width: number
  height: number
}

/** Emitted the moment a gesture snaps — the hook for haptics. */
export interface GestureSnapEvent {
  kind: 'rotation' | 'centerX' | 'centerY'
}

/**
 * Host callbacks a gesture controller may fire.
 *
 * Callbacks rather than behaviour: haptics would mean a native dependency, so
 * the library reports the moment and the host decides what it means.
 */
export interface GestureControllerOptions {
  /** e.g. trigger haptics — optional callback, no haptics dependency here. */
  onSnap?: (event: GestureSnapEvent) => void
}

/**
 * Pure gesture → command translation, shared by the RN gesture wiring and
 * unit tests. Pan/pinch/rotate report cumulative deltas; the controller
 * recomputes the transform from the base captured at gesture start and
 * commits through a history batch so the whole gesture is ONE undo step.
 *
 * DECISION: shared values give 60fps feedback on the UI thread; document
 * commits hop to JS per frame (cheap — one reducer pass at preview scale)
 * inside the batch. True UI-thread document mutation would need a worklet
 * store and is out of scope for v0.1.
 */
export function createGestureController(
  store: Pick<EditorStore, 'getState' | 'dispatch' | 'select' | 'registry'>,
  getMetrics: () => GestureMetrics | null,
  options: GestureControllerOptions = {},
) {
  let active = 0
  let base: Transform | null = null
  let layerId: string | null = null
  let pan = { x: 0, y: 0 }
  let pinch = 1
  let rotate = 0
  const snapState = { rotation: false, centerX: false, centerY: false }

  function targetLayerId(): string | null {
    return store.getState().selection[0] ?? null
  }

  function begin() {
    if (active === 0) {
      layerId = targetLayerId()
      if (!layerId) return
      const layer = store.getState().document.layers.find((l) => l.id === layerId)
      if (!layer || layer.locked) {
        layerId = null
        return
      }
      base = { ...layer.transform }
      pan = { x: 0, y: 0 }
      pinch = 1
      rotate = 0
      snapState.rotation = snapState.centerX = snapState.centerY = false
      store.dispatch({ type: 'history/beginBatch', label: 'gesture' })
    }
    active++
  }

  function fireSnap(kind: GestureSnapEvent['kind'], snapped: boolean) {
    if (snapped && !snapState[kind]) options.onSnap?.({ kind })
    snapState[kind] = snapped
  }

  function commit() {
    if (!base || !layerId) return
    const metrics = getMetrics()
    if (!metrics || metrics.width === 0 || metrics.height === 0) return

    const rawX = base.x + pan.x / metrics.width
    const rawY = base.y + pan.y / metrics.height
    const rawRotation = base.rotation + rotate

    const sx = snapCenter(rawX)
    const sy = snapCenter(rawY)
    const sr = snapRotation(rawRotation)
    fireSnap('centerX', sx.snapped)
    fireSnap('centerY', sy.snapped)
    fireSnap('rotation', sr.snapped)

    store.dispatch({
      type: 'layer/transform',
      id: layerId,
      patch: {
        x: sx.value,
        y: sy.value,
        rotation: sr.value,
        scale: Math.max(0.01, base.scale * pinch),
      },
    })
  }

  function end() {
    if (active === 0) return
    active--
    if (active === 0) {
      if (layerId) store.dispatch({ type: 'history/endBatch' })
      base = null
      layerId = null
    }
  }

  return {
    /** Pan/pinch/rotate lifecycles — call begin/end once per recognizer. */
    begin,
    end,
    setPan(xDp: number, yDp: number) {
      pan = { x: xDp, y: yDp }
      commit()
    },
    setPinch(scale: number) {
      pinch = scale
      commit()
    },
    setRotate(rad: number) {
      rotate = rad
      commit()
    },
    /** Tap in canvas dp → hit-test → select (empty tap clears selection). */
    tap(xDp: number, yDp: number) {
      const metrics = getMetrics()
      if (!metrics) return
      const point = { x: xDp / metrics.width, y: yDp / metrics.height }
      const hit = hitTestDocument(store.getState().document, point, store.registry)
      store.select(hit ? [hit.id] : [])
    },
    /** true while a gesture is in flight (used to mute other UI). */
    isActive: () => active > 0,
  }
}

/** Turns raw gesture input into layer transforms, with snapping. */
export type GestureController = ReturnType<typeof createGestureController>
