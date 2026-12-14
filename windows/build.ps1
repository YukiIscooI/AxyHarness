param([ValidateSet('x64','arm64','both')] [string]$Arch='both', [switch]$RestoreOnly, [switch]$RequireUI)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$tools=Join-Path $PSScriptRoot '.tools'
$release=Join-Path $root 'release'
$version='10.0.405'
$sdk=Join-Path $tools "sdk-$version"
$dotnet=Join-Path $sdk 'dotnet.exe'
$project=Join-Path $PSScriptRoot 'app\AxyHarness.csproj'
$env:DOTNET_CLI_HOME=Join-Path $tools 'home'
$env:DOTNET_ROOT=$sdk
$env:DOTNET_CLI_TELEMETRY_OPTOUT='1'
$env:DOTNET_NOLOGO='1'
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH='false'
$env:DOTNET_MULTILEVEL_LOOKUP='0'
$env:DOTNET_GENERATE_ASPNET_CERTIFICATE='false'
$env:DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE='1'
$env:NUGET_PACKAGES=Join-Path $tools 'packages'
$env:NUGET_HTTP_CACHE_PATH=Join-Path $tools 'http-cache'
$env:NUGET_PLUGINS_CACHE_PATH=Join-Path $tools 'plugin-cache'
$env:NUGET_SCRATCH=Join-Path $tools 'scratch'
$env:TEMP=$env:TMP=Join-Path $tools 'temp'
New-Item -Force -Type Directory $tools,$release,$env:TEMP,$env:DOTNET_CLI_HOME | Out-Null
if (!(Test-Path $dotnet)) {
  $download=New-Item -ItemType Directory (Join-Path $tools "download-$([guid]::NewGuid())")
  $zip=Join-Path $download 'sdk.zip'
  & curl.exe -fsSL --retry 3 "https://builds.dotnet.microsoft.com/dotnet/Sdk/$version/dotnet-sdk-$version-win-x64.zip" -o $zip
  if ($LASTEXITCODE -or (Get-FileHash $zip -Algorithm SHA512).Hash -ne '0f6f74b00a3a610520f722ae54ef00fdd5039df797eae23f42ed705a0d7d156759ca4aedbf888f5039d60d75e9a547e330e03e3f73a567a06c519fb09237c282') { throw 'SDK verification failed' }
  $extract=New-Item -ItemType Directory (Join-Path $tools "extract-$([guid]::NewGuid())")
  & tar.exe -xf $zip -C $extract
  if ($LASTEXITCODE) { throw 'SDK extraction failed' }
  Move-Item $extract $sdk
}
$targets=if ($Arch -eq 'both') { 'x64','arm64' } else { $Arch }
Push-Location $PSScriptRoot
try {
  if (!$RestoreOnly) {
    & (Join-Path $PSScriptRoot 'icon.ps1')
    $dist=Join-Path $root 'dist'
    if (!(Test-Path (Join-Path $dist 'index.html'))) {
      if ($RequireUI) { throw 'Build the shared UI first.' }
      Write-Warning 'No dist/index.html. Embedding the smoke-test UI.'
      $dist=Join-Path $PSScriptRoot 'fallback'
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $ui=Join-Path $tools 'ui.zip'
    if (Test-Path $ui) { Remove-Item -LiteralPath $ui }
    [IO.Compression.ZipFile]::CreateFromDirectory($dist,$ui)
    Write-Host "Embedded UI: $dist"
  }
  foreach ($cpu in $targets) {
    $rid="win-$cpu"
    & $dotnet restore $project -r $rid --source https://api.nuget.org/v3/index.json -p:Configuration=Release -p:NuGetAudit=false
    if ($LASTEXITCODE) { throw "Restore failed: $rid" }
    if ($RestoreOnly) { continue }
    foreach ($kind in 'Portable','Setup') {
      $out=Join-Path $tools "$rid-$kind"
      $setup=($kind -eq 'Setup').ToString().ToLowerInvariant()
      & $dotnet publish $project -c Release --no-restore -r $rid -p:Installer=$setup -p:UseSharedCompilation=false -o $out
      if ($LASTEXITCODE) { throw "Publish failed: $rid $kind" }
      Copy-Item (Join-Path $out 'AxyHarness.exe') (Join-Path $release "AxyHarness-Windows-$cpu-$kind.exe") -Force
    }
  }
} finally { Pop-Location }
