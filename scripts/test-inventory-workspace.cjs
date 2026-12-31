// Exercise the real route, table, filters, pricing, branch scope and workbook.
// Only the app shell, operator session and external operations use stand-ins.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, expect } = require("@playwright/test");
const XLSX = require("xlsx");

async function build() {
  const mocks = {
    "@/lib/screen-timing": "export const useScreenStart=()=>0,useScreenReady=()=>{};",
    "@/platforms/web/components/pos/ReportVisibilityDialog": "export default function ReportVisibilityDialog(){return null}",
    "@tanstack/react-router":
      "export const createFileRoute=()=>x=>x, useNavigate=()=>x=>window.navigation=x, Link=({to, ...props})=><a href={to} {...props}/>;",
    "@/lib/pos-store":
      'export const usePos=()=>window.pos, usePosOptional=usePos, money=n=>"B$"+Number(n).toFixed(2), stockAt=(p,id)=>p.stockByStore[id]??0;',
    "@/lib/pos-auth": "export const useAuth=()=>window.auth,useAuthOptional=useAuth;",
    "@/lib/ui-visibility":
      "export const useVisibility=()=>({visible:k=>!window.hidden.includes(k)});",
    "@/lib/personal-appearance":
      "export const usePersonalAppearance=()=>({profile:window.profile,editable:true,update:v=>{Object.assign(window.profile,v);window.redraw()}});",
    "@/lib/catalog-meta":
      "const list=[];export const useCategories=()=>list,useUnits=useCategories,isActive=()=>true,selectableUnits=useUnits,groupList=useUnits,subCategoryList=useUnits,topCategories=useUnits;",
    "@/lib/sku":
      'export const readSkuSettings=()=>({mode:"manual"}),peekSku=()=>"SKU",nextSku=peekSku;',
    "@/lib/notify": "export const notifyError=e=>{throw e};",
    "@/lib/stock-history-product-merge-browser":
      "export const loadProductMergeClient=async()=>({readPendingProductMerge:()=>null});",
    "@/lib/ecommerce-device": "export const canUseEcommerceDevice=()=>true;",
    "@/lib/shift-hours": 'export const localTerminalId=()=>"till";',
    "@/lib/time-zone": 'export const formatDateTime=String,posDayKey=()=>"2026-12-13";',
    "@/lib/use-campaign-time": "export const useCampaignTime=()=>1797120000000;",
    "@/platform-config/features": "export const isWebShell=()=>true,hasFeature=()=>false;",
    "@/core/api/db-router":
      'export const dbProxy={},dbRouter={queryWithSource:async(table,options)=>{window.queries.push(options.columns);return {source:"cloud",rows:table==="stock_adjustments"?[{id:"test",created_at:"2026-12-01",delta:2,cost_impact:177,staff_name:"Demo staff"}]:[]}}};',
    "@/core/api/pos-db": "export const commitLabel=String;",
    "@/platforms/web/components/pos/AppShell":
      'export const AppShell=({children})=><main className="p-3">{children}</main>;',
  };
  for (const name of [
    "CatalogueAssignmentDialog",
    "CatalogueUpdateDialog",
    "PurchaseCostDialog",
    "MergeProductsDialog",
    "ProductDeleteBlockedDialog",
    "InventoryDatabaseCatalogue",
    "OfflineDataNotice",
    "TotalUnitCostDialog",
    "BulkImportDialog",
  ]) {
    mocks["@/platforms/web/components/pos/" + name] =
      "export const " + name + "=({open})=>open?<output data-dialog='" + name + "'/>:null;";
  }
  const result = await require("esbuild").build({
    stdin: {
      contents: `import {createRoot} from "react-dom/client";
        import {Route} from "./src/routes/inventory";
        import {InventoryPreviewRows} from "./src/platforms/web/components/pos/InventoryPreviewRows";
        import {createInventoryPreview} from "./src/lib/inventory-preview";
        import {InventorySearchBridge} from "./src/platforms/web/components/pos/InventorySearchBridge";
        const root=createRoot(document.getElementById("root"));
        const render=page=>root.render(<InventorySearchBridge scope={window.auth.can("can_view_inventory")?"a":null}>{page}</InventorySearchBridge>);
        window.redraw=()=>render(<Route.component/>);
        window.preview=()=>render(<InventoryPreviewRows/>);
        window.pos.inventoryPreview=createInventoryPreview("a",()=>true,new AbortController().signal);
        window.pos.navigationReady=true;
        window.preview();`,
      resolveDir: process.cwd(),
      loader: "tsx",
    },
    outfile: "fixture.js",
    alias: { "@": path.resolve("src") },
    write: false,
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "fixture",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (e) =>
            Object.hasOwn(mocks, e.path) ? { path: e.path, namespace: "fixture" } : undefined,
          );
          b.onLoad({ filter: /.*/, namespace: "fixture" }, (e) => ({
            contents: mocks[e.path],
            loader: "tsx",
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
  });
  const base = path.resolve("src");
  const compiler = await require("@tailwindcss/node").compile(
    fs.readFileSync("src/styles.css", "utf8"),
    { base, onDependency() {} },
  );
  const candidates = new (require("@tailwindcss/oxide").Scanner)({
    sources: [{ base, pattern: "**/*.tsx", negated: false }],
  }).scan();
  return {
    js: result.outputFiles.find((f) => f.path.endsWith(".js")).text,
    css:
      compiler.build(candidates) +
      "\n" +
      result.outputFiles.find((f) => f.path.endsWith(".css")).text,
  };
}

function fixture() {
  const stores = ["North", "South", "Unrelated"].map((name, i) => ({
    name,
    id: ["a", "b", "c"][i],
    groupId: i === 2 ? "y" : "x",
    code: name[0],
    active: true,
  }));
  const products = Array.from({ length: 2293 }, (_, i) => ({
    id: "product" + i,
    name:
      i === 2292
        ? "Foreign product"
        : i === 2291
          ? "Orchid runner"
          : i === 2290
            ? "Orchid jersey"
            : i === 2289
              ? "Alpine water bottle"
              : i === 0
                ? "Trail runner"
                : "Training shirt " + i,
    sku: i === 3 ? "ORCHID" : "S" + (10000 + i),
    barcode: "000000" + (9000000 + i),
    barcodes: i === 2291 ? ["ALIAS-011"] : [],
    ownerStoreId: i === 2292 ? "c" : "a",
    category: i % 2 ? "Shoes" : "Clothing",
    subCategory: i % 2 ? "Running" : "Sports",
    group: "Outdoor",
    unit: "pcs",
    price: 25 + i / 10,
    cost: i === 2 ? 0 : 12,
    reorderLevel: 3,
    archived: i === 2290,
    stockByStore: { a: i === 2291 ? -2 : i === 2290 ? 0 : 1 + (i % 9), b: 7, c: 110 },
  }));
  const state = {
    products,
    stores,
    currentStoreId: "a",
    settings: { integrations: {}, tax: { enabled: false }, visibility: {} },
    transfers: [],
    promotions: [
      {
        id: "sale",
        active: true,
        type: "item_sale",
        valueType: "percent",
        value: 20,
        saleProductId: "product0",
      },
    ],
  };
  window.pos = { stores, currentStore: stores[0], state, ready: true, loadPhase: "ready" };
  window.auth = {
    can: () => true,
    isAdmin: true,
    canSwitchStores: true,
    user: { staffId: "tester", role: "admin", permissions: {} },
  };
  window.queries = [];
  window.hidden = [];
  window.profile = { tableViews: {} };
}

async function exercise(browser, assets, width, height) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: width < 920,
    acceptDownloads: true,
  });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(String(e).slice(0, 300));
  });
  await page.route("**/*", (r) =>
    r.request().url() === "https://inventory.test/"
      ? r.fulfill({
          contentType: "text/html",
          body: '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div>',
        })
      : r.abort(),
  );
  await page.goto("https://inventory.test/");
  await page.evaluate(fixture);
  await page.addStyleTag({ content: assets.css });
  await page.addScriptTag({ content: assets.js });
  const preview = page.getByRole("region", {name:"Products received so far"});
  await page.getByRole("status", {name:"Loading inventory"}).waitFor();
  const earlySearch = preview.getByRole("searchbox", {name:"Search products"});
  await earlySearch.fill("Trail runner");
  await page.evaluate(() => {
    const {products} = window.pos.state;
    window.pos.inventoryPreview.append([products.at(-1), ...products.slice(0, 10)]);
  });
  await expect(preview.locator("tbody tr")).toHaveCount(1);
  await expect(preview).toContainText("Trail runner");
  await earlySearch.fill("0000009000003");
  await expect(preview).toContainText("Training shirt 3");
  await earlySearch.fill("S10007");
  await expect(preview).toContainText("Training shirt 7");
  await earlySearch.fill("Foreign product");
  await expect(preview).toContainText("No matches in loaded products yet");
  await earlySearch.clear();
  await expect(preview.locator("tbody tr")).toHaveCount(10);
  await expect(preview).toContainText("Trail runner");
  await expect(preview).not.toContainText("Foreign product");
  await expect(preview).not.toContainText("B$");
  await page.evaluate(() => window.pos.inventoryPreview.append(window.pos.state.products.slice(10, 250)));
  await expect(preview.locator("tbody tr")).toHaveCount(20);
  await preview.getByRole("button", {name:"Next products"}).click();
  await expect(preview).toContainText("Training shirt 20");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.evaluate(() => {
    window.auth.can=()=>false;
    window.preview();
  });
  await expect(preview).toHaveCount(0);
  await page.evaluate(() => { window.auth.can=()=>true; window.preview(); });
  await earlySearch.fill("ALIAS-011");
  await expect(preview).toContainText("No matches in loaded products yet");
  await page.evaluate(() => window.pos.inventoryPreview.append(window.pos.state.products.slice(2290,2292)));
  await expect(preview).toContainText("Orchid runner");
  await earlySearch.fill("Orchid jersey");
  await expect(preview).toContainText("Orchid jersey");
  await earlySearch.press("ArrowLeft");
  await page.evaluate(() => {
    window.pos.inventoryPreview.dispose();
    window.auth.can=()=>true;
    window.pos.navigationReady=false;
    window.redraw();
  });
  const rows = page.locator("table.inventory-products tbody tr");
  const fullSearch = page.getByRole("searchbox", {name:"Search products", exact:true});
  await expect(fullSearch).toHaveValue("Orchid jersey");
  await expect(fullSearch).toBeFocused();
  await expect(fullSearch).toHaveJSProperty("selectionStart", 12);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Orchid jersey");
  await fullSearch.clear();
  const button = (name) => page.getByRole("button", { name, exact: typeof name === "string" });
  const exportAction = page.getByRole("menuitem", { name: "Export to Excel", exact: true });
  const click = async (name) => {
    // Wide selections can move the column header controls behind the toggle even on desktop.
    if ((/^Search .* column$/.test(String(name)) || String(name).includes("Sort ")) &&
        await button("Column tools").isVisible()) await button("Column tools").click();
    await button(name).click();
  };
  const pickField = async (name) => {
    await click(/^Search in /);
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const addField = async (name) => {
    await click("Add condition");
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const close = async () => {
    // Exercise Escape on the active surface after its focus trap has mounted.
    const active = page.getByRole("dialog");
    await expect(active).toBeVisible();
    await expect.poll(() => active.evaluate(el => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  const snap = async (label) => {
    if (process.env.INVENTORY_SNAPSHOTS)
      await page.screenshot({
        animations: "disabled",
        path: path.join(
          process.env.INVENTORY_SNAPSHOTS,
          "inventory-" + width + "-" + label + ".png",
        ),
      });
  };
  const fits = async () =>
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      "Page overflows " + width,
    );
  try {
    await expect(rows).toHaveCount(25);
    await expect(rows.first()).toContainText("Trail runner");
    await expect(page.locator(".inv-tabs")).toContainText("2,292");
    await fits();
    const row = await page.locator(".inventory-overview").evaluate((rail) => ({
      tops: [...rail.children].map((card) => card.offsetTop),
      dimensions: [...rail.children].map(card => {
        const amount = card.querySelector("b");
        const details = card.querySelector(".inv-stat-details");
        return [card.offsetWidth, card.offsetHeight, amount.getBoundingClientRect().top, details.getBoundingClientRect().top];
      }),
      overflow: rail.scrollWidth > rail.clientWidth,
      layout: getComputedStyle(rail).overflowX,
      scrollbar: getComputedStyle(rail).scrollbarWidth,
      indicator: !rail.parentElement.querySelector(".pos-swipe-track").hidden,
    }));
    assert.equal(new Set(row.tops).size, 1, "Summary cards share one row");
    for (let i = 0; i < 4; i++) {
      const values = row.dimensions.map(box => box[i]);
      assert(Math.max(...values) - Math.min(...values) <= 1, "Card dimensions and value rows align");
    }
    assert.equal(row.layout, "auto");
    assert.equal(row.scrollbar, "none");
    assert.equal(row.indicator, row.overflow);
    assert.equal(row.overflow, width < 920);
    if (row.overflow) {
      const rail = page.locator(".inventory-overview");
      const box = await rail.boundingBox();
      await page.mouse.move(box.x + box.width - 24, box.y + 28);
      await page.mouse.down();
      await page.mouse.move(box.x + 18, box.y + 28, {steps: 12});
      await page.mouse.up();
      await expect.poll(() => rail.evaluate(node => node.scrollLeft)).toBeGreaterThan(40);
      await rail.evaluate(node => node.scrollTo({left:0,behavior:"instant"}));
      await expect(rows).toHaveCount(25);
    }
    await snap("home");
    if (width < 920) await button("Hide summary").tap();
    else await click("Hide summary");
    await expect(page.locator(".inventory-overview")).toHaveCount(0);
    await click("Show summary");
    await click(/^Negative 1$/);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Orchid runner");
    await click("Advanced product filters");
    await page.getByLabel("Stock status").click();
    await page.getByRole("option", { name: "In stock", exact: true }).click();
    await click("Apply");
    await expect(rows).toHaveCount(25);
    await click("Clear all");
    if (width === 390) {
      await button("Search in All columns").tap();
      await page.getByRole("menuitem", { name: "Barcode", exact: true }).click();
      await page.getByLabel("Search Barcode values").fill("ALIAS-011");
      await page.getByLabel("Search Barcode values").press("Enter");
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText("Orchid runner");
      await click("Clear all");
    }
    await expect(page.locator("th").getByText("Purchase Cost", { exact: true })).toHaveCount(0);
    await click("View");
    const picker = page.getByRole("dialog", { name: "Visible columns" });
    await expect(picker).toBeVisible();
    await click("Show all");
    await expect(picker.getByRole("checkbox", { name: "Purchase Cost", exact: true })).toBeChecked();
    await click("Done");
    await expect(picker).toHaveCount(0);
    await expect(page.locator("th").getByText("Purchase Cost", { exact: true })).toHaveCount(1);
    if (width < 920) {
      const table = page.locator("table.inventory-products");
      await expect(table).toHaveAttribute("data-mobile-cards", "false");
      await expect.poll(() => table.evaluate(t => {
        const region = t.closest(".responsive-table-region");
        return region.scrollWidth <= region.clientWidth + 1 && getComputedStyle(t.querySelector("tbody tr")).display === "grid";
      })).toBe(true);
      await click("Column tools");
      await expect(table.locator("thead")).toBeVisible();
      await click("Hide column tools");
      await click("View");
      await click("Cards on mobile");
      const category = picker.getByRole("checkbox", { name: "Category", exact: true });
      await category.click();
      await expect(category).not.toBeChecked();
      await click("Done");
      await expect(table).toHaveAttribute("data-mobile-cards", "true");
      await expect(rows.first().getByText("Clothing")).toBeHidden();
      await click("View");
      await category.click();
      await expect(category).toBeChecked();
      await click("Done");
      await expect(rows.first().getByText("Clothing")).toBeVisible();
      await fits();
      await page.getByRole("checkbox", { name: "Select page" }).click();
      await expect(page.getByRole("checkbox", { name: "Select Trail runner" })).toBeChecked();
      await page.getByRole("checkbox", { name: "Select page" }).click();
    }
    if (width >= 920) await click("Search Product column");
    else await pickField("Product");
    await page.getByLabel("Search Product values").fill("Orchid");
    if (width >= 920) await click("Done");
    await expect(rows).toHaveCount(2);
    await expect(rows.last()).toContainText("Orchid runner");
    await expect(rows.first()).toContainText("Orchid jersey");
    await addField("Category");
    await page.getByLabel("Search Category values").fill("Shoes");
    await expect(rows).toHaveCount(1);
    await addField("Total Unit Cost");
    await click("Comparison for Total Unit Cost");
    await page.getByRole("menuitem", { name: "Between", exact: true }).click();
    await page.getByLabel("Search Total Unit Cost values").fill("11.50");
    await page.getByLabel("Maximum Total Unit Cost").fill("12.01");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Orchid runner");
    await fits();
    await snap("combined");
    await page.getByLabel("Maximum Total Unit Cost").fill("11.80");
    await expect(rows).toHaveCount(0);
    await click("Match conditions");
    await page.getByRole("menuitem", { name: "Match any" }).click();
    await expect(rows).toHaveCount(25);
    await click("Match conditions");
    await page.getByRole("menuitem", { name: "Match all" }).click();
    await expect(rows).toHaveCount(0);
    await click("Clear Total Unit Cost column");
    await expect(rows).toHaveCount(1);
    await click("Clear Category column");
    await expect(rows).toHaveCount(2);
    await addField("Barcode");
    await page.getByLabel("Search Barcode values").fill("ALIAS-011");
    await expect(rows).toHaveCount(1);
    await click("Advanced product filters");
    await page.getByText("Category", { exact: true }).and(page.locator("summary")).click();
    await page.getByRole("checkbox", { name: "Shoes", exact: true }).click();
    await page.locator("summary").filter({ hasText: "Sub-category" }).click();
    await expect(page.getByRole("checkbox", { name: "Running" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Sports" })).toHaveCount(0);
    await page.getByRole("checkbox", { name: "Running" }).click();
    await page.getByLabel("Save for this visit").fill("Combined");
    await click("Save filter");
    await expect(rows).toHaveCount(1);
    await click("Clear all");
    await expect(rows).toHaveCount(25);
    await click("Advanced product filters");
    await click("Combined");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Orchid runner");
    if (width >= 920) {
      await click("Inventory actions");
      await expect(exportAction).toBeEnabled();
      await exportAction.click();
      const results = page.waitForEvent("download");
      await click("Current results (1)");
      const book = XLSX.readFile(await (await results).path());
      const data = XLSX.utils.sheet_to_json(book.Sheets.Products);
      assert.equal(data.length, 1);
      assert.equal(data[0].Product, "Orchid runner");
    }
    await click("Clear all");
    await page.getByTitle("Show archived").click();
    const restore = button("Restore shared product status");
    await expect(restore).toBeVisible();
    assert.ok(
      await restore.evaluate(
        (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
      ),
    );
    await snap("archived");
    await expect(rows).toHaveCount(2);
    await page.getByTitle("Show active").click();
    await expect(rows).toHaveCount(25);
    await page.getByLabel("Search products").fill("ALIAS-011");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Orchid runner");
    await page.getByLabel("Search products").fill("");
    await expect(rows).toHaveCount(25);
    await click("Advanced product filters");
    await snap("filters");
    await page.getByLabel("Selling price minimum").fill("100");
    await page.getByLabel("Selling price maximum").fill("75");
    await click("Apply");
    await expect(page.getByRole("alert")).toBeVisible();
    await page.getByLabel("Selling price maximum").fill("");
    await page.getByLabel("Selling price minimum").fill("253.90");
    await page.getByLabel("Save for this visit").fill("High price");
    await click("Save filter");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Alpine water bottle");
    await click("Clear all");
    await click("Advanced product filters");
    await click("High price");
    await expect(rows).toHaveCount(1);
    await click("Clear all");
    await click("Edit product Trail runner");
    await expect(page.getByRole("dialog")).toContainText("Profit / unit");
    await fits();
    await snap("edit");
    await close();
    await click(/^Other sources for Trail runner/);
    await expect(page.getByText(/South/).first()).toBeVisible();
    await expect(page.getByText(/Unrelated/)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await click("Inventory actions");
    await page.getByRole("menuitem", { name: "Verify catalogue totals" }).click();
    await expect(page.getByRole("dialog")).toContainText("Verify catalogue totals");
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await click("Inventory actions");
    const menu = page.getByRole("menu");
    await page.waitForTimeout(260);
    for (const name of [
      "Check duplicate codes",
      "Verify catalogue totals",
      "Import from Excel",
      "Download template",
      "Review catalogue assignments",
      "Review costs",
      "Total Unit Cost rules",
      "Stock report",
      "Stock transfers",
      "Export to Excel",
    ])
      await expect(menu).toContainText(name);
    if (width >= 920) {
      const template = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: "Download template" }).click();
      const file = XLSX.readFile(await (await template).path());
      assert.deepEqual(file.SheetNames, ["Products", "Instructions"]);
      const sample = XLSX.utils.sheet_to_json(file.Sheets.Products);
      assert.equal(sample[0].stock_quantity, 0);
      assert.equal(sample[0].cost, 14.5);
    } else await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    if (width >= 920) {
      await click("Search Stock · N column");
      await page.getByLabel("Search Stock · N values").fill("-2");
      await page
        .getByRole("dialog", { name: "Filter Stock · N" })
        .getByRole("button", { name: "Done" })
        .click();
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText("Orchid runner");
      await click("Clear all");
      await click("Search SKU column");
      await page.getByLabel("Search SKU values").fill("Orchid");
      await page
        .getByRole("dialog", { name: "Filter SKU" })
        .getByRole("button", { name: "Done" })
        .click();
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText("Training shirt 3");
      await click("Clear all");
      await click("Search Barcode column");
      await page.getByLabel("Search Barcode values").fill("ALIAS-011");
      await page
        .getByRole("dialog", { name: "Filter Barcode" })
        .getByRole("button", { name: "Done" })
        .click();
      await expect(rows).toHaveCount(1);
      await click("Clear all");
      await click(/^Price, .*Sort ascending/);
      await click(/^Price, .*Sort descending/);
      await expect(rows.first()).toContainText("Alpine water bottle");
      await click("Clear all");
      await click("Inventory actions");
      await exportAction.click();
      const download = page.waitForEvent("download");
      await click("All active and archived");
      const book = XLSX.readFile(await (await download).path());
      const data = XLSX.utils.sheet_to_json(book.Sheets.Products, { header: 1 });
      assert.equal(data.length, 2293);
      assert.ok(data[0].includes("Profit / unit"));
      assert.equal(data[1][data[0].indexOf("Barcode")], "0000009000000");
    }
    await click("View activity for Trail runner");
    await expect(page.getByRole("dialog")).toContainText("B$177.00");
    await close();
    await page.evaluate(() => {
      window.queries = [];
    });
    await click("Edit product Trail runner");
    await page.evaluate(() => {
      window.auth = {
        isAdmin: false,
        can: (k) => k === "can_view_inventory",
        canSwitchStores: false,
        terminalStoreId: "a",
        user: { staffId: "staff", role: "cashier", permissions: { "page:reports": false } },
      };
      window.redraw();
    });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    for (const name of [
      "Export to Excel",
      "Edit product Trail runner",
      "Search Margin column",
      "New product",
      "Search Purchase Cost column",
      "Search Profit / unit column",
    ])
      await expect(button(name)).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Select Trail runner" })).toHaveCount(0);
    if (width === 1440) {
      await button(/^Other sources for Trail runner:/).hover();
      await expect(page.getByText(/Available stock in this cluster/)).toBeVisible();
    }
    await click("View activity for Trail runner");
    await expect(page.getByRole("dialog")).toContainText("Demo staff");
    await expect(page.getByRole("dialog")).not.toContainText("177.00");
    assert.ok(!(await page.evaluate(() => window.queries.some((q) => q.includes("cost")))));
    await close();
    await click("Inventory actions");
    await expect(menu).toBeVisible();
    await page.waitForTimeout(220);
    await expect(menu).not.toContainText(/Excel|cost|assignments|transfers|Stock report/i);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await click("Advanced product filters");
    await expect(page.getByLabel("Purchase cost minimum")).toHaveCount(0);
    await expect(page.getByText("High price")).toHaveCount(0);
    await expect(page.getByText("Combined")).toHaveCount(0);
    await fits();
    await close();
    await page.evaluate(() => {
      window.auth = {
        ...window.auth,
        can: (k) =>
          ["can_view_inventory", "can_view_cost_margin", "can_export_reports"].includes(k),
      };
      window.pos.state.settings.visibility = {
        hidden: { "table:routes/inventory#1:4": ["role:cashier"] },
      };
      window.redraw();
    });
    await click("Inventory actions");
    await expect(exportAction).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(button("Search Purchase Cost column")).toHaveCount(0);
    await click("Search in All columns");
    await expect(page.getByRole("menuitem", { name: "Purchase Cost" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await click("Advanced product filters");
    await expect(page.getByLabel("Purchase cost minimum")).toHaveCount(0);
    await expect(page.getByLabel("Margin % minimum")).toBeVisible();
    await close();
    await page.getByLabel("Search products").fill("no results for this query");
    await expect(page.getByText(/No matching products/)).toBeVisible();
    await click("Clear filters");
    await expect(rows).toHaveCount(25);
    await page.evaluate(() => {
      window.pos.ready = false;
      window.pos.loadPhase = "loading";
      window.redraw();
    });
    await expect(rows).toHaveCount(0);
    await expect(page.getByText("Loading catalogue…")).toBeVisible();
    await click("Inventory actions");
    await expect(exportAction).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await page.evaluate(() => {
      window.pos.loadPhase = "failed";
      window.redraw();
    });
    await expect(page.getByText(/Catalogue unavailable/)).toBeVisible();
    assert.deepEqual(errors, []);
    console.log(width + " passed");
  } catch (e) {
    await snap("failure");
    console.error(width, (await page.locator("body").innerText()).slice(0, 380));
    throw e;
  } finally {
    await page.close();
  }
}

(async () => {
  const assets = await build();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    for (const size of [
      [390, 844],
      [320, 700],
      [800, 1000],
      [1440, 900],
    ])
      await exercise(browser, assets, ...size);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
