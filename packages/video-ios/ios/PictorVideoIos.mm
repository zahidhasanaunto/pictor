#import "PictorVideoIos.h"

#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>

/** One open composition: the transport, its output, and the frame in flight. */
@interface PictorComposition : NSObject
@property(nonatomic, strong) AVPlayer *player;
@property(nonatomic, strong) AVPlayerItemVideoOutput *output;
@property(nonatomic, assign) CMTime duration;
/**
 * The buffer handed to JavaScript and not yet replaced.
 *
 * Retained on the way out and released when the next pull succeeds. Ownership
 * has to sit somewhere, and here is the only place that can see both ends: a
 * JavaScript caller cannot release a `CVPixelBuffer`, and releasing it before
 * returning would hand back a pointer to freed memory that still looks valid
 * for a frame or two — the worst possible failure, because it works in
 * testing.
 */
@property(nonatomic, assign) CVPixelBufferRef held;
@end

@implementation PictorComposition
- (void)dealloc {
  if (_held) {
    CVPixelBufferRelease(_held);
    _held = NULL;
  }
}
@end

@implementation PictorVideoIos {
  NSMutableDictionary<NSString *, PictorComposition *> *_open;
  NSUInteger _next;
}

RCT_EXPORT_MODULE()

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
  entry.held = NULL;

  NSString *handle = [NSString stringWithFormat:@"pictor-%lu", (unsigned long)(++_next)];
  _open[handle] = entry;

  return [NSString
      stringWithFormat:@"{\"ok\":true,\"handle\":\"%@\",\"durationUs\":%lld}",
                       handle, (int64_t)llround(CMTimeGetSeconds(cursor) * 1e6)];
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(pullFrame : (NSString *)handle) {
  PictorComposition *entry = _open[handle];
  if (!entry) return @"{\"buffer\":0,\"timeUs\":0,\"ended\":false}";

  CMTime now = [entry.player currentTime];
  CVPixelBufferRef buffer = [entry.output copyPixelBufferForItemTime:now
                                                 itemTimeForDisplay:nullptr];
  BOOL ended = CMTimeCompare(now, entry.duration) >= 0;
  if (!buffer) {
    // No *new* buffer for this instant. The ordinary state between frames and
    // while a seek settles — not an error, and not the end.
    return [NSString stringWithFormat:@"{\"buffer\":0,\"timeUs\":%lld,\"ended\":%@}",
                                      (int64_t)llround(CMTimeGetSeconds(now) * 1e6),
                                      ended ? @"true" : @"false"];
  }

  if (entry.held) CVPixelBufferRelease(entry.held);
  entry.held = buffer;  // already retained by `copy…`

  return [NSString
      stringWithFormat:@"{\"buffer\":%llu,\"timeUs\":%lld,\"ended\":%@}",
                       (unsigned long long)(uintptr_t)buffer,
                       (int64_t)llround(CMTimeGetSeconds(now) * 1e6),
                       ended ? @"true" : @"false"];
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
  [entry.player seekToTime:PictorTime(timeUs)
           toleranceBefore:kCMTimeZero
            toleranceAfter:kCMTimeZero];
}

RCT_EXPORT_METHOD(close : (NSString *)handle) {
  PictorComposition *entry = _open[handle];
  if (!entry) return;
  [entry.player pause];
  [_open removeObjectForKey:handle];
}

@end
