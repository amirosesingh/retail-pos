import { useState } from "react";
import type { CartLine, Promotion } from "@/core/types/pos-types";
import { upToOffer } from "@/lib/item-sales";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DiscountPad } from "./DiscountPad";

export function ClearanceCartOffer({
  line,
  offer,
  onChoose,
}: {
  line: CartLine;
  offer: Promotion;
  onChoose: (choice: NonNullable<CartLine["clearanceChoice"]>) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!upToOffer(offer)) return <Badge variant="outline">{offer.value}% off applied</Badge>;
  const campaign = offer.saleCampaign!;
  const chosen = line.clearanceChoice?.percent ?? 0;
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-auto max-w-full flex-wrap gap-x-1 gap-y-0 whitespace-normal py-1"
        aria-label={`Choose clearance discount for ${line.name}, up to ${offer.value}% without approval, ${chosen}% chosen`}
        onClick={() => setOpen(true)}
      >
        <span>Up to {offer.value}% off without approval</span>
        <span className="font-normal text-muted-foreground">· {chosen}% chosen</span>
      </Button>
      {open && (
        <DiscountPad
          open
          onOpenChange={setOpen}
          type="percent"
          percentOnly
          value={chosen}
          title={`Choose discount · up to ${offer.value}% without approval`}
          onApply={(percent) =>
            onChoose({ campaignId: offer.id, revision: campaign.revision, percent })
          }
        />
      )}
    </>
  );
}
