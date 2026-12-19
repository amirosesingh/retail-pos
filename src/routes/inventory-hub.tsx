import { createFileRoute } from "@tanstack/react-router";
import { SectionHub } from "@/platforms/web/components/pos/SectionHub";

export const Route = createFileRoute("/inventory-hub")({
  validateSearch: (search: Record<string, unknown>): { section?: "wholesale" } =>
    search.section === "wholesale" ? { section: "wholesale" } : {},
  head: () => ({
    meta: [
      { title: "Inventory & Supply — Retail" },
      {
        name: "description",
        content:
          "Product catalog, purchase orders and receiving, branch stock transfers and warehouse locations.",
      },
      { property: "og:title", content: "Inventory & Supply — Retail" },
      {
        property: "og:description",
        content: "Stock, suppliers and branch logistics for the point of sale.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: InventoryHub,
});

function InventoryHub() {
  const { section } = Route.useSearch();
  return <SectionHub groupId="inventory" section={section} />;
}
