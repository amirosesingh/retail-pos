import type { ReactNode } from "react";
import type { Promotion } from "@/core/types/pos-types";
import { formatDate, formatDateTime, posDayKey } from "@/lib/time-zone";
import { Button } from "./ui/button";
import { Switch } from "./ui/switch";

interface Props {
  rule: Promotion;
  now: number;
  details: ReactNode;
  busy: boolean;
  onEdit: () => void;
  onToggle: (enabled: boolean) => void;
  canEnable?: boolean;
  showDates?: boolean;
  showStatus?: boolean;
  invalidAction?: ReactNode;
}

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

export function CampaignListRow({
  rule,
  now,
  details,
  busy,
  onEdit,
  onToggle,
  canEnable = true,
  showDates = true,
  showStatus = true,
  invalidAction,
}: Props) {
  const title = rule.name || "Untitled rule";
  return (
    <article
      aria-label={title}
      className="flex flex-wrap items-center justify-between gap-3 border-t py-3"
    >
      <div className="min-w-0 flex-[1_1_18rem] [overflow-wrap:anywhere]">
        <button
          type="button"
          className="max-w-full text-left font-medium hover:text-primary"
          disabled={busy || rule.focInvalid}
          onClick={onEdit}
        >
          {title}
        </button>
        {details && <div className="text-sm">{details}</div>}
        {showDates && (
          <div className="text-xs text-muted-foreground">
            {campaignSchedule(rule).join(" — ")}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {showStatus && (
          <>
            <span className="text-sm" aria-live="polite">
              {campaignState(rule, now)}
            </span>
            <Switch
              checked={rule.active}
              aria-label={"Enable " + title}
              disabled={busy || rule.focInvalid || (!rule.active && !canEnable)}
              onCheckedChange={onToggle}
            />
          </>
        )}
        {rule.focInvalid ? (
          invalidAction
        ) : (
          <Button type="button" variant="outline" disabled={busy} onClick={onEdit}>
            Edit
          </Button>
        )}
      </div>
    </article>
  );
}
