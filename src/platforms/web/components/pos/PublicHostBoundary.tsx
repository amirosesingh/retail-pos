import { useEffect, useState, type ReactNode } from "react";
import { Navigate } from "@tanstack/react-router";
import { isTerminalApp } from "@/platform-config/platform";
import { configuredPublicHost, publicHostPage, type PublicHostConfig } from "@/lib/public-host-routing";
import { readHost } from "@/lib/use-public-host-lookup";
import { usePublicFlags } from "@/lib/public-flags";
import { PublicPageClosed } from "./PublicPageClosed";
import { WebStartupProgress, WorkspaceRetry } from "@/components/shared/WorkspaceScreen";

type BoundaryProps = { pathname: string; children: ReactNode; lookup?: () => Promise<PublicHostConfig> };

/** Classify web hosts before mounting any staff login, shift or till workers. */
export function PublicHostBoundary(props: BoundaryProps) {
  if (isTerminalApp()) return props.children;
  return <WebHostBoundary {...props} />;
}

function WebHostBoundary({ pathname, children, lookup }: BoundaryProps) {
  const [config, setConfig] = useState<PublicHostConfig | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void (lookup ? lookup() : readHost().result).then(
      (value) => { if (active) setConfig(value); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [attempt, lookup]);
  if (!config) return failed
    ? <WorkspaceRetry title="Unable to connect" message="Check your connection and try again." failed
        onRetry={() => { setFailed(false); setAttempt((value) => value + 1); }} />
    : <WebStartupProgress />;
  const host = configuredPublicHost(window.location.host, config);
  if (!host.member && !host.redeem) return children;
  return <CustomerHost host={host} pathname={pathname}>{children}</CustomerHost>;
}

function CustomerHost({ host, pathname, children }: {
  host: { member: boolean; redeem: boolean }; pathname: string; children: ReactNode;
}) {
  const { flags, ready } = usePublicFlags();
  if (!ready) return <WebStartupProgress />;
  const page = publicHostPage(host, pathname, flags);
  if (page === "member-root") return <Navigate to="/join" replace />;
  if (page === "customer") return children;
  if (page === "voucher-root") return <main className="flex min-h-screen items-center justify-center bg-background px-4 py-10">
    <section className="w-full max-w-sm space-y-3 rounded-xl border border-border bg-card p-6 text-center">
      <h1 className="text-lg font-semibold">Your vouchers</h1>
      <p className="text-sm text-muted-foreground">Open your personal voucher link or scan its QR code to view your voucher.</p>
    </section>
  </main>;
  return <PublicPageClosed what={host.member && !host.redeem ? "Membership" : "Voucher redemption"} />;
}
