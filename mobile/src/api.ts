import { Capacitor, registerPlugin } from '@capacitor/core';

export interface MobileWork {
  id: string;
  title: string;
  rjId: string | null;
  circle: string;
  cvs: string[];
  tags: string[];
  description: string;
  coverUrl: string | null;
  audioCount: number;
  videoCount: number;
  formats: string[];
  addedAt: string;
  modifiedAt: string;
  favorite: boolean;
  lastPlayedAt?: string;
}
export interface MobilePlaylist { id: string; name: string; workIds: string[] }
export interface LibraryResponse { revision: string | number; works: MobileWork[]; playlists: MobilePlaylist[] }
export interface MobileEntry {
  id: string;
  path: string;
  name: string;
  parent: string;
  type: 'folder' | 'audio' | 'video' | 'image' | 'text' | 'file';
  size: number;
  extension: string;
  url: string | null;
}
export interface Pairing { host: string; port: number; deviceId: string }
export interface PlaybackState {
  workId: string | null;
  entryId: string | null;
  title: string;
  artist: string;
  coverPath: string | null;
  playing: boolean;
  error: string | null;
  positionMs: number;
  durationMs: number;
  index: number;
  count: number;
  repeatMode: number;
  sleepMode?: 'off' | 'timer' | 'track';
  sleepRemainingMs?: number;
}
export interface QueueTrack {
  workId: string;
  entryId: string;
  title: string;
  artist: string;
  coverPath: string | null;
  path: string;
}
export interface SubtitleCue {
  startMs: number;
  endMs: number | null;
  text: string;
}
export interface MobileSubtitleOption {
  id: string;
  path: string;
  name: string;
  parent: string;
  extension: string;
  format: string;
  label: string;
  matched: boolean;
  score: number;
  url: string;
}
export interface TrackSubtitlesResponse {
  trackId: string;
  subtitles: MobileSubtitleOption[];
}
export interface SubtitleContentResponse {
  id: string;
  path: string;
  name: string;
  format: string;
  timed: boolean;
  cues: SubtitleCue[];
}

interface NativeApi {
  setSystemBarBackground(options: { color: string }): Promise<void>;
  scan(): Promise<{ value: string }>;
  pair(options: { qr: string; deviceName: string }): Promise<Pairing>;
  getPairing(): Promise<{ pairing: Pairing | null }>;
  disconnect(): Promise<void>;
  request(options: { path: string }): Promise<{ data: unknown }>;
  image(options: { path: string; revision: string }): Promise<{ fileUri: string }>;
  play(options: { tracks: QueueTrack[]; index: number; revision: string; positionMs?: number }): Promise<void>;
  openVideo(options: { path: string; title: string }): Promise<void>;
  openCreatorProfile(): Promise<void>;
  minimize(): Promise<void>;
  control(options: { action: 'play' | 'pause' | 'next' | 'previous' | 'seek' | 'speed' | 'retry' | 'repeat'; value?: number }): Promise<void>;
  setSleep(options: { mode: 'off' | 'timer' | 'track'; minutes?: number }): Promise<void>;
  getPlayback(): Promise<PlaybackState>;
  addListener(event: 'playback', callback: (state: PlaybackState) => void): Promise<{ remove(): Promise<void> }>;
}

export const native = registerPlugin<NativeApi>('OtohaMobile');

export function validApiPath(path: string): boolean {
  return /^\/v1\/(?:library|works\/[A-Za-z0-9_-]+\/(?:entries|cover|tracks\/[A-Za-z0-9_-]+(?:\/subtitles)?|videos\/[A-Za-z0-9_-]+|images\/[A-Za-z0-9_-]+(?:\/thumb)?|subtitles\/[A-Za-z0-9_-]+))$/.test(path);
}

export async function getJson<T>(path: string): Promise<T> {
  if (!validApiPath(path)) throw new Error('无效的音声库地址');
  return (await native.request({ path })).data as T;
}

export async function getImage(path: string | null, revision: string | number): Promise<string | null> {
  if (!path || !validApiPath(path)) return null;
  return Capacitor.convertFileSrc((await native.image({ path, revision: String(revision) })).fileUri);
}
