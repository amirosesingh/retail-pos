import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { isOnlineOnly } from "./lib/live-mode";
import { installStaleAssetRecovery } from "./lib/stale-asset-recovery";
import { registerLocation } from "./lib/register/location";

installStaleAssetRecovery();

export const getRouter = () => {
  // Live clients refresh on focus/reconnect, while a short in-memory window prevents
  // an ordinary tab switch from turning into another cold request waterfall.
  const queryClient = isOnlineOnly()
    ? new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            gcTime: 5 * 60_000,
            networkMode: "online",
            refetchOnMount: false,
            refetchOnWindowFocus: true,
            refetchOnReconnect: true,
          },
        },
      })
    : new QueryClient();

  const router = createRouter({
    routeTree,
    rewrite: registerLocation,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreload: "intent",
    // Start the requested route chunk on focus, hover or touch.
    defaultPreloadDelay: 0,
    defaultPreloadStaleTime: 0,
  });

  return router;
};
