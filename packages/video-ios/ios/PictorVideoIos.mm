#import "PictorVideoIos.h"

#import <AVFoundation/AVFoundation.h>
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

static NSDictionary *PictorOutputSettings(void) {
  return @{
    (id)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA),
    // Skia draws it as a Metal texture; without this the buffer is copied
    // through the CPU on every frame.
    (id)kCVPixelBufferMetalCompatibilityKey : @YES
  };
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(openComposition
                                       : (NSString *)clipsJson background
                                       : (NSString *)backgroundHex) {
  NSError *error = nil;
  NSArray *clips = [NSJSONSerialization
      JSONObjectWithData:[clipsJson dataUsingEncoding:NSUTF8StringEncoding]
                 options:0
                   error:&error];
  if (![clips isKindOfClass:[NSArray class]] || clips.count == 0) {
    return @"{\"ok\":false,\"error\":\"no clips\"}";
  }

  AVMutableComposition *composition = [AVMutableComposition composition];
  AVMutableCompositionTrack *video =
      [composition addMutableTrackWithMediaType:AVMediaTypeVideo
                               preferredTrackID:kCMPersistentTrackID_Invalid];
  AVMutableCompositionTrack *audio =
      [composition addMutableTrackWithMediaType:AVMediaTypeAudio
                               preferredTrackID:kCMPersistentTrackID_Invalid];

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
    NSURL *url = [uri hasPrefix:@"/"] ? [NSURL fileURLWithPath:uri]
                                      : [NSURL URLWithString:uri];
    AVURLAsset *asset = [AVURLAsset URLAssetWithURL:url options:nil];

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
  videoComposition.frameDuration = CMTimeMake(1, 30);
  videoComposition.instructions = instructions;

  AVPlayerItem *item = [AVPlayerItem playerItemWithAsset:composition];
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
  entry.outstanding = [NSMutableSet new];
  entry.generation = 1;
  entry.seeking = NO;

  NSString *handle = [NSString stringWithFormat:@"pictor-%lu", (unsigned long)(++_next)];
  _open[handle] = entry;

  return [NSString
      stringWithFormat:@"{\"ok\":true,\"handle\":\"%@\",\"durationUs\":%lld}",
                       handle, (int64_t)llround(CMTimeGetSeconds(cursor) * 1e6)];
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

  session.outputURL = [NSURL fileURLWithPath:path];
  session.outputFileType = AVFileTypeMPEG4;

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
