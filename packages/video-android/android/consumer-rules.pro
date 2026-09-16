# Names this adapter's native code resolves at runtime.
#
# `pictor_videosurface.cpp` reaches Kotlin through `FindClass` and
# `GetStaticMethodID`, which look names up as strings. R8 has no way to see
# those references, so in a consumer that minifies it renames the classes and
# the lookup returns null. That is not a soft failure: the JNI call that follows
# aborts the process with
#
#     JNI DETECTED ERROR IN APPLICATION: java_class == null
#
# attributed to whichever thread happened to be running, which names neither
# this package nor the class that went missing. Measured in a consumer with
# `enableProguardInReleaseBuilds`: `dev.pictor.video.VideoSurface` had become
# `oc.P0`, and the string `dev/pictor/video/VideoSurface` appeared in none of
# the APK's dex files.
#
# Scoped to exactly the two classes native names and the members it calls.
# Nothing here keeps React Native, Worklets, or anything of the consumer's:
# an adapter that widened a host's keep rules to protect itself would be
# trading the host's app size for its own convenience.
#
# `VideoSurface` and `FrameClock` are `internal object`s reached only from
# native, so without these rules R8 is right to rename them — the reference it
# cannot see is the one that matters.

-keep class dev.pictor.video.VideoSurface {
    public static *** create(...);
    public static *** surfaceOf(...);
    public static *** register(...);
    public static *** watch(...);
    public static *** release(...);
    public static *** update(...);
    public static *** hasPendingFrame(...);
    public static *** pendingSnapshot(...);
    public static *** pendingDueNs(...);
    public static *** getControllerId(...);
    public static *** getPendingId(...);
    public static *** getPendingGeneration(...);
    public static *** getPendingDepth(...);
    public static *** timestamp(...);
    public static *** transform(...);
    public static *** controllerId(...);
}

-keep class dev.pictor.video.FrameClock {
    public static *** take(...);
}
