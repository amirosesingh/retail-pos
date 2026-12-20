import { RELEASE_CHANNEL } from "./release-channel";

export const DOMAIN_HEALTH_PATH = "/.well-known/retail-pos-health";
export const DOMAIN_HEALTH_HEADER = "X-Retail-POS-Health";
export const DOMAIN_HEALTH_VALUE = `v1-${RELEASE_CHANNEL}`;

/** Beta links never change the production domains stored in shared settings. */
export function releasePublicHosts<T extends { member: string; redeem: string }>(hosts: T): T {
  return RELEASE_CHANNEL === "beta" ? {
    ...hosts,
    member: "beta-member.luckycharmsdnbhd.com",
    redeem: "beta-redeem.luckycharmsdnbhd.com",
  } : hosts;
}
