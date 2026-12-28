import { createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { registerLocation } from "../register/location";

function at(address: string) {
  const root = createRootRoute();
  const selling = createRoute({ getParentRoute: () => root, path: "/" });
  return createRouter({
    routeTree: root.addChildren([selling]),
    history: createMemoryHistory({ initialEntries: [address] }),
    rewrite: registerLocation,
  });
}

describe("Selling register address", () => {
  it("links directly to the register and reloads the same Selling route", () => {
    const target = at("/").buildLocation({ to: "/", search: { sell: true } });
    expect(target.publicHref).toBe("/selling/register");
    const reloaded = at(target.publicHref);
    expect(reloaded.state.location.pathname).toBe("/");
    expect(reloaded.state.location.search).toMatchObject({ sell: true });
    expect(reloaded.buildLocation({ to: "/", search: {} }).publicHref).toBe("/");
  });
  it("retains held bill, booking and legacy URL inputs", () => {
    expect(at("/selling/register/?resume=ticket1").state.location.search).toMatchObject({ sell: true, resume: "ticket1" });
    expect(at("/?booking=racket").state.location.search).toMatchObject({ booking: "racket" });
    expect(at("/?sell=true").state.location.search).toMatchObject({ sell: true });
  });
  it("does not rewrite another screen or turn a false flag into a sale", () => {
    expect(at("/receipts?sell=true").state.location.pathname).toBe("/receipts");
    expect(at("/selling/register/extra").state.location.pathname).toBe("/selling/register/extra");
    expect(at("/").buildLocation({ to: "/", search: { sell: false } }).publicHref).toBe("/?sell=false");
  });
});
