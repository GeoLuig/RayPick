# Builds every compiled part of RayPick and copies it to its place in the app folder.
# Needs: .NET 10 SDK, Visual Studio or Build Tools with the C++ x64 tools. Downloads nothing.
#   powershell -ExecutionPolicy Bypass -File source\build.ps1
#   -ManagedOnly   only the two .NET programs
#   -OutputOnly    compile into the folder build\ and copy nothing
param([string]$CompilerEnvironment = '', [switch]$ManagedOnly, [switch]$OutputOnly)
$ErrorActionPreference = 'Stop'
$app = Split-Path -Parent $PSScriptRoot
$build = Join-Path $app ('build\' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $build | Out-Null

$cv = Join-Path $app 'viewer\OpenCvSharp.dll'
if (!(Test-Path -LiteralPath $cv)) { throw 'viewer\OpenCvSharp.dll is missing: copy it from the Release package (see README.md, Build from source).' }
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE = '1'
$env:DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE = 'true'
$env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
$env:DOTNET_CLI_HOME = Join-Path $build 'dotnet-home'

# file built -> folder of the app
$outputs = @()
foreach ($item in @(@('HostPortable', 'MetrologyHost.csproj', 'viewer'), @('Centres', 'CentreInspector.csproj', 'centre-engine'))) {
  $project = Join-Path $PSScriptRoot ($item[0] + '\' + $item[1])
  $obj = (Join-Path $build ($item[0] + '-obj')) + '/'  # not a backslash: before the closing quote it breaks paths with spaces
  $out = Join-Path $build $item[0]
  & dotnet restore $project "-p:BaseIntermediateOutputPath=$obj" "-p:OpenCvAssembly=$cv" --verbosity quiet
  if ($LASTEXITCODE) { throw "Restore failed: $project" }
  & dotnet build $project --no-restore -c Release -o $out "-p:BaseIntermediateOutputPath=$obj" "-p:OpenCvAssembly=$cv" --verbosity quiet
  if ($LASTEXITCODE) { throw "Build failed: $project" }
  foreach ($f in Get-ChildItem -LiteralPath $out -File) { if ($f.Name -ne 'OpenCvSharp.dll') { $outputs += , @($f.FullName, $item[2]) } }
}

if (!$ManagedOnly) {
  if (!$CompilerEnvironment) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (!(Test-Path -LiteralPath $vswhere)) { throw 'Visual Studio or Build Tools with C++ not found. Pass -CompilerEnvironment with the path of vcvars64.bat.' }
    $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    $CompilerEnvironment = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
  }
  if (!(Test-Path -LiteralPath $CompilerEnvironment)) { throw 'vcvars64.bat not found. Pass -CompilerEnvironment with its path.' }
  # relative source paths: no local folder name enters the files
  $native = @"
@echo off
call "$CompilerEnvironment" >nul || exit /b 1
cd /d "$PSScriptRoot" || exit /b 1
set "O=..\build\$(Split-Path -Leaf $build)"
rc /nologo /fo %O%\RayPick.res RayPick.rc || exit /b 1
cl /nologo /Brepro /std:c++17 /O2 /MT /EHsc Launcher.cpp %O%\RayPick.res /Fo%O%\ /Fe%O%\RayPick.exe /link user32.lib /SUBSYSTEM:WINDOWS || exit /b 1
cl /nologo /Brepro /LD /MT /O2 /EHsc /fp:precise /std:c++17 PrecisionNative\weighted_pca.cpp /Fo%O%\ /Fe%O%\weighted_pca.dll || exit /b 1
cl /nologo /Brepro /LD /O2 /fp:precise /std:c++17 /EHsc /MT PrecisionNative\ray_fit.cpp /Fo%O%\ /Fe%O%\ray_fit.dll || exit /b 1
cl /nologo /Brepro /LD /O2 /std:c++17 /EHsc /MT /I NativeReference NativeReference\reference_index.cpp /Fo%O%\ /Fe%O%\SplatWorks.ReferenceIndex.dll || exit /b 1
cl /nologo /Brepro /LD /O2 /std:c++17 /EHsc /MT /I PrecisionNative PrecisionNative\reference_knn.cpp /Fo%O%\ /Fe%O%\reference_knn.dll || exit /b 1
cl /nologo /Brepro /O2 /EHsc /fp:precise /arch:AVX2 /LD LrpKernels\kernels.cpp /Fo%O%\ /Fe%O%\kernels_picker.dll || exit /b 1
"@
  $command = Join-Path $build 'native-build.cmd'
  [IO.File]::WriteAllText($command, $native, [Text.Encoding]::Default)
  & $env:ComSpec /d /c "`"$command`""
  if ($LASTEXITCODE) { throw 'Native build failed' }
  foreach ($item in @(@('RayPick.exe', '.'), @('weighted_pca.dll', 'numerics_rc4'), @('ray_fit.dll', 'precision'), @('reference_knn.dll', 'precision'),
      @('SplatWorks.ReferenceIndex.dll', 'viewer'), @('kernels_picker.dll', 'nuovo_picker\native'))) { $outputs += , @((Join-Path $build $item[0]), $item[1]) }
}

if ($OutputOnly) { Write-Output "Built in $build (nothing copied)"; return }
foreach ($o in $outputs) {
  $folder = Join-Path $app $o[1]
  New-Item -ItemType Directory -Force -Path $folder | Out-Null
  Copy-Item -LiteralPath $o[0] -Destination $folder -Force
}
Write-Output "Built in $build; $($outputs.Count) files copied to the app folder."
