import { useId, useState } from "react";
import { Pencil, Percent } from "lucide-react";
import type { CartLine, Promotion } from "@/core/types/pos-types";
import { formatMoney } from "@/lib/currency";
import { upToOffer } from "@/lib/item-sales";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ActionButton } from "./ActionButton";
import { DiscountPad } from "./DiscountPad";

export function ClearanceCartOffer({
  line,
  offer,
  onChoose,
  discountAllowed,
  onManual,
}: {
  line: CartLine;
  offer?: Promotion;
  onChoose: (choice: NonNullable<CartLine["clearanceChoice"]>) => void;
  discountAllowed: boolean;
  onManual: () => void;
}) {
  const [open, setOpen] = useState(false);
  const limitId = useId();
  const campaign = upToOffer(offer) ? offer?.saleCampaign : undefined;
  const chosen = line.clearanceChoice?.percent ?? 0;
  const manual = line.discount
    ? line.discountType === "percent" ? `${line.discount}% discount` : `${formatMoney(line.discount)} off`
    : null;
  const label = campaign ? (chosen || manual ? "Edit discount" : "Add discount") : manual ?? "Add discount";
  const locked = "Discount locked · supervisor override";
  const manualAction = chosen ? "Extra discount" : "Manual discount";

  return (
    <>
      {offer && (campaign ? (
        <div id={limitId} className="selling-offer-limit">
          <span>Up to {offer.value}%</span>
          <span className="sr-only">, {chosen}% chosen</span>
          {manual && <span className="block text-foreground">{chosen ? "Extra " : ""}{manual}</span>}
        </div>
      ) : <Badge variant="outline">{offer.value}% off applied</Badge>)}
      {!campaign && !discountAllowed ? (
        <Button type="button" variant="link" size="sm" onClick={onManual}
          className="h-auto p-0 text-[11px] text-muted-foreground">
          {locked}
        </Button>
      ) : (
        <ActionButton
          layout="inline"
          variant="outline"
          size="sm"
          type="button"
          {...(campaign && { "aria-label": `${label} for ${line.name}`, "aria-describedby": limitId })}
          onClick={campaign ? () => setOpen(true) : onManual}
          className="numeric h-10 min-h-10 max-w-full shrink-0 justify-center gap-2 px-3 text-[11px]"
          label={label}
          icon={chosen || manual ? <Pencil className="size-4" /> : <Percent className="size-4" />}
        />
      )}
      {open && offer && campaign && (
        <DiscountPad
          open
          onOpenChange={setOpen}
          type="percent"
          percentOnly
          itemName={line.name}
          value={chosen}
          title={`Up to ${offer.value}%`}
          onApply={(percent) =>
            onChoose({ campaignId: offer.id, revision: campaign.revision, percent })
          }
        >
          <Button type="button" variant="outline" className="w-full whitespace-normal"
            onClick={() => { setOpen(false); onManual(); }}>
            {discountAllowed ? (manual ? `Edit ${manualAction.toLowerCase()}` : manualAction) : locked}
          </Button>
        </DiscountPad>
      )}
    </>
  );
}
