import { blockedIPv4, publicIPv6 } from "../out/network-ranges.js";

// OpenShell takes positive CIDRs in allowed_ips. Split IPv4 prefixes only
// where they intersect a special-use allocation. Never resolve in Electron.
const specialV4 = Object.values(blockedIPv4)
  .flat()
  .map((cidr) => {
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

export const publicDestinations = Object.freeze([...publicV4(0, 0), ...publicIPv6]);

export const publicAddressRequired =
  "OpenShell denied the request because the hostname resolved to a non-public IP address.";
