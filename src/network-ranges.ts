// Shared by the read-only Global settings reference and the OpenShell policy.
// https://www.iana.org/assignments/iana-ipv4-special-registry
export const blockedIPv4 = {
  "This computer": ["127.0.0.0/8"],
  "Private networks": ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"],
  "Shared addresses": ["100.64.0.0/10"],
  "Link-local": ["169.254.0.0/16"],
  "Documentation and testing": [
    "192.0.2.0/24",
    "198.18.0.0/15",
    "198.51.100.0/24",
    "203.0.113.0/24",
  ],
  "Multicast and reserved": [
    "0.0.0.0/8",
    "192.0.0.0/24",
    "192.88.99.0/24",
    "224.0.0.0/4",
    "240.0.0.0/4",
  ],
} as const;

// Selected IPv6 global unicast ranges. Exclude protocol assignments, 6to4
// and documentation. No mapped IPv6 prefix is granted.
// https://www.iana.org/assignments/ipv6-unicast-address-assignments
// https://www.iana.org/assignments/iana-ipv6-special-registry
export const publicIPv6 = [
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
] as const;
