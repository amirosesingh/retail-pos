import { useMemo, useState } from "react";
import type { Product, Promotion } from "@/core/types/pos-types";
import { giftCount } from "@/lib/promotion-gifts";
import { keepExistingMarketingOption } from "@/lib/marketing-catalogue";
import { money } from "@/lib/pos-store";
import { ThemedSelect } from "@/platforms/web/components/pos/ThemedSelect";
import { Input } from "./ui/input";

interface GiftEditorProps {
  rule: Promotion;
  original?: Promotion;
  catalogue: Product[];
  onChange: (next: Promotion) => void;
}

export function PromotionGiftEditor({ rule, original, catalogue, onChange }: GiftEditorProps) {
  const buy = rule.focPurchase;
  const [trial, setTrial] = useState(String((buy?.quantity ?? 2) * 2));
  const options = useMemo(
    () =>
      catalogue.map((p) => ({
        value: p.id,
        label: [p.name, p.barcode, p.sku, money(p.price)].filter(Boolean).join(" · "),
      })),
    [catalogue],
  );
  const productPicker = (free: boolean) => {
    const id = free ? rule.focProductId : buy?.productId;
    const previous = free ? original?.focProductId : original?.focPurchase?.productId;
    const title = free ? "Free product" : "Qualifying product";
    return (
      <div className="min-w-0 space-y-1">
        <span className="text-sm font-medium">{title}</span>
        <ThemedSelect
          ariaLabel={title}
          placeholder="Select a product…"
          value={id ?? ""}
          onChange={(productId) =>
            onChange(
              free
                ? { ...rule, focProductId: productId }
                : { ...rule, focPurchase: { ...buy!, productId } },
            )
          }
          options={keepExistingMarketingOption(options, id, previous, "product")}
        />
      </div>
    );
  };
  const name = catalogue.find((p) => p.id === rule.focProductId)?.name;
  const count = giftCount(rule, Number(trial));
  const valid = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
  return (
    <section className="col-span-2 min-w-0 space-y-4">
      <h2>Free item (FOC)</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>
          Gift condition
          <select
            value={buy ? "product" : "spend"}
            onChange={(e) =>
              onChange({
                ...rule,
                focPurchase:
                  e.target.value === "product"
                    ? { productId: "", quantity: 2, repeat: false }
                    : undefined,
                minBill: e.target.value === "spend" ? 100 : 0,
              })
            }
          >
            <option value="product">Buy an item</option>
            <option value="spend">Minimum bill</option>
          </select>
        </label>
        {buy ? (
          <label>
            Apply offer
            <select
              value={buy.repeat ? "repeat" : "once"}
              onChange={(e) =>
                onChange({ ...rule, focPurchase: { ...buy, repeat: e.target.value === "repeat" } })
              }
            >
              <option value="once">Once per bill</option>
              <option value="repeat">Every complete set</option>
            </select>
          </label>
        ) : (
          <label>
            Minimum bill ($)
            <Input
              type="number"
              min="0"
              step="0.01"
              value={rule.minBill ?? ""}
              onChange={(e) =>
                onChange({
                  ...rule,
                  minBill: e.target.value === "" ? undefined : Number(e.target.value),
                })
              }
            />
          </label>
        )}
      </div>
      {buy && (
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
          {productPicker(false)}
          <label>
            Buy quantity
            <Input
              type="number"
              min="1"
              step="1"
              value={buy.quantity || ""}
              onChange={(e) =>
                onChange({ ...rule, focPurchase: { ...buy, quantity: Number(e.target.value) } })
              }
            />
          </label>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        {productPicker(true)}
        <label>
          Free quantity
          <Input
            type="number"
            min="1"
            step="1"
            value={rule.focQty || ""}
            onChange={(e) => onChange({ ...rule, focQty: Number(e.target.value) })}
          />
        </label>
      </div>
      <p className="text-xs text-muted-foreground">
        Only one gift offer applies per bill. The highest qualifying buy quantity takes priority,
        followed by the highest spend offer. Free items never earn more gifts. Use updated tills for
        item offers and multiple gifts.
      </p>
      <div className="space-y-2 border-t pt-3">
        <h2>Cashier preview</h2>
        {buy && (
          <label className="block max-w-52">
            Paid quantity
            <Input
              type="number"
              min="0"
              step="1"
              value={trial}
              onChange={(e) => setTrial(e.target.value)}
            />
          </label>
        )}
        <p className="campaign-result" role="status">
          {!name ||
          !valid(rule.focQty ?? 0) ||
          (buy
            ? !buy.productId ||
              !valid(buy.quantity) ||
              trial === "" ||
              !(Number(trial) === 0 || valid(Number(trial)))
            : !(Number(rule.minBill) >= 0)) ? (
            "Choose products and enter valid quantities to preview the offer."
          ) : (
            <>
              {buy
                ? "Buy " +
                  buy.quantity +
                  ", get " +
                  rule.focQty +
                  " free · " +
                  Number(trial) +
                  " paid"
                : "Spend at least " + money(rule.minBill!)}{" "}
              →{" "}
              <strong>
                {count} × {name} free
              </strong>
            </>
          )}
        </p>
      </div>
    </section>
  );
}
