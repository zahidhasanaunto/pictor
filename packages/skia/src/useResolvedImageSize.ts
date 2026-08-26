import { type Size } from '@pictor/core'
export { preferResolvedSize } from './math/imageSize'
import { useEffect, useState } from 'react'
import { createRenderer } from './renderer'
import { rendererForStore } from './rendererStore'
import { useEditorStore } from '@pictor/core'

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
 * Resolution goes through the editor's shared asset cache, so this costs
 * nothing beyond a subscription: the image is the one the canvas already
 * decoded.
 */
export function useResolvedImageSize(source: unknown): Size | null {
  const store = useEditorStore()
  const renderer = rendererForStore(store, createRenderer)
  const [size, setSize] = useState<Size | null>(null)

  useEffect(() => {
    if (source == null) {
      setSize(null)
      return
    }
    const read = () => {
      const image = renderer.assets.resolve(source)
      if (!image) return
      const next = { width: image.width(), height: image.height() }
      setSize((current) =>
        current && current.width === next.width && current.height === next.height ? current : next,
      )
    }
    read()
    // a source that is still loading resolves later; the cache tells us when
    return renderer.assets.subscribe(read)
  }, [renderer, source])

  return size
}
