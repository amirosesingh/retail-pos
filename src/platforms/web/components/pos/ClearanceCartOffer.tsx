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
        variant="ghost"
        className="selling-offer-limit h-auto max-w-full whitespace-normal text-primary"
        aria-label={`Choose clearance discount for ${line.name}, up to ${offer.value}% without approval, ${chosen}% chosen`}
        onClick={() => setOpen(true)}
      >
        <span>Up to {offer.value}%</span>
      </Button>
      {open && (
        <DiscountPad
          open
          onOpenChange={setOpen}
          type="percent"
          percentOnly
          value={chosen}
          title={`Up to ${offer.value}%`}
          onApply={(percent) =>
            onChoose({ campaignId: offer.id, revision: campaign.revision, percent })
          }
        />
      )}
    </>
  );
}
