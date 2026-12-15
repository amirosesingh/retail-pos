import { describe, expect, it } from "vitest";
import { branchDisplayName, createTextHumanizer, friendlyReference, humanizeText, lazyTextHumanizer } from "../human-readable";

const stores = [{ id: "15a19c3f-1805-428b-8606-e82e474f0db3", name: "Guangdong 1" }];

describe("human-readable references", () => {
  it("defers catalogue reads and shares one lookup across open fields only", () => {
    let reads = 0;
    const display = lazyTextHumanizer({
      get products() {
        reads++;
        return [{ id: "product.1", name: "Racket" }];
      },
    });
    expect(reads).toBe(0);
    expect(display("product.1")).toBe("Racket");
    expect(display("Sold product.1")).toBe("Sold Racket");
    expect(reads).toBe(1);
    expect(lazyTextHumanizer({})("product.1")).toBe("product.1");
    expect(lazyTextHumanizer({ products: [{ id: "product.1", name: "Shoes" }] })("product.1")).toBe("Shoes");
  });
  it("reuses an isolated lookup without carrying names into another feed", () => {
    const first = createTextHumanizer({ products: [{ id: "product.1", name: "Racket" }] });
    expect(first("product.1 / product.1")).toBe("Racket / Racket");
    expect(first("product.1 / product.1")).toBe("Racket / Racket");
    expect(createTextHumanizer({})("product.1")).toBe("product.1");
    expect(first("Plain message")).toBe("Plain message");
  });
  it("shows the actual branch name instead of its database identifier", () => {
    expect(branchDisplayName(stores, stores[0].id)).toBe("Guangdong 1");
    expect(humanizeText(`Shift opened at ${stores[0].id}`, { stores })).toBe(
      "Shift opened at Guangdong 1",
    );
    expect(friendlyReference(stores[0].id, { stores })).toBe("Guangdong 1");
  });

  it("uses a safe label when a branch is absent instead of leaking its identifier", () => {
    const missingId = "6aa0e15a-777e-4f01-8ef2-a191c32e818c";
    expect(branchDisplayName(stores, missingId)).toBe("Unknown branch");
    expect(branchDisplayName(stores, missingId, "Unassigned branch")).toBe("Unassigned branch");
  });
});
