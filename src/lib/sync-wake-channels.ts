import { createSerialChannelReplacer } from "./realtime-channel-replacer";
import type { RealtimeChannel } from "@supabase/supabase-js";

type Channel = RealtimeChannel;
type Client = { channel(topic:string, options:{config:{private:true}}):Channel; removeChannel(channel:Channel):Promise<unknown> };

type WakeAccess = { branch: boolean; terminal: boolean };
type WakeProfile = { role: string; store_id: string | null; is_active: boolean; email: string | null };

// A selected shop is not an assignment. Match private.pos_sync_topic_allowed
// conservatively. The database still authorizes every private subscription.
export function syncWakeAccess(profile: WakeProfile | null, branch: string, terminal: string | null,
  registeredBranch: string | null): WakeAccess | false {
  if (profile?.is_active !== true || !branch) return false;
  const email = profile.email?.toLowerCase() ?? "";
  if (email.startsWith("terminal.") && email.endsWith("@pos.local")) {
    if (!terminal || email !== ("terminal." + terminal + "@pos.local").toLowerCase()) return false;
    return { branch: registeredBranch === branch, terminal: true };
  }
  const admin = profile.role === "admin";
  return {
    branch: admin || profile.store_id === branch,
    terminal: !!terminal && (admin || (!!registeredBranch && registeredBranch === profile.store_id)),
  };
}

/** Private signals carry table names only; records always use the scoped delta API. */
export function createSyncWakeChannels(client:Client, onChange:(table:string)=>void, onReconnect:()=>void,
  prepareJoin:(branch:string, terminal:string|null)=>Promise<boolean | WakeAccess> = async () => true) {
  const replacer=createSerialChannelReplacer<Channel[]>({remove:channels=>Promise.all(channels.map(channel=>client.removeChannel(channel)))});
  let generation = 0;
  let catchupTimer: ReturnType<typeof setTimeout> | undefined;
  let catchupQueuedAt: number | undefined;
  const clearCatchup = () => {
    if (catchupTimer !== undefined) clearTimeout(catchupTimer);
    catchupTimer = undefined;
    catchupQueuedAt = undefined;
  };
  return {
    replace(branchId:string|null, terminalId:string|null, authenticated:boolean) {
      const requestedGeneration = ++generation;
      clearCatchup();
      if (!authenticated || !branchId) return replacer.stop();
      return replacer.replace(async () => {
        const access = await prepareJoin(branchId, terminalId);
        if (!access || requestedGeneration !== generation) return [];
        // A group of nearby joins needs one catch-up, not one per topic.
        // A late join still needs its own read: it may have missed changes
        // after an earlier topic joined. Cap deferral during a flapping socket.
        const queueCatchup = () => {
          catchupQueuedAt ??= Date.now();
          if (catchupTimer !== undefined) clearTimeout(catchupTimer);
          catchupTimer = setTimeout(() => {
            catchupTimer = undefined;
            catchupQueuedAt = undefined;
            if (requestedGeneration === generation) onReconnect();
          }, Math.min(250, Math.max(0, 1000 - (Date.now() - catchupQueuedAt))));
        };
        return [
        "pos-sync:default:global",
        ...(access === true || access.branch ? [`pos-sync:default:branch:${branchId}`] : []),
        ...(terminalId && (access === true || access.terminal) ? [`pos-sync:default:terminal:${terminalId}`] : []),
      ].map(topic => {
        const channel = client.channel(topic, {config: {private: true}});
        let previousStatus: string | undefined;
        channel.on("broadcast", {event: "sync_changed"}, message => {
          if (requestedGeneration !== generation) return;
          const table = message.payload?.table;
          if (typeof table === "string" && /^[a-z_][a-z0-9_]{0,63}$/.test(table)) onChange(table);
        }).subscribe((status, error) => {
          if (requestedGeneration !== generation) return;
          if (status === "SUBSCRIBED" && previousStatus !== "SUBSCRIBED") queueCatchup();
          previousStatus = status;
          // Permission denial is permanent for this join. Let durable polling
          // continue; a refreshed session or changed scope can try a new join.
          // Network errors keep the SDK's normal reconnect behavior.
          if (status === "CHANNEL_ERROR" && /unauthorized|permission|forbidden/i.test(error?.message ?? "")) {
            void client.removeChannel(channel).catch(() => {});
          }
        });
        return channel;
      });
      });
    },
    stop() { generation += 1; clearCatchup(); return replacer.stop(); },
  };
}
