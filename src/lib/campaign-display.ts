import type { Promotion } from "@/core/types/pos-types";
import { formatDate, formatDateTime, posDayKey } from "@/lib/time-zone";

export function campaignState(rule: Promotion, now: number) {
  if (rule.focInvalid) return "Needs review";
  if (!rule.active) return "Paused";
  const campaign = rule.saleCampaign;
  if (campaign) {
    if (campaign.endsAt && Date.parse(campaign.endsAt) <= now) return "Ended";
    if (campaign.startsAt && Date.parse(campaign.startsAt) > now) return "Scheduled";
  } else {
    // Promotion dates include the entire end day in the POS time zone.
    const today = posDayKey(now);
    if (rule.endDate && rule.endDate < today) return "Ended";
    if (rule.startDate && rule.startDate > today) return "Scheduled";
  }
  return "Active";
}

export function campaignSchedule(rule: Promotion) {
  const campaign=rule.saleCampaign;
  const start=campaign?campaign.startsAt:rule.startDate;
  const end=campaign?campaign.endsAt:rule.endDate;
  const display=campaign?formatDateTime:formatDate;
  return [start?display(start):"Immediate start",end?display(end):"No end time"];
}
