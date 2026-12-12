import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CampaignListRow } from "@/components/CampaignListRow";
import type { Promotion } from "@/core/types/pos-types";
import { setPosTimeZone } from "../time-zone";

const rule: Promotion = {
  id: "tea",
  name: "Tea gifts",
  type: "foc",
  active: true,
  startDate: "2026-12-12",
  endDate: "2026-12-12",
};
function render(fields: Partial<Parameters<typeof CampaignListRow>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(CampaignListRow, {
      rule,
      details: "Buy 3 × Tea → 2 × Mug free",
      now: Date.parse("2026-12-11T16:00:00Z"),
      busy: false,
      onEdit: vi.fn(),
      onToggle: vi.fn(),
      ...fields,
    }),
  );
}
beforeEach(() => setPosTimeZone("Asia/Brunei"));
afterEach(() => setPosTimeZone(""));

it("presents the rule details, dates, switch and Edit in one named row", () => {
  const html = render();
  expect(html).toContain('<article aria-label="Tea gifts"');
  expect(html).toContain("Buy 3 × Tea → 2 × Mug free");
  expect(html).toContain("12-12-2026 — 12-12-2026");
  expect(html).toContain('aria-label="Enable Tea gifts"');
  expect(html).toContain('aria-checked="true"');
  expect(html).toContain(">Edit</button>");
  expect(html).not.toContain("<table");
});
it("keeps status aligned with the inclusive POS trading day and a paused switch", () => {
  expect(render({ now: Date.parse("2026-12-11T15:59:59Z") })).toContain(">Scheduled<");
  expect(render()).toContain(">Active<");
  expect(render({ now: Date.parse("2026-12-12T15:59:59Z") })).toContain(">Active<");
  expect(render({ now: Date.parse("2026-12-12T16:00:00Z") })).toContain(">Ended<");
  const paused = render({ rule: { ...rule, active: false } });
  expect(paused).toContain(">Paused<");
  expect(paused).toContain('aria-checked="false"');
});
it("respects hidden details without losing the name or edit action", () => {
  const html = render({ showStatus: false, showDates: false, details: null });
  expect(html).not.toMatch(/switch|12-12-2026|>Active<|Buy 3/);
  expect(html).toContain("Tea gifts");
  expect(html).toContain(">Edit</button>");
});
it("continues to use exact clearance times and the device activation guard", () => {
  const sale: Promotion = {
    ...rule,
    type: "item_sale",
    saleCampaign: {
      scope: "BRANCH",
      scopeId: "A",
      revision: "v1",
      productIds: ["tea"],
      startsAt: "2026-12-11T15:00:00Z",
      endsAt: "2026-12-11T16:00:00Z",
    },
  };
  expect(render({ rule: sale })).toContain(">Ended<");
  const blocked = render({ rule: { ...sale, active: false }, canEnable: false });
  expect(blocked.match(/<button[^>]*role="switch"[^>]*>/)?.[0]).toContain(' disabled=""');
  expect(
    render({ rule: sale, canEnable: false }).match(/<button[^>]*role="switch"[^>]*>/)?.[0],
  ).not.toContain(' disabled=""');
});
