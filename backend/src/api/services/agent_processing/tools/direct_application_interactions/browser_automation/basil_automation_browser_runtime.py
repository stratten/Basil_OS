"""Planned Basil-owned background browser runtime.

This module intentionally avoids importing Playwright until the runtime is
enabled as a dependency. It defines the lifecycle contract that browser tools
will dispatch through when ``session_mode='basil_automation_browser'`` becomes
available.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional


@dataclass(frozen=True)
class BasilAutomationBrowserProfile:
    """Persistent profile configuration for the app-owned automation browser."""

    profile_dir: Path
    downloads_dir: Path
    screenshots_dir: Path


@dataclass(frozen=True)
class ManualAuthPause:
    """Description of a user-required browser step."""

    reason: str
    url: Optional[str] = None
    title: Optional[str] = None
    next_actions: List[str] = field(default_factory=list)

    def to_checkpoint_metadata(self) -> Dict[str, Any]:
        return {
            "source": "basil_automation_browser_manual_auth",
            "reason": self.reason,
            "url": self.url,
            "title": self.title,
            "next_actions": self.next_actions,
        }


class BasilAutomationBrowserRuntime:
    """Cross-platform Playwright/CDP Chromium automation runtime (macOS, Windows, Linux)."""

    def __init__(self, profile: BasilAutomationBrowserProfile):
        self.profile = profile
        self._playwright: Any = None
        self._context: Any = None
        self._page: Any = None

    async def start(self, *, cancel_event: Any = None) -> None:
        """Start Playwright and launch persistent Chromium context."""
        if self._context is not None:
            return
        try:
            from playwright.async_api import async_playwright
        except ImportError as exc:
            raise RuntimeError(
                "Playwright is not installed in this Python environment. Install playwright and Chromium to enable basil_automation_browser."
            ) from exc

        self.profile.profile_dir.mkdir(parents=True, exist_ok=True)
        self.profile.downloads_dir.mkdir(parents=True, exist_ok=True)
        self.profile.screenshots_dir.mkdir(parents=True, exist_ok=True)

        self._playwright = await async_playwright().start()
        self._context = await self._playwright.chromium.launch_persistent_context(
            user_data_dir=str(self.profile.profile_dir),
            accept_downloads=True,
            downloads_path=str(self.profile.downloads_dir),
            headless=False,
        )
        self._page = self._context.pages[0] if self._context.pages else await self._context.new_page()

    async def stop(self) -> None:
        """Close browser context and Playwright process."""
        if self._context is not None:
            try:
                await self._context.close()
            finally:
                self._context = None
                self._page = None
        if self._playwright is not None:
            try:
                await self._playwright.stop()
            finally:
                self._playwright = None

    async def clear_profile(self) -> None:
        """Clear persistent profile data after explicit user request."""
        import shutil

        await self.stop()
        if self.profile.profile_dir.exists():
            shutil.rmtree(self.profile.profile_dir, ignore_errors=True)

    def _require_page(self) -> Any:
        if self._page is None:
            raise RuntimeError("Basil Automation Browser is not started. Call start() first.")
        return self._page

    async def inspect_page(self, *, focus: str = "all", cancel_event: Any = None) -> Dict[str, Any]:
        """Return DOM metadata compatible with browser_inspect."""
        page = self._require_page()
        title = await page.title()
        url = page.url
        text = await page.evaluate("() => (document.body && document.body.innerText ? document.body.innerText.slice(0, 8000) : '')")
        return {
            "url": url,
            "title": title,
            "focus": focus,
            "text_preview": text,
        }

    async def interact_with_page(
        self,
        *,
        action: str,
        selector: str,
        value: Optional[str] = None,
        cancel_event: Any = None,
    ) -> Dict[str, Any]:
        """Run a DOM interaction compatible with browser_interact."""
        page = self._require_page()
        if action == "click":
            await page.locator(selector).first.click()
        elif action == "fill":
            await page.locator(selector).first.fill(value or "")
        elif action == "navigate":
            await page.goto(value or selector)
        elif action == "press":
            await page.locator(selector).first.press(value or "Enter")
        else:
            raise ValueError(f"Unsupported browser action: {action!r}")
        return {"action": action, "selector": selector, "url": page.url, "title": await page.title()}

    async def capture_screenshot(self, *, cancel_event: Any = None) -> Dict[str, Any]:
        """Capture the current automation-browser page to a local image path."""
        import time

        page = self._require_page()
        self.profile.screenshots_dir.mkdir(parents=True, exist_ok=True)
        out_path = self.profile.screenshots_dir / f"basil_browser_{int(time.time() * 1000)}.png"
        await page.screenshot(path=str(out_path))
        return {"path": str(out_path), "url": page.url}

    async def detect_manual_auth_pause(self) -> Optional[ManualAuthPause]:
        """Detect login, CAPTCHA, passkey, payment, or proof-of-presence blockers."""
        page = self._require_page()
        url = page.url or ""
        title = await page.title()
        has_password_field = await page.locator("input[type='password']").count() > 0
        has_captcha_frame = await page.locator("iframe[src*='recaptcha'], iframe[src*='hcaptcha'], iframe[src*='turnstile']").count() > 0
        if has_captcha_frame:
            return ManualAuthPause(
                reason="CAPTCHA or proof-of-presence verification detected",
                url=url,
                title=title,
                next_actions=["Complete verification in the browser window, then resume."],
            )
        if has_password_field:
            return ManualAuthPause(
                reason="Password authentication prompt detected",
                url=url,
                title=title,
                next_actions=["Sign in manually in the browser window, then resume."],
            )
        return None


def get_default_basil_automation_browser_profile() -> BasilAutomationBrowserProfile:
    """Return the canonical app-owned automation browser profile paths."""
    from api.settings import get_settings

    root_dir = Path(get_settings().data_dir).expanduser() / "browser_automation" / "basil_automation_browser"
    return BasilAutomationBrowserProfile(
        profile_dir=root_dir / "profile",
        downloads_dir=root_dir / "downloads",
        screenshots_dir=root_dir / "screenshots",
    )
