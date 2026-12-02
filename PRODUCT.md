# 音境 · おんきょう / OnKyou

<!-- impeccable:product-schema 1 -->

## Platform
Windows desktop and Android client

Windows desktop application with an Electron shell, local filesystem access and a React interface. The Android client supports both standalone local folder audio libraries via SAF and local network connection for browsing and streaming from desktop.

## Stack
Implementation decision: Electron + React + TypeScript. The user requested a Windows app and delegated implementation. All dependencies and build artifacts are project scoped; no global installation or registry modifications.

## Users
Listeners who have downloaded doujin audio from DLsite and want to organize and listen to their local collection.

## Product Purpose
Import one or more local folders, browse works by cover, inspect their real file structure and listen in an elegant audio-focused interface.

## Capabilities and Constraints
Local files remain untouched. Covers come from local images, optional public DLsite metadata lookup or user-selected images. Playback, favorites, virtual playlists and library state persist locally. Playlists store work indexes and never move source audio. Public metadata endpoints are not guaranteed. This is not a downloader.

## Evidence on Hand
The user supplied `用户提供的本地音声目录` for read-only validation. The previous release indexed 76 works and 3970 tracks, with local covers for 66 works.

## Open Decisions and Assumptions
The user confirmed a dark, quiet interface that puts cover artwork first, suitable for night listening. The default is soft dark pink, with five alternative dark and light palettes on both clients. They supplied a local library for read-only validation. Chinese UI and a portable Windows x64 build are implementation choices.
