import { describe, expect, it } from 'vitest'
import { describeTarget, resolveDestination } from '../src/exportDestination'

/**
 * What a destination has to be before anything is encoded.
 *
 * Two properties are worth more than the rest. Nothing here ever falls back to a
 * temporary — an export that reports success while the file is somewhere the
 * caller did not ask for is indistinguishable from one that worked. And no
 * reason contains a directory, because a refusal ends up in a log, a crash
 * report and whatever the host puts on screen.
 */

const file = (uri: string, overwrite?: boolean) =>
  resolveDestination({ kind: 'file', uri, ...(overwrite === undefined ? {} : { overwrite }) })

describe('the default', () => {
  it('is a temporary when nothing is asked for', () => {
    expect(resolveDestination()).toEqual({ destination: { kind: 'temporary' }, reasons: [] })
  })

  it('is a temporary when one is asked for', () => {
    expect(resolveDestination({ kind: 'temporary' }).destination).toEqual({ kind: 'temporary' })
  })
})

describe('file destinations it accepts', () => {
  it('takes a three-slash uri', () => {
    expect(file('file:///storage/emulated/0/Movies/reel.mp4').destination).toEqual({
      kind: 'file',
      path: '/storage/emulated/0/Movies/reel.mp4',
      overwrite: false,
    })
  })

  it('takes a one-slash uri, which names the same path', () => {
    expect(file('file:/tmp/reel.mp4').destination).toMatchObject({ path: '/tmp/reel.mp4' })
  })

  it('decodes percent escapes', () => {
    expect(file('file:///tmp/my%20reel%20%231.mp4').destination).toMatchObject({
      path: '/tmp/my reel #1.mp4',
    })
  })

  it('defaults overwrite to false', () => {
    // Refusing is recoverable; overwriting is not. The default is the one whose
    // mistake a caller can undo.
    expect(file('file:///tmp/a.mp4').destination).toMatchObject({ overwrite: false })
    expect(file('file:///tmp/a.mp4', true).destination).toMatchObject({ overwrite: true })
  })
})

describe('what it refuses, by name', () => {
  const refuse = (uri: string) => {
    const decision = file(uri)
    expect(decision.destination).toBeNull()
    expect(decision.reasons).toHaveLength(1)
    return decision.reasons[0]!
  }

  it('refuses a content uri, saying why rather than "unsupported"', () => {
    // Not a missing branch: a document provider need not be a filesystem, so
    // there is no directory to stage in and no rename to be atomic about.
    expect(refuse('content://media/external/video/media/42')).toMatch(/content/)
    expect(refuse('content://media/external/video/media/42')).toMatch(/atomically/)
  })

  it('refuses remote schemes', () => {
    expect(refuse('https://example.com/reel.mp4')).toMatch(/remote/)
    expect(refuse('http://example.com/reel.mp4')).toMatch(/remote/)
  })

  it('refuses read-only schemes', () => {
    expect(refuse('android.resource://dev.pictor.example/raw/clipa')).toMatch(/read-only/)
  })

  it('refuses an unknown scheme without pretending to know it', () => {
    expect(refuse('smb://nas/share/reel.mp4')).toMatch(/only file: is/)
  })

  it('refuses a bare path, which is relative to nothing in particular', () => {
    expect(refuse('/tmp/reel.mp4')).toMatch(/file: uri/)
    expect(refuse('reel.mp4')).toMatch(/file: uri/)
  })

  it('refuses a remote host in a file uri', () => {
    expect(refuse('file://nas/share/reel.mp4')).toMatch(/remote host/)
  })

  it('refuses a directory', () => {
    expect(refuse('file:///storage/emulated/0/Movies/')).toMatch(/directory/)
    expect(refuse('file:///storage/emulated/0/Movies/.')).toMatch(/directory/)
  })

  it('refuses a traversal rather than normalising it', () => {
    /*
      Normalising would mean a destination that names one directory and writes
      to another — and the staging file, which must live beside the target for
      publication to be a same-filesystem rename, would land by arithmetic the
      caller never did.
    */
    expect(refuse('file:///storage/emulated/0/Movies/../../reel.mp4')).toMatch(/\.\./)
  })

  it('refuses a malformed escape', () => {
    expect(refuse('file:///tmp/%zz.mp4')).toMatch(/malformed/)
  })

  it('refuses an embedded null', () => {
    expect(refuse('file:///tmp/a%00.mp4')).toMatch(/malformed/)
  })

  it('refuses an empty uri', () => {
    expect(refuse('   ')).toMatch(/no uri/)
  })

  it('refuses a destination kind it does not know', () => {
    const decision = resolveDestination({ kind: 'gallery' } as never)
    expect(decision.destination).toBeNull()
    expect(decision.reasons[0]).toMatch(/gallery/)
  })

  it('never falls back to a temporary', () => {
    for (const uri of [
      'content://media/external/video/media/42',
      'https://example.com/a.mp4',
      'file:///tmp/',
      '/tmp/a.mp4',
    ]) {
      expect(file(uri).destination).toBeNull()
    }
  })
})

describe('nothing leaks a private path', () => {
  it('keeps directories out of every refusal', () => {
    const secret = '/data/user/0/dev.pictor.example/files/private'
    const uris = [
      `${secret}/reel.mp4`,
      `content://${secret}/reel.mp4`,
      `file://${secret}/reel.mp4/`,
      `file://${secret}/../reel.mp4`,
      `file:///${secret}/%zz.mp4`,
    ]
    for (const uri of uris) {
      for (const reason of file(uri).reasons) {
        expect(reason).not.toContain('/data/user')
        expect(reason).not.toContain(secret)
      }
    }
  })

  it('names the file and nothing above it', () => {
    expect(describeTarget('/data/user/0/dev.pictor.example/files/reel.mp4')).toBe('reel.mp4')
    expect(describeTarget('/a/b/c/')).toBe('c')
    expect(describeTarget('/')).toBe('(unnamed)')
  })
})
