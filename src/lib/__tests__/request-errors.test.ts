import { describe, it, expect } from "vitest";
import { withRelayRequest } from "@/core/api/relay-request-context.server";
import { describeError, captureFailure, consumeLastCapturedError } from "../error-capture";

describe("safe Worker failures", () => {
  it("never prints private request data, arbitrary codes or nested error text", () => {
    const cause = Object.assign(new Error("synthetic-private@sample.invalid"), {code: "42501"});
    const subject = Object.assign(new Error("Bearer synthetic-private", {cause}), { code: "privatevalue", status: 403 });
    const result = describeError(subject);
    expect(result).not.toMatch(/private|Bearer|stack|sample|cause/i);
    expect(JSON.parse(result)).toMatchObject({event:"pos.request.failure",status:403,code:"42501"});
    expect(describeError({message:"private",name:"private",code:"private"})).not.toContain("private");
  });
  it("handles circular causes, unusual objects and timeout classification", () => {
    const bad = new Error("synthetic-private", {cause:null});
    bad.cause = bad;
    expect(describeError(bad)).not.toContain("private");
    expect(describeError(new Proxy({}, { get(){ throw Error("not readable"); } }))).not.toContain("readable");
    expect(JSON.parse(describeError(new DOMException("secret", "TimeoutError")))).toMatchObject({kind:"timeout"});
  });
  it("separates interleaved requests and consumes only sanitized evidence once", async () => {
    const run = withRelayRequest(async (code: string) => {
      captureFailure(Object.assign(new Error("private"), { code }));
      await Promise.resolve();
      const summary = consumeLastCapturedError();
      expect(consumeLastCapturedError()).toBeUndefined();
      return JSON.parse(summary!);
    });
    const [a,b] = await Promise.all([run("42501"),run("57014")]);
    expect(a.code).toBe("42501");
    expect(b.code).toBe("57014");
    expect(a.requestId).toBeTruthy();
    expect(a.requestId).not.toEqual(b.requestId);
    expect(JSON.stringify([a,b])).not.toContain("private");
    captureFailure(new Error("outside a request"));
    expect(consumeLastCapturedError()).toBeUndefined();
  });
});
