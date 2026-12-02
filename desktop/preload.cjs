'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 仅暴露具体业务方法，不向网页暴露文件系统、shell 或通用 IPC。
const invoke = name => (...args) => ipcRenderer.invoke(`onkyou:${name}`, ...args);
contextBridge.exposeInMainWorld('onkyou', Object.freeze({
  getLibrary: invoke('getLibrary'),
  getLanHosts: invoke('getLanHosts'),
  getLanStatus: invoke('getLanStatus'),
  startLan: invoke('startLan'),
  getBackgroundSyncStatus: invoke('getBackgroundSyncStatus'),
  setBackgroundSync: invoke('setBackgroundSync'),
  createLanPairing: invoke('createLanPairing'),
  listLanDevices: invoke('listLanDevices'),
  revokeLanDevice: invoke('revokeLanDevice'),
  addRoot: invoke('addRoot'),
  rescan: invoke('rescan'),
  removeRoot: invoke('removeRoot'),
  createPlaylist: invoke('createPlaylist'),
  renamePlaylist: invoke('renamePlaylist'),
  deletePlaylist: invoke('deletePlaylist'),
  addWorkToPlaylist: invoke('addWorkToPlaylist'),
  removeWorkFromPlaylist: invoke('removeWorkFromPlaylist'),
  getEntries: invoke('getEntries'),
  getText: invoke('getText'),
  getTrackSubtitles: invoke('getTrackSubtitles'),
  getSubtitle: invoke('getSubtitle'),
  updateWork: invoke('updateWork'),
  syncMetadata: invoke('syncMetadata'),
  batchSyncMetadata: invoke('batchSyncMetadata'),
  previewOrganize: invoke('previewOrganize'),
  organizeWork: invoke('organizeWork'),
  batchOrganize: invoke('batchOrganize'),
  pickMoveRoot: invoke('pickMoveRoot'),
  clearMetadataCache: invoke('clearMetadataCache'),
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
  openDLsite: invoke('openDLsite'),
  openCreatorProfile: invoke('openCreatorProfile'),
  onNavigate: callback => {
    if (typeof callback !== 'function') throw new TypeError('导航回调无效。');
    const listener = (_event, direction) => { if (direction === 'back' || direction === 'forward') callback(direction); };
    ipcRenderer.on('onkyou:navigate', listener);
    return () => ipcRenderer.removeListener('onkyou:navigate', listener);
  },
  windowControl: action => ipcRenderer.send('onkyou:windowControl', action),
}));
