#Requires -Version 5.1
<#
.SYNOPSIS
    Downloads, verifies (SHA-256 + Authenticode signature), and installs the latest stable Basil release on Windows.
#>
[CmdletBinding()]
param(
    [string]$Repo = "stratten/Basil_OS",
    [ValidateSet("x64", "arm64")]
    [string]$Arch = $(if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" })
)

$ErrorActionPreference = "Stop"

$releaseApi = "https://api.github.com/repos/$Repo/releases/latest"
Write-Host "Fetching latest Basil release metadata from $releaseApi ..."
$release = Invoke-RestMethod -Uri $releaseApi -Headers @{ "User-Agent" = "Basil-Installer" }

$installerAsset = $release.assets | Where-Object { $_.name -match "Basil-Setup-.*-$Arch\.exe$" } | Select-Object -First 1
$checksumAsset = $release.assets | Where-Object { $_.name -eq "SHA256SUMS.txt" } | Select-Object -First 1

if (-not $installerAsset -or -not $checksumAsset) {
    throw "Could not find Windows $Arch installer or SHA256SUMS.txt in release $($release.tag_name)."
}

$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("basil-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

try {
    $installerPath = Join-Path $tmpDir $installerAsset.name
    $checksumPath = Join-Path $tmpDir "SHA256SUMS.txt"

    Write-Host "Downloading $($installerAsset.name) ..."
    Invoke-WebRequest -Uri $installerAsset.browser_download_url -OutFile $installerPath
    Invoke-WebRequest -Uri $checksumAsset.browser_download_url -OutFile $checksumPath

    $expectedLine = Get-Content $checksumPath | Where-Object { $_ -match [regex]::Escape($installerAsset.name) } | Select-Object -First 1
    if (-not $expectedLine) {
        throw "No SHA-256 entry found for $($installerAsset.name) in SHA256SUMS.txt."
    }
    $expectedHash = ($expectedLine -split '\s+')[0].Trim().ToUpperInvariant()
    $actualHash = (Get-FileHash -Path $installerPath -Algorithm SHA256).Hash.ToUpperInvariant()
    if ($actualHash -ne $expectedHash) {
        throw "SHA-256 mismatch: expected $expectedHash, got $actualHash."
    }
    Write-Host "SHA-256 checksum verified."

    $sig = Get-AuthenticodeSignature -FilePath $installerPath
    if ($sig.Status -ne "Valid") {
        throw "Authenticode signature verification failed: $($sig.Status) ($($sig.StatusMessage))."
    }
    Write-Host "Authenticode signature verified ($($sig.SignerCertificate.Subject))."

    Write-Host "Launching Basil installer ..."
    Start-Process -FilePath $installerPath -Wait
} finally {
    Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
