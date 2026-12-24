import type { ReactNode } from "react";
import { Clock3, RefreshCw } from "lucide-react";
import { isAndroid, isTerminalApp } from "@/platform-config/platform";

export function WorkspaceScreen({ children }: { children: ReactNode }) {
  return (
    <div className="till-entry till-workspace" data-android={(isTerminalApp() && isAndroid()) || undefined}>
      <div className="till-workspace-content">{children}</div>
    </div>
  );
}

/** Only the owning reader can decide that loading succeeded or should retry. */
export function WorkspaceRetry({
  title = "Taking longer than usual",
  message = "Try again to open your workspace. Your saved connection will stay in place.",
  failed = false,
  onRetry,
  children,
}: {
  title?: string;
  message?: string;
  failed?: boolean;
  onRetry: () => void;
  children?: ReactNode;
}) {
  return (
    <WorkspaceScreen>
      <span className="till-delay-icon"><Clock3 aria-hidden size={30} /></span>
      <h1>{title}</h1>
      <p role={failed ? "alert" : "status"}>{message}</p>
      {children}
      <button type="button" className="till-retry" onClick={onRetry}>
        <RefreshCw aria-hidden size={16} /> Try again
      </button>
    </WorkspaceScreen>
  );
}
