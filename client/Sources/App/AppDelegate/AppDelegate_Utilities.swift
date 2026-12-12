import AppKit

// MARK: - Permissions
extension AppDelegate {
    @MainActor
    @objc func checkMicrophonePermissions() -> String {
        return AudioCaptureService.checkMicrophonePermissions()
    }
    
    /// Toggle the force permission verification setting
    /// This is a simpler method for manual testing when needed
    @MainActor
    func toggleForcePermissionVerification() -> Bool {
        #if DEBUG
        DevLogger.shared.info("🔄 Using tccutil to reset permissions is the recommended approach instead of this method", context: "permissions")
        #endif
        
        // Use tccutil in Terminal instead:
        // tccutil reset SystemAudioRecording com.stratten.basil
        
        Task {
            await checkSystemAudioPermissions()
        }
        
        return true
    }
} 