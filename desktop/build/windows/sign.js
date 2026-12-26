"use strict";

// Custom Windows signing hook for electron-builder, used only by the CI workflow
// (.github/workflows/package-windows.yml passes it with -c.win.sign).
//
// electron-builder's built-in Azure option insists on a client secret in the environment.
// This repo has no secret: the workflow signs in to Azure with GitHub OIDC (azure/login), and
// the TrustedSigning PowerShell module then authenticates through that Azure CLI session.
// electron-builder calls this once for every file it signs (the program, the bundled
// executables, the uninstaller and the installer).
//
// Settings come from the workflow's environment so the publisher lives in one place:
//   BASIL_AZURE_ENDPOINT, BASIL_AZURE_ACCOUNT, BASIL_AZURE_PROFILE

const { spawnSync } = require("node:child_process");

const TIMESTAMP_URL = "http://timestamp.acs.microsoft.com";

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Windows signing is missing the ${name} environment variable.`);
  }
  return value;
}

exports.default = async function sign(configuration) {
  const file = configuration.path;
  const endpoint = required("BASIL_AZURE_ENDPOINT");
  const account = required("BASIL_AZURE_ACCOUNT");
  const profile = required("BASIL_AZURE_PROFILE");

  const script = [
    "$ErrorActionPreference = 'Stop'",
    "if (-not (Get-Module -ListAvailable -Name TrustedSigning)) {",
    "  Install-PackageProvider -Name NuGet -MinimumVersion 2.8.5.201 -Force -Scope CurrentUser | Out-Null",
    "  Install-Module -Name TrustedSigning -Force -Scope CurrentUser -Repository PSGallery -Confirm:$false",
    "}",
    "Import-Module TrustedSigning",
    "Invoke-TrustedSigning" +
      " -Endpoint $env:BASIL_AZURE_ENDPOINT" +
      " -CodeSigningAccountName $env:BASIL_AZURE_ACCOUNT" +
      " -CertificateProfileName $env:BASIL_AZURE_PROFILE" +
      " -Files $env:BASIL_SIGN_FILE" +
      " -FileDigest SHA256" +
      ` -TimestampRfc3161 ${TIMESTAMP_URL}` +
      " -TimestampDigest SHA256",
  ].join("\n");

  const result = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: {
      ...process.env,
      BASIL_AZURE_ENDPOINT: endpoint,
      BASIL_AZURE_ACCOUNT: account,
      BASIL_AZURE_PROFILE: profile,
      BASIL_SIGN_FILE: file,
    },
    encoding: "utf8",
  });

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    throw new Error(`Signing failed for ${file} (exit ${result.status}).`);
  }
};
