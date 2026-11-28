import type { Library, Settings } from './types';

export const defaultSettings: Settings = { volume: .7, playbackRate: 1, repeat: 'off', shuffle: false, playback: null, theme: 'dark-pink', libraryZoom: 1 };
export const emptyLibrary: Library = { roots: [], works: [], playlists: [], warnings: [], settings: defaultSettings };
