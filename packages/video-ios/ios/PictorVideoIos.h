#ifdef RCT_NEW_ARCH_ENABLED
#import <PictorVideoIosSpec/PictorVideoIosSpec.h>
#else
#import <React/RCTBridgeModule.h>
#endif

/**
 * AVFoundation decoding for Pictor, behind Pictor's own contracts.
 *
 * One `AVMutableComposition` per handle, with one `AVPlayer` and one
 * `AVPlayerItemVideoOutput` over it. A reel is several trimmed, possibly
 * sped-up clips in order, and a composition is AVFoundation's object for
 * exactly that — so the seam between two clips is the framework's problem
 * rather than a synchronisation dance between separate transports, and the
 * player's current time *is* the timeline position.
 *
 * That last part is the whole reason this exists. `Skia.Video` decodes fine but
 * discards a frame's presentation time at the JavaScript boundary, so a preview
 * built on it can show a picture and not say which one — which is not enough to
 * prove a composition is showing the right clip.
 */
#ifdef RCT_NEW_ARCH_ENABLED
@interface PictorVideoIos : NSObject <NativePictorVideoIosSpec>
#else
@interface PictorVideoIos : NSObject <RCTBridgeModule>
#endif
@end
