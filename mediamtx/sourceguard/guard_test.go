package sourceguard

import (
	"context"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func allow(t *testing.T, lines ...string) {
	prev := AllowFile
	AllowFile = filepath.Join(t.TempDir(), "allow")
	t.Cleanup(func() { AllowFile = prev })

	if lines != nil {
		if err := os.WriteFile(AllowFile, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestAllowed(t *testing.T) {
	allow(t)
	if Allowed("10.0.0.5:554") {
		t.Error("nothing is allowed without a list")
	}

	allow(t, "Camera.Internal", "10.0.0.5:554", "fd00::5", "[fd00::6]:8554", "")

	for _, addr := range []string{
		"camera.internal:554", "CAMERA.internal.:8554", "10.0.0.5:554",
		"[::ffff:10.0.0.5]:554", "[fd00::5]:554", "[fd00::6]:8554",
	} {
		if !Allowed(addr) {
			t.Errorf("%s should be allowed", addr)
		}
	}

	for _, addr := range []string{
		"10.0.0.5:8554", "10.0.0.6:554", "other.internal:554", "[fd00::6]:554",
		"xcamera.internal:554", "camera.internal", ":554", "",
	} {
		if Allowed(addr) {
			t.Errorf("%s should not be allowed", addr)
		}
	}
}

func TestDialContextAllowed(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	allow(t, ln.Addr().String())

	conn, err := DialContext(context.Background(), "tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	conn.Close()

	out, err := Resolve(context.Background(), ln.Addr().String())
	if err != nil || out != ln.Addr().String() {
		t.Errorf("unexpected result: %q %v", out, err)
	}
}

func TestBlocked(t *testing.T) {
	for _, ip := range []string{
		"127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
		"169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
		"::1", "::", "::ffff:10.0.0.1", "::ffff:127.0.0.1", "fe80::1", "fd00::1",
		"64:ff9b::a00:1", "2002:a00:1::1", "ff02::1", "fe80::1%eth0",
	} {
		if !Blocked(netip.MustParseAddr(ip)) {
			t.Errorf("%s should be blocked", ip)
		}
	}

	for _, ip := range []string{
		"8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.0.1",
		"::ffff:8.8.8.8", "2606:4700:4700::1111", "2a00:1450::1",
	} {
		if Blocked(netip.MustParseAddr(ip)) {
			t.Errorf("%s should not be blocked", ip)
		}
	}

	if !Blocked(netip.Addr{}) {
		t.Error("invalid address should be blocked")
	}
}

func TestDialContext(t *testing.T) {
	allow(t)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	for _, addr := range []string{ln.Addr().String(), "localhost:" + strings.Split(ln.Addr().String(), ":")[1]} {
		conn, err := DialContext(context.Background(), "tcp", addr)
		if err == nil {
			conn.Close()
			t.Fatalf("dial to %s should be refused", addr)
		}
		if !strings.Contains(err.Error(), "private address") {
			t.Fatalf("unexpected error: %v", err)
		}
	}
}

func TestResolve(t *testing.T) {
	allow(t)

	if _, err := Resolve(context.Background(), "localhost:8890"); err == nil {
		t.Error("localhost should be refused")
	}

	if _, err := Resolve(context.Background(), "10.0.0.1:8890"); err == nil {
		t.Error("10.0.0.1 should be refused")
	}

	out, err := Resolve(context.Background(), "8.8.8.8:8890")
	if err != nil || out != "8.8.8.8:8890" {
		t.Errorf("unexpected result: %q %v", out, err)
	}

	out, err = Resolve(context.Background(), "[2606:4700:4700::1111]:8890")
	if err != nil || out != "[2606:4700:4700::1111]:8890" {
		t.Errorf("unexpected result: %q %v", out, err)
	}
}
