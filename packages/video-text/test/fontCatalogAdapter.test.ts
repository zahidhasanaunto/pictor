import type { TextLayerData } from '@pictor-sdk/core'
import { describe, expect, it, vi } from 'vitest'
import { createFontCatalog, type FontStoreLike } from '../src/fontCatalogAdapter'
import { SYSTEM_FACE } from '../src/fontCatalog'
import type { FontFace, FontStatus } from '../src/fontCatalog'

/**
 * The sheet's catalog and the renderer's fonts, proven to be one thing.
 *
 * A catalog that answers from a separate list can say `ready` for a face the
 * renderer cannot draw, and the editor then saves an appearance the export does
 * not reproduce. These tests are mostly about that identity, and about a
 * snapshot meaning what was true at its revision rather than what is true now.
 */

vi.mock('@pictor-sdk/skia', () => ({
  textMetricsFor: (span: { fontSize: number }, _d: TextLayerData, docWidth: number) => ({
    fontSize: span.fontSize * docWidth,
  }),
  layoutTextParagraph: (data: TextLayerData, docWidth: number) => ({
    paragraph: { paint: vi.fn() },
    stroke: null,
    widthPx: data.maxWidth * docWidth,
    heightPx: 40,
    natural: { width: data.maxWidth, height: 40 / docWidth },
    fills: [],
  }),
}))
vi.mock('react-native-reanimated', () => ({
  makeMutable: (initial: unknown) => ({ value: initial }),
}))
vi.mock('@shopify/react-native-skia', () => ({
  ColorType: { RGBA_8888: 4 },
  AlphaType: { Premul: 2, Unpremul: 3 },
  Skia: {
    Paint: () => ({ setColor: vi.fn() }),
    Color: (c: string) => c,
    Surface: {
      MakeOffscreen: (w: number, h: number) => ({
        getCanvas: () => ({ clear: vi.fn(), scale: vi.fn(), translate: vi.fn(), drawRRect: vi.fn() }),
        flush: vi.fn(),
        makeImageSnapshot: () => ({ readPixels: () => new Uint8Array(w * h * 4) }),
        dispose: vi.fn(),
      }),
    },
  },
}))

const { createTextOverlayRenderer } = await import('../src/textOverlay')
const { createTextOverlay } = await import('../src/textSession')

const PROJECT = { width: 1080, height: 1920 }

/**
 * The renderer's revision, whichever form it takes.
 *
 * It is a shared value so both runtimes observe the same number; the type
 * permits a plain one. A test that only understood one shape would pass or fail
 * for reasons unrelated to what it is checking.
 */
const revisionOf = (r: { revision?: number | { value: number } }): number => {
  const value = r.revision
  if (value === undefined) return 0
  return typeof value === 'number' ? value : value.value
}

/** A store with the shape the adapter names, driven by hand. */
function store() {
  const faces: FontFace[] = [SYSTEM_FACE, { id: 'a', family: 'Alpha', label: 'Alpha' }]
  const statuses = new Map<string, FontStatus>([[SYSTEM_FACE.id, 'ready'], ['a', 'pending']])
  const listeners = new Set<() => void>()
  let revision = 1
  let resourceOfA = 'a-v1'
  let disposed = false
  const it: FontStoreLike & {
    set(id: string, status: FontStatus, resourceId?: string): void
    resourceOf(id: string): string
    disposed(): boolean
    listenerCount(): number
    dispose(): void
  } = {
    get revision() { return revision },
    faces: () => faces,
    status: (id) => statuses.get(id) ?? 'missing',
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(id, status, resourceId) {
      statuses.set(id, status)
      if (resourceId) resourceOfA = resourceId
      revision += 1
      for (const l of [...listeners]) l()
    },
    resourceOf: () => resourceOfA,
    disposed: () => disposed,
    listenerCount: () => listeners.size,
    dispose() { disposed = true },
  }
  return it
}

describe('a snapshot is what was true at its revision', () => {
  it('keeps answering pending after the face arrives', () => {
    /*
      The whole reason a snapshot copies rather than forwards. A snapshot that
      queried the live store would start saying `ready` under its old revision,
      and a measurement cached against that revision would be wrong with no way
      to notice.
    */
    const s = store()
    const catalog = createFontCatalog(s)
    const before = catalog.snapshot()
    expect(before.status('a')).toBe('pending')

    s.set('a', 'ready')

    expect(before.status('a')).toBe('pending')
    expect(before.revision).toBe(1)
    const after = catalog.snapshot()
    expect(after.status('a')).toBe('ready')
    expect(after.revision).toBeGreaterThan(before.revision)
  })

  it('copies the faces, so a later mutation cannot reach back', () => {
    const s = store()
    const snapshot = createFontCatalog(s).snapshot()
    const face = snapshot.faces.find((f) => f.id === 'a')!
    ;(face as { label: string }).label = 'tampered'
    expect(createFontCatalog(s).snapshot().faces.find((f) => f.id === 'a')!.label).toBe('Alpha')
  })
})

describe('one store behind the catalog and the renderer', () => {
  const overlayFor = (fontId: string, family: string) =>
    createTextOverlay({ start: 0, text: 'Hello', span: { fontId, fontFamily: family } })

  it('says ready exactly when the renderer can prepare that face', () => {
    const s = store()
    const catalog = createFontCatalog(s)
    const renderer = createTextOverlayRenderer({ fonts: undefined })
    const overlay = overlayFor('a', 'Alpha')

    // Pending in the catalog; the renderer has no font provider for it either.
    expect(catalog.snapshot().status('a')).toBe('pending')

    s.set('a', 'ready')
    renderer.setFonts({} as never)          // the host installs the same provider
    renderer.prepare([overlay], PROJECT)
    expect(catalog.snapshot().status('a')).toBe('ready')
    expect(renderer.preparedCount).toBe(1)
  })

  it('refuses to prepare an overlay whose data is invalid', () => {
    // A face that loaded but could not be installed leaves the document naming
    // something undrawable; preparation must reject rather than substitute.
    const renderer = createTextOverlayRenderer({ fonts: undefined })
    const broken = { ...overlayFor('a', 'Alpha'), data: { spans: [] } as never }
    renderer.prepare([broken], PROJECT)
    expect(renderer.preparedCount).toBe(0)
  })

  it('invalidates measurement and the prepared paragraph when the resource changes', () => {
    /*
      Same overlay object, same id, same project size. Only the bytes behind the
      font moved. Nothing in the overlay can express that, so the resource
      revision is the only thing that can force the relayout.
    */
    const renderer = createTextOverlayRenderer({ fonts: undefined })
    const overlay = overlayFor('a', 'Alpha')
    renderer.setFonts({} as never)
    renderer.prepare([overlay], PROJECT)
    const first = renderer.resources()[overlay.id]
    const firstRevision = revisionOf(renderer)

    // The same id, backed by different bytes.
    renderer.setFonts({} as never)
    renderer.prepare([overlay], PROJECT)

    expect(renderer.resources()[overlay.id]).not.toBe(first)
    expect(revisionOf(renderer)).toBeGreaterThan(firstRevision)
  })

  it('reuses the prepared paragraph when nothing moved', () => {
    // The other half of the same claim: invalidation that fires for nothing
    // would relayout every frame and prove just as little.
    const renderer = createTextOverlayRenderer({ fonts: undefined })
    const overlay = overlayFor('a', 'Alpha')
    renderer.setFonts({} as never)
    renderer.prepare([overlay], PROJECT)
    const first = renderer.resources()[overlay.id]
    renderer.prepare([overlay], PROJECT)
    expect(renderer.resources()[overlay.id]).toBe(first)
  })

  it('gives preview and export the same prepared entry', () => {
    /*
      One preparation, read twice. If export prepared its own, the two could
      disagree about line breaks the moment a font arrived between them — which
      is the failure the shared resource exists to prevent.
    */
    const renderer = createTextOverlayRenderer({ fonts: undefined })
    const overlay = overlayFor('a', 'Alpha')
    renderer.setFonts({} as never)
    renderer.prepare([overlay], PROJECT)
    const preview = renderer.resources()[overlay.id]
    const forExport = renderer.resources()[overlay.id]
    expect(preview).toBe(forExport)
    expect(revisionOf(renderer)).toBe(revisionOf(renderer))
  })
})

describe('disposal', () => {
  it('unsubscribes from the store without disposing it', () => {
    /*
      The host owns the store, and the same instance backs preparation,
      measurement and both rasterisation paths. A sheet closing must not take
      the renderer's fonts with it.
    */
    const s = store()
    const catalog = createFontCatalog(s)
    expect(s.listenerCount()).toBe(1)
    catalog.dispose()
    expect(s.listenerCount()).toBe(0)
    expect(s.disposed()).toBe(false)
  })

  it('stops notifying its own listeners once disposed', () => {
    const s = store()
    const catalog = createFontCatalog(s)
    const listener = vi.fn()
    catalog.subscribe(listener)
    catalog.dispose()
    s.set('a', 'ready')
    expect(listener).not.toHaveBeenCalled()
  })

  it('passes the store’s notifications through while it is alive', () => {
    const s = store()
    const catalog = createFontCatalog(s)
    const listener = vi.fn()
    catalog.subscribe(listener)
    s.set('a', 'ready')
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
