import AppKit
import Foundation
import Sparkle

// MARK: - Startup Flow

@MainActor
extension AppDelegate {
    func configureBackendStartupFromArguments() {
        if BasilRuntimeProfile.isValidation {
            AppDelegate.shouldStartBackend = false
            return
        }
        let args = CommandLine.arguments
        if args.contains("--no-backend-startup") {
            AppDelegate.shouldStartBackend = false
            #if DEBUG
            DevLogger.shared.info("🚫 Backend startup disabled via --no-backend-startup flag", context: "AppDelegate")
            #endif
        } else {
            // Ensure backend startup is enabled for bundled apps
            AppDelegate.shouldStartBackend = true
            #if DEBUG
            DevLogger.shared.info("✅ Backend startup enabled (no --no-backend-startup flag found)", context: "AppDelegate")
            #endif
        }
    }

    func initializeLaunchServices() {
        // Starts this run's Desktop log at launch when the person turned diagnostic logging on, so the first failure is not missed.
        _ = DesktopLogger.shared

        // Initialize WebSocketService here, as applicationDidFinishLaunching is on the main actor
        self.webSocketService = WebSocketService.shared

        // Show startup loading window immediately
        startupLoadingWindow = StartupLoadingWindowController()
        startupLoadingWindow?.viewModel?.onCompletion { [weak self] in
            Task { @MainActor in
                self?.hideStartupLoadingWindow()
            }
        }

        // Set activation policy to regular (shows dock icon)
        NSApplication.shared.setActivationPolicy(.regular)

        if !BasilRuntimeProfile.isValidation {
            // Initialize Sparkle updater for in-app updates
            updaterController = SPUStandardUpdaterController(
                startingUpdater: true,
                updaterDelegate: UpdaterDiagnosticsDelegate.shared,
                userDriverDelegate: nil
            )
        }

        // Create and set up the main application menu
        createApplicationMenu()
    }

    func logBundleDebugInformation() {
        #if DEBUG
        let bundle = Bundle.main
        DevLogger.shared.info("=== Bundle Debug Information ===", context: "AppDelegate")
        DevLogger.shared.info("Bundle identifier: \(bundle.bundleIdentifier ?? "nil")", context: "AppDelegate")
        DevLogger.shared.info("Bundle path: \(bundle.bundlePath)", context: "AppDelegate")
        DevLogger.shared.info("Resource path: \(bundle.resourcePath ?? "nil")", context: "AppDelegate")
        DevLogger.shared.info("Executable path: \(bundle.executablePath ?? "nil")", context: "AppDelegate")

        DevLogger.shared.info("=== Resource URLs ===", context: "AppDelegate")
        if let resourceURL = bundle.resourceURL {
            DevLogger.shared.info("Resource URL: \(resourceURL)", context: "AppDelegate")
            do {
                let contents = try FileManager.default.contentsOfDirectory(at: resourceURL, includingPropertiesForKeys: nil)
                DevLogger.shared.info("Resource directory contents:", context: "AppDelegate")
                contents.forEach { DevLogger.shared.info("  - \($0)", context: "AppDelegate") }
            } catch {
                DevLogger.shared.error("Error listing resource directory: \(error)", context: "AppDelegate")
            }
        } else {
            DevLogger.shared.warning("No resource URL found", context: "AppDelegate")
        }
        #endif
    }

    func startBackendTask() {
        Task {
            await startBackendProcess()
        }
    }

    func evaluateOnboardingStatus(api: APIClient, localPrefs: LocalPreferences?) {
        // For NEW users: Default to showing the permission-gated Setup Assistant.
        // Only skip it if we have positive confirmation the user completed it.
        let localSaysCompleted = localPrefs?.general?.has_completed_onboarding == true

        if localSaysCompleted {
            self.presentSetupPermissionsWindowIfRequiredFromDelegate()
        } else {
            // No local confirmation of completion - check with backend, default to showing
            Task { @MainActor in
                // Wait for backend to become available (up to ~10s)
                var waited = 0
                while !api.isBackendAvailable && waited < 10 {
                    await api.updatePortAndCheckStatus()
                    try? await Task.sleep(nanoseconds: 1_000_000_000)
                    waited += 1
                }

                if api.isBackendAvailable {
                    // Backend available - check its onboarding status
                    if let settings = await api.getGeneralSettings() {
                        let pendingState = SetupAssistantPendingStateModel()
                        if settings.hasCompletedOnboarding != true {
                            await pendingState.loadFromBackend()
                        }
                        // A skipped setup comes back through the resume toast and Settings; reopening it in full on every launch would ignore the user's Skip.
                        switch SetupAssistantLaunchRouting.route(
                            backendHasCompletedOnboarding: settings.hasCompletedOnboarding,
                            pendingSetupAssistant: pendingState.pendingSetupAssistant
                        ) {
                        case .nothing:
                            break
                        case .permissionsCheckOnly:
                            self.presentSetupPermissionsWindowIfRequiredFromDelegate()
                            if !BasilRuntimeProfile.suppressesAmbientBehavior {
                                self.presentSetupAssistantResumeToastFromDelegate(ifPendingIn: pendingState)
                            }
                        case .primarySetupFlow:
                            self.presentPrimarySetupAssistantFlowFromDelegate()
                        }
                    } else {
                        // Couldn't get settings - default to showing primary Setup Assistant flow for new users.
                        self.presentPrimarySetupAssistantFlowFromDelegate()
                    }
                } else {
                    // Backend not available - default to showing primary Setup Assistant flow for new users.
                    // Better to surface setup twice than never.
                    self.presentPrimarySetupAssistantFlowFromDelegate()
                }
            }
        }
    }

    func logStartupHotkeySettings(api: APIClient) {
        #if DEBUG
        DevLogger.shared.info("Loading application settings")

        // Hotkey Settings - keep these logs as requested
        if let data = try? api.getSync("/settings/hotkeys") {
            DevLogger.shared.info("Loaded hotkey settings", context: "AppDelegate")
            DevLogger.shared.info(String(data: data, encoding: .utf8) ?? "Unable to decode as UTF-8", context: "AppDelegate")
        } else {
            DevLogger.shared.error("Failed to fetch hotkey settings", context: "AppDelegate")
        }
        #endif
    }

    func configureBehaviorSettingsAfterBackendReady(api: APIClient, localPrefs: LocalPreferences?) {
        // Load behavior settings after backend is healthy; fall back to local only for UI defaults
        Task { @MainActor in
            // Decide desired monitoring from local preferences only
            let desiredMonitoring = (localPrefs?.behavior?.enable_monitoring_at_startup == true)

            // Wait up to ~10s for backend
            var waited = 0
            while !api.isBackendAvailable && waited < 10 {
                await api.updatePortAndCheckStatus()
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                waited += 1
            }

            // Fetch behavior for caching only (do not drive enablement from server here)
            if api.isBackendAvailable, let data = try? await api.get("/settings/behavior") {
                let decoder = JSONDecoder()
                decoder.keyDecodingStrategy = .convertFromSnakeCase
                if let response = try? decoder.decode(BehaviorSettingsResponse.self, from: data) {
                    api.cacheBehaviorSettings(response.settings)
                }
            }

            // Enable hotkeys based on local preference, and configure when backend is ready
            if desiredMonitoring && !BasilRuntimeProfile.suppressesAmbientBehavior {
                if self.hotkeyService == nil { self.hotkeyService = HotkeyService.shared }
                if !self.hotkeyService.isEnabled {
                    self.hotkeyService.toggleHotkeys()
                }
                Task { await self.hotkeyService.configureHotkeysWhenBackendReady() }
            }

            guard !BasilRuntimeProfile.suppressesAmbientBehavior else { return }

            // Meeting Detection and Activity Capture start at launch when the person turned that on. Each one waits for the backend however long it takes, then keeps checking until it is confirmed running (see StartupFeatureAutostart), instead of trying once and leaving the feature off for the whole session.
            guard await APIClient.waitUntilBackendAvailable() else { return }

            let logAutostart: (String) -> Void = { message in
                DevLogger.shared.error(message, context: "AppDelegate")
            }

            // Each feature refreshes its own menu state as soon as it settles, so one that is slow to start never holds back the other.
            async let meetingSettled: Void = {
                _ = await StartupFeatureAutostart.ensureRunning(
                    name: "Meeting Detection",
                    // The backend runs the detection loop only while the feature is enabled, so both switches must be on.
                    shouldRun: {
                        let settings = try await api.getMeetingDetectionSettings()
                        return settings.enabled && settings.startAtStartup
                    },
                    isRunning: { try await api.getMeetingDetectionStatus().isRunning ?? false },
                    start: { _ = try await api.startMeetingDetection() },
                    log: logAutostart
                )
                await self.statusBarManager?.refreshMeetingDetectionState()
            }()
            async let activitySettled: Void = {
                _ = await StartupFeatureAutostart.ensureRunning(
                    name: "Activity Capture",
                    shouldRun: {
                        let settings = try await api.getActivityCaptureSettings()
                        return settings.activityCaptureEnabled && settings.startAtStartup
                    },
                    isRunning: { try await api.fetchActivityCaptureStatus().isRunning },
                    start: { try await api.startActivityCapture() },
                    log: logAutostart
                )
                await self.statusBarManager?.refreshActivityCaptureState()
            }()
            _ = await (meetingSettled, activitySettled)
        }
    }

    func cacheAppearanceSettings(api: APIClient) {
        Task { @MainActor in
            do {
                // `get` waits for the asynchronously launched backend to become healthy and follows its port file. `getSync` raced startup on the default port, causing the in-memory theme cache to fall back to defaults despite a valid persisted file.
                let appearanceData = try await api.get("/settings/appearance")
                #if DEBUG
                DevLogger.shared.info("📥 STARTUP: Retrieved appearance settings data (\(appearanceData.count) bytes)", context: "AppDelegate")
                #endif
                let decoder = JSONDecoder()
                let response = try decoder.decode(AppearanceSettingsResponse.self, from: appearanceData)
                api.cacheAppearanceSettings(response.settings)
                #if DEBUG
                DevLogger.shared.info("✅ STARTUP: Successfully loaded and cached appearance settings", context: "AppDelegate")
                DevLogger.shared.info("🎨 STARTUP: Font: \(response.settings.preferredFont)", context: "AppDelegate")
                #endif
            } catch {
                #if DEBUG
                DevLogger.shared.error("❌ STARTUP: Error loading appearance settings: \(error)", context: "AppDelegate")
                #endif
                let defaultSettings = AppearanceSettings()
                api.cacheAppearanceSettings(defaultSettings)
                #if DEBUG
                DevLogger.shared.info("💾 STARTUP: Using default appearance settings", context: "AppDelegate")
                #endif
            }
        }
    }

    func cacheGeneralSettings(api: APIClient) {
        // Warm general settings (incl. the date and time preferences) so the shared
        // DateDisplayPreferenceStore is set before any web view first renders, then keep every open web view in step with it.
        let settings = api.getCachedGeneralSettings()
        DateDisplayBroadcaster.shared.start()
        #if DEBUG
        DevLogger.shared.info("✅ STARTUP: Cached general settings (dateDisplayStyle: \(settings.dateDisplayStyle), dateFormat: \(settings.dateFormat), timeFormat: \(settings.timeFormat))", context: "AppDelegate")
        #endif
    }

    func initializeCoreServices(api: APIClient) {
        // Initialize services
        statusBarManager = StatusBarManager()
        hotkeyService = HotkeyService.shared
        GlobalModelDownloadMonitor.shared.start()

        // Load StatusBar states when backend becomes available
        Task {
            await statusBarManager.loadStatesWhenBackendReady()
        }

        // Check if monitoring should be enabled at startup using cached settings
        let behaviorSettings = api.getCachedBehaviorSettings()
        #if DEBUG
        DevLogger.shared.info("🔄 STARTUP: Retrieved cached behavior settings", context: "AppDelegate")
        DevLogger.shared.info("🔑 STARTUP: Cached enable_monitoring_at_startup = \(behaviorSettings.enableMonitoringAtStartup)", context: "AppDelegate")
        #endif

        if behaviorSettings.enableMonitoringAtStartup && !BasilRuntimeProfile.suppressesAmbientBehavior {
            #if DEBUG
            DevLogger.shared.info("🎯 STARTUP: Auto-enabling monitoring at startup as requested in settings", context: "AppDelegate")
            DevLogger.shared.info("🔍 STARTUP: Current hotkeyService.isEnabled = \(hotkeyService.isEnabled)", context: "AppDelegate")
            #endif

            // Enable hotkeys/monitoring if the setting is true
            if !hotkeyService.isEnabled {
                #if DEBUG
                DevLogger.shared.info("🚀 STARTUP: Calling hotkeyService.toggleHotkeys() to enable monitoring", context: "AppDelegate")
                #endif
                hotkeyService.toggleHotkeys()
                #if DEBUG
                DevLogger.shared.info("✅ STARTUP: After toggle, hotkeyService.isEnabled = \(hotkeyService.isEnabled)", context: "AppDelegate")
                #endif
            } else {
                #if DEBUG
                DevLogger.shared.info("ℹ️ STARTUP: Hotkey service already enabled, no toggle needed", context: "AppDelegate")
                #endif
            }

            // Configure hotkeys when backend becomes available
            Task {
                await hotkeyService.configureHotkeysWhenBackendReady()
            }
        } else {
            #if DEBUG
            DevLogger.shared.info("⏸️ STARTUP: Monitoring at startup is disabled in settings (enableMonitoringAtStartup=false)", context: "AppDelegate")
            #endif
        }
    }

    func verifyTranscriptionSettingsAfterDelay(api: APIClient) {
        // Initiate a second check after a delay to see if settings change
        Task {
            // Wait a moment to let the UI initialize
            try? await Task.sleep(nanoseconds: 2_000_000_000) // 2 seconds

            #if DEBUG
            DevLogger.shared.info("Verifying settings after delay", context: "AppDelegate")

            // Get fresh settings from the server for comparison
            do {
                let data = try await api.get("/settings/transcription")
                if let response = try? JSONDecoder().decode(TranscriptionSettingsResponse.self, from: data) {
                    DevLogger.shared.info("Verified transcription settings - autoCloseOnPaste: \(response.settings.autoCloseOnPaste)", context: "AppDelegate")
                }
            } catch {
                DevLogger.shared.error("Failed to get fresh settings: \(error)", context: "AppDelegate")
            }
            #endif
        }
    }

    func setInitialStatusBarState() {
        // Set up initial state
        Task { @MainActor in
            statusBarManager.setActive(false)

            #if DEBUG
            DevLogger.shared.info("Basil initialized successfully!", context: "AppDelegate")
            DevLogger.shared.info("Status bar icon should now be visible in the menu bar", context: "AppDelegate")
            #endif
        }
    }

    func startWebSocketConnection() {
        // Initialize WebSocket connection
        Task {
            await APIClient.shared.updatePortAndCheckStatus()
            webSocketService.connect()
        }
    }
}
