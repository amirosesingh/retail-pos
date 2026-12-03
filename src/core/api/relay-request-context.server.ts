import { AsyncLocalStorage } from "node:async_hooks";

const relayRequestContext = new AsyncLocalStorage<object>();

export function withRelayRequest<Args extends unknown[], Result>(handler: (...args: Args) => Result) {
  return (...args: Args): Result => relayRequestContext.run({}, handler, ...args);
}

export function currentRelayRequestContext() {
  return relayRequestContext.getStore();
}
