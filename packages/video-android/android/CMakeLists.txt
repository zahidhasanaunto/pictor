cmake_minimum_required(VERSION 3.13)
project(pictor_video)

set(CMAKE_CXX_STANDARD 17)

add_library(pictor_video SHARED src/main/cpp/pictor_video.cpp)

# JSI comes from React Native's prefab. Linking it is what lets this library
# expose a jsi::HostObject, which is the supported route into a worklet runtime.
find_package(ReactAndroid REQUIRED CONFIG)
find_library(log-lib log)
find_library(android-lib android)

target_link_libraries(pictor_video
  ReactAndroid::jsi
  ${log-lib}
  ${android-lib}
)
