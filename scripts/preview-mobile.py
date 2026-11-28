"""Capture the Android client's browser preview at two phone sizes."""

from pathlib import Path

from playwright.sync_api import sync_playwright


output = Path(__file__).resolve().parents[1] / "test-results"
output.mkdir(exist_ok=True)

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True, executable_path=r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
    for width, height in [(390, 844), (360, 740)]:
        page = browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=1)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto("http://127.0.0.1:5174/", wait_until="networkidle")
        page.locator("#root > *").first.wait_for()
        page.screenshot(path=str(output / f"mobile-connection-{width}.png"), full_page=True)
        metrics = page.evaluate("({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth })")
        assert metrics["scroll"] <= metrics["width"] + 1, metrics
        assert not errors, errors
        print(f"PASS mobile preview {width}×{height}: no overflow or page errors")
        page.close()
    browser.close()
