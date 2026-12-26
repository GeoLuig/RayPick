# Third-party notices of RayPick 1.0

The MIT License in `LICENSE` covers the code written for RayPick. The components below are distributed with it and keep their
own licenses. The texts are in `licenses/` unless another path is given.

| Component | Files | License | Text |
|---|---|---|---|
| SuperSplat Viewer 1.42.0 (modified) | `viewer/app/vendor/viewer*.mjs`, `viewer.css` | MIT | `SuperSplat-MIT.txt`, `SuperSplat-Viewer-THIRD_PARTY_NOTICES.md` (gsaf, GLM, xsimd, Emscripten, musl) |
| PlayCanvas 2.23.3 | inside the viewer, `viewer/app/*.wgsl` (modified shaders) | MIT | `PlayCanvas-MIT.txt` |
| SuperSplat Editor 3.10.1 (unmodified build) | `viewer/app/vendor/supersplat-editor-3.10.1/` | MIT | `LICENSE` and `licenze_terze_parti/` in that folder |
| mediabunny 1.66.5 (unmodified, inside the Editor) | `dist/index.js` of the Editor | MPL-2.0 | `licenze_terze_parti/mediabunny_LICENSE`; source: npm package `mediabunny` 1.66.5, https://github.com/Vanilagy/mediabunny |
| @adobe/spz 0.3.2 (inside the Editor) | `dist/spz-*.js` of the Editor | MIT text (package.json says ISC) | `spz-MIT.txt` |
| loaders.gl/obj 4.5.5, with parts of three.js | `viewer/app/vendor/loaders.gl-obj-4.5.5/` | MIT | `loaders.gl-MIT.txt`, `licenze_terze_parti/` in that folder |
| pye57 0.5.0 (only its compiled module) | `runtime/e57/libe57.cp311-win_amd64.pyd` | MIT | `pye57-MIT.txt` |
| libE57Format, inside the pye57 module | same file | Boost Software License 1.0 | `libE57Format-BSL-1.0.txt` |
| CRC++, inside libE57Format | same file | BSD 3-Clause | `CRCpp-BSD.txt` |
| pybind11, inside the pye57 module | same file | BSD 3-Clause | `pybind11-BSD.txt` |
| Apache Xerces-C++ 3.2.5 | `runtime/e57/xerces-c_3_2.dll` | Apache-2.0 | `Xerces-C-Apache-2.0.txt`, `Xerces-C-NOTICE.txt` |
| nanoflann 2.0.1 | `source/NativeReference/nanoflann.hpp`, inside `viewer/SplatWorks.ReferenceIndex.dll` | BSD 2-Clause | `nanoflann-BSD.txt` |
| Open3D 0.18.0 | `runtime/python/open3d/` | MIT | `Open3D-MIT.txt`; embedded libraries: see below |
| NumPy 1.24.3 (with OpenBLAS and the GCC runtime) | `runtime/python/numpy/` | BSD 3-Clause; OpenBLAS BSD; GCC runtime GPL-3.0 with the GCC Runtime Library Exception | `NumPy-BSD.txt`, `runtime/python/numpy/LICENSE.txt` |
| Python 3.11.9 (with OpenSSL, SQLite, Tcl/Tk, libffi and others) | `runtime/python/` | PSF-2.0 and the licenses listed in its text | `Python-PSF.txt`, `runtime/python/LICENSE.txt` |
| OpenCV 4.11.0 with opencv_contrib | `viewer/OpenCvSharpExtern.dll` | Apache-2.0 | `OpenCV-Apache-2.0.txt`; embedded libraries: see below |
| OpenCvSharp | `viewer/OpenCvSharp.dll`, `viewer/OpenCvSharpExtern.dll` | Apache-2.0 | `OpenCvSharp-Apache-2.0.txt` |
| .NET 10.0.13 runtime | `runtime/dotnet/` | MIT for most files; Microsoft .NET Library License for some Windows files; Windows SDK License for `D3DCompiler_47_cor3.dll` | `runtime/dotnet/LICENSE.txt`, `runtime/dotnet/ThirdPartyNotices.txt` |
| Microsoft Visual C++ runtime, part of Python 3.11 | `vcruntime140.dll`, `vcruntime140_1.dll` in `runtime/python/`, unchanged from the Python 3.11 distribution for Windows | Microsoft, with the conditions in the Python license | `runtime/python/LICENSE.txt`, section "Additional Conditions for this Windows binary build" |
| Microsoft Visual C++ runtime, part of .NET | `vcruntime140_cor3.dll` in `runtime/dotnet/`, unchanged from the .NET 10.0.13 distribution | Microsoft .NET Library License | https://github.com/dotnet/core/blob/main/license-information-windows.md |

## Libraries embedded in the compiled files of Open3D and OpenCV

- **Open3D 0.18.0** (`runtime/python/open3d/`): the texts are in `Open3D-embedded-libraries.txt`. They come from the folder `3rdparty` of
  the Open3D repository at tag v0.18.0, which holds one license file for each library, and from the repositories of VTK, oneTBB, FLANN,
  libzmq, Eigen and of the codecs and network libraries inside WebRTC. RayPick ships only the compiled module of the package; some of the
  libraries in the list may not be inside it. Eigen is under MPL-2.0 (source: https://gitlab.com/libeigen/eigen, version 3.4.0); libzmq is
  under LGPL-3.0 with an exception for static linking (source: https://github.com/zeromq/libzmq); Intel MKL and IPP are not open source.
- **OpenCV in `OpenCvSharpExtern.dll`**: the texts are in `OpenCV-embedded-libraries.txt` (libjpeg-turbo, libwebp, libpng, libtiff,
  OpenJPEG, OpenEXR, Protocol Buffers, zlib, FlatBuffers, Intel ITT Notify, OpenCL headers, Tesseract with Leptonica and the libraries it
  is built with: curl, OpenSSL, libarchive, XZ Utils, Zstandard, LZ4, bzip2). The file also contains Intel IPP-ICV 2021.12:
  its text is in `Intel-Simplified-Software-License.txt` (version October 2022), the license that Intel lists for IPP on its site and in
  its overview of August 2024; these pages do not name the release 2021.12. The build has "Non-free algorithms: YES": it contains SURF,
  which RayPick does not call.
- The versions of the libraries inside WebRTC and Tesseract are not all written in the compiled files: their texts are those of a release
  of the same period.
