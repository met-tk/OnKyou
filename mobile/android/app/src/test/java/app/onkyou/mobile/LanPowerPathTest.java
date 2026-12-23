package app.onkyou.mobile;

import org.junit.Test;

import java.io.EOFException;
import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;

import javax.net.ssl.SSLHandshakeException;

import static org.junit.Assert.*;

public class LanPowerPathTest {
    @Test public void acceptsValidPowerApiPathsOnly() {
        assertTrue(LanClient.validPath("/v1/power/status"));
        assertTrue(LanClient.validPath("/v1/power/shutdown"));
        assertTrue(LanClient.validPath("/v1/power/cancel"));

        assertFalse(LanClient.validPath("/v1/power"));
        assertFalse(LanClient.validPath("/v1/power/"));
        assertFalse(LanClient.validPath("/v1/power/reboot"));
        assertFalse(LanClient.validPath("/v1/power/shutdown?delay=0"));
        assertFalse(LanClient.validPath("/v1/power/shutdown/../library"));
        assertFalse(LanClient.validPath("/v1/power/status/extra"));
        assertFalse(LanClient.validPath(null));
    }

    @Test public void acceptsValidMediaStreamPathsOnly() {
        assertTrue(LanClient.validMediaStreamPath("/v1/works/abc123/tracks/def456"));
        assertTrue(LanClient.validMediaStreamPath("/v1/works/abc123/videos/def456"));

        assertFalse(LanClient.validMediaStreamPath("/v1/library"));
        assertFalse(LanClient.validMediaStreamPath("/v1/power/shutdown"));
        assertFalse(LanClient.validMediaStreamPath("/v1/works/abc123/tracks/def456/subtitles"));
        assertFalse(LanClient.validMediaStreamPath("/v1/works/abc123/cover"));
        assertFalse(LanClient.validMediaStreamPath("/v1/works/abc123/images/def456"));
        assertFalse(LanClient.validMediaStreamPath(null));
    }

    @Test public void filtersVirtualInterfacesForUdpDiscovery() {
        assertTrue(LanClient.isVirtualInterfaceName("tun0"));
        assertTrue(LanClient.isVirtualInterfaceName("utun3"));
        assertTrue(LanClient.isVirtualInterfaceName("wg0"));
        assertTrue(LanClient.isVirtualInterfaceName("ppp0"));
        assertTrue(LanClient.isVirtualInterfaceName("clash-vpn"));
        assertTrue(LanClient.isVirtualInterfaceName("docker0"));

        assertFalse(LanClient.isVirtualInterfaceName("wlan0"));
        assertFalse(LanClient.isVirtualInterfaceName("eth0"));
        assertFalse(LanClient.isVirtualInterfaceName(null));
    }

    @Test public void describesNetworkFailuresWithoutLeakingRawDetails() {
        assertEquals("连接电脑超时", LanClient.describeFailure(new SocketTimeoutException("timeout")));
        assertEquals("连接被拒绝或电脑未开启后台同步", LanClient.describeFailure(new ConnectException("refused")));
        assertEquals("局域网路由不可达", LanClient.describeFailure(new NoRouteToHostException("no route")));
        assertEquals("无法解析电脑地址", LanClient.describeFailure(new UnknownHostException("unknown")));
        assertEquals("电脑安全证书校验失败，请重新扫码配对", LanClient.describeFailure(new SSLHandshakeException("cert")));
        assertEquals("网络连接被提前中断", LanClient.describeFailure(new EOFException("eof")));
        assertEquals("后台网络被系统限制", LanClient.describeFailure(new SocketException("sendto failed: EPERM")));
        assertEquals("网络连接中断", LanClient.describeFailure(new SocketException("Connection reset")));
        assertEquals("网络连接异常", LanClient.describeFailure(null));
    }
}
