import { describe, it, expect, vi } from "vitest";
import { createStaffStartupRead } from "../staff-startup-read";
import { bumpSessionEpoch } from "../session-epoch";

describe("initial authenticated staff profile", () => {
  it("shares simultaneous initial checks, then observes a deactivation immediately", async () => {
    const lookup = vi.fn().mockResolvedValueOnce({is_active:true}).mockResolvedValue({is_active:false});
    const read = createStaffStartupRead(lookup);
    expect(await Promise.all([read("account",1),read("account",1)])).toEqual([{is_active:true},{is_active:true}]);
    expect(lookup).toHaveBeenCalledOnce();
    expect(await read("account",1)).toEqual({is_active:false});
    expect(lookup).toHaveBeenCalledTimes(2);
  });
  it("isolates accounts, client configuration and providers, and does not store failed results", async () => {
    const lookup = vi.fn().mockResolvedValue(null);
    const read = createStaffStartupRead(lookup);
    await Promise.all([read("A",0),read("B",0),read("A",1),createStaffStartupRead(lookup)("A",0)]);
    expect(lookup).toHaveBeenCalledTimes(4);
    await expect(read("",1)).rejects.toThrow("changed");
    expect(lookup).toHaveBeenCalledTimes(4);
    lookup.mockRejectedValueOnce(new Error("offline"));
    await expect(read("A",0)).rejects.toThrow("offline");
    await expect(read("A",0)).resolves.toBeNull();
    expect(lookup).toHaveBeenCalledTimes(6);
  });
  it("rejects a delayed answer when the same operator signs in again", async () => {
    let finish!: (p: string) => void;
    const lookup = vi.fn().mockImplementationOnce(()=>new Promise<string>(resolve=>{finish=resolve;})).mockResolvedValue("new");
    const read = createStaffStartupRead(lookup);
    const old = read("A",1);
    await Promise.resolve();
    bumpSessionEpoch();
    expect(await read("A",1)).toBe("new");
    finish("stale");
    await expect(old).rejects.toThrow("changed");
  });
});
