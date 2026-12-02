"""Check all desktop palettes and their settings controls at shipping viewport sizes."""

import os
from pathlib import Path
from playwright.sync_api import sync_playwright


MOCK_API = """
(() => {
  const settings = { volume: .7, playbackRate: 1, repeat: 'off', shuffle: false, playback: null, theme: 'dark-pink' };
  const library = { roots: [], works: [], playlists: [], warnings: [], settings };
  window.onkyou = {
    getLibrary: async () => library,
    onNavigate: () => () => {},
    onBatchSyncProgress: () => () => {},
    saveSettings: async patch => Object.assign(settings, patch),
    windowControl: () => {}
  };
})();
"""

THEMES = [
    ("暗粉", "dark-pink"), ("夜蓝", "dark-blue"), ("墨绿", "dark-green"),
    ("亮粉", "light-pink"), ("雾蓝", "light-blue"), ("米白", "light-ivory"),
]


def luminance(hex_color: str) -> float:
    channels = [int(hex_color[index:index + 2], 16) / 255 for index in (1, 3, 5)]
    linear = [channel / 12.92 if channel <= .04045 else ((channel + .055) / 1.055) ** 2.4 for channel in channels]
    return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2]


def contrast(first: str, second: str) -> float:
    light, dark = sorted((luminance(first), luminance(second)), reverse=True)
    return (light + .05) / (dark + .05)


output = Path(__file__).resolve().parents[1] / "test-results"
output.mkdir(exist_ok=True)
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True, executable_path=r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
    for width, height in ((1440, 900), (980, 700)):
        page = browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=1)
        page.add_init_script(MOCK_API)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(os.environ.get("ONKYOU_TEST_URL", "http://127.0.0.1:5173/"), wait_until="domcontentloaded")
        page.get_by_role("button", name="偏好设置", exact=True).click()
        for name, theme in THEMES:
            button = page.get_by_role("button", name=f"{name}主题", exact=True)
            button.click()
            assert page.locator("html").get_attribute("data-theme") == theme
            assert button.get_attribute("aria-pressed") == "true"
            colors = page.evaluate("""() => {
              const css = getComputedStyle(document.documentElement);
              return Object.fromEntries(['bg','rail','surface','text','secondary','muted','accent','ink','selected'].map(key => [key, css.getPropertyValue('--' + key).trim()]));
            }""")
            for foreground, background, minimum in (("text", "bg", 4.5), ("secondary", "bg", 4.5), ("muted", "bg", 4.5), ("text", "surface", 4.5), ("accent", "selected", 3), ("ink", "accent", 4.5)):
                ratio = contrast(colors[foreground], colors[background])
                assert ratio >= minimum, (theme, foreground, background, ratio)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), theme
            if theme in ("dark-pink", "light-pink", "light-ivory"):
                page.wait_for_timeout(220)
                page.screenshot(path=str(output / f"desktop-theme-{theme}-{width}.png"), full_page=True, animations="disabled")
        assert not errors, errors
        print(f"PASS desktop themes {width}x{height}: six palettes, state, contrast, overflow")
        page.close()
    video_url = (Path(__file__).resolve().parents[1] / "desktop" / "video-player.html").as_uri()
    for theme in ("dark-pink", "light-pink"):
        page = browser.new_page(viewport={"width": 980, "height": 700}, device_scale_factor=1)
        page.goto(f"{video_url}?theme={theme}&title=夜の散歩&media=onkyou-media%3A%2F%2Fwork%2Fw1%2Fmovie.mp4")
        assert page.locator("html").get_attribute("data-theme") == theme
        page.add_style_tag(content="#error { display: none !important; }")
        page.screenshot(path=str(output / f"desktop-video-theme-{theme}.png"), animations="disabled")
        page.close()
    print("PASS video player: light and dark controls")
    browser.close()
