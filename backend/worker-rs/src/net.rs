use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::time::Duration;

#[derive(Clone, Copy, Debug, Default)]
pub struct NetPolicy {
    pub allow_private: bool,
    pub demo_external: bool,
}

fn flag(name: &str) -> bool {
    std::env::var(name)
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

impl NetPolicy {
    pub fn from_env() -> NetPolicy {
        NetPolicy {
            allow_private: flag("SWITCHYARD_ALLOW_PRIVATE_HOSTS"),
            demo_external: flag("SWITCHYARD_DEMO_EXTERNAL"),
        }
    }

    pub fn agent(&self, redirects: u32) -> ureq::Agent {
        ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(15))
            .redirects(redirects)
            .resolver(GuardedResolver { policy: *self })
            .build()
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    let shared = o[0] == 100 && (o[1] & 0xc0) == 64;
    let protocol = o[0] == 192 && o[1] == 0 && o[2] == 0;
    let benchmark = o[0] == 198 && (o[1] & 0xfe) == 18;
    let reserved = o[0] >= 240;
    !(o[0] == 0
        || ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        || shared
        || protocol
        || benchmark
        || reserved)
}

fn embedded_v4(ip: Ipv6Addr) -> Option<Ipv4Addr> {
    let s = ip.segments();
    let tail = Ipv4Addr::new(
        (s[6] >> 8) as u8,
        (s[6] & 0xff) as u8,
        (s[7] >> 8) as u8,
        (s[7] & 0xff) as u8,
    );
    let mapped = s[..5] == [0, 0, 0, 0, 0] && s[5] == 0xffff;
    let compatible = s[..6] == [0, 0, 0, 0, 0, 0];
    let nat64 = s[..6] == [0x64, 0xff9b, 0, 0, 0, 0];
    if mapped || compatible || nat64 {
        Some(tail)
    } else {
        None
    }
}

fn is_public_v6(ip: Ipv6Addr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    if let Some(v4) = embedded_v4(ip) {
        return is_public_v4(v4);
    }
    let first = ip.segments()[0];
    let unique_local = (first & 0xfe00) == 0xfc00;
    let link_local = (first & 0xffc0) == 0xfe80;
    let documentation = first == 0x2001 && ip.segments()[1] == 0x0db8;
    !(unique_local || link_local || documentation)
}

pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => is_public_v6(v6),
    }
}

pub fn permitted(
    policy: NetPolicy,
    addrs: Vec<SocketAddr>,
    netloc: &str,
) -> io::Result<Vec<SocketAddr>> {
    if policy.allow_private {
        return Ok(addrs);
    }
    let public: Vec<SocketAddr> = addrs.into_iter().filter(|a| is_public(a.ip())).collect();
    if public.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!(
                "{netloc} is not a public address, and the worker does not call private addresses"
            ),
        ));
    }
    Ok(public)
}

struct GuardedResolver {
    policy: NetPolicy,
}

impl ureq::Resolver for GuardedResolver {
    fn resolve(&self, netloc: &str) -> io::Result<Vec<SocketAddr>> {
        let addrs: Vec<SocketAddr> = netloc.to_socket_addrs()?.collect();
        permitted(self.policy, addrs, netloc)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn public(text: &str) -> bool {
        is_public(text.parse().unwrap())
    }

    #[test]
    fn private_and_special_addresses_are_not_public() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "224.0.0.1",
            "255.255.255.255",
            "198.18.0.1",
            "::1",
            "::",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "64:ff9b::a00:1",
        ] {
            assert!(!public(ip), "{ip} must not be public");
        }
    }

    #[test]
    fn ordinary_addresses_are_public() {
        for ip in [
            "1.1.1.1",
            "8.8.8.8",
            "172.32.0.1",
            "100.128.0.1",
            "2606:4700:4700::1111",
            "::ffff:8.8.8.8",
        ] {
            assert!(public(ip), "{ip} must be public");
        }
    }

    #[test]
    fn the_guard_refuses_a_private_address_and_keeps_a_public_one() {
        let strict = NetPolicy::default();
        let local: SocketAddr = "127.0.0.1:80".parse().unwrap();
        let outside: SocketAddr = "1.1.1.1:443".parse().unwrap();
        assert!(permitted(strict, vec![local], "localhost:80").is_err());
        assert_eq!(
            permitted(strict, vec![local, outside], "x:443").unwrap(),
            vec![outside]
        );
        let open = NetPolicy {
            allow_private: true,
            demo_external: false,
        };
        assert_eq!(
            permitted(open, vec![local], "localhost:80").unwrap(),
            vec![local]
        );
    }

    #[test]
    fn an_agent_with_the_strict_policy_does_not_connect_to_a_local_server() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let err = NetPolicy::default().agent(0).get(&url).call().unwrap_err();
        assert!(err.to_string().contains("not a public address"), "{err}");
    }
}
