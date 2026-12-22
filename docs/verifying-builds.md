# Verifying repository builds

Every push to `main` that changes more than the README and the files under `docs/` builds Basil on GitHub-hosted macOS runners, signs and notarizes it with the project's Developer ID, attests it, and keeps the result as a workflow artifact. The release owner then promotes a build by hand, either to the `main-latest` pre-release on this repository's Releases page, which each promotion replaces, or to a numbered stable release such as `v1.0.0`. This page explains how to confirm that a downloaded build came from the code you can read here.

## Who this is for

Use a repository build if you want a ready-to-run app but also want to confirm what it was built from. If you would rather build Basil yourself, follow [Getting started](getting-started.md). If you would rather follow the release owner's stable releases than a build of the newest code on `main`, use the latest release on the Releases page, or the release from the website.

## The command-line installer

The [`install.sh`](../install.sh) script in the repository root downloads the latest stable release, checks the SHA-256 checksum in `SHA256SUMS.txt`, and checks the app's code signature and Gatekeeper's assessment before it replaces any existing copy. It does not check the build-provenance attestation; follow the steps below if you want that. The checksum comes from the same release as the download, so it catches a damaged or incomplete download, not a tampered release.

## What you need

- A Mac with Apple Silicon.
- A current version of the [GitHub CLI](https://cli.github.com/), signed in with `gh auth login`. Run `gh attestation verify --help` and confirm it lists `--source-digest`; if it does not, update `gh` first.
- A clone of this repository if you also want to run the local checks script.

## Steps

1. Open the release you downloaded from on the repository's Releases page, either a stable release or the `main-latest` pre-release. Note the full commit SHA in the release notes, then download the DMG (`Basil.dmg` on a stable release, `Basil-main-<short-sha>.dmg` on `main-latest`) and `SHA256SUMS.txt`. Use your file's name wherever the steps below say `Basil-main-<short-sha>.dmg`.

2. Confirm the file matches the published checksum:

```bash
shasum -a 256 -c SHA256SUMS.txt
```

3. Verify the build-provenance attestation. Replace `<commit-sha>` with the full 40-character SHA from the release notes:

```bash
gh attestation verify Basil-main-<short-sha>.dmg \
  --repo stratten/Basil_OS \
  --signer-workflow stratten/Basil_OS/.github/workflows/validate.yml \
  --source-ref refs/heads/main \
  --source-digest <commit-sha> \
  --deny-self-hosted-runners
```

A successful result means GitHub's signing service recorded that this exact file was produced by the `validate.yml` workflow in this repository, running on a GitHub-hosted runner, from that commit on `main`. Add `--format json` to see the full record, including the workflow run that built it.

4. Read the code at that commit, for example `https://github.com/stratten/Basil_OS/tree/<commit-sha>`. Compare it with anything else you care about.

5. Optionally, check the app's signature and stamped commit from a clone of this repository:

```bash
build/scripts/verify_release_artifact.sh Basil-main-<short-sha>.dmg <commit-sha>
```

The script confirms the notarization ticket, the Developer ID signature, Gatekeeper's assessment, the `BasilSourceCommit` value inside the app, and that the app's update feed is this repository's own signed feed, with signed-feed and verify-before-extraction requirements turned on and an EdDSA public key present.

## What this proves

- The file you downloaded is byte-for-byte the file the workflow produced.
- The workflow that produced it is the `validate.yml` file in this repository at the named commit, which you can read.
- That run also passed the repository's backend, web-component, and client tests, because the build job depends on them.
- The app was signed with the project's Developer ID and notarized by Apple.

## What this does not prove

- Builds are not reproducible. Building the same commit yourself will not produce an identical file, because signing timestamps, notarization tickets, and Homebrew package versions differ between runs. The attestation ties the file to the workflow and commit; it does not let you re-derive the same bytes.
- Homebrew packages and Python wheels are fetched at build time. The workflow pins the Python runtime, FFmpeg source, Poetry lock file, and npm lock files, but Homebrew formulas follow the runner's current versions.
- To save about twelve minutes, the build reuses two compiled results from earlier runs on `main` instead of compiling them again: the `llama-cpp-python` wheel, and the LGPL FFmpeg build. They come from the same pinned sources and the same build flags, and each is stored under a name that includes the locked package version or the content of the FFmpeg build script, so a change to either one compiles again. Only runs on `main` write the caches the release job reads, but a reused file is not rebuilt and re-checked in every run.
- The attestation describes how the file was made. It is not a security review of the code.
- Automatic updates for copies installed from the Swift app are verified by the repository's EdDSA update key, whose private half lives as a secret in the protected `release-build` environment. Anyone who obtained that secret could sign an update that those copies would accept, so the key is only as safe as that environment. Electron updates do not use that key. They rest on HTTPS to GitHub, the SHA-512 in `latest-mac.yml`, and the macOS check that an update is signed by the running app's Developer ID team, so someone who could replace both the manifest and the zip still could not install an app signed by a different team.

## Updates

Copies of Basil installed from an earlier repository build, which was a Swift app, update themselves through Sparkle, the same mechanism the website build uses, but from this repository instead of from the website. The current build is an Electron app. It carries the same Sparkle keys so those copies are offered it, but it does not read Sparkle feeds itself. It updates through electron-updater instead, from the same `update-feed` release: `latest-mac.yml` there names the stable release's `Basil-<version>-arm64-mac.zip`, with its SHA-512 and size. Basil checks about a minute after launch and then daily, and Check for Updates in the Basil menu checks at once. When a newer stable release exists, Basil asks before downloading it and again before restarting to install it. If you choose Later, the update installs the next time Basil quits. Each build contains the address of this repository's `update-feed` release (`https://github.com/<owner>/<repository>/releases/download/update-feed/`, holding `appcast.xml` for the Swift copies and `latest-mac.yml` for Electron copies) and, for the Swift copies, the public half of the repository's update signing key. That feed lists stable releases only: a copy installed from `main-latest` is never offered another `main` build, only a stable release newer than itself. The Sparkle feed is signed, and a Swift copy refuses a feed or update whose signature does not verify. The Electron feed is not signed with that key: Basil checks the downloaded zip against the SHA-512 in `latest-mac.yml`, and macOS then refuses to install an app that is not signed by the same Developer ID team as the running one. A build made without an update feed, such as a community `--ad-hoc` build, has no Check for Updates item and never looks for updates. The zip is the same signed app that is in the notarized DMG: `build/scripts/verify_update_zip.sh` fails the build unless the zip's code directory hash and team match the DMG's app, and the zip is attested like the DMG.

The update signing key is separate from the key the website build uses. Its private half is a secret in this repository's protected `release-build` environment and is available only to the manually started workflow that promotes a stable release. The public key is printed in the notes of every `main-latest` and stable release and by `build/scripts/verify_release_artifact.sh`, so you can compare the key inside your copy with the published one.

An update is checked by that signing key, not individually with `gh attestation verify`. The file an update installs is the same file that is attested on the stable release, so you can still download that release and follow the steps above to check it by hand.

## Repository builds and website builds

Both are signed with the same Developer ID and use the same bundle identifier, so macOS treats them as the same app and they share settings and data. Install only one at a time: a repository build updates from the repository's feed and a website build from the website's feed, so having both installed lets each replace the other.

Website builds update themselves through the website's feed and are released on a separate schedule; they are built by the release owner rather than by this workflow, so the steps on this page do not apply to them. Repository builds update from this repository as described in [Updates](#updates).

`main-latest` is the `main` build the release owner promoted most recently, which can include changes that have not reached a stable or website release yet. Those changes can upgrade Basil's stored data, so moving from a repository build back to an older website release is not supported; wait for a website release at least as new as your repository build.
