import AppKit
import Combine

extension StatusBarManager {
    @objc func openVoiceMode() {
        VoiceModeWindowController.shared.show()
    }

    /// Ties the menu item's checkmark to Voice Mode's phase and resumes Voice Mode when the user left it on. Called once from `loadStatesWhenBackendReady()`.
    @MainActor
    func startVoiceModeIntegration() async {
        VoiceModeCoordinator.shared.$phase
            .receive(on: DispatchQueue.main)
            .sink { [weak self] phase in
                self?.updateVoiceModeMenuState(phase)
            }
            .store(in: &cancellables)
        await VoiceModeCoordinator.shared.resumeIfEnabledAtLaunch()
    }

    @MainActor
    func updateVoiceModeMenuState(_ phase: VoiceModeCoordinator.Phase) {
        guard let item = statusBarItem.statusMenu?.item(withTag: MenuItemTag.voiceMode.rawValue) else { return }
        switch phase {
        case .starting, .listening, .suspended, .reconnecting, .enrolling:
            item.state = .on
        case .off, .failed:
            item.state = .off
        }
    }
}
