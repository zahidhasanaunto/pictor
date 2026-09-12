import { type Size, useEditorStore } from '@pictor-sdk/core'
import { useEffect, useState } from 'react'
import { selectResolvedSize, type ResolvedSizeState } from './math/imageSize'
import { createRenderer } from './renderer'
import { rendererForStore } from './rendererStore'

export { preferResolvedSize } from './math/imageSize'

/**
 * The decoded pixel size of an image source, or `null` until it resolves.
 *
 * `ImageLayerData.intrinsic` is only a hint: it may be `0 × 0` when the host
 * did not know the size up front, which is normal for a remote URL. The
 * renderer never trusts it — it uses the decoded image's real dimensions — so
 * anything that computes geometry (fit, bounds, reset, double-tap) has to use
 * the same number, or gestures and rendering silently disagree about the
 * aspect ratio.
 *
 * The size is stored alongside the source it was measured from, so swapping
 * sources reports `null` immediately rather than lending the new image the old
 * one's aspect ratio until it decodes.
 *
 * Resolution goes through the editor's shared asset cache, so this costs
 * nothing beyond a subscription: the image is the one the canvas already
 * decoded.
 */
export function useResolvedImageSize(source: unknown): Size | null {
  const store = useEditorStore()
  const renderer = rendererForStore(store, createRenderer)
  const [state, setState] = useState<ResolvedSizeState | null>(null)

  useEffect(() => {
    if (source == null) return
    let cancelled = false
    const read = () => {
      if (cancelled) return
      const image = renderer.assets.resolve(source)
      if (!image) return
      const size = { width: image.width(), height: image.height() }
      setState((current) =>
        current &&
        current.source === source &&
        current.size.width === size.width &&
        current.size.height === size.height
          ? current
          : { source, size },
      )
    }
    read()
    // a source that is still loading resolves later; the cache tells us when
    const unsubscribe = renderer.assets.subscribe(read)
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [renderer, source])

  // Selected against the *current* source rather than the one the effect last
  // saw, so a stale size is gone in the same render that changes the source.
  return selectResolvedSize(state, source)
}
