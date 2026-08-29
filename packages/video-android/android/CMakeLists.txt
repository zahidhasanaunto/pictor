cmake_minimum_required(VERSION 3.13)
project(pictor_video)

set(CMAKE_CXX_STANDARD 17)

add_library(pictor_video SHARED
  src/main/cpp/pictor_video.cpp
  # Temporary: the M2D colour-frame proof. Remove with its research note.
  src/main/cpp/pictor_textureproof.cpp
)

# JSI comes from React Native's prefab. Linking it is what lets this library
# expose a jsi::HostObject, which is the supported route into a worklet runtime.
find_package(ReactAndroid REQUIRED CONFIG)
find_library(log-lib log)
find_library(android-lib android)
# The proof creates a GL texture in Skia's context and drives a SurfaceTexture.
find_library(egl-lib EGL)
find_library(gles-lib GLESv2)

target_link_libraries(pictor_video
  ReactAndroid::jsi
  ${log-lib}
  ${android-lib}
  ${egl-lib}
  ${gles-lib}
)
