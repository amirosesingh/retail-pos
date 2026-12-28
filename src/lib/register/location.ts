/** A shareable address for the existing register. Keep one route instance
 * and its shop, ticket and permission guards when a held bill is resumed. */
export const registerPath = "/selling/register";

export const registerLocation = {
  input({ url }: { url: URL }) {
    if (url.pathname !== registerPath && url.pathname !== registerPath + "/") return;
    url.pathname = "/";
    url.searchParams.set("sell", "true");
    return url;
  },
  output({ url }: { url: URL }) {
    if (url.pathname !== "/" || url.searchParams.get("sell") !== "true") return;
    url.pathname = registerPath;
    url.searchParams.delete("sell");
    return url;
  },
};
