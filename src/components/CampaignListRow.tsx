import type { ReactNode } from "react";
import type { Promotion } from "@/core/types/pos-types";
import { campaignState, campaignSchedule } from "@/lib/campaign-display";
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
