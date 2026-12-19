// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { uiFailureReference } from "../ui-failure-reference";
import { ErrorNotifier } from "@/platforms/web/components/pos/ErrorNotifier";

const notice = vi.hoisted(() => vi.fn());
vi.mock("../release-channel", () => ({ RELEASE_CHANNEL: "beta" }));
vi.mock("../notify", () => ({ describeError: () => "Safe message", showNotification: notice }));
vi.mock("../platform-config-ready", () => ({ hasRequiredPlatformConfig: async () => ({ready:true}) }));

it("groups repeated window errors but keeps distinct promise failures visible and removes listeners", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const fire = () => window.dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
  try {
    await act(async () => { root.render(createElement(ErrorNotifier)); });
    fire();
    fire();
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), {reason: "private"}));
    expect(notice.mock.calls).toEqual([
      ["Safe message","error","UI-SCRIPT"], ["Safe message","error","ASYNC-OTHER"],
    ]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
  fire();
  expect(notice).toHaveBeenCalledTimes(2);
});

it("distinguishes deferred browser layout from an actual exception with the same text", () => {
  const message = "ResizeObserver loop completed with undelivered notifications.";
  expect(uiFailureReference("event", message, {error:null} as ErrorEvent)).toBe("UI-LAYOUT");
  const error = new Error(message);
  expect(uiFailureReference("event", error, {error} as ErrorEvent)).toBe("UI-ERROR");
  expect(uiFailureReference("promise", message)).toBe("ASYNC-OTHER");
  expect(uiFailureReference("event","Script error.",{error:null} as ErrorEvent)).toBe("UI-SCRIPT");
});

it("keeps raw messages, staff details, URLs and arguments out of the support reference", () => {
  const error = new TypeError("private");
  error.stack = "TypeError: private\n at f (https://private.invalid/assets/secret-abc.js:11:2241)";
  expect(uiFailureReference("promise",error)).toBe("ASYNC-TYPE-11-2241");
  expect(uiFailureReference("event", { message:"staff", code:"secret" },
    {lineno:13,colno:2,filename:"private"} as ErrorEvent)).toBe("UI-OTHER-13-2");
  expect(uiFailureReference("promise", {get stack(){ throw Error("do not read"); }})).toBe("ASYNC-OTHER");
  expect(uiFailureReference("event", "private", {lineno:Infinity,colno:2} as ErrorEvent)).toBe("UI-OTHER");
});
