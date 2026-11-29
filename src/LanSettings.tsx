import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Laptop2, QrCode as QrIcon, RefreshCw, ShieldCheck, Smartphone, Wifi, WifiOff } from 'lucide-react';
import type { LanDevice, LanHost, LanPairing, LanStatus, LibraryAPI } from './types';
import SelectMenu from './SelectMenu';
import './lan-settings.css';

const offline: LanStatus = { active: false, host: null, port: null, fingerprint: null, deviceCount: 0 };

export default function LanSettings({ api, notify }: { api: LibraryAPI | null; notify: (message: string) => void }) {
  const [hosts, setHosts] = useState<LanHost[]>([]);
  const [host, setHost] = useState('auto');
  const [status, setStatus] = useState<LanStatus>(offline);
  const [devices, setDevices] = useState<LanDevice[]>([]);
  const [pairing, setPairing] = useState<LanPairing | null>(null);
  const [qr, setQr] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!api?.getLanStatus) return;
    try {
      const [nextStatus, nextHosts, nextDevices] = await Promise.all([api.getLanStatus(), api.getLanHosts(), api.listLanDevices()]);
      setStatus(nextStatus);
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
      notify('手机访问已开启。关闭主窗口后会继续在托盘运行。');
    } catch (cause) { setError((cause as Error).message || '无法开启手机访问。'); }
    finally { setWorking(false); }
  };

  const stop = async () => {
    if (!api?.stopLan) return;
    setWorking(true);
    try {
      setStatus(await api.stopLan());
      setPairing(null);
      setQr('');
      await refresh();
      notify('手机访问已停止。');
    } catch (cause) { setError((cause as Error).message || '无法停止手机访问。'); }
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

  const supported = !!api?.getLanStatus;
  return <section className="page-section lan-page">
    <div className="section-heading"><div><h1>手机收听</h1></div></div>
    <div className={`lan-hero ${status.active ? 'is-active' : ''}`}>
      <span className="lan-hero-icon">{status.active ? <Wifi size={25} /> : <WifiOff size={25} />}</span>
      <div><strong>{status.active ? '手机访问已开启' : '尚未开启手机访问'}</strong><p>{status.active ? (status.host ? `正在 ${status.host}:${status.port} 提供只读音声库` : '正在等待局域网连接恢复…') : '开启后，手机可扫码连接并直接收听。可在偏好设置中启用开机常驻同步。'}</p></div>
      <span className="lan-state"><span />{status.active ? '运行中' : '已关闭'}</span>
    </div>
    {error && <p className="lan-error" role="alert">{error}</p>}
    <div className="lan-grid">
      <div className="lan-card">
        <div className="lan-card-head"><Laptop2 size={20} /><div><h2>电脑服务</h2></div></div>
        <div className="lan-field"><span>连接网络</span>
          <SelectMenu label="连接网络" value={host} onChange={setHost} disabled={working || status.active || !supported} options={[{ value: 'auto', label: '自动适应局域网（推荐）' }, ...hosts.map(item => ({ value: item.address, label: `${item.name} · ${item.address}` }))]} />
        </div>
        <p className="lan-help">默认「自动适应局域网」会在电脑更换 Wi-Fi 或重新分配内网 IP 时保持已配对手机不断连；如需固定某张网卡，也可手动选择。可在「偏好设置」开启开机常驻同步。</p>
        <button className={status.active ? 'button lan-stop' : 'button button-primary lan-start'} onClick={() => void (status.active ? stop() : start())} disabled={working || !supported || (!status.active && !host)}>
          {status.active ? <WifiOff size={16} /> : <Wifi size={16} />}{status.active ? '停止手机访问' : '开启手机访问'}
        </button>
      </div>
      <div className="lan-card lan-pair-card">
        <div className="lan-card-head"><QrIcon size={20} /><div><h2>配对手机</h2><p>用音羽 Android 版扫描二维码。</p></div></div>
        {status.active && qr && pairing ? <div className="lan-pair-content"><div className="lan-qr"><img src={qr} alt="手机配对二维码" /></div><div><p>仅在本次配对有效</p><strong className="lan-code">{pairing.code}</strong><small>有效至 {new Date(pairing.expiresAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</small><button className="text-button" onClick={() => void makePairing()} disabled={working}><RefreshCw size={14} />换一个配对码</button></div></div> : <div className="lan-pair-empty"><Smartphone size={35} /><p>{status.active ? '准备好手机，生成一次性配对码。' : '先开启电脑服务，再连接手机。'}</p>{status.active && <button className="button" onClick={() => void makePairing()} disabled={working}><QrIcon size={16} />生成配对码</button>}</div>}
      </div>
    </div>
    <div className="lan-devices-heading"><div><h2>已配对设备</h2><p>设备只能浏览和收听，无法改动电脑中的作品、收藏或播放列表。</p></div><ShieldCheck size={18} /></div>
    <div className="lan-devices">{devices.length ? devices.map(device => <div className="lan-device" key={device.id}><Smartphone size={19} /><div><strong>{device.name}</strong><span>配对于 {new Date(device.pairedAt).toLocaleString('zh-CN')}</span></div><button className="text-button" onClick={() => void revoke(device.id)} disabled={working}>撤销访问</button></div>) : <div className="lan-no-devices">还没有配对的手机。</div>}</div>
    <p className="lan-footer">关闭主窗口时，服务会留在系统托盘。托盘菜单可重新打开音羽、停止手机访问或真正退出。首次连接若被 Windows 防火墙拦截，只允许专用网络访问即可。</p>
  </section>;
}
