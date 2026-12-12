import Foundation

// MARK: - Backend Management
extension AppDelegate {
    
    @MainActor
    func startBackendProcess() async {
        #if DEBUG
        DevLogger.shared.info("Entering startBackendProcess function", context: "Backend")
        #endif
        NSLog("🚀 BASIL: Entering startBackendProcess function")

        // Get Writable Application Support Path
        let fileManager = FileManager.default
        guard let appSupportBaseURL = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            #if DEBUG
            DevLogger.shared.error("Could not find Application Support directory URL.", context: "Backend")
            #endif
            NSLog("❌ BASIL: Could not find Application Support directory URL.")
            return
        }
        guard let bundleID = Bundle.main.bundleIdentifier else {
            #if DEBUG
            DevLogger.shared.error("Could not get bundle identifier to create app-specific support path.", context: "Backend")
            #endif
            NSLog("❌ BASIL: Could not get bundle identifier to create app-specific support path.")
            return
        }
        let writableAppSupportURL = appSupportBaseURL.appendingPathComponent(bundleID)
        let writableAppSupportPath = writableAppSupportURL.path

        do {
            try fileManager.createDirectory(at: writableAppSupportURL, withIntermediateDirectories: true, attributes: nil)
            #if DEBUG
            DevLogger.shared.info("Ensured writable Application Support directory exists at: \(writableAppSupportPath)", context: "Backend")
            #endif
            NSLog("✅ BASIL: Ensured writable Application Support directory exists at: %@", writableAppSupportPath)
        } catch {
            #if DEBUG
            DevLogger.shared.error("Failed to create writable Application Support directory at \(writableAppSupportPath): \(error.localizedDescription)", context: "Backend")
            #endif
            NSLog("❌ BASIL: Failed to create writable Application Support directory at %@: %@", writableAppSupportPath, error.localizedDescription)
            return
        }

        // Get App Bundle Resources Path
        guard let bundleResourcePath = Bundle.main.resourcePath else {
            #if DEBUG
            DevLogger.shared.error("Failed to get bundle resource path.", context: "Backend")
            #endif
            NSLog("❌ BASIL: Failed to get bundle resource path.")
            return
        }
        #if DEBUG
        DevLogger.shared.info("bundleResourcePath = \(bundleResourcePath)", context: "Backend")
        #endif
        NSLog("🗺️ BASIL: bundleResourcePath = %@", bundleResourcePath)

        let scriptNameInBundle = "backend/start_backend.sh" 
        #if DEBUG
        DevLogger.shared.info("scriptNameInBundle = \(scriptNameInBundle)", context: "Backend")
        #endif
        NSLog("📜 BASIL: scriptNameInBundle = %@", scriptNameInBundle)
        
        let fullScriptPathInBundle = "\(bundleResourcePath)/\(scriptNameInBundle)"

        // Try without the initial cd, just execute the script with /bin/bash and full paths
        let shellCommandToExecute = "/bin/bash \"\(fullScriptPathInBundle)\" \"\(writableAppSupportPath)\" \"\(bundleResourcePath)\""
        
        #if DEBUG
        DevLogger.shared.info("shellCommandToExecute = \(shellCommandToExecute)", context: "Backend")
        #endif
        NSLog("🔩 BASIL: shellCommandToExecute construction complete. (Full command logged in DEBUG mode)")

        // Re-ensure this guard is present
        guard fileManager.fileExists(atPath: fullScriptPathInBundle) else {
            #if DEBUG
            DevLogger.shared.error("Backend script NOT FOUND at derived fullScriptPathInBundle: \(fullScriptPathInBundle)", context: "Backend")
            #endif
            NSLog("❌ BASIL: Backend script NOT FOUND at derived fullScriptPathInBundle: %@", fullScriptPathInBundle)
            return
        }
        #if DEBUG
        DevLogger.shared.info("Backend script confirmed to exist at: \(fullScriptPathInBundle)", context: "Backend")
        #endif
        NSLog("👍 BASIL: Backend script confirmed to exist at: %@", fullScriptPathInBundle)

        // A packaged backend writes its own Desktop log only when asked to, so pass the person's diagnostic logging choice along. It applies from this launch.
        let environment = DiagnosticLoggingPreference.backendEnvironment(
            base: ProcessInfo.processInfo.environment,
            enabled: DiagnosticLoggingPreference.isEnabled()
        )

        // Where the script writes why it failed. Only what it writes from here on belongs to this launch.
        let backendLogURL = BackendStartFailurePresenter.backendLogURL()
        let backendLogOffset = backendLogURL.map { BackendLaunchScript.logSize(at: $0) } ?? 0
        // The name is a link to the newest launch's file, so remember which file it led to before this launch.
        let backendLogTargetBeforeLaunch = backendLogURL?.resolvingSymlinksInPath()

        #if DEBUG
        DevLogger.shared.info("About to run: /bin/bash -c \"\(shellCommandToExecute)\"", context: "Backend")
        #endif
        NSLog("⚙️ BASIL: About to run the backend launch script.")

        // The script returns only once the backend answers /health or has failed, and a backend migrating a large database can take minutes, so it runs away from the main thread and its output is read while it runs.
        let result = await BackendLaunchScript.run(command: shellCommandToExecute, environment: environment)

        if let runError = result.runError {
            #if DEBUG
            DevLogger.shared.error("Swift failed to run backend process: \(runError)", context: "Backend")
            #endif
            NSLog("❌ BASIL: Swift failed to run backend process: %@", runError)
            BackendStartFailurePresenter.shared.present(reason: "Basil could not run its launch script (\(runError))")
            return
        }

        NSLog("📜 BASIL Backend STDOUT: %@", result.output.isEmpty ? "(empty)" : result.output)
        NSLog("%@ BASIL Backend STDERR: %@", result.errorOutput.isEmpty ? "👍" : "‼️", result.errorOutput.isEmpty ? "(empty)" : result.errorOutput)
        #if DEBUG
        DevLogger.shared.info("Backend script process exited with status: \(result.status ?? -1)", context: "Backend")
        #endif
        NSLog("🏁 BASIL: Backend script process exited with status: %d", result.status ?? -1)

        if result.succeeded {
             await waitForBackendReady(appSupportPath: writableAppSupportPath)
        } else {
            #if DEBUG
            DevLogger.shared.error("Backend script failed (exit code \(result.status ?? -1)), not attempting to wait for readiness.", context: "Backend")
            #endif
            NSLog("💔 BASIL: Backend script failed (exit code %d), not attempting to wait for readiness.", result.status ?? -1)
            let reason = backendLogURL.flatMap { url in
                BackendLaunchScript.failureReason(
                    inLogAt: url,
                    after: BackendLaunchScript.launchLogOffset(previousTarget: backendLogTargetBeforeLaunch, previousSize: backendLogOffset, current: url)
                )
            }
                ?? "the launch script exited with status \(result.status ?? -1) without saying why"
            BackendStartFailurePresenter.shared.present(reason: reason)
        }
    }
    
    // Lightweight helper with 1s timeout
    private func isBackendHealthy(port: Int) async -> Bool {
        guard let url = URL(string: "http://127.0.0.1:\(port)/health") else { return false }
        var request = URLRequest(url: url)
        request.timeoutInterval = 1.0
        do {
            let (_, resp) = try await URLSession.shared.data(for: request)
            if let http = resp as? HTTPURLResponse, http.statusCode == 200 { return true }
        } catch { }
        return false
    }
    
    @MainActor
    private func waitForBackendReady(appSupportPath: String) async {
        #if DEBUG
        DevLogger.shared.info("waitForBackendReady checking for port file at: \(appSupportPath)/server_port", context: "Backend")
        #endif
        NSLog("⏳ BASIL: waitForBackendReady checking for port file at: %@/server_port", appSupportPath)
        
        let serverPortPath = "\(appSupportPath)/server_port"
        var backendPort: Int?
        
        // First, wait for port file to appear and parse
        for i in 0..<90 { // up to ~45s with 0.5s steps before health polling
            if FileManager.default.fileExists(atPath: serverPortPath) {
                do {
                    let portString = try String(contentsOfFile: serverPortPath).trimmingCharacters(in: .whitespacesAndNewlines)
                    if let port = Int(portString) {
                        backendPort = port
                        #if DEBUG
                        DevLogger.shared.info("Found backend port file after \(Double(i) * 0.5) seconds: port \(port) at \(serverPortPath)", context: "Backend")
                        #endif
                        NSLog("Found backend port file after \(Double(i) * 0.5) seconds: port \(port) at \(serverPortPath)")
                        break
                    }
                } catch {
                    #if DEBUG
                    DevLogger.shared.warning("Port file exists at \(serverPortPath) but couldn't read it: \(error)", context: "Backend")
                    #endif
                    NSLog("Port file exists at \(serverPortPath) but couldn't read it: %@", error.localizedDescription)
                }
            }
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
        
        guard let port = backendPort else {
            #if DEBUG
            DevLogger.shared.error("Backend failed to write port file to \(serverPortPath) within 45 seconds", context: "Backend")
            #endif
            NSLog("Backend failed to write port file to \(serverPortPath) within 45 seconds")
            return
        }
        
        #if DEBUG
        DevLogger.shared.info("Port file found (port \(port)), now polling health at localhost:\(port)", context: "Backend")
        #endif
        NSLog("Port file found (port \(port)), now polling health at localhost:\(port)")
        
        // Poll /health with exponential backoff: 200ms -> 1s
        var backoffMs = 200
        for _ in 0..<90 { // up to ~45s
            if await isBackendHealthy(port: port) {
                #if DEBUG
                DevLogger.shared.info("✅ Backend healthy.", context: "Backend")
                #endif
                NSLog("✅ BASIL Backend healthy.")
                return
            }
            try? await Task.sleep(nanoseconds: UInt64(backoffMs) * 1_000_000)
            backoffMs = min(backoffMs + 200, 1000)
        }
        #if DEBUG
        DevLogger.shared.error("❌ Backend failed to become healthy within 45 seconds on port \(port)", context: "Backend")
        #endif
        NSLog("❌ BASIL Backend failed to become healthy within 45 seconds on port \(port)")
    }
} 