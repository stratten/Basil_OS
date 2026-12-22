# Repository layout

This repository contains the source and build inputs for the supported macOS application. It intentionally does not represent Docker, Linux, Windows, or mobile distribution as a supported public product surface.

## Primary source surfaces

- `desktop/` is the Electron application host: window management, the menu bar item, settings and capture bridges, and packaging. `native-helpers/` holds the platform-specific helpers the host drives for audio and screen capture, hotkeys, text insertion, and permissions. `shared-assets/` holds the generated web bundles and shared icons that are staged into the Electron package. `client/` no longer holds a Swift package: the original Swift host is archived outside the repository, and `client/` keeps only a `package.json` that pins ESLint.
- `backend/` is the local Python/FastAPI service. Its source contains route registration, domain services, model orchestration, persistence-facing code, WebSocket coordination, configuration, and backend tests.
- `web-components/` contains the React/Vite source for embedded interactive surfaces. Packages are grouped by shipped surface, such as the Basil Board, Notetaker (the `MeetingAssistant` package), Assistant Session, transcription, Settings, Setup Assistant, and skill reconciliation.
- `.github/workflows/` contains the three workflows: `validate.yml` runs the tests on every pull request and every push to `main` and, on a push, makes the signed build; `promote-build.yml` is the manual workflow that publishes a build; `dco.yml` checks the sign-off on pull requests. [Development](development.md#packaging-and-release-boundaries) describes the release path.
- `scripts/` contains canonical asset builders, generators, and supporting validation utilities shared across source surfaces.
- `build/` contains local packaging inputs, third-party build helpers, and release tooling. Its scripts can create local packages and, when explicitly invoked with the appropriate options and credentials, perform owner-only release operations.

All source and build inputs use these directories. Compatibility aliases are not part of the repository.

## Source, staged resources, and build output

Web component source lives in `web-components/`, not in the staging directory. A canonical script builds each renderer and stages its generated output under `shared-assets/`, and `scripts/stage-desktop-resources.sh` copies it into `desktop/resources/` for the Electron package. The staged output is a package input, but the web component source remains authoritative.

`dev.sh` coordinates the complete local development launch and calls the canonical builders. For a narrow WebKit change, use the relevant builder in `scripts/`; see [Generated files](generated-files.md) for the builder inventory and the rule that generated output must not be committed.

`install.sh` is the command-line installer for end users. It downloads the latest stable release, checks it, and installs `Basil.app`; it is not part of the build and does not run in development. [Verifying repository builds](verifying-builds.md) describes what it checks.

## Documentation and repository policies

The root `README.md` is the GitHub cover sheet and documentation entry point. The focused guides are:

- `docs/getting-started.md` for prerequisites, local launch, and first-run permissions.
- `docs/capabilities.md` for the user-facing capability catalog, persistence, dependencies, and limitations.
- `docs/configuration.md` for Settings, models, providers, connections, permissions, and runtime controls.
- `docs/privacy-and-data-flow.md` for application data paths and external request boundaries.
- `docs/development.md` for architecture, builders, validation, and release boundaries.
- `docs/generated-files.md` for source versus generated/staged artifacts.

`.github/CONTRIBUTING.md`, `docs/DEVELOPMENT_PRINCIPLES.md`, `.github/SECURITY.md`, `.github/SUPPORT.md`, `LICENSE`, and `docs/TRADEMARK.md` define contribution, engineering, reporting, legal, and product-identity boundaries. Read the policy document that applies rather than copying its requirements into a feature-specific change.

## Local-only and excluded material

The `local/` directory holds owner-local material and is not a public source surface. Model weights, local databases, logs, Python/Swift/Node build output, package-manager caches, packaged application bundles, and generated web JavaScript/CSS are intentionally excluded.

The backend can obtain configured models at runtime, but no model weight is a repository source file. Do not add provider keys, signing identities, release exports, recordings, or local application data to version control.
