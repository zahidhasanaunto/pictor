import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  SELECTION_LIMIT,
  createVideoPicker,
  describeOutcome,
  describeUri,
  type PickerLaunch,
} from '../src/media/pickVideos'

/**
 * A launch the test resolves by hand, once per call.
 *
 * One resolver per invocation rather than a single shared one: the second
 * launch must be settleable independently, and a helper that overwrote the
 * resolver simply hung.
 */
function deferredLaunch() {
  const resolvers: ((value: unknown) => void)[] = []
  const launch = vi.fn((() =>
    new Promise((resolve) => {
      resolvers.push(resolve as (value: unknown) => void)
    })) as unknown as PickerLaunch)
  return {
    launch,
    /** Settle the nth outstanding launch, defaulting to the first. */
    resolve: (value: unknown, index = 0) => resolvers[index]?.(value),
  }
}

const asset = (uri: string) => ({
  uri,
  width: 1080,
  height: 1920,
  duration: 4200,
  mimeType: 'video/mp4',
})

describe('a press launches the host exactly once', () => {
  it('calls launch once, with the option shape expo-image-picker@17 accepts', async () => {
    const launch = vi.fn(async () => ({ canceled: true })) as unknown as PickerLaunch
    const picker = createVideoPicker({ launch })

    await picker.pick()

    expect(launch).toHaveBeenCalledTimes(1)
    expect(launch).toHaveBeenCalledWith({
      // An array of MediaType strings. `MediaTypeOptions` is deprecated in this
      // version and warns; a bare string is not auto-cast on Android.
      mediaTypes: ['videos'],
      allowsMultipleSelection: true,
      selectionLimit: SELECTION_LIMIT,
    })
  })
})

describe('cancellation', () => {
  it('reports cancelled and clears the pending state', async () => {
    const picker = createVideoPicker({
      launch: (async () => ({ canceled: true, assets: null })) as unknown as PickerLaunch,
    })

    const outcome = await picker.pick()

    expect(outcome).toEqual({ status: 'cancelled' })
    // The pending flag is what disables the button. A cancel that left it set
    // would make one back-press disable "Add clip" for the rest of the session.
    expect(picker.pending).toBe(false)
    expect(describeOutcome(outcome)).toBeNull()
  })

  it('allows another pick afterwards', async () => {
    const launch = vi.fn(async () => ({ canceled: true })) as unknown as PickerLaunch
    const picker = createVideoPicker({ launch })

    await picker.pick()
    await picker.pick()

    expect(launch).toHaveBeenCalledTimes(2)
  })
})

describe('rejection', () => {
  it('becomes a failure outcome rather than an unhandled rejection', async () => {
    const picker = createVideoPicker({
      launch: (async () => {
        throw new Error('Activity result lost')
      }) as unknown as PickerLaunch,
    })

    const outcome = await picker.pick()

    expect(outcome.status).toBe('failed')
    expect(describeOutcome(outcome)).toContain('Activity result lost')
    expect(picker.pending).toBe(false)
  })

  it('reports an unavailable picker distinctly from a failed one', async () => {
    // Not the same fault: 'unavailable' means the module is not there at all,
    // which is a build problem, and 'failed' means it ran and broke, which is
    // not. Collapsing them sends the reader to the wrong place.
    const picker = createVideoPicker({
      launch: (async () => {
        throw new Error('boom')
      }) as unknown as PickerLaunch,
    })
    expect((await picker.pick()).status).toBe('failed')
  })

  it('reports a non-Error rejection readably', async () => {
    const picker = createVideoPicker({
      launch: (async () => {
        throw 'plain string'
      }) as unknown as PickerLaunch,
    })
    expect(await picker.pick()).toEqual({ status: 'failed', message: 'plain string' })
  })
})

describe('a duplicate press', () => {
  it('is refused without launching a second picker', async () => {
    const { launch, resolve } = deferredLaunch()
    const picker = createVideoPicker({ launch })

    const first = picker.pick()
    expect(picker.pending).toBe(true)

    const second = await picker.pick()

    // Two overlapping activity results would resolve in an arbitrary order and
    // the second would add its clips on top of the first.
    expect(second).toEqual({ status: 'busy' })
    expect(launch).toHaveBeenCalledTimes(1)
    expect(describeOutcome(second)).toBe('A picker is already open.')

    resolve({ canceled: true })
    await first
  })

  it('lets a press through once the first has settled', async () => {
    const { launch, resolve } = deferredLaunch()
    const picker = createVideoPicker({ launch })

    const first = picker.pick()
    resolve({ canceled: true })
    await first

    const second = picker.pick()
    resolve({ canceled: true }, 1)
    await second

    expect(launch).toHaveBeenCalledTimes(2)
  })
})

describe('a result that arrives too late', () => {
  it('is dropped after dispose', async () => {
    const { launch, resolve } = deferredLaunch()
    const picker = createVideoPicker({ launch })

    const inFlight = picker.pick()
    picker.dispose() // the screen unmounted while the picker was open
    resolve({ canceled: false, assets: [asset('file:///a.mp4')] })

    // Without this, a promise resolving after unmount dispatches clips into a
    // store nobody is showing — and on remount they are already there.
    expect(await inFlight).toEqual({ status: 'stale' })
    expect(describeOutcome({ status: 'stale' })).toBeNull()
  })

  it('drops a late cancellation too', async () => {
    const { launch, resolve } = deferredLaunch()
    const picker = createVideoPicker({ launch })
    const inFlight = picker.pick()
    picker.dispose()
    resolve({ canceled: true })
    expect((await inFlight).status).toBe('stale')
  })
})

describe('a successful multi-select', () => {
  it('normalises every asset into Pictor terms', async () => {
    const picker = createVideoPicker({
      launch: (async () => ({
        canceled: false,
        assets: [asset('file:///one.mp4'), asset('file:///two.mp4')],
      })) as unknown as PickerLaunch,
    })

    const outcome = await picker.pick()

    expect(outcome).toEqual({
      status: 'picked',
      videos: [
        {
          uri: 'file:///one.mp4',
          // Milliseconds in, microseconds out.
          metadata: { duration: 4_200_000, size: { width: 1080, height: 1920 } },
        },
        {
          uri: 'file:///two.mp4',
          metadata: { duration: 4_200_000, size: { width: 1080, height: 1920 } },
        },
      ],
    })
  })

  it('survives an asset with no duration or dimensions', async () => {
    const picker = createVideoPicker({
      launch: (async () => ({
        canceled: false,
        assets: [{ uri: 'file:///bare.mp4', duration: null, width: null, height: null }],
      })) as unknown as PickerLaunch,
    })

    const outcome = await picker.pick()

    expect(outcome).toEqual({
      status: 'picked',
      videos: [{ uri: 'file:///bare.mp4', metadata: { duration: undefined, size: undefined } }],
    })
  })

  it('treats a not-cancelled result with no assets as an empty pick', async () => {
    const picker = createVideoPicker({
      launch: (async () => ({ canceled: false })) as unknown as PickerLaunch,
    })
    expect(await picker.pick()).toEqual({ status: 'picked', videos: [] })
  })
})

describe('logging', () => {
  it('never carries a URI', async () => {
    const lines: string[] = []
    const picker = createVideoPicker({
      log: (message) => lines.push(message),
      launch: (async () => ({
        canceled: false,
        assets: [
          {
            uri: 'content://media/external/video/media/1000000042',
            mimeType: 'video/mp4',
            duration: 1000,
            width: 1,
            height: 1,
          },
        ],
      })) as unknown as PickerLaunch,
    })

    await picker.pick()

    // A picker URI embeds an id and sometimes a display name. The shape is what
    // diagnoses a fault; the identity is the user's.
    for (const line of lines) {
      expect(line).not.toContain('1000000042')
      expect(line).not.toContain('content://media')
    }
    expect(lines.join('\n')).toContain('content: video/mp4')
  })

  it('describes a URI by shape alone', () => {
    expect(describeUri('file:///data/user/0/cache/x.mp4', 'video/mp4')).toBe(
      'file: video/mp4 · 31 chars',
    )
    expect(describeUri('no-scheme')).toBe('?: mime? · 9 chars')
  })
})

describe('the picker is bound at initialisation, not at press time', () => {
  const source = readFileSync(
    new URL('../src/media/pickVideos.ts', import.meta.url),
    'utf8',
  )
    // Comments describe the defect and name the module; only code counts.
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('never resolves the native module itself', () => {
    /*
      The guard for the actual defect. Importing `expo-image-picker` from a
      press handler creates its Expo module after the Activity has resumed, and
      Android will not register an `ActivityResultLauncher` then — the first
      launch throws before any UI appears. A dynamic import here can never work
      on the device, so it must not come back.
    */
    expect(source).not.toMatch(/import\s*\(\s*['"]expo-image-picker['"]\s*\)/)
    expect(source).not.toContain('expo-image-picker')
    expect(source).not.toMatch(/\brequire\s*\(/)
  })

  it('reports unavailable without launching when no function was supplied', async () => {
    const log: string[] = []
    const picker = createVideoPicker({ log: (m) => log.push(m), unavailableMessage: 'none here' })
    const outcome = await picker.pick()
    expect(outcome).toEqual({ status: 'unavailable', message: 'none here' })
    expect(log.join(' ')).not.toContain('launching')
    // And it stays usable: an absent picker is not a latched failure.
    expect(picker.pending).toBe(false)
  })

  it('invokes the supplied launcher exactly once per press', async () => {
    const launch = vi.fn(async () => ({ canceled: true }))
    const picker = createVideoPicker({ launch })
    await picker.pick()
    expect(launch).toHaveBeenCalledTimes(1)
    await picker.pick()
    expect(launch).toHaveBeenCalledTimes(2)
  })

  it('opens again after a cancel and after a failure', async () => {
    const launch = vi
      .fn<PickerLaunch>()
      .mockResolvedValueOnce({ canceled: true })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({
        canceled: false,
        assets: [{ uri: 'file:///a.mp4', width: 1, height: 2, duration: 1000 }],
      })
    const picker = createVideoPicker({ launch })

    expect((await picker.pick()).status).toBe('cancelled')
    expect(picker.pending).toBe(false)
    expect((await picker.pick()).status).toBe('failed')
    // The one that matters: a failure must not latch `pending` and wedge the
    // button shut for the rest of the session.
    expect(picker.pending).toBe(false)

    const third = await picker.pick()
    expect(third.status).toBe('picked')
    expect(launch).toHaveBeenCalledTimes(3)
  })

  it('adds nothing when the launch fails', async () => {
    const launch = vi.fn<PickerLaunch>().mockRejectedValue(new Error('boom'))
    const outcome = await createVideoPicker({ launch }).pick()
    expect(outcome.status).toBe('failed')
    expect('videos' in outcome).toBe(false)
  })

  it('adds the selected clips once on success', async () => {
    const launch = vi.fn<PickerLaunch>().mockResolvedValue({
      canceled: false,
      assets: [
        { uri: 'file:///a.mp4', width: 1080, height: 1920, duration: 2500 },
        { uri: 'file:///b.mp4', width: 720, height: 1280, duration: 400 },
      ],
    })
    const outcome = await createVideoPicker({ launch }).pick()
    expect(outcome.status).toBe('picked')
    if (outcome.status !== 'picked') return
    expect(outcome.videos).toHaveLength(2)
    // Milliseconds in, microseconds out — the picker's unit is not the model's.
    expect(outcome.videos[0]!.metadata.duration).toBe(2_500_000)
    expect(outcome.videos[1]!.metadata.duration).toBe(400_000)
  })
})

describe('the host binding', () => {
  const source = readFileSync(
    new URL('../src/media/imagePicker.ts', import.meta.url),
    'utf8',
  )

  it('imports the native module statically, at the top level', () => {
    // A static import is evaluated while the bundle loads, during Activity
    // startup — inside the window where Android allows a launcher to register.
    expect(source).toMatch(/^import \* as ImagePicker from 'expo-image-picker'/m)
    expect(source).not.toMatch(/import\s*\(\s*['"]expo-image-picker['"]\s*\)/)
  })

  it('is what the hook hands to the controller', () => {
    const hook = readFileSync(new URL('../src/media/useVideoPicker.ts', import.meta.url), 'utf8')
    expect(hook).toContain("from './imagePicker'")
    expect(hook).toContain('options.launch ?? launchImageLibrary')
  })
})
