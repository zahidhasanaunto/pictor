const path = require('path')

/**
 * The fixture media, and where it lives on either side of a prebuild.
 *
 * Separate from the plugin so a test can assert the same names the copy uses,
 * without loading `expo/config-plugins` — which only resolves inside a prebuild.
 *
 * The names are lowercase because an Android resource identifier is the
 * filename, and the identifier alphabet is `[a-z0-9_]`. `clipa.mp4` is
 * therefore `android.resource://<package>/raw/clipa`. This is enforced by the
 * packaging step, not merely a convention: `provA.mp4` failed
 * `packageReleaseResources` outright with "'A' is not a valid file-based
 * resource name character".
 *
 * `clipa`/`clipb` are uniform colours, which identify a source and say nothing
 * about which frame of it is showing. `prova`/`provb` carry a per-frame channel
 * ramp — blue `30 + 0.7n` and red `30 + 1.1n` respectively — so one mean-colour
 * sample recovers both the source and its frame index. That is what makes a
 * stale texture at a seam distinguishable from a correct one; see
 * `docs/research/video-export.md` for how they are regenerated.
 */
/**
 * Fixtures the editor screen loads into a document.
 *
 * Every one of these must be referenced by `ReelsEditor.tsx`; a name only the
 * plugin knows is a file the screen cannot ask for.
 */
const EDITOR_FIXTURE_FILES = ['clipa.mp4', 'clipb.mp4']

/**
 * Fixtures only the export gate uses.
 *
 * Deliberately *not* reachable from the editor: they exist to be decoded and
 * measured, not composed. Requiring the screen to name them would mean adding a
 * reference for the sake of a test.
 */
const GATE_FIXTURE_FILES = [
  'prova.mp4',
  'provb.mp4',
  // The same ramps with a tone attached. Media3's speed path coordinates audio
  // and video, so "does speed keep the timeline honest" has a different answer
  // for a clip with an audio track than for one without, and both are tested.
  'provasnd.mp4',
  'provbsnd.mp4',
  /*
    Audiovisual, for the audio milestone.

    `avtone` carries a 440 Hz reference tone with a 2 kHz burst on each whole
    second, and a white video flash on exactly those frames, so a click can be
    aligned to a frame rather than to a timestamp. `avmute` is the same video
    with no audio track at all -- genuinely audio-less, which is a different case
    from a clip the timeline mutes.
  */
  'avtone.mp4',
  'avmute.mp4',
  /*
    Deliberately unlike each other, so format normalisation is exercised rather
    than assumed: `tone1k` is 48 kHz stereo at 1 kHz, `loud` is 44.1 kHz mono at
    660 Hz and near full scale. Distinct frequencies make each contribution to a
    mix separately measurable, and `loud` is loud enough that two of them must
    saturate.
  */
  'tone1k.mp4',
  'loud.mp4',
]

/** Everything the plugin copies and the APK must carry. */
const FIXTURE_FILES = [...EDITOR_FIXTURE_FILES, ...GATE_FIXTURE_FILES]

/** Tracked source, which survives `expo prebuild --clean`. */
const fixtureSourceDir = (projectRoot) => path.join(projectRoot, 'fixtures')

/** Generated destination, which does not. */
const rawResourceDir = (platformProjectRoot) =>
  path.join(platformProjectRoot, 'app', 'src', 'main', 'res', 'raw')

/** The URI a resource name resolves to at runtime. */
const fixtureUri = (packageName, file) =>
  `android.resource://${packageName}/raw/${file.replace(/\.[^.]+$/, '')}`

module.exports = { FIXTURE_FILES, EDITOR_FIXTURE_FILES, GATE_FIXTURE_FILES, fixtureSourceDir, rawResourceDir, fixtureUri }
