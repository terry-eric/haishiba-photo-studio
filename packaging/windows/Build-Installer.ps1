# PowerShell 7+, x64. See README.md for SAM 3 inputs.
param(
    [ValidateSet('0.2.4')][string]$Version = '0.2.4',
    [string]$Iscc,
    [string]$RuntimeFrom,
    [string]$SamFrom,
    [string]$OutputDirectory
)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$ErrorActionPreference = 'Stop'
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a numeric version such as 0.1.0.' }
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$Build = Join-Path $Repo 'work/windows-build'
$Downloads = Join-Path $Build 'downloads'
$Output = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else { Join-Path $Build 'release' }
$Payload = Join-Path $Build ('payload-' + [guid]::NewGuid().ToString('N'))
$Web = Join-Path $Payload 'outputs/studio'
$NodeRuntime = Join-Path $Payload 'runtime/node'
$PythonRuntime = Join-Path $Payload 'runtime/python'
$AiRuntime = Join-Path $Payload 'work/qingtone-ai'
$RawRuntime = Join-Path $Payload 'work/qingtone-raw'
$Licenses = Join-Path $Payload 'licenses'
New-Item -ItemType Directory -Force -Path $Downloads,$Output,$Web,$NodeRuntime,$PythonRuntime,$AiRuntime,$RawRuntime,$Licenses | Out-Null

function Get-Download([string]$Name, [string]$Uri, [string]$Sha = '') {
    $path = Join-Path $Downloads $Name
    if (!(Test-Path -LiteralPath $path) -or ($Sha -and (Get-FileHash -LiteralPath $path).Hash -ne $Sha)) {
        Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $path -TimeoutSec 180
    }
    if ($Sha -and (Get-FileHash -LiteralPath $path).Hash -ne $Sha) { throw "Checksum mismatch: $Name" }
    return $path
}


$LightCraft = Join-Path $Payload 'runtime/lightcraft'
New-Item -ItemType Directory -Path $LightCraft | Out-Null
if ($RuntimeFrom) {
    # Allow only a pinned set of previously built dependency files. Never copy a user profile or optional weights.
    $hashes = Get-Content -LiteralPath (Join-Path $RuntimeFrom 'checksums.json') -Raw | ConvertFrom-Json -AsHashtable
    [string[]]$names = $hashes.Keys | Where-Object {
        $_ -cmatch '^(work/qingtone-(ai|raw)/|licenses/|runtime/(lightcraft|node|python)/)' -and
        $_ -cnotmatch 'LightCraftData/|segformer-research\.onnx$'
    }
    [Array]::Sort($names,[StringComparer]::Ordinal)
    $lines = foreach ($name in $names) {
        if ($name -match '[:\\\x00-\x1f]|(^|/)\.\.(/|$)' -or $hashes[$name] -cnotmatch '^[a-f0-9]{64}$') {throw 'Invalid cache'}
        "$name $($hashes[$name])`n"
    }
    $bytes = [Text.Encoding]::UTF8.GetBytes(($lines -join ''))
    $acceptedCaches = @(
        '6c25b8b6df753d773d001749fae8590895b58037377d627e7695fc66ae541586'
        '771b1d8a071eab4ab083ba73b8076302cfc411f2c5aff54b6db858fed1fd3079' # Published v0.2.0 Windows x64 ZIP
        '40a90f26dc9bf15710bf53e24d6288129911589fc812805522c3e8edccd28416' # v0.2.1, CRLF in SAM-LICENSE.txt
    )
    if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)) -notin $acceptedCaches) {throw 'Unsupported dependency cache. Omit -RuntimeFrom to download dependencies.'}
    foreach ($name in $names) {
        $target = Join-Path $Payload $name
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
        [IO.File]::Copy((Join-Path $RuntimeFrom $name),$target)
        if ((Get-FileHash -LiteralPath $target).Hash -ne $hashes[$name]) {throw "Bad cache file: $name"}
    }
} else {
    $nodeVersion = '24.18.0'
    $node = Get-Download "node-v$nodeVersion-win-x64.exe" "https://nodejs.org/dist/v$nodeVersion/win-x64/node.exe" '9a4eb5f1c29c6a2e93852ead46b999e284a6a5ca8bab4d4e241d587d025a52de'
    Copy-Item -LiteralPath $node -Destination (Join-Path $NodeRuntime 'node.exe')
    Copy-Item -LiteralPath (Get-Download 'NODE-LICENSE.txt' "https://raw.githubusercontent.com/nodejs/node/v$nodeVersion/LICENSE") -Destination $Licenses

    $python = Get-Download 'python-3.14.10-embed-amd64.zip' 'https://www.python.org/ftp/python/3.14.10/python-3.14.10-embed-amd64.zip' '90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159'
    Expand-Archive -LiteralPath $python -DestinationPath $PythonRuntime
    @('python314.zip', '.', '..\..\work\qingtone-raw', '..\..\outputs\studio') |
        Set-Content -LiteralPath (Join-Path $PythonRuntime 'python314._pth') -Encoding ASCII

    $wheels = @(
        @{ project='rawpy'; version='0.28.0'; file='rawpy-0.28.0-cp314-cp314-win_amd64.whl'; hash='9105d9523c35c7c03841943151501c78b4bec5524c31a55d7071b47f271a6ca2' },
        @{ project='numpy'; version='2.4.6'; file='numpy-2.4.6-cp314-cp314-win_amd64.whl'; hash='b507f5c4c1d508876d1819b6bf9a49d365b96320b5d4993426b33a23ca4b8261' },
        @{ project='Pillow'; version='12.2.0'; file='pillow-12.2.0-cp314-cp314-win_amd64.whl'; hash='4e6c62e9d237e9b65fac06857d511e90d8461a32adcc1b9065ea0c0fa3a28150' }
    )
    foreach ($wheel in $wheels) {
        $path = Join-Path $Downloads $wheel.file
        if (!(Test-Path -LiteralPath $path) -or (Get-FileHash -LiteralPath $path).Hash -ne $wheel.hash) {
            $metadata = Invoke-RestMethod -Uri "https://pypi.org/pypi/$($wheel.project)/$($wheel.version)/json" -TimeoutSec 30
            $artifact = $metadata.urls | Where-Object filename -EQ $wheel.file
            if (!$artifact -or $artifact.digests.sha256 -ne $wheel.hash) { throw "Unverified Python wheel: $($wheel.file)" }
            $path = Get-Download $wheel.file $artifact.url $wheel.hash
        }
        [System.IO.Compression.ZipFile]::ExtractToDirectory($path, $RawRuntime)
    }

    foreach ($name in 'package.json','package-lock.json') {
        Copy-Item -LiteralPath (Join-Path $Repo "work/qingtone-ai/$name") -Destination $AiRuntime
    }
    npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund --prefix $AiRuntime
    if ($LASTEXITCODE) { throw 'Could not install the locked AI runtime.' }

    $clip = Get-Download 'scene-clip.onnx' 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/model_quantized.onnx' '0898a3facfdb27f0a041e57649b4989cfd094e4a0040d6ae75ed69917dfc7328'
    $foreground = Get-Download 'u2netp.onnx' 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx' '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8'
    $depth = Get-Download 'depth-v2-small.onnx' 'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model.onnx' 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c'
    Copy-Item -LiteralPath $clip,$foreground,$depth -Destination $AiRuntime

    $segformerRevision = 'd3e5499fa8701ff0453ca940a8dfeae39b2f1504'
    $segformerSource = "https://huggingface.co/Xenova/segformer-b0-finetuned-ade-512-512/resolve/$segformerRevision"
    Copy-Item -LiteralPath (Get-Download 'SegFormer-Xenova-model-card.md' "$segformerSource/README.md" 'a746a8d3e8725d395217d4e93bc25d3890c4fefc13c1301d7983833a11fb703d') -Destination $Licenses
    Copy-Item -LiteralPath (Get-Download 'SegFormer-NVIDIA-model-card.md' 'https://huggingface.co/nvidia/segformer-b0-finetuned-ade-512-512/resolve/489d5cd81a0b59fab9b7ea758d3548ebe99677da/README.md' 'a738172c9395b26f14e1981f6a95885085cc1239210446d752bf30ad6a9b8538') -Destination $Licenses

    $librawRevision = 'b93f6e45c194f5df9b02a43b1af9a54b4f41f33f'
    Copy-Item -LiteralPath (Get-Download "LibRaw-$librawRevision-source.zip" "https://codeload.github.com/LibRaw/LibRaw/zip/$librawRevision") -Destination $Licenses
    Copy-Item -LiteralPath (Get-Download 'U-2-Net-LICENSE.txt' 'https://raw.githubusercontent.com/xuebinqin/U-2-Net/master/LICENSE') -Destination $Licenses
    Copy-Item -LiteralPath (Get-Download 'rembg-LICENSE.txt' 'https://raw.githubusercontent.com/danielgatis/rembg/main/LICENSE.txt') -Destination $Licenses
    $onnxNotices = Get-Download 'microsoft.ml.onnxruntime.1.31.1.nupkg' 'https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/1.31.1/microsoft.ml.onnxruntime.1.31.1.nupkg' '6871ccbc97f3d5bdb4095a1dcec33aa78d56f6ed8de5980ef5fa1d9f2e7c679a'
    $archive = [System.IO.Compression.ZipFile]::OpenRead($onnxNotices)
    try {
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($archive.GetEntry('LICENSE'), (Join-Path $Licenses 'ONNX-Runtime-LICENSE.txt'))
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($archive.GetEntry('ThirdPartyNotices.txt'), (Join-Path $Licenses 'ONNX-Runtime-ThirdPartyNotices.txt'))
    } finally { $archive.Dispose() }
    Copy-Item -LiteralPath (Get-Download 'libvips-LICENSE.txt' 'https://raw.githubusercontent.com/libvips/libvips/v8.18.8/LICENSE') -Destination $Licenses
    Copy-Item -LiteralPath (Get-Download 'libvips-8.18.8-source.zip' 'https://codeload.github.com/libvips/libvips/zip/refs/tags/v8.18.8') -Destination $Licenses
    $lcZip = Get-Download 'lightcraft-0.23.0-windows-x64-portable.zip' 'https://github.com/storytold/lightcraft/releases/download/v0.23.0/lightcraft-0.23.0-windows-x64-portable.zip' 'e2098447cfe78dbbf4e0a52e73ea63f75eaa543b93ee5a3571cbbb0373965fe6'
    $lc = [IO.Compression.ZipFile]::OpenRead($lcZip)
    try {
        foreach ($name in @('FONT-LICENCES.txt','LICENSE-APACHE','LICENSE-MIT','lightcraft-cli.exe','NOTICE','OFL-biz-ud-mincho.txt','OFL-biz-ud-pgothic.txt','OFL-lxgw-wenkai-lite.txt','OFL-nanum-gothic.txt','OFL-noto-sans-arabic.txt','OFL-noto-sans-cjk-sc.txt','OFL-noto-sans-devanagari.txt','OFL-noto-sans-georgian.txt','OFL-noto-sans-hebrew.txt','OFL-noto-sans-symbols-2.txt','OFL-noto-sans-symbols.txt','OFL-noto-sans-thai.txt','OFL-shippori-mincho.txt','portable.txt','README.md')) {
            $target = Join-Path $LightCraft $name
            if ($name -eq 'portable.txt') {New-Item -ItemType File -Path $target | Out-Null; continue}
            $match = @($lc.Entries | Where-Object Name -eq $name)
            if ($match.Count -ne 1) {throw "Unexpected LightCraft archive: $name"}
            [IO.Compression.ZipFileExtensions]::ExtractToFile($match[0],$target)
        }
    } finally { $lc.Dispose() }
}
if ((Get-FileHash -LiteralPath (Join-Path $LightCraft 'lightcraft-cli.exe')).Hash -ne '9950b59351c2ad6cc3651bdc1c4d0621544d4906429d21425e9daf451e354f18') {throw 'LightCraft hash mismatch'}
$source = Join-Path $Repo 'outputs/青調工作台'
$appFiles = @(
    'ai-controls.js',
    'auto-light.mjs',
    'batch-edit.mjs',
    'cli.mjs',
    'control-auth.mjs',
    'control-server.mjs',
    'crop-suggestion.js',
    'crop_batch.py',
    'decode_raw.py',
    'develop.js',
    'edit-cli.mjs',
    'edit-loop.mjs',
    'edit-plan.js',
    'engine.mjs',
    'finish.css',
    'finish.mjs',
    'focus.css',
    'focus.js',
    'haishiba-mcp.mjs',
    'index.html',
    'library.css',
    'library.js',
    'LICENSE-CLIP.txt',
    'LICENSE-Depth-Anything-V2.txt',
    'LICENSE-EmulsionPresets.txt',
    'light-decision.mjs',
    'light-plan.mjs',
    'light-scene.mjs',
    'light-target.mjs',
    'live-control.js',
    'looks.mjs',
    'models.mjs',
    'object-bank.mjs',
    'panel.js',
    'photo-library.mjs',
    'postcheck.mjs',
    'quality-compare.mjs',
    'quality-metrics.mjs',
    'quality-semantic.mjs',
    'quality-target.mjs',
    'quality.css',
    'quality.js',
    'quality.mjs',
    'range-engine.js',
    'range-panel.css',
    'range-panel.js',
    'raw-decode.mjs',
    'raw-photo.js',
    'render.js',
    'scene-style.mjs',
    'SegFormer-LICENSE.txt',
    'segmentation.mjs',
    'subject-objects.mjs',
    'selection-workflow.js',
    'server.mjs',
    'studio.css',
    'studio.js',
    'third_party',
    'THIRD_PARTY_NOTICES.md',
    'thumbnail_raw.py',
    'workspace-controls.js',
    'zip.js'
)
foreach ($file in $appFiles) { Copy-Item -LiteralPath (Join-Path $source $file) -Destination $Web -Recurse }
foreach ($name in 'LICENSE','LICENSE-MIT','LICENSE-APACHE','NOTICE','precision.md') {Copy-Item -LiteralPath (Join-Path $Repo $name) -Destination $Payload}
# Only the reviewed public skill is shipped. Never package an installed user profile.
$skillDir = 'skills/haishiba-photo-studio'
foreach ($doc in 'SKILL.md','references/edit-decisions.md','references/precision.md','references/relighting.md') {
    $dest = Join-Path $Payload "$skillDir/$doc"
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
    Copy-Item -LiteralPath (Join-Path $Repo "$skillDir/$doc") -Destination $dest
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'install-skill.mjs') -Destination (Join-Path $Payload 'runtime/install-skill.mjs')
foreach ($name in 'HaishibaCli.cmd','Verify.cmd','InstallSkill.cmd','Models.cmd','使用說明.txt') {Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $Payload}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'SAM-LICENSE.txt') -Destination $Licenses
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'THIRD-PARTY.txt') -Destination (Join-Path $Payload '第三方授權.txt')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'optional-models.mjs') -Destination (Join-Path $Payload 'runtime/models.mjs')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'verify.mjs') -Destination (Join-Path $Payload 'runtime/verify.mjs')
$csc = Join-Path $env:windir 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
Push-Location $PSScriptRoot
try {
    $launcher = Join-Path $Payload 'Haishiba.exe'
    & $csc /nologo /codepage:65001 /target:winexe /platform:x64 /optimize+ "/out:$launcher" /r:System.Windows.Forms.dll /r:System.Drawing.dll Launcher.cs
    if ($LASTEXITCODE) { throw 'Launcher build failed.' }
} finally { Pop-Location }

& (Join-Path $PythonRuntime 'python.exe') -B -X utf8 -c 'import numpy, rawpy; from PIL import Image; print(numpy.__version__, rawpy.__version__, Image.__version__)'
if ($LASTEXITCODE) { throw 'Bundled Python dependencies did not load.' }

# Only these three unmodified Meta SAM 3 files can enter LightCraftData.
# The license is supplied from source control, never from a user profile.
$samFiles = [ordered]@{
    'model.safetensors' = '6d06f0a5f84e435071fe6603e61d0b4cc7b40e0d39d487cfd4d67d8cc11cc14a'
    'merges.txt' = '9fd691f7c8039210e0fced15865466c65820d09b63988b0174bfe25de299051a'
    'vocab.json' = '5047b556ce86ccaf6aa22b3ffccfc52d391ea4accdab9c2f2407da5b742d4363'
}
$samPrefix = 'runtime/lightcraft/LightCraftData/models/sam3'
$samTarget = Join-Path $Payload $samPrefix
[void][IO.Directory]::CreateDirectory($samTarget)
if (!$SamFrom -and $RuntimeFrom) { $SamFrom = Join-Path $RuntimeFrom $samPrefix }
if (!$SamFrom) { $SamFrom = Join-Path $Downloads 'sam3' }
foreach ($name in $samFiles.Keys) {
    $inputPath = Join-Path $SamFrom $name
    if (!(Test-Path -LiteralPath $inputPath -PathType Leaf)) {
        throw "Missing $name. Supply -SamFrom with the Meta SAM 3 checkpoint and tokenizer files. See README.md."
    }
    [IO.File]::Copy($inputPath,(Join-Path $samTarget $name))
}
Copy-Item -LiteralPath (Join-Path $Licenses 'SAM-LICENSE.txt') -Destination (Join-Path $samTarget 'LICENSE')
$samFiles.Add('LICENSE',(Get-FileHash -LiteralPath (Join-Path $Licenses 'SAM-LICENSE.txt')).Hash.ToLowerInvariant())

$manifest = [ordered]@{}
foreach ($file in Get-ChildItem -LiteralPath $Payload -Recurse -File -Force | Sort-Object FullName) {
    $name = [IO.Path]::GetRelativePath($Payload,$file.FullName).Replace('\','/')
    if ($name.StartsWith("$samPrefix/",[StringComparison]::Ordinal) -and $samFiles.Contains($name.Substring($samPrefix.Length+1))) {
        $expected = $samFiles[$name.Substring($samPrefix.Length+1)]
        if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne $expected) { throw "SAM 3 checksum mismatch: $name" }
        $manifest[$name] = $expected
        continue
    }
    if ($name -match 'LightCraftData/|segformer-research\.onnx|\.safetensors$|\.(qingtone|cr[23]|jpe?g|png|webp|log|sqlite|db|env|pem|pyc)$') {throw "Unexpected release file: $name"}
    if ($name -match 'onnxruntime-node/bin/napi-v6/(darwin|linux|win32/arm64)/') {continue}
    $manifest[$name] = (Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()
}
$manifest | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Payload 'checksums.json') -Encoding utf8NoBOM
$asset = Join-Path $Output "Haishiba-$Version-win-x64.zip"
$zip = [IO.Compression.ZipFile]::Open($asset,[IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($name in @($manifest.Keys) + @('checksums.json')) {
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $Payload $name),"Haishiba-Public/$name",[IO.Compression.CompressionLevel]::Fastest)
    }
} finally { $zip.Dispose() }
$zipHash = (Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash.ToLowerInvariant()
"$zipHash  $([IO.Path]::GetFileName($asset))" | Set-Content -LiteralPath "$asset.sha256" -Encoding ascii
# Raw split ZIP volumes are directly supported by 7-Zip. Also ship a
# Windows download helper pinned to the exact hashes of this release.
$partSize = 2000MB
if ((Get-Item -LiteralPath $asset).Length -gt 2*$partSize) { throw 'Release exceeds two volumes' }
$buffer = [byte[]]::new(4MB)
$stream = [IO.File]::OpenRead($asset)
$helper = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Get-Portable.cmd.in')).Replace('@VERSION@',$Version).Replace('@ZIPHASH@',$zipHash)
try {
    foreach ($id in '001','002') {
        $part = "$asset.$id"
        $writer = [IO.File]::Open($part,[IO.FileMode]::CreateNew)
        try {
            while ($writer.Length -lt $partSize) {
                $n = $stream.Read($buffer,0,[int][Math]::Min([long]$buffer.Length,($partSize-$writer.Length)))
                if (!$n) { break }
                $writer.Write($buffer,0,$n)
            }
            if (!$writer.Length) { throw 'Empty volume' }
        } finally { $writer.Dispose() }
        $hash = (Get-FileHash -LiteralPath $part).Hash.ToLowerInvariant()
        "$hash  $([IO.Path]::GetFileName($part))" | Add-Content -LiteralPath "$asset.sha256" -Encoding ascii
        $helper = $helper.Replace("@HASH$id@",$hash)
    }
} finally { $stream.Dispose() }
$cmd = Join-Path $Output "Get-Haishiba-$Version-win-x64.cmd"
[IO.File]::WriteAllText($cmd,($helper -replace '\r?\n',"`r`n"),[Text.Encoding]::ASCII)
"$((Get-FileHash -LiteralPath $cmd).Hash.ToLowerInvariant())  $([IO.Path]::GetFileName($cmd))" | Add-Content -LiteralPath "$asset.sha256" -Encoding ascii

Write-Output $asset
if ($Iscc) {
    $Asset = Join-Path $Output "HaishibaPhotoStudio-$Version-win-x64-setup.exe"
    if (Test-Path -LiteralPath $Asset) { throw "Installer already exists: $Asset" }
    & $Iscc "/DAppVersion=$Version" "/DPayload=$Payload" "/DOutputDir=$Output" (Join-Path $PSScriptRoot 'Studio.iss')
    if ($LASTEXITCODE -or !(Test-Path -LiteralPath $Asset)) { throw 'Installer build failed.' }
    Write-Output $Asset
}
