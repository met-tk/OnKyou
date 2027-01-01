'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 仅暴露具体业务方法，不向网页暴露文件系统、shell 或通用 IPC。
const invoke = name => (...args) => ipcRenderer.invoke(`onkyou:${name}`, ...args);
contextBridge.exposeInMainWorld('onkyou', Object.freeze({
  getLibrary: invoke('getLibrary'),
  getAudioFocus: invoke('getAudioFocus'),
  setAudioFocus: invoke('setAudioFocus'),
  onAudioFocusChanged: callback => {
    if (typeof callback !== 'function') throw new TypeError('专注模式状态回调无效。');
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('onkyou:audioFocusChanged', listener);
    return () => ipcRenderer.removeListener('onkyou:audioFocusChanged', listener);
  },
  getLanHosts: invoke('getLanHosts'),
  getLanStatus: invoke('getLanStatus'),
  startLan: invoke('startLan'),
  getBackgroundSyncStatus: invoke('getBackgroundSyncStatus'),
  setBackgroundSync: invoke('setBackgroundSync'),
  createLanPairing: invoke('createLanPairing'),
  listLanDevices: invoke('listLanDevices'),
  revokeLanDevice: invoke('revokeLanDevice'),
  cancelRemoteShutdown: invoke('cancelRemoteShutdown'),
  addRoot: invoke('addRoot'),
  rescan: invoke('rescan'),
  removeRoot: invoke('removeRoot'),
  removeWorks: invoke('removeWorks'),
  restoreIgnoredWorks: invoke('restoreIgnoredWorks'),
  deleteWorks: invoke('deleteWorks'),
  createPlaylist: invoke('createPlaylist'),
  renamePlaylist: invoke('renamePlaylist'),
  deletePlaylist: invoke('deletePlaylist'),
  addWorkToPlaylist: invoke('addWorkToPlaylist'),
  removeWorkFromPlaylist: invoke('removeWorkFromPlaylist'),
  getEntries: invoke('getEntries'),
  getText: invoke('getText'),
  getTrackSubtitles: invoke('getTrackSubtitles'),
  getSubtitle: invoke('getSubtitle'),
  getLiveAsrStatus: invoke('getLiveAsrStatus'),
  probeLiveAsrHardware: invoke('probeLiveAsrHardware'),
  focusLiveAsrTrack: invoke('focusLiveAsrTrack'),
  getLiveAsrTrackDelta: invoke('getLiveAsrTrackDelta'),
  stopLiveAsrTrack: invoke('stopLiveAsrTrack'),
  unloadLiveAsrModel: invoke('unloadLiveAsrModel'),
  exportLiveAsrSrt: invoke('exportLiveAsrSrt'),
  clearLiveAsrCache: invoke('clearLiveAsrCache'),
  downloadLiveAsrRuntime: invoke('downloadLiveAsrRuntime'),
  cancelLiveAsrDownload: invoke('cancelLiveAsrDownload'),
  importLiveAsrRuntime: invoke('importLiveAsrRuntime'),
  downloadLiveAsrModel: invoke('downloadLiveAsrModel'),
  importLiveAsrModel: invoke('importLiveAsrModel'),
  deleteLiveAsrModel: invoke('deleteLiveAsrModel'),
  downloadLiveAsrTranslateRuntime: invoke('downloadLiveAsrTranslateRuntime'),
  importLiveAsrTranslateRuntime: invoke('importLiveAsrTranslateRuntime'),
  downloadLiveAsrTranslateModel: invoke('downloadLiveAsrTranslateModel'),
  importLiveAsrTranslateModel: invoke('importLiveAsrTranslateModel'),
  deleteLiveAsrTranslateModel: invoke('deleteLiveAsrTranslateModel'),
  unloadLiveAsrTranslateModel: invoke('unloadLiveAsrTranslateModel'),
  applyLiveAsrRecommendation: invoke('applyLiveAsrRecommendation'),
  pickLiveAsrStorageDir: invoke('pickLiveAsrStorageDir'),
  openLiveAsrFolder: invoke('openLiveAsrFolder'),
  onLiveAsrUpdate: callback => {
    if (typeof callback !== 'function') throw new TypeError('实时字幕状态回调无效。');
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('onkyou:liveAsrUpdate', listener);
    return () => ipcRenderer.removeListener('onkyou:liveAsrUpdate', listener);
  },
  updateWork: invoke('updateWork'),
  syncMetadata: invoke('syncMetadata'),
  batchSyncMetadata: invoke('batchSyncMetadata'),
  previewOrganize: invoke('previewOrganize'),
  organizeWork: invoke('organizeWork'),
  batchOrganize: invoke('batchOrganize'),
  getDuplicates: invoke('getDuplicates'),
  previewDuplicateResolution: invoke('previewDuplicateResolution'),
  resolveDuplicate: invoke('resolveDuplicate'),
  pickMoveRoot: invoke('pickMoveRoot'),
  clearMetadataCache: invoke('clearMetadataCache'),
  clearFingerprintCache: invoke('clearFingerprintCache'),
  openVideo: invoke('openVideo'),
  onBatchSyncProgress: callback => {
    if (typeof callback !== 'function') throw new TypeError('批量匹配回调无效。');
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('onkyou:batchSyncProgress', listener);
    return () => ipcRenderer.removeListener('onkyou:batchSyncProgress', listener);
  },
  onBatchOrganizeProgress: callback => {
    if (typeof callback !== 'function') throw new TypeError('批量整理回调无效。');
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('onkyou:batchOrganizeProgress', listener);
    return () => ipcRenderer.removeListener('onkyou:batchOrganizeProgress', listener);
  },
  pickCover: invoke('pickCover'),
  saveSettings: invoke('saveSettings'),
  showInFolder: invoke('showInFolder'),
  showIgnoredInFolder: invoke('showIgnoredInFolder'),
  openDLsite: invoke('openDLsite'),
  openCreatorProfile: invoke('openCreatorProfile'),
  getUpdateState: invoke('getUpdateState'),
  checkForUpdates: invoke('checkForUpdates'),
  startUpdate: invoke('startUpdate'),
  cancelUpdate: invoke('cancelUpdate'),
  openUpdateRelease: invoke('openUpdateRelease'),
  onUpdateState: callback => {
    if (typeof callback !== 'function') throw new TypeError('更新状态回调无效。');
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('onkyou:updateState', listener);
    return () => ipcRenderer.removeListener('onkyou:updateState', listener);
  },
  onNavigate: callback => {
    if (typeof callback !== 'function') throw new TypeError('导航回调无效。');
    const listener = (_event, direction) => { if (direction === 'back' || direction === 'forward') callback(direction); };
    ipcRenderer.on('onkyou:navigate', listener);
    return () => ipcRenderer.removeListener('onkyou:navigate', listener);
  },
  onLibraryChanged: callback => {
    if (typeof callback !== 'function') throw new TypeError('音声库刷新回调无效。');
    const listener = () => callback();
    ipcRenderer.on('onkyou:libraryChanged', listener);
    return () => ipcRenderer.removeListener('onkyou:libraryChanged', listener);
  },
  windowControl: action => ipcRenderer.send('onkyou:windowControl', action),
  getDesktopLyricsState: invoke('getDesktopLyricsState'),
  updateDesktopLyricsSettings: invoke('updateDesktopLyricsSettings'),
  syncDesktopLyricsPlayback: snapshot => ipcRenderer.send('onkyou:desktopLyricsSync', snapshot),
  sendDesktopLyricsCommand: command => ipcRenderer.send('onkyou:desktopLyricsCommand', command),
  setDesktopLyricsPassthrough: passthrough => ipcRenderer.send('onkyou:setDesktopLyricsPassthrough', passthrough),
  startDesktopLyricsDrag: mode => ipcRenderer.send('onkyou:desktopLyricsDragStart', mode),
  moveDesktopLyricsDrag: delta => ipcRenderer.send('onkyou:desktopLyricsDragMove', delta),
  endDesktopLyricsDrag: invoke('desktopLyricsDragEnd'),
  onDesktopLyricsState: callback => {
    if (typeof callback !== 'function') throw new TypeError('桌面歌词状态回调无效。');
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('onkyou:desktopLyricsState', listener);
    return () => ipcRenderer.removeListener('onkyou:desktopLyricsState', listener);
  },
  onDesktopLyricsSettings: callback => {
    if (typeof callback !== 'function') throw new TypeError('桌面歌词设置回调无效。');
    const listener = (_event, settings) => callback(settings);
    ipcRenderer.on('onkyou:desktopLyricsSettings', listener);
    return () => ipcRenderer.removeListener('onkyou:desktopLyricsSettings', listener);
  },
  onDesktopLyricsCommand: callback => {
    if (typeof callback !== 'function') throw new TypeError('桌面歌词控制回调无效。');
    const listener = (_event, command) => callback(command);
    ipcRenderer.on('onkyou:desktopLyricsCommand', listener);
    return () => ipcRenderer.removeListener('onkyou:desktopLyricsCommand', listener);
  },
  onDesktopLyricsCursor: callback => {
    if (typeof callback !== 'function') throw new TypeError('桌面歌词光标回调无效。');
    const listener = (_event, cursor) => callback(cursor);
    ipcRenderer.on('onkyou:desktopLyricsCursor', listener);
    return () => ipcRenderer.removeListener('onkyou:desktopLyricsCursor', listener);
  },
}));
