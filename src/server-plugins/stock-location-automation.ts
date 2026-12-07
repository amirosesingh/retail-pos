import { definePlugin } from "nitro";
import { runStockLocationAutomation } from "../lib/stock-location-automation.server";

export default definePlugin((app) => {
  app.hooks.hook("cloudflare:scheduled", ({ controller, env }) => {
    if (controller.cron === "* * * * *") return runStockLocationAutomation(env);
  });
});
