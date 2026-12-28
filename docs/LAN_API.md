# 音境（おんきょう / OnKyou）局域网 API v1

此接口可在电脑端手动开启「手机访问」，或在「偏好设置」启用「开机常驻同步服务」后监听指定内网 IPv4 地址或 `auto`（自适应当前局域网，默认端口 `38271`）。地址列表可能包含 VPN 或虚拟网卡，应选择与手机同网段且可信的 Wi-Fi/以太网地址。所有连接使用 HTTPS；扫码配对前，手机必须核对服务器证书 DER 的 SHA-256 指纹。服务不提供跨域浏览器访问，也不接受任意文件路径。

## 配对

电脑的 `createPairing()` 返回二维码内容：

```text
onkyou://pair?host=192.168.1.2&port=38271&fingerprint=<64 位小写十六进制>&code=<8 位数字>
```

二维码中的配对码五分钟有效，只能使用一次。手机向固定证书指纹的 `https://<host>:<port>/v1/pair` 发送：

```http
POST /v1/pair
Content-Type: application/json

{"code":"12345678","deviceName":"我的 Android 手机"}
```

成功返回 `{"deviceId":"<UUID>","token":"<设备专属随机令牌>"}`。手机安全保存 `host`、`port`、`fingerprint`、`deviceId` 和 `token`。电脑端证书身份与已配对设备列表在 `data/lan/` 持久保存，重启、切换网络或电脑内网 IP 变更后均不会清空旧设备授权；仅主动撤销设备授权时失效，手机无需重复扫码。

## 局域网无感重连（UDP 发现）

电脑端同步服务运行期间默认在同网段监听 UDP 端口 `38272`。当已配对手机检测到电脑地址不可达（例如电脑切换网卡或路由器重新分配内网 IP）时，可发送：

```json
{"type":"onkyou-discover","fingerprint":"<配对时记录的 64 位 SHA-256 指纹>"}
```

服务端仅响应来自内网 IPv4 且指纹与当前证书完全一致（常时间比对）的请求，并返回 `{"type":"onkyou-here","host":"<同网段本机 IPv4>","port":38271,"fingerprint":"<64 位 SHA-256 指纹>"}`。手机在更新地址前仍需通过该新地址完成一次固定证书指纹与 Bearer Token 校验的 HTTPS 请求。

## 只读请求

除配对外，每次请求都需携带 `Authorization: Bearer <token>`。令牌不能放入 URL，封面和音轨请求同样需要该请求头。

| 请求 | 返回 |
| --- | --- |
| `GET /v1/library` | `{revision, works, playlists}`；支持 `If-None-Match`，未变化返回 `304`。 |
| `GET /v1/works/:workId/entries` | `{entries}`，路径仅为作品内部相对路径。 |
| `GET` 或 `HEAD /v1/works/:workId/cover` | 当前封面，可复用桌面缩略图。 |
| `GET` 或 `HEAD /v1/works/:workId/tracks/:entryId` | 音轨原文件，支持单段 `Range`、`206`、`416`。 |
| `GET` 或 `HEAD /v1/works/:workId/videos/:entryId` | 已索引的视频原文件，支持单段 `Range`、`206`、`416`。 |
| `GET /v1/video-capabilities` | 返回 `smooth` 数组，值来自 `480p`、`720p`、`1080p`、`1080p60`、`1440p`、`2160p`。缺少转码工具时返回空数组和 `reason: "tools-unavailable"`。 |
| `GET /v1/works/:workId/videos/:entryId/smooth/:preset/index.m3u8` | 指定画质的 HLS 点播清单，按播放位置生成分片。兼容 1.0.28 的 720p 地址省略 `:preset/`。 |
| `GET /v1/works/:workId/videos/:entryId/smooth/:preset/:number.ts` | 从零开始编号的 MPEG-TS 分片。沿用清单的授权和路径，支持单段 `Range`。 |
| `GET` 或 `HEAD /v1/works/:workId/images/:entryId` | 已索引的作品图片。 |
| `GET` 或 `HEAD /v1/works/:workId/images/:entryId/thumb` | 已索引作品图片的缩略图（用于移动端图片浏览）。 |
| `GET /v1/works/:workId/tracks/:entryId/subtitles` | 当前音轨匹配及作品内可用的字幕列表（`matched`、`score`、`label`、`url` 等）。 |
| `GET /v1/works/:workId/subtitles/:entryId` | 已索引的字幕文件解析内容（`{id, path, name, format, timed, cues}`，限制 1 MB 以内）。 |

`works` 的每项仅包含 `id`、`title`、`rjId`、`circle`、`cvs`、`tags`、`description`、`coverUrl`、`audioCount`、`videoCount`、`formats`、`addedAt`、`modifiedAt`、`favorite`、可选的 `lastPlayedAt` 与 `metadataStatus`。`coverUrl` 为站内相对 URL 或 `null`。`playlists` 的每项包含 `id`、`name`、`workIds`、`createdAt`、`updatedAt`。

`entries` 的每项是 `{id,path,name,parent,type,size,extension,url}`。`path` 和 `parent` 是作品内部相对路径，用于呈现真实文件夹层级；音轨、视频和图片有相对 `url`。`id` 是稳定的 24 位十六进制索引，不能从中还原电脑文件路径。视频使用与音轨相同的设备授权和证书指纹校验，不接受客户端提交的任意文件路径。

首版不提供 LAN 写入接口。电脑端可在本地 UI 中撤销设备；撤销后该设备的后续请求返回 `401`。停止服务会关闭当前媒体连接并释放监听端口。电脑源文件不会因手机浏览或播放而移动、重命名或删除。
