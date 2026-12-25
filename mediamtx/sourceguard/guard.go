// Package sourceguard refuses static source connections to internal addresses.
package sourceguard

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"os"
	"strings"
	"syscall"
)

// AllowFile lists the internal sources an administrator has approved,
// one host or host:port per line. It is replaced whenever the list changes.
var AllowFile = func() string {
	if v := os.Getenv("SOURCE_ALLOW_FILE"); v != "" {
		return v
	}
	return "/tmp/source-allow"
}()

var blocked = func() []netip.Prefix {
	var out []netip.Prefix
	for _, p := range []string{
		"0.0.0.0/8",
		"10.0.0.0/8",
		"100.64.0.0/10",
		"127.0.0.0/8",
		"169.254.0.0/16",
		"172.16.0.0/12",
		"192.0.0.0/24",
		"192.0.2.0/24",
		"192.88.99.0/24",
		"192.168.0.0/16",
		"198.18.0.0/15",
		"198.51.100.0/24",
		"203.0.113.0/24",
		"224.0.0.0/3",
		"::/127",
		"64:ff9b::/96",
		"64:ff9b:1::/48",
		"100::/64",
		"2001::/23",
		"2001:db8::/32",
		"2002::/16",
		"fc00::/7",
		"fe80::/10",
		"fec0::/10",
		"ff00::/8",
	} {
		out = append(out, netip.MustParsePrefix(p))
	}
	return out
}()

// Blocked reports whether an address is not a public unicast address.
func Blocked(ip netip.Addr) bool {
	if !ip.IsValid() {
		return true
	}

	ip = ip.WithZone("").Unmap()

	for _, p := range blocked {
		if p.Contains(ip) {
			return true
		}
	}

	return false
}

func normalizeHost(host string) string {
	host = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))

	if ip, err := netip.ParseAddr(strings.Trim(host, "[]")); err == nil {
		return ip.WithZone("").Unmap().String()
	}

	return host
}

// Allowed reports whether a host:port names an approved internal source.
func Allowed(address string) bool {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return false
	}

	host = normalizeHost(host)
	if host == "" {
		return false
	}

	buf, err := os.ReadFile(AllowFile)
	if err != nil {
		return false
	}

	for _, line := range strings.Split(string(buf), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}

		if _, err = netip.ParseAddr(line); err != nil {
			if ehost, eport, err2 := net.SplitHostPort(line); err2 == nil {
				if normalizeHost(ehost) == host && eport == port {
					return true
				}
				continue
			}
		}

		if normalizeHost(line) == host {
			return true
		}
	}

	return false
}

func check(address string) error {
	ap, err := netip.ParseAddrPort(address)
	if err != nil {
		return fmt.Errorf("source address %q is not permitted: %w", address, err)
	}

	if Blocked(ap.Addr()) {
		return fmt.Errorf("source address %s resolves to a private address", ap.Addr())
	}

	return nil
}

// Control is a net.Dialer Control function that refuses internal addresses.
func Control(_, address string, _ syscall.RawConn) error {
	return check(address)
}

// DialContext mimics net.Dialer.DialContext and refuses internal addresses.
func DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	if Allowed(address) {
		return (&net.Dialer{}).DialContext(ctx, network, address)
	}

	return (&net.Dialer{Control: Control}).DialContext(ctx, network, address)
}

// Resolve resolves a host:port into a single public ip:port.
// An approved internal source is returned as it is.
func Resolve(ctx context.Context, address string) (string, error) {
	if Allowed(address) {
		return address, nil
	}

	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return "", err
	}

	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return "", err
	}

	if len(ips) == 0 {
		return "", fmt.Errorf("source address %q did not resolve", host)
	}

	for _, ip := range ips {
		if Blocked(ip) {
			return "", fmt.Errorf("source address %s resolves to a private address", ip.Unmap())
		}
	}

	return net.JoinHostPort(ips[0].Unmap().String(), port), nil
}
