/**
 * Android only, deliberately. iOS is deferred until the Android architecture is
 * measured and reviewed, and declaring an absent iOS target would make
 * autolinking fail on a Mac rather than simply skip.
 */
module.exports = {
  dependency: {
    platforms: {
      android: { sourceDir: './android' },
      ios: null,
    },
  },
}
