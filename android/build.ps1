$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
function Run([string]$exe, [string[]]$argv) {
    & $exe @argv
    if ($LASTEXITCODE -ne 0) { throw "$exe exited with $LASTEXITCODE" }
}
Push-Location $PSScriptRoot
try {
    $tools = Join-Path $PSScriptRoot '.tools'
    $bin = Join-Path $tools 'jdk\jdk-17.0.21.1+2\bin'
    $bt = Join-Path $tools 'bt\android-15'
    $platform = Join-Path $tools 'platform\android-35\android.jar'
    if (!(Test-Path "$bin\java.exe") -and $env:JAVA_HOME) { $bin = Join-Path $env:JAVA_HOME 'bin' }
    if (!(Test-Path "$bt\aapt2.exe") -and $env:ANDROID_HOME) {
        $bt = Join-Path $env:ANDROID_HOME 'build-tools\35.0.0'
        $platform = Join-Path $env:ANDROID_HOME 'platforms\android-35\android.jar'
    }
    New-Item -Force -ItemType Directory (Join-Path $tools 'tmp'), (Join-Path $tools 'sdk-home') | Out-Null
    $env:TEMP = $env:TMP = Join-Path $tools 'tmp'
    $env:ANDROID_USER_HOME = Join-Path $tools 'sdk-home'
    $env:JAVA_TOOL_OPTIONS = "`"-Duser.home=$env:ANDROID_USER_HOME`" `"-Djava.io.tmpdir=$env:TEMP`""
    $env:CLASSPATH = $null
    $java = Join-Path $bin 'java.exe'
    foreach ($required in @($java, $platform, "$bt\aapt2.exe")) {
        if (!(Test-Path -LiteralPath $required)) { throw "Missing portable tool: $required" }
    }
    if (Test-Path 'build') { Remove-Item 'build' -Recurse -Force }
    New-Item -ItemType Directory -Path 'build','build\gen','build\classes','build\dex' | Out-Null
    $ui = '..\dist'
    if (!(Test-Path "$ui\index.html")) {
        throw 'Build the shared UI with npm run build first.'
    } elseif (!(Test-Path "$ui\assets")) { throw 'Missing dist/assets; finish the UI build first.' }
    # Apply WebView overrides to a private staging copy, never to the desktop or iOS assets.
    Copy-Item -LiteralPath $ui -Destination 'build\web' -Recurse
    $ui = 'build\web'
    Copy-Item 'menus.css' "$ui\assets\android-menus.css"
    $index = (Resolve-Path "$ui\index.html").Path
    $html = [IO.File]::ReadAllText($index)
    if (!$html.Contains('</head>')) { throw 'Missing document head in UI build.' }
    $html = $html.Replace('</head>', '<link rel="stylesheet" href="./assets/android-menus.css"></head>')
    [IO.File]::WriteAllText($index, $html, [Text.UTF8Encoding]::new($false))
    Run "$bt\aapt2.exe" @('compile','--dir','res','-o','build\resources.zip')
    Run "$bt\aapt2.exe" @('link','-o','build\unsigned.apk','-I',$platform,'--manifest','AndroidManifest.xml','--java','build\gen','build\resources.zip')
    $sources = @(Get-ChildItem 'src','build\gen' -Recurse -Filter '*.java' | ForEach-Object { $_.FullName })
    Run "$bin\javac.exe" (@('-encoding','UTF-8','-source','8','-target','8','-bootclasspath',"$platform;$bt\core-lambda-stubs.jar",'-d','build\classes') + $sources)
    Run "$bin\jar.exe" @('--create','--file','build\classes.jar','-C','build\classes','.')
    Run $java @('-cp',"$bt\lib\d8.jar",'com.android.tools.r8.D8','--release','--min-api','26','--lib',$platform,'--output','build\dex','build\classes.jar')
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::Open((Join-Path $PSScriptRoot 'build\unsigned.apk'), 'Update')
    try {
        # Always use ZIP separators, including when packaging nested assets on Windows.
        $base = (Resolve-Path $ui).Path + '\'
        foreach ($asset in Get-ChildItem -LiteralPath $base -Recurse -File) {
            $entry = 'assets/' + $asset.FullName.Substring($base.Length).Replace('\','/')
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $asset.FullName, $entry, 'Optimal') | Out-Null
        }
        foreach ($dex in Get-ChildItem 'build\dex' -Filter 'classes*.dex') {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $dex.FullName, $dex.Name, 'NoCompression') | Out-Null
        }
    } finally { $zip.Dispose() }
    Run "$bt\zipalign.exe" @('-f','4','build\unsigned.apk','build\aligned.apk')
    # Local development identity: preserve both files for future side-load updates.
    $ks = Join-Path $tools 'local.keystore'
    $pw = Join-Path $tools 'local.pass'
    if (!(Test-Path $ks)) {
        $bytes = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        [IO.File]::WriteAllText($pw, [Convert]::ToBase64String($bytes), [Text.Encoding]::ASCII)
        Run "$bin\keytool.exe" @('-genkeypair','-alias','axy','-keystore',$ks,'-storepass:file',$pw,'-keypass:file',$pw,'-keyalg','RSA','-keysize','3072','-validity','10000','-dname','CN=AxyHarness Local')
    }
    $apk = 'build\AxyHarness.apk'
    Run $java @('-jar',"$bt\lib\apksigner.jar",'sign','--ks',$ks,'--ks-pass',"file:$pw",'--v4-signing-enabled','false','--out',$apk,'build\aligned.apk')
    Run $java @('-jar',"$bt\lib\apksigner.jar",'verify','--verbose',$apk)
    Run "$bt\zipalign.exe" @('-c','4',$apk)
    if (!(Test-Path '..\release')) { New-Item -ItemType Directory '..\release' | Out-Null }
    Copy-Item $apk '..\release\AxyHarness.apk' -Force
    Write-Host "Built release/AxyHarness.apk with UI from $ui"
} finally { Pop-Location }
