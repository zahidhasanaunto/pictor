import { drawAsPicture, Skia, type SkImage, type SkSize } from '@shopify/react-native-skia'
import { type ReactElement } from 'react'

/**
 * Record the same scene as the on-screen renderer, but rasterize offscreen
 * into CPU memory. In Skia 2.2.12, native dispose() is a no-op: GPU offscreen
 * snapshots can accumulate and be finalized on the GC thread. Raster surfaces
 * have no GL-context ownership and their storage can safely be reclaimed by GC.
 * dispose calls remain for implementations where they are effective (e.g. web).
 */
export async function drawOwnedImage(element: ReactElement, size: SkSize): Promise<SkImage> {
  const picture = await drawAsPicture(element)
  try {
    const surface = Skia.Surface.Make(size.width, size.height)
    if (!surface) throw new Error('offscreen surface allocation failed')
    try {
      surface.getCanvas().drawPicture(picture)
      surface.flush()
      return surface.makeImageSnapshot()
    } finally {
      surface.dispose()
    }
  } finally {
    picture.dispose()
  }
}
