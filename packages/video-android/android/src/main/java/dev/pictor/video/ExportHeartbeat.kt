package dev.pictor.video

/**
 * Evidence that an export is still working, as distinct from how far it has got.
 *
 * Progress is what a person sees, throttled to a few updates a second because
 * that is all anyone can read. A heartbeat is not throttled and does not have to
 * move the visible percentage: one muxed sample batch, one repeated cadence
 * copy, one block of copied bytes. Keeping the two apart is what stops a long
 * mux from looking stalled because its percentage barely moves, and a 0.1x shard
 * from looking stalled because it legitimately runs for minutes.
 *
 * A process-wide sink rather than an injected one. The pieces that know work is
 * happening — a shader program on the GL thread, the muxer's copy loop — do not
 * hold an export and threading one through them would put export bookkeeping
 * into code whose job is something else. There is one export at a time, and this
 * is honest about that.
 */
internal object ExportHeartbeat {
    @Volatile private var sink: ((String) -> Unit)? = null

    fun attach(to: (String) -> Unit) {
        sink = to
    }

    fun detach() {
        sink = null
    }

    /** Record a beat from `source`. Cheap, and a no-op when nothing is exporting. */
    fun beat(source: String) {
        sink?.invoke(source)
    }
}
