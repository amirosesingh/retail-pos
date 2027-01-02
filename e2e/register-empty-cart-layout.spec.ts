import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const styles = readFileSync(resolve("src/platforms/web/components/pos/selling.css"), "utf8");
const start = styles.indexOf("/* Stretch only an empty cart to the real scroll viewport.");
const end = styles.length;
const cartLayout = start >= 0 && end > start ? styles.slice(start, end) : "";

// Match the existing register cart and Radix scroll viewport DOM, without a
// POS login, connection, real stock, shift or transaction. The fixture does
// not require the unmerged register data-readiness or discount changes.
function cartMarkup(width: number, height: number, filled = false) {
  return `<style>
    * { box-sizing: border-box; }
    body { margin: 0; }
    [data-register-cart] { width: ${width}px; height: ${height}px; overflow: hidden; }
    [data-radix-scroll-area-viewport] { width: 100%; height: 100%; overflow-y: auto; }
    .placeholder { display:flex; flex-direction:column; align-items:center; gap:12px;
      padding:64px 24px; text-align:center; }
    .register-line { height:72px; display:grid; }
    ${cartLayout}
  </style>
  <div data-register-cart><div data-radix-scroll-area-viewport>
    <div style="min-width:100%; display:table"><div class="register-lines">
      ${filled ? '<div><div class="register-line">Product A</div></div><div><div class="register-line">Product B</div></div>'
        : '<div class="placeholder"><span style="width:56px;height:56px">Icon</span><div>Your bill is empty<br>Scan a barcode or choose a product.</div></div>'}
    </div></div>
  </div></div>`;
}

test("centers the empty cart within the actual scroll viewport at desktop and phone widths", async ({ page }) => {
  for (const [width, height] of [[620, 440], [305, 340]]) {
    await page.setContent(cartMarkup(width, height));
    const viewport = await page.locator("[data-radix-scroll-area-viewport]").boundingBox();
    const placeholder = await page.locator(".placeholder").boundingBox();
    expect(viewport).not.toBeNull();
    expect(placeholder).not.toBeNull();
    expect(Math.abs(placeholder!.x + placeholder!.width / 2 - (viewport!.x + viewport!.width / 2))).toBeLessThan(2);
    expect(Math.abs(placeholder!.y + placeholder!.height / 2 - (viewport!.y + viewport!.height / 2))).toBeLessThan(2);
    expect(placeholder!.width).toBeLessThanOrEqual(viewport!.width);
  }
});

test("keeps filled cart rows top-aligned and in normal scrolling flow", async ({ page }) => {
  await page.setContent(cartMarkup(305, 100, true));
  const viewport = page.locator("[data-radix-scroll-area-viewport]");
  const first = await page.locator(".register-line").first().boundingBox();
  const bounds = await viewport.boundingBox();
  expect(first!.y).toBeCloseTo(bounds!.y, 0);
  expect(await viewport.evaluate(el => el.scrollHeight)).toBeGreaterThan(100);
  expect(await page.locator(".register-lines").evaluate(el => getComputedStyle(el).display)).toBe("block");
});
