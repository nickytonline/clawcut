import { blockedIPv4, publicIPv6 } from "../out/network-ranges.js";
import { publicCidrs } from "./public-cidrs.mjs";

export const publicDestinations = Object.freeze(publicCidrs(blockedIPv4, publicIPv6));

export const publicAddressRequired =
  "Request blocked. This site points to a non-public IP address.";
