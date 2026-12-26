cmake_minimum_required(VERSION 3.10)
project(lrp CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()

# Shared library: lrp.dll, liblrp.so or liblrp.dylib
add_library(lrp SHARED src/lrp.cpp)
target_include_directories(lrp PUBLIC src)
target_compile_definitions(lrp PRIVATE LRP_BUILD_DLL)

add_executable(minimal examples/minimal.cpp)
target_link_libraries(minimal PRIVATE lrp)
