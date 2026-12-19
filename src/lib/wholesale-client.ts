import { hostedFunction } from "./hosted-function-client";
import { getPosCallerAuth } from "./pos-caller-auth";
import { wholesaleOperation } from "./wholesale.functions";
import type { WholesaleCommand } from "./wholesale-input";

const request = hostedFunction("wholesale.operation", wholesaleOperation);
export class WholesaleError extends Error {
  constructor(message: string, readonly retry: boolean) { super(message); }
}

export async function runWholesale(command: WholesaleCommand): Promise<unknown> {
  const result = await request({ data: { ...await getPosCallerAuth(), command } });
  if (!result.ok) throw new WholesaleError(result.error, result.retry);
  return result.value;
}
