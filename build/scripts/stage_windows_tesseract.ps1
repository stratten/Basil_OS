# Copies an installed Tesseract into a Windows backend bundle, in the layout the backend's OCR service looks for: bin\tesseract.exe with its DLLs beside it, and share\tessdata.
# Usage: stage_windows_tesseract.ps1 -Bundle <backend bundle folder> [-TesseractRoot <folder that holds tesseract.exe>]
# The root defaults to $env:BASIL_TESSERACT_ROOT, then to the standard install folder.
param(
    [Parameter(Mandatory = $true)][string]$Bundle,
    [string]$TesseractRoot
)

$ErrorActionPreference = "Stop"

if (-not $TesseractRoot) { $TesseractRoot = $env:BASIL_TESSERACT_ROOT }
if (-not $TesseractRoot) { $TesseractRoot = Join-Path $env:ProgramFiles "Tesseract-OCR" }

$exe = Join-Path $TesseractRoot "tesseract.exe"
$tessdata = Join-Path $TesseractRoot "tessdata"
if (-not (Test-Path $exe)) { throw "tesseract.exe not found in $TesseractRoot. Install Tesseract or set BASIL_TESSERACT_ROOT." }
if (-not (Test-Path (Join-Path $tessdata "eng.traineddata"))) { throw "eng.traineddata not found in $tessdata." }
if (-not (Test-Path $Bundle)) { throw "Backend bundle folder not found: $Bundle" }

$binDir = Join-Path $Bundle "bin"
$shareDir = Join-Path $Bundle "share\tessdata"
New-Item -ItemType Directory -Force $binDir, $shareDir | Out-Null

Copy-Item $exe $binDir -Force
Get-ChildItem $TesseractRoot -Filter "*.dll" | Copy-Item -Destination $binDir -Force
Copy-Item (Join-Path $tessdata "*") $shareDir -Recurse -Force

# The bundled copy must run on its own, with its own data folder and without the install folder on PATH.
$env:TESSDATA_PREFIX = $shareDir
$versionOutput = @(& (Join-Path $binDir "tesseract.exe") --version 2>&1)
if ($LASTEXITCODE -ne 0) { throw "The staged tesseract.exe failed to run: $versionOutput" }
$version = $versionOutput[0]
$languages = & (Join-Path $binDir "tesseract.exe") --list-langs 2>&1
if ($LASTEXITCODE -ne 0 -or ($languages -notcontains "eng")) { throw "The staged tesseract.exe cannot see the English language data: $languages" }
Write-Host "Staged $version into $Bundle (bin\tesseract.exe, share\tessdata)."
