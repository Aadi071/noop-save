import type { BrowserContext } from "@playwright/test";
import { SetupError } from "./types.js";

/** Only this computer. An address in the local network can be a server that others use. */
export function isLocal({ hostname }: URL): boolean {
  return /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/i.test(hostname);
}

export function mayTouch(url: URL, allowHosts: readonly string[]): boolean {
  if (!/^(https?|wss?):$/.test(url.protocol)) return true; // blob:, data: and about: stay in the browser.
  return isLocal(url) || allowHosts.some((host) => [url.hostname, url.host].includes(host.toLowerCase()));
}

/** Turn an address from the config into a full one, and stop when it is not on this computer. */
export function address(given: string, baseUrl: string | undefined, allowHosts: readonly string[]): URL {
  let url: URL;
  try {
    url = new URL(given, baseUrl);
  } catch {
    throw new SetupError(baseUrl ? `Not an address: ${given}` : `${given} is not a full address. Set "baseUrl", such as "http://localhost:3000"`);
  }
  if (!/^https?:$/.test(url.protocol)) throw new SetupError(`Not a web address: ${url.href}`);
  if (!mayTouch(url, allowHosts)) {
    throw new SetupError(`${url.host} is not this computer, and noop-save presses Save for real. Nothing was opened.\nIf it is a test server where data may be damaged, name it: --allow-host ${url.host}`);
  }
  return url;
}

/**
 * Stop what would change something on another host. An app on this computer can still talk to a server that others use.
 * Reading from there is fine. Returns a function that ends it.
 */
export async function protect(context: BrowserContext, allowHosts: readonly string[]): Promise<() => Promise<void>> {
  const isOutside = (url: URL): boolean => !mayTouch(url, allowHosts);
  await context.route(isOutside, (route) => (/^(GET|HEAD|OPTIONS)$/.test(route.request().method()) ? route.fallback() : route.abort("blockedbyclient")));
  return () => context.unroute(isOutside).catch(() => {});
}

/** Nobody can tell what a message in a WebSocket does, so none may leave. This cannot be ended. */
export async function protectSockets(context: BrowserContext, allowHosts: readonly string[]): Promise<void> {
  await context.routeWebSocket((url) => !mayTouch(url, allowHosts), () => {});
}
