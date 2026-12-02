"""Smoke-test desktop library interactions with synthetic data only."""

import os
from pathlib import Path

from playwright.sync_api import sync_playwright


MOCK_API = r"""
(() => {
  const base = {
    rootId: 'r', path: 'C:/fixture', rjId: 'RJ123456', circle: '星の部屋',
    description: '', coverUrl: null, audioCount: 1, videoCount: 1,
    formats: ['MP3', 'MP4'], addedAt: '2025-01-01T00:00:00.000Z',
    modifiedAt: '2025-01-01T00:00:00.000Z', favorite: false,
    metadataStatus: 'synced'
  };
  const works = [
    { ...base, id: 'w1', title: '夜の散歩', cvs: ['声優A'], tags: ['ASMR', '睡眠'] },
    { ...base, id: 'w2', title: '雨の日', cvs: ['声優B'], tags: ['雨音'] }
  ];
  const settings = { volume: .7, playbackRate: 1, repeat: 'off', shuffle: false, playback: null, theme: 'dark-pink' };
  const playlists = [{ id: 'p1', name: '夜听', workIds: [], createdAt: '2025-01-01', updatedAt: '2025-01-01' }];
  const library = { roots: [{ id: 'r', path: 'C:/fixture', name: 'fixture', addedAt: '2025-01-01' }], works, playlists, settings, warnings: [] };
  window.__openedVideos = [];
  window.__batchCalled = 0;
  window.__failRemoval = null;
  window.onkyou = {
    getLibrary: async () => library,
    getEntries: async () => [
      { path: 'track.mp3', name: 'track.mp3', parent: '', type: 'audio', size: 1024, extension: '.mp3', url: 'data:audio/mp3;base64,' },
      { path: 'movie.mp4', name: 'movie.mp4', parent: '', type: 'video', size: 2048, extension: '.mp4', url: 'onkyou-media://work/w1/movie.mp4' }
    ],
    onNavigate: () => () => {},
    onBatchSyncProgress: callback => { window.__onBatchProgress = callback; return () => {}; },
    batchSyncMetadata: async () => {
      window.__batchCalled++;
      window.__onBatchProgress?.({ processed: 2, total: 2, matched: 1, skipped: 1, failed: 0 });
      return { total: 2, matched: 1, skipped: 0, failed: 1, failures: ['雨の日：未找到'] };
    },
    openVideo: async (_work, path) => { window.__openedVideos.push(path); },
    addWorkToPlaylist: async (id, workId) => { const item = playlists.find(list => list.id === id); if (!item.workIds.includes(workId)) item.workIds.push(workId); return library; },
    removeWorkFromPlaylist: async (id, workId) => { if (workId === window.__failRemoval) throw new Error('模拟移出失败'); const item = playlists.find(list => list.id === id); item.workIds = item.workIds.filter(value => value !== workId); return library; },
    saveSettings: async patch => Object.assign(settings, patch),
    updateWork: async (id, patch) => Object.assign(works.find(work => work.id === id), patch),
    windowControl: () => {}
  };
})();
"""


def check(width: int, height: int, output: Path, browser) -> None:
    page = browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=1)
    page.add_init_script(MOCK_API)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(os.environ.get("ONKYOU_TEST_URL", "http://127.0.0.1:5173/"), wait_until="domcontentloaded")
    page.get_by_role("heading", name="我的音声库").wait_for()
    assert page.get_by_text("声優A", exact=True).count() == 1
    assert page.get_by_text("声优 · 声優A", exact=True).count() == 0
    page.screenshot(path=str(output / f"desktop-library-features-{width}.png"), full_page=True)
    page.locator(".work-card").first.drag_to(page.locator(".playlist-shortcuts .nav-item").first)
    assert page.evaluate("window.onkyou.getLibrary().then(library => library.playlists[0].workIds)") == ["w1"]
    page.get_by_role("button", name="多选", exact=True).click()
    page.get_by_role("button", name="选择 夜の散歩").click()
    page.get_by_role("button", name="选择 雨の日").click()
    page.screenshot(path=str(output / f"desktop-multi-select-{width}.png"), full_page=True)
    page.get_by_role("button", name="加入播放列表", exact=True).click()
    page.locator(".playlist-dialog-choice").click()
    assert page.evaluate("window.onkyou.getLibrary().then(library => library.playlists[0].workIds)") == ["w1", "w2"]
    page.get_by_role("button", name="关闭", exact=True).click()
    page.get_by_role("button", name="完成多选").click()
    page.locator(".playlist-shortcuts .nav-item").first.click()
    page.get_by_role("button", name="多选", exact=True).click()
    page.get_by_role("button", name="选择 夜の散歩").click()
    page.get_by_role("button", name="选择 雨の日").click()
    page.evaluate("window.__failRemoval = 'w2'")
    page.get_by_role("button", name="移出列表").click()
    page.wait_for_function("window.onkyou.getLibrary().then(library => library.playlists[0].workIds.join() === 'w2')")
    page.get_by_text("1 部已选").wait_for()
    page.evaluate("window.__failRemoval = null")
    page.get_by_role("button", name="移出列表").click()
    page.wait_for_function("window.onkyou.getLibrary().then(library => library.playlists[0].workIds.length === 0)")
    page.get_by_role("button", name="全部作品", exact=False).first.click()
    page.get_by_role("button", name="多选", exact=True).click()
    page.get_by_role("button", name="选择 夜の散歩").click()
    page.get_by_role("button", name="收藏", exact=True).click()
    page.wait_for_function("window.onkyou.getLibrary().then(library => library.works[0].favorite)")
    page.get_by_role("button", name="作品排序").click()
    assert page.locator(".select-popover").evaluate("element => parseInt(getComputedStyle(element).borderTopLeftRadius)") >= 10
    page.get_by_role("menuitemradio", name="作品名称").click()
    page.get_by_role("button", name="查看 夜の散歩").click()
    page.get_by_role("button", name="筛选标签：ASMR").click()
    page.get_by_text("标签：ASMR").wait_for()
    assert page.get_by_role("button", name="雨の日", exact=True).count() == 0
    page.get_by_role("button", name="清除筛选").click()
    page.get_by_role("button", name="雨の日", exact=True).wait_for()
    page.get_by_role("button", name="批量匹配资料").click()
    assert page.evaluate("window.__batchCalled") == 1
    page.get_by_text("1 部作品匹配失败").wait_for()
    page.get_by_role("button", name="关闭匹配失败提示").click()
    assert page.get_by_text("1 部作品匹配失败").count() == 0
    page.get_by_role("button", name="我的收藏").click()
    page.get_by_role("button", name="全部作品", exact=False).first.click()
    assert page.get_by_text("1 部作品匹配失败").count() == 0
    page.get_by_role("button", name="查看 夜の散歩").click()
    page.get_by_role("button", name="视频 1").click()
    page.get_by_role("button", name="movie.mp4").click()
    assert page.evaluate("window.__openedVideos") == ["movie.mp4"]
    size = page.evaluate("({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth })")
    assert size["scroll"] <= size["client"] + 1, size
    assert not errors, errors
    page.screenshot(path=str(output / f"desktop-video-tab-{width}.png"), full_page=True)
    print(f"PASS desktop renderer {width}x{height}: CV, tag, batch, video, layout")
    page.close()


output = Path(__file__).resolve().parents[1] / "test-results"
output.mkdir(exist_ok=True)
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        headless=True,
        executable_path=r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    )
    for dimensions in ((1440, 900), (980, 700)):
        check(*dimensions, output, browser)
    browser.close()
