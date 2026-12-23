import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Laptop2, Power, QrCode as QrIcon, RefreshCw, Settings2, ShieldCheck, Smartphone, Wifi, WifiOff } from 'lucide-react';
import type { LanDevice, LanHost, LanPairing, LanStatus, LibraryAPI, RemotePowerStatus } from './types';
import SelectMenu from './SelectMenu';
import './lan-settings.css';

const offline: LanStatus = { active: false, host: null, port: null, fingerprint: null, deviceCount: 0 };

export default function LanSettings({ api, notify, onOpenSettings }: { api: LibraryAPI | null; notify: (message: string) => void; onOpenSettings: () => void }) {
  const [hosts, setHosts] = useState<LanHost[]>([]);
  const [host, setHost] = useState('auto');
  const [status, setStatus] = useState<LanStatus>(offline);
  const [powerStatus, setPowerStatus] = useState<RemotePowerStatus | null>(null);
  const [devices, setDevices] = useState<LanDevice[]>([]);
  const [pairing, setPairing] = useState<LanPairing | null>(null);
  const [qr, setQr] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!api?.getLanStatus) return;
    try {
      const [nextStatus, nextHosts, nextDevices, nextBg] = await Promise.all([
        api.getLanStatus(),
        api.getLanHosts(),
        api.listLanDevices(),
        api.getBackgroundSyncStatus ? api.getBackgroundSyncStatus().catch(() => null) : Promise.resolve(null),
      ]);
      setStatus(nextStatus);
      setPowerStatus(nextBg?.powerStatus ?? null);
      setHosts(nextHosts);
      setHost(previous => nextStatus.active
        ? (nextStatus.mode === 'auto' ? 'auto' : nextStatus.host || 'auto')
        : (previous || 'auto'));
      setDevices(nextDevices);
      if (!nextStatus.active) { setPairing(null); setQr(''); }
      setError('');
    } catch (cause) { setError((cause as Error).message || '无法读取手机访问状态。'); }
  }, [api]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const makePairing = async () => {
    if (!api?.createLanPairing) return;
    setWorking(true);
    try {
      const next = await api.createLanPairing();
      const image = await QRCode.toDataURL(next.url, {
        width: 256, margin: 2, errorCorrectionLevel: 'M',
        color: { dark: '#201720', light: '#ffffff' },
      });
      setPairing(next);
      setQr(image);
      setError('');
    } catch (cause) { setError((cause as Error).message || '无法生成配对码。'); }
    finally { setWorking(false); }
  };

  const start = async () => {
    if (!api?.startLan || !host) return;
    setWorking(true);
    try {
      setStatus(await api.startLan(host));
      await makePairing();
      await refresh();
      notify('手机同步已开启，将在后台独立运行，退出音境后不会中断。');
    } catch (cause) { setError((cause as Error).message || '无法开启手机同步。'); }
    finally { setWorking(false); }
  };

  const changeHost = async (nextHost: string) => {
    setHost(nextHost);
    if (!status.active || !api?.startLan || nextHost === host) return;
    setWorking(true);
    try {
      setStatus(await api.startLan(nextHost));
      if (pairing) await makePairing();
      await refresh();
      notify('已切换监听网络，服务继续在后台运行。');
    } catch (cause) { setError((cause as Error).message || '无法切换监听网络。'); }
    finally { setWorking(false); }
  };

  const revoke = async (id: string) => {
    if (!api?.revokeLanDevice) return;
    setWorking(true);
    try {
      await api.revokeLanDevice(id);
      await refresh();
      notify('已撤销该设备的访问权限。');
    } catch (cause) { setError((cause as Error).message || '无法撤销设备。'); }
    finally { setWorking(false); }
  };

  const cancelShutdown = async () => {
    if (!api?.cancelRemoteShutdown) return;
    setWorking(true);
    try {
      const next = await api.cancelRemoteShutdown();
      setPowerStatus(next.powerStatus ?? null);
      notify('已取消计划中的远程关机。');
    } catch (cause) { setError((cause as Error).message || '无法取消关机计划。'); }
    finally { setWorking(false); }
  };

  const supported = !!api?.getLanStatus;
  return <section className="page-section lan-page">
    <div className="section-heading"><div><h1>手机收听</h1></div></div>
    <div className={`lan-hero ${status.active ? 'is-active' : ''}`}>
      <span className="lan-hero-icon">{status.active ? <Wifi size={25} /> : <WifiOff size={25} />}</span>
      <div><strong>{status.active ? '手机同步服务运行中' : '尚未开启手机同步'}</strong><p>{status.active ? (status.host ? `正在 ${status.host}:${status.port} 后台独立运行，退出音境后手机仍可连接` : '后台服务已启动，正在等待局域网连接恢复…') : '开启后，服务将在后台独立运行，手机扫码即可连接并直接收听。'}</p></div>
      <span className="lan-state"><span />{status.active ? '运行中' : '已关闭'}</span>
    </div>
    {error && <p className="lan-error" role="alert">{error}</p>}
    {powerStatus?.pending && (
      <div className="lan-power-banner" role="status">
        <Power size={17} />
        <div>
          <strong>正在等待远程关机</strong>
          <p>已收到{powerStatus.requestedBy ? `「${powerStatus.requestedBy}」` : '手机'}发送的关机指令，约 {powerStatus.remainingSec} 秒后关机。</p>
        </div>
        <button type="button" className="button danger" onClick={() => void cancelShutdown()} disabled={working}>取消关机</button>
      </div>
    )}
    <div className="lan-grid">
      <div className="lan-card">
        <div className="lan-card-head"><Laptop2 size={20} /><div><h2>电脑服务</h2></div></div>
        <div className="lan-field"><span>连接网络</span>
          <SelectMenu label="连接网络" value={host} onChange={value => void changeHost(value)} disabled={working || !supported} options={[{ value: 'auto', label: '自动适应局域网（推荐）' }, ...hosts.map(item => ({ value: item.address, label: `${item.name} · ${item.address}` }))]} />
        </div>
        <p className="lan-help">{status.active ? '同步服务已在后台独立运行，退出音境不会中断手机连接。如需关闭同步服务，请前往「偏好设置」操作。' : '默认「自动适应局域网」会在电脑更换 Wi-Fi 或重新分配内网 IP 时保持已配对手机不断连；开启后退出软件仍会保持后台运行。'}</p>
        {status.active ? (
          <button type="button" className="button lan-settings-btn" onClick={onOpenSettings}>
            <Settings2 size={16} />前往偏好设置关闭服务
          </button>
        ) : (
          <button className="button button-primary lan-start" onClick={() => void start()} disabled={working || !supported || !host}>
            <Wifi size={16} />开启手机同步
          </button>
        )}
      </div>
      <div className="lan-card lan-pair-card">
        <div className="lan-card-head"><QrIcon size={20} /><div><h2>配对手机</h2><p>用音境 Android 版扫描二维码。</p></div></div>
        {status.active && qr && pairing ? <div className="lan-pair-content"><div className="lan-qr"><img src={qr} alt="手机配对二维码" /></div><div><p>仅在本次配对有效</p><strong className="lan-code">{pairing.code}</strong><small>有效至 {new Date(pairing.expiresAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</small><button className="text-button" onClick={() => void makePairing()} disabled={working}><RefreshCw size={14} />换一个配对码</button></div></div> : <div className="lan-pair-empty"><Smartphone size={35} /><p>{status.active ? '准备好手机，生成一次性配对码。' : '先开启电脑服务，再连接手机。'}</p>{status.active && <button className="button" onClick={() => void makePairing()} disabled={working}><QrIcon size={16} />生成配对码</button>}</div>}
      </div>
    </div>
    <div className="lan-devices-heading"><div><h2>已配对设备</h2><p>{powerStatus?.enabled ? `已开启远程关机权限：已配对设备可在定时结束后通知本机延迟 ${powerStatus.delaySec} 秒关机。` : '已配对设备可浏览、收听与管理播放列表；远程关机默认关闭，可在「偏好设置 - 手机同步」中开启。'}</p></div><ShieldCheck size={18} /></div>
    <div className="lan-devices">{devices.length ? devices.map(device => <div className="lan-device" key={device.id}><Smartphone size={19} /><div><strong>{device.name}</strong><span>配对于 {new Date(device.pairedAt).toLocaleString('zh-CN')}</span></div><button className="text-button" onClick={() => void revoke(device.id)} disabled={working}>撤销访问</button></div>) : <div className="lan-no-devices">还没有配对的手机。</div>}</div>
    <p className="lan-footer">退出音境后，同步服务仍会在后台继续运行；仅在「偏好设置 - 手机同步」中关闭后才会停止。首次连接若被 Windows 防火墙拦截，只允许专用网络访问即可。</p>
  </section>;
}
