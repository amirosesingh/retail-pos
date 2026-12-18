import { Link } from "@tanstack/react-router";
import { compatible, deviceFeatures, type DeviceFeature } from "@/lib/clearance-devices";
import type { DeviceCheck } from "@/lib/use-clearance-devices";
import { useVisibility } from "@/lib/ui-visibility";
import { useAuth } from "@/lib/pos-auth";

export function CampaignDeviceNotice({
  devices,
  feature,
  action,
}: {
  devices: DeviceCheck;
  feature: DeviceFeature;
  action?: "enable" | "save";
}) {
  const { visibleRoute } = useVisibility();
  const { can } = useAuth();
  const state = devices.report?.[feature];
  if (compatible(state) || (!action && state !== "update")) return null;
  const update = state === "update";
  const path = visibleRoute("/settings/terminals")
    ? "/settings/terminals"
    : visibleRoute("/settings/mobile-terminals")
      ? "/settings/mobile-terminals"
      : undefined;
  return (
    <div
      role={update ? "alert" : "status"}
      className={
        update
          ? "rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm"
          : "text-sm text-muted-foreground"
      }
    >
      {update ? (
        <strong>
          Device update needed. Use v{deviceFeatures[feature].version} or later for{" "}
          {deviceFeatures[feature].label.toLowerCase()}.{" "}
        </strong>
      ) : devices.checking ? (
        "Checking device compatibility… "
      ) : (
        "Device compatibility hasn’t been verified yet. "
      )}
      {action &&
        (feature === "large"
          ? "Check all devices before saving more than 1,000 items. "
          : action === "enable"
            ? "You can save this campaign paused. "
            : "Verify selling devices before saving. ")}
      {(update || !devices.checking) &&
        (can("can_manage_terminals") && path ? (
          action ? (
            <span>
              Check devices in Settings under{" "}
              {path === "/settings/terminals" ? "Terminal activation" : "Mobile terminals"}.
            </span>
          ) : (
            <Link to={path} className="font-medium underline underline-offset-2">
              Check devices in Settings
            </Link>
          )
        ) : (
          "Ask a terminal administrator to check devices in Settings."
        ))}
    </div>
  );
}
