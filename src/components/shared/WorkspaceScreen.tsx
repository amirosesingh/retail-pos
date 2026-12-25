import type { ReactNode } from "react";
import { Clock3, ReceiptText, RefreshCw } from "lucide-react";
import { isAndroid, isTerminalApp } from "@/platform-config/platform";

export function WorkspaceScreen({ children, webStartup }: { children: ReactNode; webStartup?: boolean }) {
  return (
    <div className="till-entry till-workspace" data-web-startup={webStartup} data-android={(isTerminalApp() && isAndroid()) || undefined}>
      <div className="till-workspace-content">{children}</div>
    </div>
  );
}

// These gates have distinct owners. Keep the line on the document clock when
// React replaces one gate with the next, without forcing motion on anyone.
function continueSweep(line: HTMLSpanElement | null) {
  for (const animation of line?.getAnimations?.() ?? []) {
    if ("animationName" in animation && animation.animationName === "till-sweep" &&
        animation.timeline === line?.ownerDocument.timeline && animation.timeline?.currentTime != null) {
      animation.startTime = 0;
    }
  }
}

export function WebStartupProgress() {
  return (
    <WorkspaceScreen webStartup>
      <span className="till-receipt-tile"><ReceiptText aria-hidden /></span>
      <h1>Retail</h1>
      <p role="status" aria-live="polite">Loading workspace…</p>
      <div role="progressbar" aria-label="Loading workspace" className="till-progress-track">
        <span ref={continueSweep} />
      </div>
    </WorkspaceScreen>
  );
}

/** Only the owning reader can decide that loading succeeded or should retry. */
export function WorkspaceRetry({
  title = "Taking longer than usual",
  message = "Try again to open your workspace. Your saved connection will stay in place.",
  failed = false,
  checking = false,
  onRetry,
  children,
}: {
  title?: string;
  message?: string;
  failed?: boolean;
  checking?: boolean;
  onRetry: () => void;
  children?: ReactNode;
}) {
  return (
    <WorkspaceScreen>
      <span className="till-delay-icon"><Clock3 aria-hidden size={30} /></span>
      <h1>{title}</h1>
      <p role={failed ? "alert" : "status"}>{message}</p>
      {children}
      <button type="button" className="till-retry" onClick={onRetry} disabled={checking}>
        <RefreshCw aria-hidden size={16} /> {checking ? "Checking…" : "Try again"}
      </button>
    </WorkspaceScreen>
  );
}
