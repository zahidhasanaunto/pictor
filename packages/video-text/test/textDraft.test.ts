import { describe, expect, it, vi } from 'vitest'
import {
  SYSTEM_FACE,
  fontBlockedReason,
  type FontCatalog,
  type FontFace,
  type FontStatus,
} from '../src/fontCatalog'
import { createTextDraft } from '../src/textDraft'
import { createTextOverlay, readTextData } from '../src/textSession'

/**
 * The text sheet's draft: local until confirmed, one command on commit.
 *
 * Nothing here dispatches. A draft holds the edit, says whether it may be
 * saved, and produces exactly one payload when it is — so Cancel is not "undo
 * the things we already did", it is "there was nothing to undo".
 */

const face = (id: string, over: Partial<FontFace> = {}): FontFace => ({
  id,
  family: `family-${id}`,
  label: `Label ${id}`,
  ...over,
})

/** A catalog whose statuses a test can move, with a revision that follows. */
function stubCatalog(initial: Record<string, FontStatus> = {}) {
  const faces = [SYSTEM_FACE, face('a'), face('b')]
  let statuses: Record<string, FontStatus> = { a: 'ready', b: 'ready', ...initial }
  let revision = 1
  const listeners = new Set<() => void>()
  const catalog: FontCatalog = {
    snapshot: () => ({
      revision,
      faces,
      status: (id) => (id === SYSTEM_FACE.id ? 'ready' : (statuses[id] ?? 'missing')),
    }),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return {
    catalog,
    faces,
    set(id: string, status: FontStatus) {
      statuses = { ...statuses, [id]: status }
      revision += 1
      for (const l of [...listeners]) l()
    },
    listenerCount: () => listeners.size,
  }
}

describe('the system face', () => {
  it('is an explicit, guaranteed-ready face rather than a fallback', () => {
    // A fallback is something that happens to you; a face is something you
    // chose. Only the second can be saved honestly.
    const { catalog } = stubCatalog()
    expect(SYSTEM_FACE.id).toBeTruthy()
    expect(catalog.snapshot().faces.map((f) => f.id)).toContain(SYSTEM_FACE.id)
    expect(catalog.snapshot().status(SYSTEM_FACE.id)).toBe('ready')
  })
})

describe('what a font’s state blocks, and what it says', () => {
  it('says nothing when the face is ready', () => {
    expect(fontBlockedReason(face('a'), 'ready')).toBeNull()
  })

  it('names the face while it is loading', () => {
    expect(fontBlockedReason(face('a'), 'pending')).toBe('Loading font: Label a')
  })

  it('names the face when it cannot be had', () => {
    expect(fontBlockedReason(face('a'), 'missing')).toBe('Font unavailable: Label a')
  })

  it('names the label, never the identifier', () => {
    // The id is resource identity and the label is for reading. Showing the id
    // would be showing a person a database key.
    const message = fontBlockedReason(face('a', { label: 'Playfair Display' }), 'pending')
    expect(message).toBe('Loading font: Playfair Display')
    expect(message).not.toContain('family-a')
  })
})

describe('creating text', () => {
  it('stays a draft until there is something to show', () => {
    const { catalog } = stubCatalog()
    const draft = createTextDraft({ start: 1_000_000, catalog })
    expect(draft.canSave()).toBe(false)
    expect(draft.commit()).toBeNull()

    draft.setText('Hello')
    expect(draft.canSave()).toBe(true)
    const result = draft.commit()
    expect(result?.kind).toBe('create')
  })

  it('refuses blank content however it is spelled', () => {
    const { catalog } = stubCatalog()
    const draft = createTextDraft({ start: 0, catalog })
    for (const text of ['', '   ', '\n\t']) {
      draft.setText(text)
      expect(draft.canSave()).toBe(false)
      expect(draft.commit()).toBeNull()
    }
  })

  it('cannot be saved while its font is loading, and says why', () => {
    const { catalog, set } = stubCatalog({ a: 'pending' })
    const draft = createTextDraft({ start: 0, catalog })
    draft.setText('Hello')
    draft.setFace('a')
    expect(draft.canSave()).toBe(false)
    expect(draft.blockedReason()).toBe('Loading font: Label a')

    set('a', 'ready')
    expect(draft.canSave()).toBe(true)
    expect(draft.blockedReason()).toBeNull()
  })

  it('cannot be saved with a font that is unavailable', () => {
    const { catalog } = stubCatalog({ a: 'missing' })
    const draft = createTextDraft({ start: 0, catalog })
    draft.setText('Hello')
    draft.setFace('a')
    expect(draft.canSave()).toBe(false)
    expect(draft.blockedReason()).toBe('Font unavailable: Label a')
    // And the way out is choosing another face, not saving something else.
    draft.setFace(SYSTEM_FACE.id)
    expect(draft.canSave()).toBe(true)
  })

  it('stores the face id, not only the family', () => {
    const { catalog } = stubCatalog()
    const draft = createTextDraft({ start: 0, catalog })
    draft.setText('Hello')
    draft.setFace('a')
    const result = draft.commit()
    // Narrowed rather than cast: a cast would still typecheck if commit ever
    // started returning the other shape.
    if (result?.kind !== 'create') throw new Error('expected a created overlay')
    const data = readTextData(result.overlay)!
    expect(data.spans[0]!.fontId).toBe('a')
    expect(data.spans[0]!.fontFamily).toBe('family-a')
  })

  it('creates nothing at all when cancelled', () => {
    const { catalog } = stubCatalog()
    const draft = createTextDraft({ start: 0, catalog })
    draft.setText('Hello')
    draft.cancel()
    expect(draft.commit()).toBeNull()
  })
})

describe('editing an existing overlay', () => {
  const existing = () =>
    createTextOverlay({ start: 2_000_000, text: 'Before', span: { fontFamily: 'family-a', fontId: 'a' } })

  it('commits exactly one patch for a whole editing session', () => {
    const { catalog } = stubCatalog()
    const overlay = existing()
    const draft = createTextDraft({ overlay, catalog })
    draft.setText('After')
    draft.setSize(0.2)
    draft.setColor('#ff0000')
    draft.setAlign('left')

    const result = draft.commit()
    if (result?.kind !== 'patch') throw new Error('expected a patch')
    // One payload, one dispatch, one undo — not four.
    const next = readTextData({ ...overlay, ...result.patch })!
    expect(next.spans[0]!.text).toBe('After')
    expect(next.spans[0]!.fontSize).toBe(0.2)
    expect(next.spans[0]!.color).toBe('#ff0000')
    expect(next.align).toBe('left')
  })

  it('changes nothing when cancelled', () => {
    const { catalog } = stubCatalog()
    const draft = createTextDraft({ overlay: existing(), catalog })
    draft.setText('After')
    draft.cancel()
    expect(draft.commit()).toBeNull()
  })

  it('keeps the declared font on cancel even when it is unavailable', () => {
    /*
      The overlay was authored with a face this device does not have. Cancelling
      must not quietly rewrite it to System — that would be the editor changing
      a document because it could not draw it.
    */
    const { catalog } = stubCatalog({ a: 'missing' })
    const overlay = existing()
    const draft = createTextDraft({ overlay, catalog })
    expect(draft.face().id).toBe('a')
    expect(draft.blockedReason()).toBe('Font unavailable: Label a')
    draft.cancel()
    expect(draft.commit()).toBeNull()
    expect(readTextData(overlay)!.spans[0]!.fontId).toBe('a')
  })

  it('never writes System over an unavailable font', () => {
    const { catalog } = stubCatalog({ a: 'missing' })
    const draft = createTextDraft({ overlay: existing(), catalog })
    draft.setText('After')
    // Blocked, so there is no patch to write at all.
    expect(draft.canSave()).toBe(false)
    expect(draft.commit()).toBeNull()
  })

  it('reports an unknown persisted face as missing rather than remapping it', () => {
    // A project authored elsewhere. The face is not in the catalog; it stays
    // named, stays missing, and blocks export rather than becoming something
    // else that looks fine.
    const { catalog } = stubCatalog()
    const overlay = createTextOverlay({
      start: 0, text: 'Imported', span: { fontFamily: 'Nope', fontId: 'not-in-catalog' },
    })
    const draft = createTextDraft({ overlay, catalog })
    expect(draft.face().id).toBe('not-in-catalog')
    expect(draft.status()).toBe('missing')
    expect(draft.blockedReason()).toContain('unavailable')
  })
})

describe('the catalog changing under an open sheet', () => {
  it('refreshes when a font becomes ready, through the revision', () => {
    const { catalog, set } = stubCatalog({ a: 'pending' })
    const draft = createTextDraft({ start: 0, catalog })
    draft.setText('Hello')
    draft.setFace('a')
    const before = draft.revision()
    set('a', 'ready')
    expect(draft.revision()).toBeGreaterThan(before)
    expect(draft.status()).toBe('ready')
  })

  it('unsubscribes when the sheet closes', () => {
    const { catalog, listenerCount } = stubCatalog()
    const draft = createTextDraft({ start: 0, catalog })
    expect(listenerCount()).toBe(1)
    draft.dispose()
    expect(listenerCount()).toBe(0)
  })

  it('ignores notifications after it is disposed', () => {
    const { catalog, set } = stubCatalog({ a: 'pending' })
    const onChange = vi.fn()
    const draft = createTextDraft({ start: 0, catalog, onChange })
    draft.dispose()
    set('a', 'ready')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not let an older session update a newer one', () => {
    /*
      Two sheets opened in sequence over the same catalog. The first one's
      subscription must not survive to touch the second — a stale notification
      updating a closed session is how a sheet reopens showing the previous
      edit.
    */
    const { catalog, set, listenerCount } = stubCatalog({ a: 'pending' })
    const first = createTextDraft({ start: 0, catalog })
    first.dispose()
    const second = createTextDraft({ start: 0, catalog })
    expect(listenerCount()).toBe(1)
    set('a', 'ready')
    expect(second.revision()).toBeGreaterThan(0)
  })
})
