import { describe, expect, it } from "vitest";
import { createStartupHandoff } from "../startup-handoff";
import { bumpSessionEpoch } from "../session-epoch";

describe("verified startup reads", () => {
  it("consumes an answer once, then requires a fresh read", () => {
    const profile = createStartupHandoff<string>();
    profile.offer(["alice", 1], "verified");
    expect(profile.take(["alice", 1])).toBe("verified");
    expect(profile.take(["alice", 1])).toBeUndefined();
  });

  it.each([["bob", 1, "north", 0], ["alice", 2, "north", 0],
    ["alice", 1, "south", 0], ["alice", 1, "north", 1]])(
    "discards on account, client, branch or retry changes %s %s %s %s", (...changed) => {
      const directory = createStartupHandoff<string[]>();
      const key = ["alice", 1, "north", 0];
      directory.offer(key, ["north"]);
      expect(directory.take(changed)).toBeUndefined();
      expect(directory.take(key)).toBeUndefined();
    });

  it("never reuses a directory across sign-out and back in as the same account", () => {
    const directory = createStartupHandoff<string[]>();
    directory.offer(["alice"], ["north"]);
    bumpSessionEpoch();
    expect(directory.take(["alice"])).toBeUndefined();
  });
});
