#import "PictorVideoIos.h"

#import <AVFoundation/AVFoundation.h>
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

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(openComposition : (NSString *)clipsJson) {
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
    if (sourceAudio) {
      // A clip with no audio is a valid input, so a missing track is skipped
      // rather than failing the composition.
      [audio insertTimeRange:range ofTrack:sourceAudio atTime:cursor error:nil];
    }

    /*
      Speed is a scale of the range that was just inserted.

      `scaleTimeRange:toDuration:` is AVFoundation's own rate change and it
      re-times audio with the video, so the two cannot drift apart the way two
      independently re-timed tracks can.
    */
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
  }

  AVPlayerItem *item = [AVPlayerItem playerItemWithAsset:composition];
  AVPlayerItemVideoOutput *output = [[AVPlayerItemVideoOutput alloc]
      initWithOutputSettings:PictorOutputSettings()];
  [item addOutput:output];

  PictorComposition *entry = [PictorComposition new];
  entry.player = [AVPlayer playerWithPlayerItem:item];
  // Opened paused and at the beginning. A transport that is already running
  // when nobody said so is a state no caller can reason about.
  [entry.player pause];
  entry.output = output;
  entry.duration = cursor;
  entry.outstanding = [NSMutableSet new];
  entry.generation = 1;

  NSString *handle = [NSString stringWithFormat:@"pictor-%lu", (unsigned long)(++_next)];
  _open[handle] = entry;

  return [NSString
      stringWithFormat:@"{\"ok\":true,\"handle\":\"%@\",\"durationUs\":%lld}",
                       handle, (int64_t)llround(CMTimeGetSeconds(cursor) * 1e6)];
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(pullFrame : (NSString *)handle) {
  PictorComposition *entry = _open[handle];
  if (!entry) return @"{\"buffer\":0,\"frameTimeUs\":-1,\"clockUs\":0,\"generation\":0,\"ended\":false}";

  CMTime clock = [entry.player currentTime];
  /*
    The frame's own presentation time, not the clock it was asked for.

    `copyPixelBufferForItemTime:itemTimeForDisplay:` fills the second parameter
    with the item time the returned buffer is meant to be shown at, and that is
    a different number from `[player currentTime]` — the clock keeps moving
    while the output is still answering with the last decoded frame, and during
    a seek it is the *requested* position rather than the one on screen. Passing
    `nullptr` here, as the first version did, means a caller can only ever know
    what was asked for.
  */
  CMTime displayTime = kCMTimeInvalid;
  CVPixelBufferRef buffer = [entry.output copyPixelBufferForItemTime:clock
                                                 itemTimeForDisplay:&displayTime];
  BOOL ended = CMTimeCompare(clock, entry.duration) >= 0;
  int64_t clockUs = (int64_t)llround(CMTimeGetSeconds(clock) * 1e6);

  if (!buffer) {
    // No *new* buffer for this instant. The ordinary state between frames and
    // while a seek settles — not an error, and not the end.
    return [NSString
        stringWithFormat:@"{\"buffer\":0,\"frameTimeUs\":-1,\"clockUs\":%lld,"
                          "\"generation\":%llu,\"ended\":%@}",
                         clockUs, (unsigned long long)entry.generation,
                         ended ? @"true" : @"false"];
  }

  // Already retained by `copy…`; recorded so it can be released on request and
  // swept if the caller never asks.
  [entry.outstanding addObject:[NSValue valueWithPointer:buffer]];

  int64_t frameUs = CMTIME_IS_VALID(displayTime)
                        ? (int64_t)llround(CMTimeGetSeconds(displayTime) * 1e6)
                        : -1;

  return [NSString
      stringWithFormat:@"{\"buffer\":%llu,\"frameTimeUs\":%lld,\"clockUs\":%lld,"
                        "\"generation\":%llu,\"ended\":%@}",
                       (unsigned long long)(uintptr_t)buffer, frameUs, clockUs,
                       (unsigned long long)entry.generation,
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
  [entry.player seekToTime:PictorTime(timeUs)
           toleranceBefore:kCMTimeZero
            toleranceAfter:kCMTimeZero];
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
