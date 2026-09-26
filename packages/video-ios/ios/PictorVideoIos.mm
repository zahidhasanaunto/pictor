#import "PictorVideoIos.h"

#import <AVFoundation/AVFoundation.h>
#import <CommonCrypto/CommonDigest.h>
#import <Photos/Photos.h>
#import <QuartzCore/QuartzCore.h>
#import <UIKit/UIKit.h>
#import <UIKit/UIKit.h>
#import <CoreVideo/CoreVideo.h>

/** One open composition: the transport, its output, and the frame in flight. */
@interface PictorComposition : NSObject
@property(nonatomic, strong) AVPlayer *player;
@property(nonatomic, strong) AVPlayerItemVideoOutput *output;
@property(nonatomic, assign) CMTime duration;
/**
 * Every buffer handed to JavaScript and not yet given back.
 *
 * A set rather than one slot, because "the next pull means the previous image
 * is no longer in use" is an assumption about a renderer this package does not
 * control. It would fail as a torn frame under load rather than as an error, so
 * ownership is explicit instead: a buffer lives until the caller says it has
 * finished drawing it, and `outstanding` is readable so a caller that forgets
 * shows up as a number that climbs rather than as memory that quietly grows.
 */
@property(nonatomic, strong) NSMutableSet<NSValue *> *outstanding;
/**
 * Bumped by every seek and by closing.
 *
 * A pulled frame carries the generation it was produced under, so a caller can
 * drop one that belongs to a seek it has already moved past. `AVPlayer`'s seek
 * is asynchronous and its output keeps answering for the old position until it
 * settles — without this, a frame from before the seek arrives after it and is
 * indistinguishable from the frame that was asked for.
 */
@property(nonatomic, assign) uint64_t generation;
/**
 * True from the moment a seek is asked for until AVFoundation says it finished.
 *
 * The only trustworthy signal that a seek has landed. The output keeps
 * answering for the old position while one is in flight, and nothing about
 * those buffers says so — see the note on `pullFrame` about what
 * `itemTimeForDisplay` actually reports.
 */
@property(nonatomic, assign) BOOL seeking;
/**
 * Kept so an export can reuse exactly what is on screen.
 *
 * An export that rebuilt the composition from the same description would be a
 * second interpretation of it, and the two could disagree about a trim or a
 * rate while both looked reasonable. Exporting the object the preview is
 * playing removes that possibility rather than testing for it.
 */
@property(nonatomic, strong) AVMutableComposition *composition;
@property(nonatomic, strong) AVMutableVideoComposition *videoComposition;
@property(nonatomic, strong) AVMutableAudioMix *audioMix;
@end

@implementation PictorComposition
- (void)dealloc {
  // Whatever the caller still held goes with the composition; nothing can be
  // drawing it once this object is gone.
  for (NSValue *value in _outstanding) {
    CVPixelBufferRelease((CVPixelBufferRef)[value pointerValue]);
  }
  [_outstanding removeAllObjects];
}
@end

@implementation PictorVideoIos {
  NSMutableDictionary<NSString *, PictorComposition *> *_open;
  NSMutableDictionary<NSString *, AVAssetExportSession *> *_exports;
  NSMutableDictionary<NSString *, NSString *> *_exportPaths;
  NSMutableDictionary<NSString *, AVAssetImageGenerator *> *_generators;
  NSMutableDictionary<NSNumber *, NSString *> *_thumbReady;
  NSMutableDictionary<NSNumber *, NSNumber *> *_thumbWanted;
  NSUInteger _next;
}

RCT_EXPORT_MODULE()

#ifdef RCT_NEW_ARCH_ENABLED
/*
  The generated spec, so the module is a real TurboModule rather than something
  the interop layer has to guess at. Codegen produced
  `NativePictorVideoIosSpec` from `src/NativePictorVideoIos.ts`; conforming to
  it is what makes the synchronous methods callable without the bridge.
*/
- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativePictorVideoIosSpecJSI>(params);
}
#endif

- (instancetype)init {
  if (self = [super init]) {
    _open = [NSMutableDictionary new];
    _exports = [NSMutableDictionary new];
    _exportPaths = [NSMutableDictionary new];
    _generators = [NSMutableDictionary new];
    _thumbReady = [NSMutableDictionary new];
    _thumbWanted = [NSMutableDictionary new];
    _next = 0;
  }
  return self;
}

+ (BOOL)requiresMainQueueSetup {
  // Nothing here touches UIKit, and a host that never opens a composition must
  // not pay for this module at startup.
  return NO;
}

/** Microseconds to `CMTime`, at a timescale fine enough not to quantise a frame. */
static CMTime PictorTime(double us) {
  return CMTimeMake((int64_t)llround(us), 1000000);
}

/**
 * The asset for a URI, including the one the photo picker actually hands back.
 *
 * ## Why `ph://` cannot be resolved by the host
 *
 * A picked video arrives as `ph://<local-identifier>`, which is not a URL —
 * it names a row in the photo library. The obvious fix is for the host to look
 * up the file path and pass that instead, and it does not work: the path is
 * inside the library's own storage (`/var/mobile/Media/DCIM/…`), which a
 * sandboxed app cannot open. `AVURLAsset` accepts the path without complaint
 * and then reports **no video track**, which names the file and blames the
 * wrong thing entirely. Both of those were measured on the real route before
 * this existed.
 *
 * `PHImageManager` is the only mechanism that opens one, and it hands back an
 * `AVAsset` rather than a path — so this has to happen where the asset is
 * used, which is here. That is also why the adapter links `Photos`: opening
 * what the platform's picker produces is a decoder's job, the same way the
 * Android adapter opens a `content://` URI.
 *
 * Nothing is copied. Everything that is already a URL takes the ordinary path
 * and never touches the photo library.
 */
static AVAsset *PictorAssetForURI(NSString *uri) {
  if (![uri hasPrefix:@"ph://"]) {
    NSURL *url = [uri hasPrefix:@"/"] ? [NSURL fileURLWithPath:uri]
                                      : [NSURL URLWithString:uri];
    return url ? [AVURLAsset URLAssetWithURL:url options:nil] : nil;
  }

  NSString *identifier = [uri substringFromIndex:5];
  PHAsset *asset =
      [[PHAsset fetchAssetsWithLocalIdentifiers:@[ identifier ] options:nil] firstObject];
  if (!asset) return nil;

  PHVideoRequestOptions *options = [PHVideoRequestOptions new];
  // Synchronous by contract: every caller here is a blocking method, and a
  // composition that opened without its clips would be worse than a wait.
  options.networkAccessAllowed = YES;
  options.deliveryMode = PHVideoRequestOptionsDeliveryModeHighQualityFormat;
  options.version = PHVideoRequestOptionsVersionCurrent;

  __block AVAsset *resolved = nil;
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  [[PHImageManager defaultManager]
      requestAVAssetForVideo:asset
                     options:options
               resultHandler:^(AVAsset *result, AVAudioMix *mix, NSDictionary *info) {
                 resolved = result;
                 dispatch_semaphore_signal(done);
               }];
  /*
    Bounded, because this is called from a blocking method.

    An asset that lives only in iCloud has to come down the network first, and
    thirty seconds is long enough for that on any connection worth waiting on.
    Timing out returns nil, which every caller reports by name — far better
    than a UI thread that never comes back.
  */
  dispatch_semaphore_wait(
      done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(30 * NSEC_PER_SEC)));
  return resolved;
}

static NSDictionary *PictorOutputSettings(void) {
  return @{
    (id)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA),
    // Skia draws it as a Metal texture; without this the buffer is copied
    // through the CPU on every frame.
    (id)kCVPixelBufferMetalCompatibilityKey : @YES
  };
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(openComposition : (NSString *)specJson) {
  NSError *error = nil;
  NSDictionary *spec = [NSJSONSerialization
      JSONObjectWithData:[specJson dataUsingEncoding:NSUTF8StringEncoding]
                 options:0
                   error:&error];
  if (![spec isKindOfClass:[NSDictionary class]]) {
    return @"{\"ok\":false,\"error\":\"the composition spec is not an object\"}";
  }
  NSArray *clips = spec[@"clips"];
  NSString *backgroundHex = [spec[@"background"] isKindOfClass:[NSString class]]
                                ? spec[@"background"]
                                : @"#000000";
  if (![clips isKindOfClass:[NSArray class]] || clips.count == 0) {
    return @"{\"ok\":false,\"error\":\"no clips\"}";
  }

  AVMutableComposition *composition = [AVMutableComposition composition];
  AVMutableCompositionTrack *video =
      [composition addMutableTrackWithMediaType:AVMediaTypeVideo
                               preferredTrackID:kCMPersistentTrackID_Invalid];
  /*
    The clip-audio track, created here and filled in the loop below.

    Deliberately alongside the video track and before any insert, and
    deliberately fed from the *same* `AVURLAsset` the video insert uses, because
    that is the arrangement that works. Moving these inserts out into a pass of
    their own — same source windows, same timeline positions, verified
    identical — made every one of them fail with a bare "the operation could
    not be completed", and the export then produced a silent film. The
    difference was never in the numbers, so the structure is what is kept.
  */
  AVMutableCompositionTrack *audio =
      [composition addMutableTrackWithMediaType:AVMediaTypeAudio
                               preferredTrackID:kCMPersistentTrackID_Invalid];

  /*
    The added-sound tracks — music, voice-over, effects — also created before
    any insert, for the same reason the clip-audio track is.

    How many there are was decided in TypeScript, where the packing is ordinary
    arithmetic and can be tested without a device: one lane per set of sounds
    that do not overlap. Creating them here rather than on demand keeps every
    audio track in this composition made at the same point in its life, which
    is the one property the failing arrangement did not have.
  */
  NSArray *musicSpans = [spec[@"audio"] isKindOfClass:[NSArray class]] ? spec[@"audio"] : @[];
  NSUInteger laneCount = [spec[@"audioLanes"] unsignedIntegerValue];
  NSMutableArray<AVMutableCompositionTrack *> *lanes = [NSMutableArray new];
  NSMutableArray<AVMutableAudioMixInputParameters *> *laneParams = [NSMutableArray new];
  for (NSUInteger i = 0; i < laneCount; i++) {
    AVMutableCompositionTrack *track =
        [composition addMutableTrackWithMediaType:AVMediaTypeAudio
                                 preferredTrackID:kCMPersistentTrackID_Invalid];
    [lanes addObject:track];
    [laneParams
        addObject:[AVMutableAudioMixInputParameters audioMixInputParametersWithTrack:track]];
  }

  /*
    What each clip occupies once it is placed, and how it has to be drawn.

    Collected while inserting because the video composition below needs both —
    a segment's time range *after* any speed scaling, and the source's own
    orientation and size. Without it a track's `preferredTransform` is simply
    ignored: an `AVMutableComposition` does not apply one, so a clip a camera
    recorded sideways plays sideways.
  */
  NSMutableArray<NSValue *> *ranges = [NSMutableArray new];
  NSMutableArray<NSValue *> *transforms = [NSMutableArray new];
  NSMutableArray<NSValue *> *sizes = [NSMutableArray new];

  CMTime cursor = kCMTimeZero;
  for (NSDictionary *clip in clips) {
    NSString *uri = clip[@"uri"];
    if (![uri isKindOfClass:[NSString class]]) continue;
    AVAsset *asset = PictorAssetForURI(uri);
    if (!asset) {
      return [NSString stringWithFormat:@"{\"ok\":false,\"error\":\"%@ could not be opened\"}",
                                        uri.lastPathComponent];
    }

    CMTime from = PictorTime([clip[@"sourceInUs"] doubleValue]);
    CMTime to = PictorTime([clip[@"sourceOutUs"] doubleValue]);
    CMTimeRange range = CMTimeRangeFromTimeToTime(from, to);

    AVAssetTrack *sourceVideo =
        [[asset tracksWithMediaType:AVMediaTypeVideo] firstObject];
    if (!sourceVideo) {
      return [NSString stringWithFormat:@"{\"ok\":false,\"error\":\"no video track in %@\"}", uri];
    }
    if (![video insertTimeRange:range ofTrack:sourceVideo atTime:cursor error:&error]) {
      return [NSString stringWithFormat:@"{\"ok\":false,\"error\":\"%@\"}",
                                        error.localizedDescription ?: @"insert failed"];
    }
    AVAssetTrack *sourceAudio =
        [[asset tracksWithMediaType:AVMediaTypeAudio] firstObject];
    if (sourceAudio && ![clip[@"muted"] boolValue]) {
      // A clip with no audio, or one the project has muted, is a valid input:
      // it is skipped rather than failing the composition. The track still
      // advances, because the next insert is at its own `cursor` — so a silent
      // clip leaves silence of exactly its own length rather than pulling the
      // following clip's sound forward over it.
      [audio insertTimeRange:range ofTrack:sourceAudio atTime:cursor error:nil];
    }

    /*
      Speed is a scale of the range that was just inserted.

      `scaleTimeRange:toDuration:` is AVFoundation's own rate change and it
      re-times audio with the video, so the two cannot drift apart the way two
      independently re-timed tracks can.
    */
    CMTime placedStart = cursor;
    double speed = [clip[@"speed"] doubleValue];
    if (speed > 0 && fabs(speed - 1.0) > 1e-6) {
      CMTime inserted = CMTimeSubtract(CMTimeAdd(cursor, CMTimeRangeGetEnd(range)),
                                       CMTimeAdd(cursor, range.start));
      CMTimeRange placed = CMTimeRangeMake(cursor, inserted);
      CMTime scaled = CMTimeMultiplyByFloat64(inserted, 1.0 / speed);
      [video scaleTimeRange:placed toDuration:scaled];
      [audio scaleTimeRange:placed toDuration:scaled];
      cursor = CMTimeAdd(cursor, scaled);
    } else {
      cursor = CMTimeAdd(cursor, range.duration);
    }
    [ranges addObject:[NSValue valueWithCMTimeRange:
        CMTimeRangeFromTimeToTime(placedStart, cursor)]];
    [transforms addObject:[NSValue valueWithCGAffineTransform:
        sourceVideo.preferredTransform]];
    [sizes addObject:[NSValue valueWithCGSize:sourceVideo.naturalSize]];
  }

  /*
    One render size for the whole composition, and every clip fitted into it.

    A reel has one output frame; the clips do not have to agree with it or with
    each other. The first clip's *displayed* size is the reel's shape — its
    stored size would be the wrong answer for anything recorded sideways — and
    each segment is rotated by its own `preferredTransform`, scaled to fit, and
    centred. Letterboxing is the honest result when shapes differ; cropping
    would silently discard picture nobody asked to lose.
  */
  CGSize renderSize = CGSizeMake(270, 480);
  if (sizes.count > 0) {
    CGSize natural = [sizes[0] CGSizeValue];
    CGRect shown = CGRectApplyAffineTransform(
        CGRectMake(0, 0, natural.width, natural.height),
        [transforms[0] CGAffineTransformValue]);
    renderSize = CGSizeMake(fabs(shown.size.width), fabs(shown.size.height));
  }

  /*
    What shows where a clip does not fill the frame.

    A reel has one shape and its clips need not share it, so something is behind
    the letterbox. It belongs to the project — `VideoProject.background` already
    says what it is — and defaults to black, which is what a reel wants. It sits
    on each instruction rather than on the composition, which is where
    AVFoundation keeps it.
  */
  CGColorRef background = [UIColor blackColor].CGColor;
  if (backgroundHex.length == 7 && [backgroundHex hasPrefix:@"#"]) {
    unsigned int rgb = 0;
    [[NSScanner scannerWithString:[backgroundHex substringFromIndex:1]]
        scanHexInt:&rgb];
    background = [[UIColor colorWithRed:((rgb >> 16) & 0xFF) / 255.0
                                  green:((rgb >> 8) & 0xFF) / 255.0
                                   blue:(rgb & 0xFF) / 255.0
                                  alpha:1] CGColor];
  }

  NSMutableArray<AVMutableVideoCompositionInstruction *> *instructions =
      [NSMutableArray new];
  for (NSUInteger i = 0; i < ranges.count; i++) {
    CGSize natural = [sizes[i] CGSizeValue];
    CGAffineTransform preferred = [transforms[i] CGAffineTransformValue];

    CGRect shown = CGRectApplyAffineTransform(
        CGRectMake(0, 0, natural.width, natural.height), preferred);
    // The transform can map the rect to negative coordinates; bring it back to
    // the origin before scaling, or half the picture is off the canvas.
    CGAffineTransform placed = CGAffineTransformConcat(
        preferred,
        CGAffineTransformMakeTranslation(-shown.origin.x, -shown.origin.y));
    CGFloat w = fabs(shown.size.width), h = fabs(shown.size.height);
    CGFloat scale = MIN(renderSize.width / w, renderSize.height / h);
    placed = CGAffineTransformConcat(placed,
                                     CGAffineTransformMakeScale(scale, scale));
    placed = CGAffineTransformConcat(
        placed, CGAffineTransformMakeTranslation(
                    (renderSize.width - w * scale) / 2.0,
                    (renderSize.height - h * scale) / 2.0));

    AVMutableVideoCompositionLayerInstruction *layer =
        [AVMutableVideoCompositionLayerInstruction
            videoCompositionLayerInstructionWithAssetTrack:video];
    [layer setTransform:placed atTime:kCMTimeZero];

    AVMutableVideoCompositionInstruction *instruction =
        [AVMutableVideoCompositionInstruction videoCompositionInstruction];
    instruction.timeRange = [ranges[i] CMTimeRangeValue];
    instruction.backgroundColor = background;
    instruction.layerInstructions = @[ layer ];
    [instructions addObject:instruction];
  }

  AVMutableVideoComposition *videoComposition =
      [AVMutableVideoComposition videoComposition];
  videoComposition.renderSize = renderSize;
  /*
    The project's frame rate, not a hard-coded 30.

    Expressed over a thousand so a rate like 29.97 or 23.976 survives as the
    rational it is; `CMTimeMake(1, (int32_t)fps)` would truncate both to whole
    numbers and drift a frame every few seconds against the audio.
  */
  double projectFps = [spec[@"fps"] isKindOfClass:[NSNumber class]]
                          ? [spec[@"fps"] doubleValue] : 0;
  if (projectFps <= 0) projectFps = 30;
  videoComposition.frameDuration = CMTimeMake(1000, (int32_t)llround(projectFps * 1000));
  videoComposition.instructions = instructions;

  /*
    The added sound, placed exactly where the compiled mix program says.

    Placement, gain and fades are all Pictor's answers, read out of
    `compileAudioMixProgram` and passed straight through — this loop converts
    microseconds to `CMTime` and nothing else. A fade's shape in particular is
    the program's, so the preview and the export cannot disagree about it.
  */
  NSMutableArray<NSString *> *audioNotes = [NSMutableArray new];
  for (NSDictionary *span in musicSpans) {
    if (![span isKindOfClass:[NSDictionary class]]) continue;
    NSString *uri = span[@"uri"];
    NSUInteger lane = [span[@"lane"] unsignedIntegerValue];
    if (![uri isKindOfClass:[NSString class]] || uri.length == 0 || lane >= lanes.count) continue;

    AVAsset *asset = PictorAssetForURI(uri);
    AVAssetTrack *source = [[asset tracksWithMediaType:AVMediaTypeAudio] firstObject];
    if (!source) {
      return [NSString stringWithFormat:@"{\"ok\":false,\"error\":\"%@ has no audio track\"}",
                                        uri.lastPathComponent];
    }

    double startUs = [span[@"startUs"] doubleValue];
    CMTime at = PictorTime(startUs);
    CMTimeRange window = CMTimeRangeFromTimeToTime(PictorTime([span[@"sourceInUs"] doubleValue]),
                                                  PictorTime([span[@"sourceOutUs"] doubleValue]));
    /*
      Clamped to what the source actually holds.

      A project can name a window longer than the file — a song trimmed to the
      timeline's length when the timeline outlasts it — and an insert that
      overruns the track fails outright rather than inserting what there is.
    */
    CMTime available = CMTimeSubtract(CMTimeRangeGetEnd(source.timeRange), window.start);
    if (CMTimeCompare(available, window.duration) < 0) window.duration = available;

    NSError *insertError = nil;
    if (CMTimeCompare(window.duration, kCMTimeZero) <= 0 ||
        ![lanes[lane] insertTimeRange:window ofTrack:source atTime:at error:&insertError]) {
      /*
        Sound that should be there and is not fails the composition.

        The alternative is to note it and carry on, which is what produced a
        silent film reported as a successful export. Silence has no symptom at
        the time and none in the result until somebody plays it.
      */
      NSString *why = [[NSString
          stringWithFormat:@"%@ would not insert at %.3fs: %@ (%@; code %ld)",
                           uri.lastPathComponent, startUs / 1e6,
                           insertError.localizedDescription ?: @"the window is empty",
                           insertError.localizedFailureReason ?: @"no reason given",
                           (long)insertError.code]
          stringByReplacingOccurrencesOfString:@"\"" withString:@"'"];
      return [NSString stringWithFormat:@"{\"ok\":false,\"error\":\"%@\"}", why];
    }

    /*
      The volume curve, laid down as one ordered run of ramps and nothing else.

      No `setVolume:atTime:` alongside it. AVFoundation requires these to be
      non-overlapping and in increasing time order, and a volume set at the same
      instant a ramp begins violates that — at which point the entire parameter
      set is ignored, silently. The music then arrives at exactly its source
      level with neither its gain nor its fade, and nothing anywhere says so.

      The volumes are absolute and already carry the project's gain, because the
      shape was sampled from `gainAt` — the shared definition of how ramps
      combine — rather than reconstructed from the ramps here.
    */
    for (NSDictionary *step in span[@"envelope"]) {
      if (![step isKindOfClass:[NSDictionary class]]) continue;
      CMTime from = PictorTime([step[@"fromUs"] doubleValue]);
      CMTime to = PictorTime([step[@"toUs"] doubleValue]);
      if (CMTimeCompare(to, from) <= 0) continue;
      [laneParams[lane] setVolumeRampFromStartVolume:(float)[step[@"fromGain"] doubleValue]
                                         toEndVolume:(float)[step[@"toGain"] doubleValue]
                                           timeRange:CMTimeRangeFromTimeToTime(from, to)];
    }
  }

  /*
    A track that ended up with nothing in it is removed, not exported.

    An `AVMutableComposition` holding an empty track is not something
    `AVAssetExportSession` will accept: it narrows `supportedFileTypes`, and the
    export then refuses with `AVErrorOperationNotSupportedForAsset` (-11838),
    which names the media rather than the track and sends you looking in
    entirely the wrong place. The clip-audio track is the ordinary case — a
    project whose every clip is muted or silent leaves it empty.
  */
  NSMutableArray<AVMutableAudioMixInputParameters *> *keptParams = [NSMutableArray new];
  for (NSUInteger i = 0; i < lanes.count; i++) {
    if (lanes[i].segments.count > 0) [keptParams addObject:laneParams[i]];
  }
  for (AVMutableCompositionTrack *track in
       [[composition tracksWithMediaType:AVMediaTypeAudio] copy]) {
    if (track.segments.count == 0) [composition removeTrack:track];
  }

  AVMutableAudioMix *audioMix = nil;
  if (keptParams.count > 0) {
    audioMix = [AVMutableAudioMix audioMix];
    audioMix.inputParameters = keptParams;
  }

  AVPlayerItem *item = [AVPlayerItem playerItemWithAsset:composition];
  item.audioMix = audioMix;
  if (instructions.count > 0) item.videoComposition = videoComposition;
  AVPlayerItemVideoOutput *output = [[AVPlayerItemVideoOutput alloc]
      initWithOutputSettings:PictorOutputSettings()];
  [item addOutput:output];

  PictorComposition *entry = [PictorComposition new];
  entry.player = [AVPlayer playerWithPlayerItem:item];
  /*
    Paused *and* at the beginning, which are two separate things.

    Pausing alone was not enough: with a video composition attached the player
    reported 566 667 µs the first time it was asked, and the picture matched —
    so the first seek of a session was competing with a position nobody had
    chosen. A transport that is neither running nor where it says it is is a
    state no caller can reason about, and it is the same normalisation the
    `Skia.Video` path needed for the same reason.
  */
  [entry.player pause];
  [entry.player seekToTime:kCMTimeZero
           toleranceBefore:kCMTimeZero
            toleranceAfter:kCMTimeZero];
  entry.output = output;
  entry.duration = cursor;
  entry.composition = composition;
  entry.videoComposition = instructions.count > 0 ? videoComposition : nil;
  entry.audioMix = audioMix;
  entry.outstanding = [NSMutableSet new];
  entry.generation = 1;
  entry.seeking = NO;

  NSString *handle = [NSString stringWithFormat:@"pictor-%lu", (unsigned long)(++_next)];
  _open[handle] = entry;

  NSMutableArray<NSString *> *laneShapes = [NSMutableArray new];
  for (AVAssetTrack *track in [composition tracksWithMediaType:AVMediaTypeAudio]) {
    [laneShapes addObject:[NSString stringWithFormat:@"%lu seg %.2fs",
                                                     (unsigned long)track.segments.count,
                                                     CMTimeGetSeconds(track.timeRange.duration)]];
  }
  return [NSString
      stringWithFormat:@"{\"ok\":true,\"handle\":\"%@\",\"durationUs\":%lld,"
                       @"\"audioLanes\":\"%@\",\"audioNotes\":\"%@\"}",
                       handle, (int64_t)llround(CMTimeGetSeconds(cursor) * 1e6),
                       [laneShapes componentsJoinedByString:@", "],
                       [audioNotes componentsJoinedByString:@"; "]];
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(pullFrame : (NSString *)handle) {
  PictorComposition *entry = _open[handle];
  if (!entry)
    return @"{\"buffer\":0,\"clockUs\":0,\"generation\":0,\"fresh\":false,"
            "\"seeking\":false,\"outstanding\":0,\"ended\":false}";

  CMTime clock = [entry.player currentTime];
  /*
    Whether this is a *new* picture, asked before it is copied.

    `itemTimeForDisplay` looked like the frame's own presentation time and is
    not: it came back as exactly the requested item time every time — 1 499 000,
    2 499 000 — never quantised to a frame boundary, which a real presentation
    time would be. So a filter comparing it against what was asked for was
    comparing a number to itself, always agreed, and let a pre-seek picture
    through as if it had landed. Measured: the module reported 1 500 000 while
    the pixels were from 300 000.

    `CVPixelBuffer` carries no presentation time, so with this API a frame's own
    time is simply not available. What *is* available is whether the output has
    something new for this instant, and whether a seek is still in flight. Those
    two together are what a caller needs, and they are honest.
  */
  BOOL fresh = [entry.output hasNewPixelBufferForItemTime:clock];
  CVPixelBufferRef buffer = [entry.output copyPixelBufferForItemTime:clock
                                                 itemTimeForDisplay:nullptr];
  BOOL ended = CMTimeCompare(clock, entry.duration) >= 0;
  int64_t clockUs = (int64_t)llround(CMTimeGetSeconds(clock) * 1e6);

  if (!buffer) {
    return [NSString
        stringWithFormat:@"{\"buffer\":0,\"clockUs\":%lld,\"generation\":%llu,"
                          "\"fresh\":false,\"seeking\":%@,\"outstanding\":%lu,"
                          "\"ended\":%@}",
                         clockUs, (unsigned long long)entry.generation,
                         entry.seeking ? @"true" : @"false",
                         (unsigned long)entry.outstanding.count,
                         ended ? @"true" : @"false"];
  }

  [entry.outstanding addObject:[NSValue valueWithPointer:buffer]];

  return [NSString
      stringWithFormat:@"{\"buffer\":%llu,\"clockUs\":%lld,\"generation\":%llu,"
                        "\"fresh\":%@,\"seeking\":%@,\"outstanding\":%lu,"
                        "\"ended\":%@}",
                       (unsigned long long)(uintptr_t)buffer, clockUs,
                       (unsigned long long)entry.generation,
                       fresh ? @"true" : @"false",
                       entry.seeking ? @"true" : @"false",
                       (unsigned long)entry.outstanding.count,
                       ended ? @"true" : @"false"];
}

/**
 * Release the buffer a caller was given, once it has finished drawing it.
 *
 * Separate from the next pull on purpose. "The next pull means the previous
 * image is no longer in use" is an assumption about a renderer nobody here
 * controls, and it is the kind that fails as a torn frame under load rather
 * than as an error.
 */
/*
  Synchronous, because ownership is an ordering question.

  As an asynchronous export this was queued while a synchronous
  `outstandingFrames` read ran ahead of it — the count came back unchanged and
  looked exactly like a release that had not worked. Anything a caller needs to
  have happened *before* its next call cannot be the kind that gets queued.
*/
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(releaseFrame : (NSString *)handle buffer : (double)pointer) {
  PictorComposition *entry = _open[handle];
  if (!entry) return @(0);
  CVPixelBufferRef given = (CVPixelBufferRef)(uintptr_t)pointer;
  NSValue *key = [NSValue valueWithPointer:given];
  // Only a buffer this module handed out, and only once: a double release of a
  // `CVPixelBuffer` is a crash somewhere else entirely, minutes later.
  if ([entry.outstanding containsObject:key]) {
    [entry.outstanding removeObject:key];
    CVPixelBufferRelease(given);
  }
  return @(entry.outstanding.count);
}

/** How many handed-out buffers have not been given back. */
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(outstandingFrames : (NSString *)handle) {
  PictorComposition *entry = _open[handle];
  return @(entry ? (double)entry.outstanding.count : 0);
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(currentTimeUs : (NSString *)handle) {
  PictorComposition *entry = _open[handle];
  if (!entry) return @(0);
  return @((int64_t)llround(CMTimeGetSeconds([entry.player currentTime]) * 1e6));
}

RCT_EXPORT_METHOD(play : (NSString *)handle) {
  [_open[handle].player play];
}

RCT_EXPORT_METHOD(pause : (NSString *)handle) {
  [_open[handle].player pause];
}

RCT_EXPORT_METHOD(seek : (NSString *)handle timeUs : (double)timeUs) {
  PictorComposition *entry = _open[handle];
  if (!entry) return;
  /*
    Exact, not "nearest keyframe".

    The default seek is allowed to land up to half a second away, which is fine
    for a scrubber and useless for deciding which clip is on screen at a seam.
  */
  entry.generation += 1;
  entry.seeking = YES;
  __weak PictorComposition *weakEntry = entry;
  [entry.player seekToTime:PictorTime(timeUs)
           toleranceBefore:kCMTimeZero
            toleranceAfter:kCMTimeZero
         completionHandler:^(BOOL finished) {
           // `finished` is NO when another seek superseded this one; either way
           // this seek is no longer the one in flight, and the later one has
           // already set the flag again.
           if (finished) weakEntry.seeking = NO;
         }];
}

/**
 * Export the composition that is open, to a file.
 *
 * Asynchronous by nature, so this returns an id immediately and progress is
 * polled. The alternative — a promise that resolves at the end — gives a caller
 * nothing to show for the minute in between, and nothing to cancel.
 *
 * The spec arrives as JSON rather than as parameters because every change to
 * this module's signature costs a `pod install` before the next build will even
 * link, and two of those have already been spent on discovering that the hard
 * way. Fields: `path` (empty means a unique file in the app's temporary
 * directory), `scale`, `fps`.
 */
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(startExport
                                       : (NSString *)handle spec
                                       : (NSString *)specJson) {
  PictorComposition *entry = _open[handle];
  if (!entry) return @"{\"ok\":false,\"error\":\"no such composition\"}";

  NSDictionary *spec = [NSJSONSerialization
      JSONObjectWithData:[specJson dataUsingEncoding:NSUTF8StringEncoding]
                 options:0
                   error:nil];
  if (![spec isKindOfClass:[NSDictionary class]]) spec = @{};

  NSString *path = spec[@"path"];
  if (![path isKindOfClass:[NSString class]] || path.length == 0) {
    path = [NSTemporaryDirectory()
        stringByAppendingPathComponent:[NSString stringWithFormat:@"pictor-export-%@.mp4",
                                                                  [[NSUUID UUID] UUIDString]]];
  }
  /*
    Refusing an existing file is the *default*, and it is AVFoundation's own
    check that does it.

    `VideoExportFileDestination.overwrite` promises a refusal that cannot lose a
    race, and testing for the file here and writing it afterwards is two steps
    with a gap something else can create the target inside. So nothing is
    removed unless overwriting was asked for, and the export session's own
    atomic refusal is what reports the collision.
  */
  if ([spec[@"overwrite"] boolValue]) {
    [[NSFileManager defaultManager] removeItemAtPath:path error:nil];
  }
  [[NSFileManager defaultManager]
            createDirectoryAtPath:[path stringByDeletingLastPathComponent]
      withIntermediateDirectories:YES
                       attributes:nil
                            error:nil];

  AVAssetExportSession *session = [[AVAssetExportSession alloc]
      initWithAsset:entry.composition
         presetName:AVAssetExportPresetHighestQuality];
  if (!session) return @"{\"ok\":false,\"error\":\"could not create an export session\"}";

  /*
    Ask what this asset can actually be written as, before asking for one.

    `supportedFileTypes` depends on the asset's own tracks, so a composition
    with something the preset cannot encode simply does not offer mp4 — and
    setting it anyway fails later with `AVErrorOperationNotSupportedForAsset`
    (-11838, "the operation is not supported for this media"), which names
    neither the track nor the reason. Asking first turns that into a sentence
    that says what the asset can be written as instead.
  */
  if (![session.supportedFileTypes containsObject:AVFileTypeMPEG4]) {
    return [NSString
        stringWithFormat:@"{\"ok\":false,\"error\":\"this composition cannot be written as mp4; "
                         @"it supports %@\"}",
                         [session.supportedFileTypes componentsJoinedByString:@" "] ?: @"nothing"];
  }
  session.outputURL = [NSURL fileURLWithPath:path];
  session.outputFileType = AVFileTypeMPEG4;
  session.audioMix = entry.audioMix;

  /*
    The same video composition the preview is playing.

    Not a rebuilt one: an export that re-derived the composition from the same
    description would be a *second* interpretation of it, and the two could
    disagree about a trim, a rate or an orientation while both looked
    reasonable. Exporting the object on screen removes that possibility instead
    of testing for it.

    Scale and frame rate are the two things an export may legitimately change,
    so they are applied to a copy — leaving the preview's own composition alone.
  */
  AVMutableVideoComposition *video = entry.videoComposition;
  if (video) {
    double scale = [spec[@"scale"] isKindOfClass:[NSNumber class]] ? [spec[@"scale"] doubleValue] : 1.0;
    double fps = [spec[@"fps"] isKindOfClass:[NSNumber class]] ? [spec[@"fps"] doubleValue] : 0.0;
    if (scale > 0 && scale != 1.0) {
      video = [video mutableCopy];
      // Rounded to even: H.264 chroma is subsampled by two, and an odd render
      // size is rejected by the encoder rather than quietly adjusted.
      CGSize size = video.renderSize;
      video.renderSize = CGSizeMake(round(size.width * scale / 2) * 2,
                                    round(size.height * scale / 2) * 2);
    }
    if (fps > 0) {
      if (video == entry.videoComposition) video = [video mutableCopy];
      video.frameDuration = CMTimeMake(1000, (int32_t)round(fps * 1000));
    }

    /*
      Text and stickers, composited by Core Animation from the rasters Skia
      already made.

      Deliberately **not** a custom `AVVideoCompositing` that calls Skia per
      frame. That is the second renderer invariant 1 exists to prevent, and it
      is the same trap Android's V3.3 gate closed: composing inside the
      platform's own pipeline means reimplementing the composition there.
      Instead the overlays arrive as sidecar PNGs from
      `prepareProgramOverlayExports` — the same function the Media3 exporter
      uses — and this only places and times them.

      The placement comes from the compiled scene program, one layer per span,
      so an overlay that moves is a sequence of layers rather than an animation
      this code would have to invent.

      A video composition carrying an `animationTool` cannot be used for
      playback, so this is always applied to a copy and the preview's own
      composition is left alone.
    */
    NSArray *overlays = [spec[@"overlays"] isKindOfClass:[NSArray class]] ? spec[@"overlays"] : @[];
    if (overlays.count > 0) {
      if (video == entry.videoComposition) video = [video mutableCopy];
      CGSize render = video.renderSize;

      CALayer *parent = [CALayer layer];
      parent.frame = CGRectMake(0, 0, render.width, render.height);
      parent.geometryFlipped = YES;
      CALayer *videoLayer = [CALayer layer];
      videoLayer.frame = parent.frame;
      [parent addSublayer:videoLayer];

      for (NSDictionary *overlay in overlays) {
        if (![overlay isKindOfClass:[NSDictionary class]]) continue;
        NSString *file = overlay[@"file"];
        if (![file isKindOfClass:[NSString class]]) continue;
        /*
          The raster as Skia wrote it: raw premultiplied RGBA, no encode and no
          decode in between.

          Not a PNG. The renderer produces pixels, so encoding them here only to
          decode them again would cost time and introduce a colour-management
          step that could change them — and the whole point of exporting the
          rasterised overlay is that the export draws exactly what the preview
          drew.
        */
        size_t rw = (size_t)[overlay[@"rasterWidth"] doubleValue];
        size_t rh = (size_t)[overlay[@"rasterHeight"] doubleValue];
        NSData *bytes = [NSData dataWithContentsOfFile:file];
        if (rw == 0 || rh == 0 || bytes.length < rw * rh * 4) continue;
        CGDataProviderRef provider =
            CGDataProviderCreateWithCFData((__bridge CFDataRef)bytes);
        CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
        CGImageRef raster = CGImageCreate(
            rw, rh, 8, 32, rw * 4, space,
            kCGBitmapByteOrderDefault | kCGImageAlphaPremultipliedLast, provider, NULL,
            NO, kCGRenderingIntentDefault);
        CGColorSpaceRelease(space);
        CGDataProviderRelease(provider);
        if (!raster) continue;

        CALayer *layer = [CALayer layer];
        layer.contents = (__bridge id)raster;
        layer.contentsGravity = kCAGravityResize;
        double w = [overlay[@"width"] doubleValue];
        double h = [overlay[@"height"] doubleValue];
        layer.bounds = CGRectMake(0, 0, w, h);
        layer.anchorPoint = CGPointMake(0.5, 0.5);
        layer.position = CGPointMake([overlay[@"centreX"] doubleValue],
                                     [overlay[@"centreY"] doubleValue]);
        NSArray *m = overlay[@"matrix"];
        if ([m isKindOfClass:[NSArray class]] && m.count == 6) {
          // The scene's affine, in project coordinates. Only the linear part is
          // applied here: the translation is already the layer's position, and
          // applying it twice puts the text off the frame.
          layer.affineTransform = CGAffineTransformMake(
              [m[0] doubleValue], [m[1] doubleValue], [m[2] doubleValue],
              [m[3] doubleValue], 0, 0);
        }
        layer.zPosition = [overlay[@"z"] doubleValue];

        /*
          Visible for its own span, from its very first frame.

          The layer's own opacity is 0, so it is hidden before the animation
          begins and again after it is removed. The animation is discrete with
          two keyframes — `baseOpacity` then 0 — which holds the overlay on for
          the whole of `[0, duration)` and turns it off exactly at the end.

          The obvious construction is wrong in a way that costs one frame at
          each end. Writing the values as `0, opacity, 0` to "fade in
          instantly" makes the value at exactly `beginTime` the *first*
          keyframe, which is 0 — so the frame covering the overlay's own start
          time does not get it, and the whole caption slides one frame late.
          Measured: frames 31..90 where the project said 30..89.

          `beginTime` is composition time via `AVCoreAnimationBeginTimeAtZero`,
          because a `beginTime` of exactly zero means "now" to Core Animation
          and would leave an overlay starting at 0 on screen for the whole film.
        */
        double fromUs = [overlay[@"fromUs"] doubleValue];
        double toUs = [overlay[@"toUs"] doubleValue];
        double baseOpacity = overlay[@"opacity"] ? [overlay[@"opacity"] doubleValue] : 1.0;
        layer.opacity = 0;
        CAKeyframeAnimation *show = [CAKeyframeAnimation animationWithKeyPath:@"opacity"];
        show.values = @[ @(baseOpacity), @0 ];
        show.keyTimes = @[ @0, @1 ];
        show.calculationMode = kCAAnimationDiscrete;
        show.beginTime = AVCoreAnimationBeginTimeAtZero + fromUs / 1e6;
        show.duration = MAX((toUs - fromUs) / 1e6, 1.0 / 1000);
        [layer addAnimation:show forKey:@"pictor-span"];

        [parent addSublayer:layer];
        CGImageRelease(raster);
      }

      video.animationTool = [AVVideoCompositionCoreAnimationTool
          videoCompositionCoreAnimationToolWithPostProcessingAsVideoLayer:videoLayer
                                                                  inLayer:parent];
    }

    session.videoComposition = video;
  }

  NSString *exportId = [NSString stringWithFormat:@"export-%lu", (unsigned long)(++_next)];
  _exports[exportId] = session;
  _exportPaths[exportId] = path;
  [session exportAsynchronouslyWithCompletionHandler:^{
    // Deliberately empty: status is polled. A completion handler that resolved
    // a promise would leave a caller nothing to show, and nothing to cancel,
    // for the whole encode.
  }];
  return [NSString stringWithFormat:@"{\"ok\":true,\"exportId\":\"%@\",\"path\":\"%@\"}",
                                    exportId, path];
}

/** Where an export has got to: `waiting`, `exporting`, `completed`, `failed`, `cancelled`. */
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(exportStatus : (NSString *)exportId) {
  AVAssetExportSession *session = _exports[exportId];
  if (!session) return @"{\"state\":\"unknown\",\"progress\":0,\"error\":\"\",\"path\":\"\",\"bytes\":0}";
  NSString *state = @"waiting";
  switch (session.status) {
    case AVAssetExportSessionStatusExporting: state = @"exporting"; break;
    case AVAssetExportSessionStatusCompleted: state = @"completed"; break;
    case AVAssetExportSessionStatusFailed: state = @"failed"; break;
    case AVAssetExportSessionStatusCancelled: state = @"cancelled"; break;
    default: break;
  }
  /*
    The reason, not just the failure.

    `localizedDescription` alone is "The operation could not be completed",
    which sends a caller nowhere. `localizedFailureReason` is the part that
    names what went wrong, and the code is what a bug report can be matched on.
  */
  NSString *reason = @"";
  if (session.error) {
    reason = [NSString stringWithFormat:@"%@ (%@; code %ld)",
                                        session.error.localizedDescription ?: @"failed",
                                        session.error.localizedFailureReason ?: @"no reason given",
                                        (long)session.error.code];
    reason = [reason stringByReplacingOccurrencesOfString:@"\"" withString:@"'"];
    reason = [reason stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
  }
  NSString *path = _exportPaths[exportId] ?: @"";
  // Size is the cheap, honest liveness signal: a progress number that has not
  // moved could mean either a slow segment or a dead encoder, and a file that
  // is still growing tells the two apart.
  NSNumber *bytes = [[NSFileManager defaultManager] attributesOfItemAtPath:path
                                                                     error:nil][NSFileSize];
  return [NSString
      stringWithFormat:@"{\"state\":\"%@\",\"progress\":%.4f,\"error\":\"%@\",\"path\":\"%@\",\"bytes\":%llu}",
                       state, session.progress, reason, path,
                       (unsigned long long)[bytes unsignedLongLongValue]];
}

/**
 * Where overlay rasters live while an export needs them.
 *
 * One directory so the whole batch can be reasoned about, under the app's
 * temporary directory because these are working files and not results.
 */
static NSString *PictorRasterDirectory(void) {
  NSString *dir = [NSTemporaryDirectory() stringByAppendingPathComponent:@"pictor-rasters"];
  [[NSFileManager defaultManager] createDirectoryAtPath:dir
                            withIntermediateDirectories:YES
                                             attributes:nil
                                                  error:nil];
  return dir;
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(stageRaster
                                       : (NSString *)base64 name
                                       : (NSString *)name) {
  NSData *bytes = [[NSData alloc] initWithBase64EncodedString:base64 options:0];
  if (!bytes.length) return @"";
  // Unique per staging, not per overlay: the same overlay staged twice is two
  // attempts, and the second must not overwrite a file the first still names.
  NSString *file = [PictorRasterDirectory()
      stringByAppendingPathComponent:[NSString stringWithFormat:@"%@-%@.rgba", name,
                                                                [[NSUUID UUID] UUIDString]]];
  return [bytes writeToFile:file atomically:YES] ? file : @"";
}

RCT_EXPORT_METHOD(removeRaster : (NSString *)file) {
  // Scoped to the raster directory, so a wrong path cannot delete anything
  // that is not a working file this module wrote.
  if ([file hasPrefix:PictorRasterDirectory()]) {
    [[NSFileManager defaultManager] removeItemAtPath:file error:nil];
  }
}

/*
  Still frames for the timeline strip.

  `AVAssetImageGenerator` rather than the playback path: it decodes one frame at
  a time without a player, which is what a strip of forty thumbnails wants, and
  it applies the source's `preferredTransform` itself so a sideways clip is
  right way up on the timeline.

  Results are JPEG bytes because that is what crosses cheaply and what the strip
  draws — the same shape the Android adapter hands back, so the timeline has one
  kind of thumbnail rather than two.
*/
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(thumbnailRequest
                                       : (NSString *)uri sourceTimeUs
                                       : (double)sourceTimeUs widthPx
                                       : (double)widthPx) {
  AVAssetImageGenerator *generator = _generators[uri];
  if (!generator) {
    AVAsset *asset = PictorAssetForURI(uri);
    if (!asset) return @(0);
    generator = [[AVAssetImageGenerator alloc] initWithAsset:asset];
    generator.appliesPreferredTrackTransform = YES;
    /*
      Half a frame of tolerance in each direction.

      Zero tolerance forces a decode from the previous keyframe for every
      request, which on a long clip is seconds of work for a picture forty
      pixels wide. A strip wants the frame *near* the time, and being exact
      about which one is a property only the preview needs.
    */
    generator.requestedTimeToleranceBefore = CMTimeMake(1, 60);
    generator.requestedTimeToleranceAfter = CMTimeMake(1, 60);
    _generators[uri] = generator;
  }
  generator.maximumSize = CGSizeMake(widthPx, 0);

  NSNumber *token = @(++_next);
  NSValue *time = [NSValue valueWithCMTime:PictorTime(sourceTimeUs)];
  __weak PictorVideoIos *weakSelf = self;
  [generator generateCGImagesAsynchronouslyForTimes:@[ time ]
      completionHandler:^(CMTime requested, CGImageRef image, CMTime actual,
                          AVAssetImageGeneratorResult result, NSError *error) {
        PictorVideoIos *strongSelf = weakSelf;
        if (!strongSelf) return;
        NSData *jpeg = nil;
        if (result == AVAssetImageGeneratorSucceeded && image) {
          jpeg = UIImageJPEGRepresentation([UIImage imageWithCGImage:image], 0.7);
        }
        @synchronized(strongSelf) {
          // Dropped if the token was cancelled meanwhile: the caller has
          // stopped waiting, and keeping it would hold one picture per
          // abandoned request for as long as the editor is open.
          if (!strongSelf->_thumbWanted[token]) return;
          /*
            A failure is recorded, not ignored.

            An empty string is the "there will be no picture" answer, and the
            caller stops polling on it. Ignoring a failure instead would leave
            it waiting for a frame that is never coming — a source can
            legitimately have none at a time, past the end of a variable-rate
            clip for instance.
          */
          strongSelf->_thumbReady[token] =
              jpeg ? [jpeg base64EncodedStringWithOptions:0] : @"";
        }
      }];
  @synchronized(self) { _thumbWanted[token] = @YES; }
  return token;
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(thumbnailTake : (double)token) {
  NSNumber *key = @((NSUInteger)token);
  @synchronized(self) {
    NSString *ready = _thumbReady[key];
    if (!ready) return (NSString *)nil;
    [_thumbReady removeObjectForKey:key];
    [_thumbWanted removeObjectForKey:key];
    return ready;
  }
}

RCT_EXPORT_METHOD(thumbnailCancel : (double)token) {
  NSNumber *key = @((NSUInteger)token);
  @synchronized(self) {
    [_thumbWanted removeObjectForKey:key];
    [_thumbReady removeObjectForKey:key];
  }
}

RCT_EXPORT_METHOD(thumbnailRelease : (NSString *)uri) {
  AVAssetImageGenerator *generator = _generators[uri];
  // Stops work already in flight; without it a released clip keeps decoding
  // frames for a strip that is no longer on screen.
  [generator cancelAllCGImageGeneration];
  [_generators removeObjectForKey:uri];
}

/** Where ingested audio lives. App-owned, durable, and swept only by token. */
static NSString *PictorMediaDirectory(void) {
  NSString *dir = [NSSearchPathForDirectoriesInDomains(
      NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject
      stringByAppendingPathComponent:@"pictor-media"];
  [[NSFileManager defaultManager] createDirectoryAtPath:dir
                            withIntermediateDirectories:YES
                                             attributes:nil
                                                  error:nil];
  return dir;
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(probeAudioSource : (NSString *)uri) {
  AVAsset *asset = PictorAssetForURI(uri);
  if (!asset) return @"{\"ok\":false,\"reason\":\"the source could not be opened\"}";
  AVAssetTrack *track = [[asset tracksWithMediaType:AVMediaTypeAudio] firstObject];

  /*
    `hasAudioTrack` is a real question, not a restatement of the extension.

    An `.m4a` carrying only cover art is a thing that exists, and it reaches an
    encoder as silence with no explanation. Asking the container is the only way
    to tell the two apart before an export rather than after one.
  */
  double durationUs = CMTimeGetSeconds(asset.duration) * 1e6;
  if (!isfinite(durationUs) || durationUs < 0) durationUs = 0;
  NSString *mime = @"audio/mp4";
  NSString *extension = [[uri pathExtension] lowercaseString];
  if ([extension isEqualToString:@"mp3"]) mime = @"audio/mpeg";
  else if ([extension isEqualToString:@"wav"]) mime = @"audio/wav";
  else if ([extension isEqualToString:@"aac"]) mime = @"audio/aac";
  else if ([extension isEqualToString:@"flac"]) mime = @"audio/flac";

  return [NSString
      stringWithFormat:@"{\"ok\":true,\"mimeType\":\"%@\",\"durationUs\":%lld,"
                       @"\"hasAudioTrack\":%@,\"seekable\":%@}",
                       mime, (int64_t)llround(durationUs), track ? @"true" : @"false",
                       // Every local file AVFoundation can open is seekable; a
                       // stream is not, and one has no finite duration either.
                       (track && durationUs > 0) ? @"true" : @"false"];
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(ingestManagedSource : (NSString *)uri) {
  NSURL *url = [uri hasPrefix:@"/"] ? [NSURL fileURLWithPath:uri] : [NSURL URLWithString:uri];
  /*
    Security-scoped access, claimed and released around the read.

    A URL from the document picker is not readable without it, and the failure
    is a plain "no such file" — which reads as a missing file rather than as a
    permission that was never taken.
  */
  BOOL scoped = [url startAccessingSecurityScopedResource];
  NSData *bytes = [NSData dataWithContentsOfURL:url];
  if (scoped) [url stopAccessingSecurityScopedResource];
  if (!bytes) {
    return @"{\"ok\":false,\"reason\":\"the source could not be read\"}";
  }

  /*
    Named by content, never by the user's filename.

    Two picks of the same song are one file, so re-adding it costs nothing and
    releasing one item cannot delete the bytes another is still using. A name
    taken from the file would also carry whatever the user called it into a
    path, a log and a bug report.
  */
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, digest);
  NSMutableString *token = [NSMutableString stringWithCapacity:CC_SHA256_DIGEST_LENGTH * 2];
  for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) [token appendFormat:@"%02x", digest[i]];

  NSString *extension = [url pathExtension].length ? [url pathExtension] : @"m4a";
  NSString *path = [PictorMediaDirectory()
      stringByAppendingPathComponent:[NSString stringWithFormat:@"%@.%@", token, extension]];
  BOOL created = NO;
  if (![[NSFileManager defaultManager] fileExistsAtPath:path]) {
    if (![bytes writeToFile:path atomically:YES]) {
      return @"{\"ok\":false,\"reason\":\"the source could not be stored\"}";
    }
    created = YES;
  }
  return [NSString
      stringWithFormat:@"{\"ok\":true,\"uri\":\"file://%@\",\"token\":\"%@\","
                       @"\"byteLength\":%lu,\"sha256\":\"%@\",\"created\":%@}",
                       path, token, (unsigned long)bytes.length, token,
                       created ? @"true" : @"false"];
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(releaseManagedSource : (NSString *)token) {
  // Scoped to the media directory and to a hex token, so nothing else on the
  // filesystem is reachable from here however this is called.
  if (token.length != 64) return @"{\"removed\":false}";
  BOOL removed = NO;
  NSString *dir = PictorMediaDirectory();
  for (NSString *name in [[NSFileManager defaultManager] contentsOfDirectoryAtPath:dir error:nil]) {
    if (![name hasPrefix:token]) continue;
    removed = [[NSFileManager defaultManager]
                  removeItemAtPath:[dir stringByAppendingPathComponent:name]
                             error:nil] ||
              removed;
  }
  return [NSString stringWithFormat:@"{\"removed\":%@}", removed ? @"true" : @"false"];
}

RCT_EXPORT_METHOD(cancelExport : (NSString *)exportId) {
  [_exports[exportId] cancelExport];
}

/**
 * Forget an export.
 *
 * `keepOutput` is honoured only for one that completed: a cancelled or failed
 * export must never leave a partial file behind that a caller could mistake for
 * a result.
 */
RCT_EXPORT_METHOD(disposeExport : (NSString *)exportId keepOutput : (BOOL)keepOutput) {
  AVAssetExportSession *session = _exports[exportId];
  NSString *path = _exportPaths[exportId];
  BOOL finished = session && session.status == AVAssetExportSessionStatusCompleted;
  if (path && !(finished && keepOutput)) {
    [[NSFileManager defaultManager] removeItemAtPath:path error:nil];
  }
  [_exports removeObjectForKey:exportId];
  [_exportPaths removeObjectForKey:exportId];
}

RCT_EXPORT_METHOD(close : (NSString *)handle) {
  PictorComposition *entry = _open[handle];
  if (!entry) return;
  [entry.player pause];
  // Bumped before removal so a frame already in flight can be recognised as
  // belonging to a composition that no longer exists.
  entry.generation += 1;
  [_open removeObjectForKey:handle];
}

@end
