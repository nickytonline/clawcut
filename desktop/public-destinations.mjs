// OpenShell takes positive CIDRs in allowed_ips. Split IPv4 prefixes only
// where they intersect a special-use allocation. Never resolve in Electron.
// https://www.iana.org/assignments/iana-ipv4-special-registry
const specialV4 = [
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
  "224.0.0.0/4",
  "240.0.0.0/4",
].map((cidr) => {
  const [ip, prefix] = cidr.split("/");
  const start = Buffer.from(ip.split(".").map(Number)).readUInt32BE();
  return { start, end: start + 2 ** (32 - Number(prefix)) };
});

function publicV4(start, prefix) {
  const size = 2 ** (32 - prefix);
  const end = start + size;
  if (specialV4.some((range) => range.start <= start && end <= range.end)) {
    return [];
  }
  if (specialV4.some((range) => range.start < end && start < range.end)) {
    return [...publicV4(start, prefix + 1), ...publicV4(start + size / 2, prefix + 1)];
  }
  const address = Buffer.alloc(4);
  address.writeUInt32BE(start);
  return [address.join(".") + "/" + prefix];
}

// Allocated IPv6 global unicast only. Exclude protocol assignments, 6to4
// and documentation. No mapped IPv6 prefix is granted.
// https://www.iana.org/assignments/ipv6-unicast-address-assignments
// https://www.iana.org/assignments/iana-ipv6-special-registry
export const publicDestinations = Object.freeze([
  ...publicV4(0, 0),
  "2001:200::/23",
  "2001:400::/22",
  "2001:800::/22",
  // Split 2001:c00::/22 around 2001:db8::/32.
  "2001:c00::/24",
  "2001:d00::/25",
  "2001:d80::/27",
  "2001:da0::/28",
  "2001:db0::/29",
  "2001:db9::/32",
  "2001:dba::/31",
  "2001:dbc::/30",
  "2001:dc0::/26",
  "2001:e00::/23",
  "2001:1200::/23",
  "2001:1400::/22",
  "2001:1800::/21",
  "2001:2000::/19",
  "2001:4000::/19",
  "2001:8000::/18",
  "2003::/18",
  "2400::/11",
  "2600::/12",
  "2610::/23",
  "2620::/23",
  "2630::/12",
  "2800::/12",
  "2a00::/11",
  "2c00::/12",
]);

export const publicAddressRequired =
  "OpenShell denied the request because the hostname resolved to a non-public IP address.";
