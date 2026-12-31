// Chromium ExtensionMessagePort reports this when the recipient disappears.
// Message text alone is never proof that the rejection came from an extension.
const chromeDisconnect = "A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received";

export function isExtensionDisconnect(event: PromiseRejectionEvent) {
  try {
    const error = event.reason;
    if (!event.isTrusted || !(error instanceof Error) || error.name !== "Error" ||
        error.message !== chromeDisconnect || error.cause !== undefined ||
        typeof error.stack !== "string" || error.stack.length > 8192) return false;
    const [header, ...frames] = error.stack.split("\n");
    return header === "Error: " + chromeDisconnect && frames.length > 0 &&
      frames.every(line => /^\s+at (?:[\w.$<> ]+ \()?chrome-extension:\/\/[a-p]{32}\/[^\s()]+:\d+:\d+\)?$/.test(line));
  } catch {
    return false;
  }
}

function layoutMessage(message: string) {
  return message === "ResizeObserver loop completed with undelivered notifications." ||
    message === "ResizeObserver loop limit exceeded";
}

// Only a native browser layout notice qualifies. A rejected promise,
// thrown exception or app-dispatched event must still reach the operator.
export function isDeferredLayoutNotice(event: ErrorEvent) {
  return event.isTrusted && event.error == null && layoutMessage(event.message);
}

// Reference the shipped code location only. Never interpolate an exception,
// a stack trace, user-supplied fields, a filename or a URL into a notice.
export function uiFailureReference(source: "event" | "promise", error: unknown, event?: ErrorEvent) {
  const prefix = source === "event" ? "UI" : "ASYNC";
  try {
    const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    if (source === "promise" && message === chromeDisconnect) return "ASYNC-CHANNEL";
    if (event && event.error == null) {
      if (layoutMessage(message)) return "UI-LAYOUT";
      if (message === "Script error.") return "UI-SCRIPT";
    }
    const type = error instanceof TypeError ? "TYPE" : error instanceof ReferenceError ? "REF" :
      error instanceof RangeError ? "RANGE" : error instanceof SyntaxError ? "SYNTAX" :
      error instanceof DOMException ? "DOM" : error instanceof Error ? "ERROR" : "OTHER";
    const ref = prefix + "-" + type;
    const point = error instanceof Error && typeof error.stack === "string"
      ? /\n +at [^\n]*\/assets\/[\w.-]+\.js:(\d{1,7}):(\d{1,8})\b/.exec(error.stack.slice(0, 2000)) : null;
    if (point) return ref + "-" + point[1] + "-" + point[2];
    if (event && Number.isSafeInteger(event.lineno) && event.lineno > 0 && event.lineno <= 9999999 &&
      Number.isSafeInteger(event.colno) && event.colno >= 0 && event.colno <= 99999999)
      return ref + "-" + event.lineno + "-" + event.colno;
    return ref;
  } catch {
    return prefix + "-UNKNOWN";
  }
}
