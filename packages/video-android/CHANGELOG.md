# @pictor-sdk/video-android

## 0.2.0

### Minor Changes

- Support photo-base video export and retain staged inputs through probing; consume the animated scene contract.

## 0.1.6

### Patch Changes

- A resume re-primes when no frame can satisfy it

  Coming back from the background — opening the system document picker from
  "Add music", or pressing Home — the renderer has stopped latching while the
  transport kept counting, so the newest frame can sit a frame or two behind the
  clock, past the readiness gate's 40 ms backward tolerance. `play()` armed the
  hold at the clock, which asked for a frame the paused decoder would never
  produce and that a seek to the position it already reports need not produce
  either. The hold timed out after three seconds, the transport stayed stopped,
  and every later press of play re-armed the same impossible wait.

  Measured on a Pixel 7: targets 46,667 us and 53,334 us ahead of the newest
  frame against the 40,000 us tolerance, wedging two runs in five, with the three
  that recovered all inside it.

  Re-primed rather than relaxed. When nothing latched can satisfy the hold,
  playback seeks to the timestamp of the frame already on screen — a real
  position, and a different one from the clock, so the decoder emits for it — and
  the gate releases on a frame produced for this epoch. The tolerances are
  untouched, nothing starts on an unverified frame, and an ordinary start or seek
  takes the path it always did.

  A readiness timeout now also clears the playback intent, so the state stops
  reporting a transport that intends to play and never will, and the failure
  reaches the host as `CompositionPlaybackState.readinessFailure`, which it
  previously had no way to see. `primedResumes` counts the recoveries.

## 0.1.5

### Patch Changes

- An empty timeline stops playback, and so does leaving the screen. Two faults in
  `useCompositionPlayback`, both measured on a Pixel 7, both of which left sound
  playing with nothing on screen to explain it.

  Removing the last clip did not stop the clip. The reconciliation effect returned
  early for a project with no items, and returning is not nothing: the player is a
  process-wide singleton that goes on playing whatever it last loaded. Deleting the
  only clip while it was playing left the removed clip audible until it reached its
  own end — roughly four more seconds of a six-second clip, three times out of
  three — while the picture was already cleared and the clock already read
  0:00.000, because those follow the document and only the player does not. The
  transport even showed Pause over an empty timeline. It pauses now, and
  deliberately does not release: emptying a timeline is usually a step on the way
  to refilling it, so the loaded signature is left alone and undoing the removal
  reuses the composition rather than rebuilding one that has not changed.

  Backgrounding did not stop anything. `useMedia3Playback` has suspended on
  `AppState` since `PlaybackLifecycle` was written; this newer playback path — the
  one a host editor actually uses — never got the wiring, so the bug that module
  exists to prevent was reintroduced wholesale. `useVideoSurface` retires the
  presentation surface when the app leaves, so the picture stopped and the sound
  carried on, which is the original symptom word for word. Measured: a press of
  Home left the composition reporting `playing` with its position advancing from
  1.3 s to 4.4 s. It now suspends and re-arms, keeping the player, because the
  picker coming up over the editor is a background transition and rebuilding a
  player the screen never lost is a stall nobody asked for.

  Neither touches the document. Playback stopping says nothing about where the
  playhead should be.

## 0.1.4

### Patch Changes

- Tag CompositionPlayer frames with the correct clip window from their project
  presentation timestamp and compiled playlist boundaries. This prevents the
  preview compositor from rejecting every frame after the first clip and holding
  its last picture while playback continues.
- Fix composition preview failing with IllegalArgumentException after trimming a
  clip's start. Pass the original source duration to Media3, which applies clipping
  and speed itself, rather than passing an already-trimmed duration.

  Preserve latched-frame readiness on duplicate seeks to the same millisecond,
  so releasing a scrub and pressing Play does not wait for a frame Media3 will
  not emit for a no-op seek.

## 0.1.3

### Patch Changes

- A clip with no audio track exports. A project whose only clip had no audio failed outright at 1×, and the message named the mix rather than the encode — `audio mix: no audio track in …` — because `AudioMixer` treated a missing track as a decode failure and took the export down with it. A silent source is a valid input and the product must not answer it by asking for music to be added. Such a span now contributes silence for its length; the ids are reported in `silentForNoTrack` so the substitution is visible rather than inferred from a mix that happens to be quiet. Narrow on purpose: only the `find-track` stage is caught, so a file that has a track and cannot be read is still a real error.

  The high-speed export stall is fixed, and it was not upstream. 0.1.2 shipped it as "known, unfixed, upstream: Media3 sometimes leaves a sped-up shard without any terminal callback". That was wrong, and the ladder in `GateLadder` is what showed it: a bare `Transformer` at the configured 6.122448979591837, with Media3's speed mapping, the cadence program and the Skia stage all present, completes in 644 ms with the contract's 29 frames. Adding the channel mixer keeps it at 776 ms. Adding `SonicAudioProcessor(1/speed)` — this package's own pitch correction — wedges it: 90 s timeout, the run's thread still alive, and a cadence trace reading `emitted=29 endIn=1 endOut=1 glCreated=1 glDeleted=0`, every frame delivered and the pipeline never shut down. The correction bought nothing there: a shard's own audio is removed and a silent track forced in its place purely so the speed path has something to re-time, and the final mux takes only that pipeline's video — what a listener hears is stretched by `AudioMixer.stretch` over the real PCM, where pitch is preserved. It is now skipped when the shard's audio is discarded. Measured on the batch that failed before it: six of six wedged, five of them settling only at the 600 s timeout; six of six now succeed in 805–1102 ms.

  A cancelled export ends when it is cancelled. A wedged shard was detected in about seven seconds and reported six hundred seconds later — the watchdog fired, `exportCancelJob` ran, and the waiter sat out its whole deadline printing `cancelled=true` in its progress line every four seconds. The wait only ever ended on the latch, and a cancel that finds no published run has no latch to count down. The flag is now part of the exit condition, and the answer is three-valued: settling outranks cancelling so an export that finished during a cancel still reports its result, and a timeout is reported only when the time genuinely ran out. Measured with a deterministic injected wedge: 7 425 ms against 600 010 ms, with two further exports succeeding in the same process afterwards.

  A late listener can no longer forget a newer run. `Transformer.cancel()` never calls the listener, so a wedged run's completion can arrive after a newer export has registered itself — and the clear took no argument, so it forgot whichever run was current. The next cancel then found nothing to stop and nothing to release. It is now scoped to the handle it was given.

  A stuck cancel can no longer hang the next export. Every run builds, starts and cancels on one looper thread, and `cancel()` joins Media3's internal threads — on a wedged pipeline, the stuck ones. A cancel that has not answered in three seconds retires that thread and the next job gets a fresh one. **This is recovery with a resource cost, not complete cleanup, and it should be read as such.** The retired thread is abandoned rather than killed, because nothing interrupts a blocked native join and quitting its looper would not either — so an unrecoverable wedge leaks one thread, permanently, for the life of the process. What the change buys is that the _next_ export starts; what it does not do is release what the wedged one is holding. Measured across six consecutive wedges in one process the residue stayed flat — one `Transformer:Internal` thread, three `ExoPlayer`, nine codec — so it did not accumulate there, but that is one measurement on one device and not a guarantee. `retiredTransformerThreads` counts the retirements; nothing yet reports that count anywhere a person would see it. The settle is watched from a daemon thread, so cancelling still returns immediately and never holds the caller.

## 0.1.2

### Patch Changes

- Release an export's waiter before stopping it, and publish a run atomically. An export whose Transformer went quiet sat at 98% for the whole of its ten-minute timeout, even though the stall watchdog fired on time and found a live transformer and a live latch. The cancellation was `main.post { transformer.cancel(); latch.countDown() }`, and `Transformer.cancel()` blocks until Media3 joins its internal threads — on a wedged pipeline, exactly the threads that are stuck — so the countdown never ran. Measured: 288 seconds of waiting after a cancel that had already "succeeded". A second hole sat beside it, where publication checked a `cancelled` flag and then assigned its fields while cancellation set that flag and then read them; a cancel arriving in the gap cancelled nothing and released nothing while the run started anyway. Both now live in `RunRegistry`, which holds the run and its latch as one object under one lock and releases the waiter before calling anything that can block. A wedged export now reports `stalled at shards` in about 25 seconds with a retryable error. Regression tests cover both, and both were confirmed to fail when the original shapes were reintroduced.

- Report a wait that has not settled. A Transformer run that is going to take its whole timeout now logs every four seconds with the counters that separate slow from stuck — cadence inputs and emissions, frames through the Skia effect, and whether a cancel has been requested. Previously that difference was visible only as a progress bar that had stopped moving, which is equally consistent with a slow encoder, and diagnosing anything required guessing from a blocked stack.

- A run released by a cancellation reports `cancelled` rather than `no result`. With the waiter now released before the Transformer is stopped, arriving with no result is a cancelled run's ordinary shape rather than an anomaly. A timeout still outranks it: a run that waited out its deadline reports the timeout, because the two are different failures and only one of them means the platform stopped answering.

- **Known, unfixed, upstream:** Media3 sometimes leaves a _sped-up_ shard without any terminal callback, and how often depends steeply on the rate — measured 4 exports from 4 runs at ~2×, 1 from 3 at ~4×, and 1 from 6 at ~6.8×. Nothing in this release changes that; what changed is that it now fails in seconds with a message instead of hanging. See `docs/research/export-speed-stall.md` for the evidence and the next experiment.

## 0.1.1

### Patch Changes

- Build at `minSdk 24` instead of 29. The floor was never a technical requirement — React Native needs 24 and Media3 1.9.4 declares 23 — but it was load-bearing for every consumer, because installing this adapter raises the host's floor: a host on 24 had to drop Android 7.0 through 9.0 for its whole app. Audited with `lint NewApi` at 24 rather than by reading sources, and the one finding (an API-26 `ContentResolver#query` overload in the pending-row sweep) is now behind `@RequiresApi(Q)`. **24 is a build floor, not a verified one**: nothing below 29 has been run, so the API 24..28 paths — the legacy gallery save included — are experimental and device-unverified. See `docs/research/min-sdk-24.md`.

- Add the pre-29 gallery save. From API 29 an `IS_PENDING` row is invisible until the bytes are verified; below that there is no such column, so the same property is built out of the filesystem — a dot-prefixed temporary, verified by decoding, then renamed into place and scanned. Cancellation is checked before the copy, on every block, after the short-write check and before the rename, and every failing path removes the temporary and the target. `WRITE_EXTERNAL_STORAGE` is declared capped at `maxSdkVersion="28"`, and the save returns `needsPermission` rather than throwing from inside a copy loop. The dot prefix is a staging convention, not an invisibility guarantee: what the path guarantees is that a file under its published name was fully written and decoded.

- Ship `consumer-rules.pro` through `consumerProguardFiles`, and stop aborting when a name is missing. This adapter resolves `dev.pictor.video.VideoSurface` and `FrameClock` from C++ with `FindClass`, which R8 cannot see — so a consumer that minifies had the classes renamed (measured: `VideoSurface` became `oc.P0` and its name was in none of the APK's dex files), the lookup returned null, and the next JNI call aborted the process with `JNI DETECTED ERROR IN APPLICATION: java_class == null`, attributed to whichever thread was running rather than to this package. The rules keep exactly the two classes and the members native calls, and nothing belonging to the host. The lookups now check for null, clear the pending exception and log the symbol, so a host without the rules gets a preview that does not start and a line naming what is missing. Found by integrating into a consumer that minifies; this package's own example does not.
