# Development

Basil has three primary source surfaces:

- `client/`: the native macOS Swift package and packaged resources.
- `backend/`: the local Python/FastAPI service.
- `web-components/`: React/Vite applications embedded in native WebKit hosts.

Supporting build and release code lives under `scripts/` and `build/scripts/`. Generated bundles, build output, model weights, local databases, logs, and runtime state are not source files; see [Generated files](generated-files.md).

## Architecture

The macOS client owns native window presentation, macOS permissions, audio and screen capture, status-bar controls, and WebKit hosts. The FastAPI backend owns local service APIs, model orchestration, persistence-facing service work, and WebSocket coordination. Embedded web components render interactive application surfaces and communicate with their native hosts through explicit bridge contracts.

The native app is the integration boundary for features that need macOS lifecycle, Accessibility, Screen Recording, microphone, Calendar, Contacts, Apple Events, or window presentation. Do not assume that a browser-only build proves native integration, and do not assume that a native menu action proves a WebKit renderer received its data. Validate the appropriate boundary for the change you make.

Keep these boundaries intact:

- Put reusable backend behavior in `backend/src/api/services/` or `backend/src/api/core/`; route modules are HTTP/WebSocket adapters.
- Keep native lifecycle, permission, and WebKit-host behavior in `client/Sources/`.
- Build embedded UI from `web-components/` source, not from staged files under `client/Sources/Resources/`.
- Treat a model, provider, connection, or permission choice as a product boundary. Trace producers and consumers before changing its contract.

The route inventory is registered in `backend/src/api/routes/registry.py`. The Settings navigation is defined in `web-components/SettingsWebComponents/src/app/SettingsShell.tsx`. Both are useful starting points when locating a capability.

## Local development

From the repository root, install the Python environment and launch the complete development session:

```bash
poetry install
./dev.sh
```

`./dev.sh` is the complete local-development launcher. It builds required components, starts the backend, packages a development app, and launches the client. It also terminates existing Basil development backend/client processes. Do not run it over an active development session you do not intend to replace.

The launch flow also builds the LGPL FFmpeg dependency when necessary, generates development icons, refreshes every canonical WebKit resource bundle, checks the staged output, and waits on the launched native client. Keep the terminal available while the development session is in use. Quit the app or press Control-C to let the launcher perform its cleanup.

`./dev.sh` runs the backend itself, through `scripts/dev-backend.sh`, and starts the app with `--no-backend-startup`. So that the development app behaves like a full build when the backend stops answering, `./dev.sh` passes the app the path of that script in `BASIL_DEV_BACKEND_SCRIPT` and its own process id in `BASIL_DEV_SUPERVISOR_PID`. The app's backend monitor then offers a restart after 15 seconds of silence and restarts the backend automatically after a minute, by running `scripts/dev-backend.sh restart`, which stops the old backend by pid file and by port, kills it if it ignores a polite stop, and starts a new one on the same port. The app does this only while the `./dev.sh` that started it is still running, because quitting `./dev.sh` with Control-C stops the backend but leaves the app open. The backend's output goes to `zz. Logs/uvicorn.log`, which `./dev.sh` also shows in its terminal. You can run `scripts/dev-backend.sh restart` or `scripts/dev-backend.sh stop` by hand.

For a narrower build, use the component's own package or canonical builder rather than editing staged web assets manually. Do not run `./dev.sh` merely to refresh a renderer when its process replacement would interrupt another active development workflow.

## Choose the correct development surface

Start in `client/` when a change concerns macOS presentation, menu actions, permissions, audio or screen capture, native storage, or a WebKit host. Start in `backend/` when it concerns an API route, durable data, model orchestration, agent lifecycle, scheduling, a connection, or WebSocket behavior. Start in `web-components/` when it concerns an embedded interactive renderer, then trace the bridge and host that supply its data.

Many product features span all three surfaces. For example, a meeting control can need a native entry point, backend state and persistence, a bridge payload, and a WebKit renderer. Identify each producer and consumer before changing a shared data shape or API contract.

## Embedded web assets

The embedded applications are source code under `web-components/`; the files staged below `client/Sources/Resources/` are package inputs generated from that source. Never hand-edit a staged JavaScript or CSS bundle as the implementation of a feature.

The canonical builders are:

- `scripts/build-agent-task-assets.sh` builds and stages Agent Task, scheduled-run, model-download, power-user-guide, Voice Mode, setup-resume, Meeting/Call Detection, ambient-suggestions, Basil Board/conversation, Notetaker/analysis (the `MeetingAssistant` package), Assistant Session/history, Transcription/audio-file, and Agent Task capture-input bundles.
- `scripts/build-setup-assistant-assets.sh` builds and stages Setup Assistant.
- `scripts/build-profile-editor-assets.sh` builds and stages profile, memory, and skills editing.
- `scripts/build-settings-appearance-assets.sh` builds and stages the Settings renderer.
- `scripts/build-skill-reconciliation-workspace-assets.sh` builds and stages the Skill Reconciliation Workspace.

Each builder produces Vite output and stages it under `client/Sources/Resources/` for the Swift package. The builders fail when their expected HTML or JavaScript output is missing so that an old bundle is not silently packaged. A successful package-local Vite build does not update the bundle in the native application; run the corresponding canonical builder when you need the package resource to change.

The main development launcher invokes all canonical builders. A focused builder is appropriate only when you know the affected renderer and need to update its staged resource without replacing the entire development session.

Hover help in every embedded renderer comes from `installBasilTooltips()` in `web-components/shared/tooltip/basilTooltip.ts`, which each entry calls next to `enableBackdropSurfaceFinish()`. It replaces native `title` tooltips with one styled tooltip that appears after a half-second hover or keyboard focus. Use `title` for a short hint that adds information the control does not already show; a `title` that repeats fully visible text appears only when that text is truncated. Use `data-tooltip` for multi-line text, `data-tooltip-when="truncated"` for text that should appear only when clipped, and `data-tooltip-placement` (`above`, `below`, `left`, or `right`) when the default placement below the target would cover related content. Window controls (close, minimize, collapse, expand, dismiss) carry an `aria-label` and no tooltip.

## Validation

Run the narrowest relevant checks before broad checks. These commands are repository-supported validation entry points:

```bash
poetry run pytest
swift test --package-path client
swift build --package-path client
```

For an embedded web package, run its package-local checks. For example:

```bash
cd web-components/SettingsWebComponents
npm run typecheck
npm test
npm run build
```

Every renderer talks to Swift through a WKWebView message handler. Use `createSwiftBridge` from `web-components/shared/swiftBridge.ts` instead of reading `window.webkit` directly: it resolves the handler on every call, owns the one global `Window.webkit` type, reports a dropped message when the page runs outside the app, and lets a package keep its own typed outgoing message union. Use `hasSwiftHandler` when code needs to branch on whether the native host is present.

Window headers use `WindowControlButton` from `web-components/shared/windowChrome/WindowControlButton.tsx` for the circular close, minimize, and collapse buttons instead of copying the SVG glyphs: the host keeps its own button class for size, hover, and focus, and the shared stylesheet supplies the circle fill (the theme's `--secondary` at 15 percent, the same color as the glyph stroke) and the chevron rotation. A button that cancels a running process rather than closing a window, such as the Assistant Session "Cancel request" button, keeps its own markup.

Every modal, and every overlay that can be dismissed, shows the same close control: the circular `WindowControlButton` close glyph at the top left of its header, with the title beside it, above a body that scrolls on its own so the control never scrolls out of reach. `ModalHeader` in `web-components/shared/dialogs/ModalHeader.tsx` draws that header and closes on Escape; `BasilModalDialog` includes it, and the Settings modals draw it through `SettingsModalCard`. A dialog with its own header layout, such as a wizard with a progress bar, places `ModalCloseButton` first in that header. Task buttons such as Cancel, Back, Save, and Done stay where they are and call what they already call. A dialog that is busy disables the button the way it disables Cancel, and a dialog that must not be dismissed by Escape or a backdrop press names the action the button takes through `closeAction` (the same action as its Cancel button) or shows no button at all, never a dead one. Decision prompts that are answered rather than dismissed, such as an approval request, and notification toasts that close through explicit choices, are the exceptions. A window uses `WindowControlButton` for its own close, minimize, and collapse controls in the same top-left position instead of a text glyph or a copied SVG.

A window header that the native `WindowDragAreaView` lets you drag shows the move grip: render `WindowMoveHandle` from `web-components/shared/windowChrome/WindowMoveHandle.tsx` as the first child of the header element and add the `window-move-host` class to that element, and the two hairlines appear at the top center whenever the header is hovered or holds focus. Do not copy the markup or the CSS. A new draggable window must also be added to the list in `web-components/shared/windowChrome/windowMoveHandle.contract.test.ts`, which fails when a surface uses the grip without the host class or is missing from the list. A surface whose header has no room at the top center, such as a title centered in a short row, or that is not a draggable window with a header, leaves the grip out.

Copy buttons that show a brief "Copied" confirmation use `useCopyFeedback` from `web-components/shared/useCopyFeedback.ts` (or its single-button form `useCopiedFlag`) instead of a local `useState` and `setTimeout`: at most one control is confirmed at a time, a new flash restarts one timer so an earlier flash cannot clear a later one, and the timer is cleared on unmount.

An in-place delete confirmation inside a list row (the "Delete this task?" style: a label with Cancel and a danger Delete that replaces the row's content) uses `InlineDeleteConfirm` from `web-components/shared/dialogs/InlineDeleteConfirm.tsx` instead of a hand-written label and button pair; pass `layout="stacked"` for a narrow column, and a `className` for the host row's own padding and chrome. The host keeps its own confirmation state and performs the delete. Panel and modal confirmations are different UI and do not use it.

Elapsed or position times shown as a clock ("2:05", or "1:02:05" past an hour) use `formatClockSeconds` from `web-components/shared/format/formatClockSeconds.ts` instead of a local `padStart` helper: pass `{ padMinutes: true }` only where the label sits beside transcript `[mm:ss]` markers. Date and time-of-day formatting is a separate concern and stays with each surface's own locale helper.

Presentational styling in `AgentTaskResult` components belongs in the stylesheets under `web-components/AgentTaskResult/src/styles/components/`, not in inline `style={{ ... }}` blocks: use a class with theme tokens (`var(--primary)`, `color-mix(in srgb, var(--secondary) 80%, transparent)`) and a modifier class for a variant. Keep an inline style only for a value computed at runtime, such as a drag offset or a width clamp, and give a rule that must beat an existing single-class rule a compound selector. `inlineStyleContract.test.ts` pins the four components cleaned up so far.

Packages that declare the full set of layout tokens (radii, spacing, borders, shadows, font sizes, and sidebar widths) import them with `@import '../../../shared/theme/theme-layout-tokens.css'` at the top of their `theme.css` instead of redeclaring them; `AgentTaskResult` and `SkillReconciliationWorkspace` do this today. A package that declares only some of those tokens must not import the file, because shared stylesheets rely on per-use fallbacks that differ from the canonical values. `web-components/shared/theme/themeLayoutTokens.contract.test.ts` keeps every remaining local declaration equal to the canonical value, apart from overrides listed in that test with a reason. Colors and font families stay out of the shared file because the Swift host overrides them at runtime.

Semantic state colors are shared the same way: `web-components/shared/theme/semantic-state.css` defines `--notice-base`, `--notice-text`, `--warning-text`, and `--error-text`, plus the `.outcome-partial-mark` class for a half-filled green partial-result circle. Amber (`--warning-base`) means only that it is the user's turn, red (`--error-base`) is the only error color, paused is neutral gray, and teal is the notice color. Teal is fixed on the web side and is not a Swift-owned, user-themeable token. The `*-text` variants mix toward `--text-primary` so text stays legible on light and dark appearances, so use them for text and keep the base tokens for fills, borders, and dots. Each package reaches the file through its `theme.css` or another stylesheet import, and `web-components/shared/theme/semanticState.contract.test.ts` fails when a package uses the tokens without importing the file or redefines them.

Dividers and input outlines come from two derived tokens that `applyHostTheme` in `web-components/shared/theme/webTheme.ts` sets on every window: `--separator-color` (the theme's `secondary` color at 18 percent over transparent) and `--field-border` (the same color at 20 percent). Both ignore any value the host sends, so use them for dividers, card edges, and field outlines instead of mixing a border color in a stylesheet, and the outlines then stay visible on every appearance.

`npm run typecheck` runs `tsc --noEmit` against the package's `tsconfig.json`, including every `web-components/shared` file the package imports. Vitest and Vite do not type-check, so run it alongside the tests; CI runs it for every package.

`python3 scripts/check_literal_structural_colors.py` fails when web-component CSS outside a `theme.css` file uses a hardcoded black or white value that is not an accepted exception. Each exception in `scripts/literal_structural_colors_allowlist.json` is named by its file, selector, property, and value and carries a reason, so moving or editing unrelated rules does not affect it. Add a new intentional exception with `python3 scripts/check_literal_structural_colors.py --update-baseline --reason "Why it is intentional."`. CI runs the check.

To tune the Notetaker Companion, replay a saved meeting with `backend/scripts/companion_replay.py`. The default run is a dry run that uses no model and no network and prints when and why the Companion would evaluate. A live replay calls the selected model once per predicted evaluation and needs both `--live-model` and `--yes`. The `--candidate` option scores the shipped behavior and each tuning candidate against the audit findings you marked **Good catch** or **Not needed**, and `--record` and `--recorded` save and reuse the baseline's model responses. The script changes nothing in the app: a candidate becomes a default only by a deliberate edit after the comparison table says to apply it. The script's docstring lists the flags and candidates. `scripts/run-basil-validation.sh --enable-companion` starts the live Companion runtime in the isolated validation app, which otherwise leaves it disabled.

An agent inside Basil can change the app's own settings through the `app_settings` tool, and the code that decides how far its reach goes is in `backend/src/api/services/app_control/`. Two backend tests keep that reach deliberate, and CI runs both with the rest of the backend suite. `test_app_control_schema.py` fails when a preference field is neither classified in `classification.py` nor covered by a curated entry, when a changeable field has no description, or when a field whose name suggests a credential, key, approval or permission is not human-only. `test_app_control_route_classification.py` walks the mounted routers and fails when a mutating route matches no rule in `route_classification.py`, so a new POST, PUT, PATCH or DELETE route needs a decision: covered by the settings registry, covered by a named agent tool, human-only, plumbing the app drives itself, or deferred to a named domain. The deferred count per domain can only go down, and the test tells you when to lower `DEFERRED_BASELINE`. A command to the Mac app has to be added in two places, `native_commands.py` and `WebSocketService+NativeCommand.swift`, and a test fails if the verb lists or the Settings tab lists differ.

Use the appropriate canonical builder after changes that must reach a packaged WebKit resource. Do not assume a package-local Vite build alone updates the client resource bundle. Builders and package builds can modify generated output, so review `git status` afterward and do not add generated assets to source control.

The repository's Python configuration is in `pyproject.toml`; the client package is in `client/Package.swift`. Follow existing component-specific tests and project guidance in `docs/DEVELOPMENT_PRINCIPLES.md`. Before changing user-visible workflows, validate the smallest safe functional path in addition to unit/build checks.

For a native feature, use macOS Accessibility to inspect named UI elements and make a narrow functional assertion. For a browser-accessible renderer, use the browser surface to prove the relevant event and rendered state. Do not create recordings, start an agent task, approve an action, or contact an external service as a validation fixture without explicit authorization and an isolated test context.

For an isolated second copy of Basil to validate against, use `scripts/run-basil-validation.sh --session <name>`. It launches a separate `Basil Validation` app and a loopback backend with their own synthetic home, database, credentials namespace, and fixtures under `~/Library/Application Support/BasilValidation/sessions/<name>`, and never touches the normal app, backend, or port file. Add `--fresh` (with the normal Basil quit) to rehearse a first run with no copied preferences, no seeded fixtures, a private model directory, and the real permission gate. A fresh session's setup assistant also offers a local thinking model chooser and a Copy from my Basil button that reads models from the normal app's model folder, to save download time. Delete the session directory or pass `--reset-session` to start over. See [scripts/validation/README.md](../scripts/validation/README.md) for the flags, the seeded fixtures, and the per-package acceptance scripts.

## Working with generated and local data

Generated web bundles, application bundles, model weights, local databases, logs, and package-manager output are intentionally excluded from version control. The source-to-staging relationship and the current generated-file inventory are documented in [Generated files](generated-files.md).

Keep provider keys, signing identities, tokens, local release exports, recordings, and other private data out of the working tree. Use the configured local storage roots described in [Privacy and data flow](privacy-and-data-flow.md) when you need to inspect or remove application data; trace the owning subsystem rather than treating a broad filesystem search as authoritative.

## Packaging and release boundaries

Community builds use an ad-hoc package path:

```bash
build/scripts/build_app.sh --ad-hoc
```

The `build/scripts/release.sh` wrapper delegates to `build/scripts/build_app.sh`. Signing, notarization, update-feed generation, DMG publication, uploads, and release credentials are release-owner operations. They can change external systems or publish artifacts and are not routine local validation steps.

An ad-hoc signature identifies the app to the Keychain only by its code hash, which changes whenever anything in the bundle changes, so macOS asks again for Keychain access after every rebuild even if you chose "Always Allow". `dev.sh` therefore signs with the first valid "Apple Development" certificate in your own Keychain when there is one, and "Always Allow" then survives rebuilds. The first rebuild after switching from an ad-hoc build asks once more, and macOS may also ask once whether `codesign` may use the certificate's private key. Choose "Always Allow" for both. Set `BASIL_DEV_SIGNING_IDENTITY` to the name or hash of a different certificate (list them with `security find-identity -v -p codesigning`), or to `-` to force ad-hoc signing. With no Apple Development certificate, `dev.sh` signs ad-hoc and says so. You can confirm the stable signature with `codesign -d -r- client/.build/debug/BasilClient.app`: the designated requirement names the certificate instead of a `cdhash`. Only the Basil app reads or writes secrets in the Keychain: it keeps your account session, connection tokens, and provider API keys in one Keychain item, and the backend (started by `dev.sh` with `BASIL_CREDENTIAL_HOST=client`) receives provider keys from the app over the local connection and holds them in memory, so the Python interpreter never needs Keychain access. The first launch of this layout moves any provider keys an earlier build stored under the service `com.basil.providerKeys` into that item, which can show one last macOS prompt for the old items. Tests and headless runs do not set `BASIL_CREDENTIAL_HOST` and keep using the operating system's credential store through `keyring`.

An ad-hoc community package is useful for local packaging validation. It is not a substitute for an official signed or notarized build, and it does not authorize publication. Do not use a release command with notarization or upload options unless the release owner has explicitly authorized that specific external action.

Voice Mode ships its code in the bundle and downloads only data after install, because the app's hardened runtime has no `disable-library-validation` entitlement and native code downloaded later would not load. The bundle therefore includes the spaCy and misaki text packages and the vendored Kokoro model code (`backend/src/api/vendor/mlx_kokoro`, refreshed with `scripts/vendor_mlx_kokoro.py` from an mlx-audio 0.6.8 wheel whose LICENSE hash the script checks). `en_core_web_sm` is not on PyPI: `pyproject.toml` points at the spaCy model release on GitHub, so a release build fetches that wheel from GitHub when `build_backend.sh` installs `requirements.txt`, and `pip` does not verify its hash there (Poetry records the hash in `poetry.lock`). A build needs network access to GitHub for that one wheel. The 11 files of the download are pinned by repository, revision, size, and SHA-256 in `backend/src/api/services/voice_mode/pack_manifest.py`; update a pin only together with the size and hash. Voice Mode adds about 70 MB to the bundle and nothing to users who never turn it on beyond that.

The `release-build` job in `.github/workflows/validate.yml` runs only on pushes to `main`, after the backend, web-component, and client jobs pass. It reads its signing and notarization credentials from the protected `release-build` GitHub environment, which is restricted to `main`, so pull requests never receive them. The job stamps the commit into the app's `BasilSourceCommit` Info.plist key, checks that every bundled binary resolves its libraries inside the app with `build/scripts/verify_bundle_self_contained.sh`, checks the signed DMG with `build/scripts/verify_release_artifact.sh`, attests the DMG, and uploads the DMG, its checksum file, and a `build-info.env` file as the workflow artifact `basil-build-<commit SHA>`, kept for 90 days. A push never publishes a release or an update feed. Publishing is the manual workflow `.github/workflows/promote-build.yml` (Promote Basil build), started from `main` with a channel and a full commit SHA. It downloads that commit's artifact without rebuilding it, so the file that is published is the file that was attested, and it re-checks the checksum and the signed build. The `rolling` channel replaces the `main-latest` pre-release and does not touch the update feed. The `stable` channel creates the release `vX.Y.Z` as the repository's Latest release with the file renamed `Basil.dmg`, taking `X.Y.Z` from the app's display version and the notes from the `## X.Y.Z` section of `CHANGELOG.md`, and fails if that release or tag already exists. It then signs a one-item `appcast.xml` with `build/scripts/update_appcast.sh --sign-feed` and replaces the asset on the permanent `update-feed` pre-release, so the feed lists stable releases only. Repository builds include a Sparkle feed that points at that `update-feed` release, the public half of the repository update key, and the requirement that the feed be signed. The public key is the `release-build` environment variable `BASIL_SPARKLE_REPO_PUBLIC_ED_KEY` and the private key is the environment secret `BASIL_SPARKLE_REPO_PRIVATE_KEY`, which only the promote workflow reads; it pipes the private key to `sign_update` on standard input and never writes it to disk. `build/scripts/verify_release_artifact.sh` fails the build unless the app's feed is this repository's own and the signed-feed requirement is present. `build/scripts/test_update_appcast.sh` tests the feed generator with a stub signing tool and runs in the backend job. A fork must use its own feed address and signing key, as [TRADEMARK.md](TRADEMARK.md) requires. [Verifying repository builds](verifying-builds.md) is the user-facing description.

`validate.yml` skips a push to `main` that changes only `README.md` or files under `docs/`, through `paths-ignore`, because nothing in the build or the app reads them; pull requests always run. A skipped push produces no build artifact, so its commit cannot be promoted: promote the newest commit that changed code or the changelog. A commit message containing `[skip ci]` also skips the run, which the release owner uses for a workflow-only change that should not start a signed build. If a `docs/` file ever becomes an input to the build, remove `docs/**` from the filter in the same change. Release builds do not cancel each other: the `release-build-main` concurrency group has `cancel-in-progress: false`, so a second push waits for the running build to finish. A canceled or failed build leaves no artifact, and the same commit then needs a fresh run before it can be promoted.

The workflow caches three compiled results so the backend job and the release build do not repeat them. Poetry's artifact folder (`~/Library/Caches/pypoetry/artifacts`) holds the `llama-cpp-python` wheel that Poetry builds from source, pip's wheel folder (`~/Library/Caches/pip/wheels`) holds the second copy that `build_backend.sh` compiles into the bundled Python, and `build/third_party/ffmpeg-lgpl` holds the LGPL FFmpeg build. The Python caches are keyed on the runner image and the version `build/scripts/locked_package_version.py` reads from `poetry.lock`, and the FFmpeg cache is keyed on the content of `build/scripts/build_ffmpeg_lgpl.sh`, which holds the version, the source checksum, and the configure flags. To discard a cache, delete it on the repository's Actions caches page or change its key. The release job builds FFmpeg in its own step on a cache miss, with the same script and the default location, because `build_backend.sh` builds it only when `build/third_party/ffmpeg-lgpl/bin/ffmpeg` is missing.

To cut a stable release, the release owner does the following, in this order. Each step that publishes is a release-owner action that needs explicit authorization.

1. In `CHANGELOG.md`, rename `## Unreleased` to the new `## X.Y.Z` and add a fresh `## Unreleased` above it. The build takes the app's display version from the first `## X.Y.Z` heading in that file and stops if there is none, the build number is a timestamp that Sparkle uses to order updates, and the stable release notes are that section. The version must be raised before the commit is pushed, because the build stamps whatever the file says at that commit.
2. Commit with a sign-off and push to `main`. The push must change code or the changelog, because a push that touches only `README.md` or `docs/` is skipped. Wait for Validate Basil to pass, including `release-build`.
3. Optionally start Promote Basil build with the `rolling` channel first to try the build as `main-latest`. Rolling does not touch the update feed.
4. Start Promote Basil build from `main` with the `stable` channel and the full 40-character SHA of that commit. It fails before publishing anything if the release or tag `vX.Y.Z` already exists, which means the version in the changelog was not raised.
5. After a stable promotion, `install.sh` and the repository's Latest release serve the new version at once, installed copies are offered it through the signed `update-feed`, and the Homebrew tap's scheduled workflow (`Bump Basil cask` in `stratten/homebrew-tap`, hourly) updates the cask to the latest stable release after checking the checksum and the attestation. The tap never follows `main-latest`. A website release is built and published separately by the release owner and is not part of this procedure.

[CHANGELOG.md](../CHANGELOG.md) is the single source of release notes. Add a plain-language `- ` bullet under `## Unreleased` with any user-facing change; those bullets appear in the `main-latest` notes as changes since the last website release. A website release build for version `X.Y.Z` reads the `## X.Y.Z` section through `build/scripts/changelog_section.sh` and stops before building if that section is missing, has no bullets, or contains `<` or `&`, which would break the HTML update notes. Before that build, rename `## Unreleased` to the version and add a fresh `## Unreleased` above it. Setting `BASIL_RELEASE_NOTES_FILE` overrides the changelog with a plain-text file in the same one-bullet-per-line format.

Do not add signing identities, provider credentials, tokens, local release exports, model weights, recordings, or generated artifacts to version control.

## Contribution, support, and security

- [CONTRIBUTING.md](../.github/CONTRIBUTING.md) defines contribution requirements and the Developer Certificate of Origin.
- [DEVELOPMENT_PRINCIPLES.md](DEVELOPMENT_PRINCIPLES.md) defines project-specific engineering guidance.
- [SUPPORT.md](../.github/SUPPORT.md) describes public support requests and safe diagnostic information.
- [SECURITY.md](../.github/SECURITY.md) defines the security-reporting boundary. Do not file vulnerabilities, credentials, private recordings, or personal data in public issues.
