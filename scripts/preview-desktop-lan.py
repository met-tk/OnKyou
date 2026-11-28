"""Render the desktop LAN settings view without touching a real library."""

from pathlib import Path

from playwright.sync_api import sync_playwright


output = Path(__file__).resolve().parents[1] / "test-results"
output.mkdir(exist_ok=True)

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True, executable_path=r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
    for width, height in [(1440, 960), (980, 700)]:
        page = browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=1)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto("http://127.0.0.1:5173/", wait_until="networkidle")
        page.get_by_role("button", name="手机收听", exact=True).click()
        page.get_by_role("heading", name="手机收听", exact=True).wait_for()
        page.screenshot(path=str(output / f"desktop-mobile-access-{width}.png"), full_page=True)
        metrics = page.evaluate("({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth })")
        assert metrics["scroll"] <= metrics["width"] + 1, metrics
        assert not errors, errors
        print(f"PASS desktop LAN preview {width}×{height}: no overflow or page errors")
        page.close()
    browser.close()
