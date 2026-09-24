/*
  Autolinking, Apple only.

  This package has no Android source at all: the Android adapter is
  `@pictor-sdk/video-android`, and a host that installs both must not have this
  one's pod reach a platform it does not build for.
*/
module.exports = {
  dependency: {
    platforms: {
      android: null,
      ios: { podspecPath: __dirname + '/PictorVideoIos.podspec' },
    },
  },
}
