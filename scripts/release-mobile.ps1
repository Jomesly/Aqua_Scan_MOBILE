<#
.SYNOPSIS
  Builds and (optionally) publishes an Aqua Scan mobile release to GitHub Releases.

.DESCRIPTION
  Two steps, so nothing is ever published by accident:

  1. Build (the default, a dry run). Bumps frontend\package.json, builds the release files into
     frontend\release\v<Version>\ and prints what would be published. Nothing is uploaded.
     Every release carries the web bundle zip, a signed APK and version.json, so a phone below
     minNativeVersion (or a fresh install) always has an APK to install from the latest release.
       -Mode ota  Web-only change. versionCode and minNativeVersion stay at the current
                  aquascan.versionCode, so installed APKs at that build apply the zip in place.
       -Mode apk  Native change (plugins, Gradle, Android code). Also increments
                  aquascan.versionCode; minNativeVersion becomes the new code, so older installs
                  are asked to download the APK.

  2. Publish. After reviewing the files and committing the version bump, run again with
     -Publish. It re-checks package.json, a clean git tree, gh login and every SHA-256 in
     version.json, then uploads only after you type "yes".

  Signing credentials are read by Gradle from frontend\android\keystore.properties; this script
  never reads or prints them. See docs\RELEASING.md.

.EXAMPLE
  .\scripts\release-mobile.ps1 -Version 1.0.1 -Mode ota -Notes "Faster pond list."
  git commit -am "release: v1.0.1"
  .\scripts\release-mobile.ps1 -Version 1.0.1 -Publish
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [ValidateSet('ota', 'apk')][string]$Mode,
  [string]$Notes = '',
  [string]$NotesFile = '',
  [switch]$DryRun,   # the default behaviour; accepted for clarity
  [switch]$Publish
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Repo = 'Jomesly/Aqua_Scan_MOBILE'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Frontend = Join-Path $RepoRoot 'frontend'
$Android = Join-Path $Frontend 'android'
$PackageJson = Join-Path $Frontend 'package.json'
$SemverRe = '^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$'
$OutDir = Join-Path $Frontend "release\v$Version"
$ZipName = "bundle-v$Version.zip"
$ApkName = "aquascan-v$Version.apk"
$BaseUrl = "https://github.com/$Repo/releases/download/v$Version"
$ManifestPath = Join-Path $OutDir 'version.json'
$NotesPath = Join-Path $OutDir 'release-notes.md'
# SHA-256 of the release signing certificate (public; see docs/RELEASING.md). An APK signed by
# any other key could not upgrade existing installs, so both build and publish refuse it.
$ExpectedCertSha256 = 'abab2c5f4e9a1c694da06c2eddbb870303e35976308c3be656f6f49163ec86aa'

function Write-Step([string]$Message) { Write-Host "==> $Message" -ForegroundColor Cyan }

function Invoke-Checked([string]$Label, [scriptblock]$Block) {
  & $Block
  if ($LASTEXITCODE -ne 0) { throw "$Label failed (exit $LASTEXITCODE)." }
}

function Compare-Semver([string]$A, [string]$B) {
  $pa = $A.Split('.') | ForEach-Object { [int]$_ }
  $pb = $B.Split('.') | ForEach-Object { [int]$_ }
  for ($i = 0; $i -lt 3; $i++) {
    if ($pa[$i] -ne $pb[$i]) { if ($pa[$i] -gt $pb[$i]) { return 1 } else { return -1 } }
  }
  return 0
}

function Get-Sha256([string]$Path) { (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant() }

function Write-Utf8NoBom([string]$Path, [string]$Text) {
  [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false))
}

function New-ZipFromDirectory([string]$SourceDir, [string]$ZipPath) {
  # Entries use forward slashes with index.html at the zip root (Compress-Archive on
  # Windows PowerShell 5.1 can write backslashes, which Android's unzip rejects).
  Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
  if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
  $base = (Resolve-Path $SourceDir).Path.TrimEnd('\') + '\'
  $zip = [System.IO.Compression.ZipFile]::Open($ZipPath, [System.IO.Compression.ZipArchiveMode]::Create)
  try {
    Get-ChildItem -LiteralPath $SourceDir -Recurse -File | ForEach-Object {
      $entry = $_.FullName.Substring($base.Length).Replace('\', '/')
      [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $entry, [System.IO.Compression.CompressionLevel]::Optimal)
    }
  } finally { $zip.Dispose() }
}

function Assert-ReleaseSignature([string]$ApkPath) {
  $apksigner = Find-ApkSigner
  if (-not $apksigner) { throw 'apksigner not found in the Android SDK build-tools; cannot verify the APK signature.' }
  $out = & $apksigner verify --print-certs $ApkPath 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed for $(Split-Path $ApkPath -Leaf)." }
  $digests = @([regex]::Matches($out, 'certificate SHA-256 digest: ([0-9a-f]{64})') | ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique)
  if ($digests.Count -ne 1 -or $digests[0] -ne $ExpectedCertSha256) {
    throw "$(Split-Path $ApkPath -Leaf) is not signed with the Aqua Scan release key."
  }
  Write-Host "  signature OK (release key $($ExpectedCertSha256.Substring(0, 16))...)"
}

function Assert-ManifestValid([string]$Path, [int]$CurrentCode) {
  # Same validator the app runs, so a manifest the app would ignore is never published.
  $module = ([System.Uri](Join-Path $Frontend 'src\lib\appUpdater.js')).AbsoluteUri
  $js = "const [,mod,file,code]=process.argv;import(mod).then(({validateManifest})=>{const r=validateManifest(require('fs').readFileSync(file,'utf8'));if(!r.ok){console.error('version.json rejected: '+r.reason);process.exit(1)}if(!r.manifest.apk){console.error('version.json must include the signed APK');process.exit(1)}if(r.manifest.versionCode!==Number(code)){console.error('versionCode does not match package.json');process.exit(1)}})"
  Push-Location $Frontend
  try { Invoke-Checked 'version.json validation' { node -e $js $module $Path $CurrentCode } } finally { Pop-Location }
}

function Find-ApkSigner {
  $sdk = $env:ANDROID_HOME
  if (-not $sdk) { $sdk = $env:ANDROID_SDK_ROOT }
  if (-not $sdk) { $sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
  $tools = Join-Path $sdk 'build-tools'
  if (-not (Test-Path $tools)) { return $null }
  $latest = Get-ChildItem $tools -Directory |
    Sort-Object { $v = $null; if ([version]::TryParse($_.Name, [ref]$v)) { $v } else { [version]'0.0' } } -Descending |
    Select-Object -First 1
  if (-not $latest) { return $null }
  $bat = Join-Path $latest.FullName 'apksigner.bat'
  if (Test-Path $bat) { return $bat }
  return $null
}

if ($Version -notmatch $SemverRe) { throw "Version '$Version' must be MAJOR.MINOR.PATCH (no leading zeros or suffixes)." }
if ($DryRun -and $Publish) { throw 'Use either -DryRun or -Publish, not both.' }
$pkg = Get-Content $PackageJson -Raw | ConvertFrom-Json

# =================================================================== publish (step 2)
if ($Publish) {
  if ($Mode -or $Notes -or $NotesFile) { throw '-Publish uploads the files built earlier; do not pass -Mode or notes.' }
  Write-Step "Checking v$Version before publishing"
  if ([string]$pkg.version -ne $Version) { throw "frontend/package.json is at $($pkg.version), not $Version. Build v$Version first." }
  if (git -C $RepoRoot status --porcelain) { throw 'Working tree is not clean. Commit the version bump first so the release matches a commit.' }
  gh auth status *> $null
  if ($LASTEXITCODE -ne 0) { throw 'gh is not authenticated. Run `gh auth login` first.' }
  if (-not (Test-Path $ManifestPath)) { throw "No build found at $OutDir. Run the build step first." }

  Assert-ManifestValid $ManifestPath ([int]$pkg.aquascan.versionCode)
  $manifest = Get-Content $ManifestPath -Raw | ConvertFrom-Json
  if ($manifest.version -ne $Version) { throw 'version.json does not match -Version.' }
  $files = @()
  foreach ($pair in @(@('bundle', $ZipName), @('apk', $ApkName))) {
    $asset = $manifest.($pair[0])
    $path = Join-Path $OutDir $pair[1]
    if ($asset.url -ne "$BaseUrl/$($pair[1])") { throw "$($pair[0]) URL in version.json is not this release's download URL." }
    if (-not (Test-Path $path)) { throw "$($pair[1]) is missing from $OutDir." }
    if ((Get-Sha256 $path) -ne $asset.sha256) { throw "$($pair[1]) does not match its SHA-256 in version.json. Rebuild." }
    $files += $path
  }
  Assert-ReleaseSignature (Join-Path $OutDir $ApkName)
  $files += $ManifestPath

  Write-Host ''
  Get-ChildItem $OutDir | Format-Table Name, Length -AutoSize | Out-String | Write-Host
  $answer = Read-Host "Publish v$Version to github.com/$Repo as the LATEST release (every installed app will be offered it)? Type 'yes'"
  if ($answer -ne 'yes') { Write-Host 'Not published.' -ForegroundColor Yellow; return }
  Write-Step 'gh release create'
  $ghArgs = @('release', 'create', "v$Version") + $files + @('--repo', $Repo, '--title', "Aqua Scan v$Version", '--notes-file', $NotesPath, '--latest')
  Invoke-Checked 'gh release create' { gh @ghArgs }
  Write-Host "Published: https://github.com/$Repo/releases/tag/v$Version" -ForegroundColor Green
  return
}

# =================================================================== build (step 1, dry run)
if (-not $Mode) { throw 'Pass -Mode ota (web bundle only) or -Mode apk (signed APK + web bundle).' }
if ($NotesFile) {
  if ($Notes) { throw 'Use either -Notes or -NotesFile, not both.' }
  $Notes = [System.IO.File]::ReadAllText((Resolve-Path $NotesFile).Path)
}
$Notes = $Notes.Trim()
if ($Notes.Length -gt 2000) { throw 'Release notes must be at most 2000 characters (the app rejects longer manifests).' }

$currentVersion = [string]$pkg.version
$currentCode = [int]$pkg.aquascan.versionCode
# The very first release (v1.0.0) ships the version already in package.json, so equal is allowed
# only when that tag does not exist yet; versionCode then stays as it is.
$isFirstRelease = ((Compare-Semver $Version $currentVersion) -eq 0) -and -not (& git -C $RepoRoot tag --list "v$Version")
if (-not $isFirstRelease -and (Compare-Semver $Version $currentVersion) -le 0) { throw "Version $Version must be greater than the current $currentVersion." }
$newCode = if ($Mode -eq 'apk' -and -not $isFirstRelease) { $currentCode + 1 } else { $currentCode }

Write-Host ''
Write-Host "Aqua Scan release v$Version ($Mode) - DRY RUN, nothing is uploaded" -ForegroundColor Green
Write-Host "  version      $currentVersion -> $Version"
Write-Host "  versionCode  $currentCode -> $newCode   (minNativeVersion $newCode)"
Write-Host "  output       $OutDir"
Write-Host ''

Write-Step 'Bumping frontend/package.json'
Invoke-Checked 'version bump' {
  node -e "const fs=require('fs');const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,'utf8'));j.version=process.argv[2];j.aquascan={...(j.aquascan||{}),versionCode:Number(process.argv[3])};fs.writeFileSync(p,JSON.stringify(j,null,2)+'\n');" $PackageJson $Version $newCode
}

if (Test-Path $OutDir) { Remove-Item $OutDir -Recurse -Force }
New-Item -ItemType Directory -Force $OutDir | Out-Null

Push-Location $Frontend
try {
  Write-Step 'Building the web bundle (npm run build)'
  Invoke-Checked 'npm run build' { npm run build }
  if (-not (Test-Path (Join-Path $Frontend 'dist\index.html'))) { throw 'dist\index.html is missing after the build.' }
  $zipPath = Join-Path $OutDir $ZipName
  New-ZipFromDirectory (Join-Path $Frontend 'dist') $zipPath

  $manifest = [ordered]@{
    version          = $Version
    versionCode      = $newCode
    minNativeVersion = $newCode
    notes            = $Notes
    bundle           = [ordered]@{ url = "$BaseUrl/$ZipName"; sha256 = (Get-Sha256 $zipPath) }
  }

  # Every release ships a signed APK (see the description above).
  Write-Step 'Syncing Capacitor (npx cap sync android)'
  Invoke-Checked 'cap sync' { npx cap sync android }
  Write-Step 'Building the signed release APK (gradlew assembleRelease)'
  Push-Location $Android
  try { Invoke-Checked 'assembleRelease' { .\gradlew.bat assembleRelease --console=plain } } finally { Pop-Location }
  $builtApk = Join-Path $Android 'app\build\outputs\apk\release\app-release.apk'
  if (-not (Test-Path $builtApk)) { throw 'Signed APK not found (is keystore.properties configured? see docs/RELEASING.md).' }
  $apkPath = Join-Path $OutDir $ApkName
  Copy-Item $builtApk $apkPath -Force

  Write-Step 'Verifying the APK signature (apksigner verify)'
  Assert-ReleaseSignature $apkPath
  $manifest.apk = [ordered]@{ url = "$BaseUrl/$ApkName"; sha256 = (Get-Sha256 $apkPath) }
} finally { Pop-Location }

Write-Utf8NoBom $ManifestPath (($manifest | ConvertTo-Json -Depth 5) + "`n")
Write-Utf8NoBom $NotesPath ($(if ($Notes) { $Notes } else { "Aqua Scan v$Version" }) + "`n")
Write-Step 'Validating version.json with the app''s own validator'
Assert-ManifestValid $ManifestPath $newCode

Write-Step 'Release files'
Get-ChildItem $OutDir | Format-Table Name, Length -AutoSize | Out-String | Write-Host
Write-Host "bundle sha256  $($manifest.bundle.sha256)"
Write-Host "apk sha256     $($manifest.apk.sha256)"
Write-Host ''
Write-Host 'DRY RUN complete: nothing was uploaded. Next:' -ForegroundColor Yellow
Write-Host "  1. Review $ManifestPath (and install the APK on a test phone for -Mode apk)."
Write-Host "  2. git commit -am `"release: v$Version`""
Write-Host "  3. .\scripts\release-mobile.ps1 -Version $Version -Publish"
