// Main verifies the existing manager grant with the paired backend. Only the
// current local operator and terminal may use the returned clearance decision.
function createHostedClearanceVerifier({ backend, terminal, send = globalThis.fetch }) {
  return async (scope, permit) => {
    const device = terminal(),
      base = backend(),
      proof = {};
    for (const key of ["accessToken", "cashierToken", "sessionToken"])
      if (permit.auth?.[key]) proof[key] = permit.auth[key];
    if (!base || !device?.tokenId || !device.deviceBindingProof || !Object.keys(proof).length)
      throw new Error("Connect and sign in to verify this clearance approval.");
    Object.assign(proof, {
      terminalToken: device.tokenId,
      deviceBindingProof: device.deviceBindingProof,
    });
    const session = await send(base + "/api/v1/pos/ipc-adopt", {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify(proof),
    });
    const identity = session.ok ? await session.json() : null;
    scope.assertCurrent();
    if (
      identity?.ok !== true ||
      String(identity.authorId).toLowerCase() !== scope.requesterId.toLowerCase() ||
      String(identity.subject).toLowerCase() !== scope.requester.toLowerCase() ||
      identity.permissions?.can_process_sale !== true ||
      (identity.branchId && identity.branchId !== scope.branchId)
    )
      throw new Error("The signed-in cashier does not match this clearance checkout.");
    const response = await send(base + "/api/v1/pos/sync?operation=authorization", {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        action: "verify_mutation",
        data: {
          ...proof,
          actionKey: "discount_over_limit",
          storeId: scope.branchId,
          grantToken: permit.grantToken,
          payload: permit.payload,
          snapshotHash: permit.snapshotHash,
          requestedAmount: permit.amount,
        },
      }),
    });
    scope.assertCurrent();
    if (!response.ok) throw new Error("The central clearance approval could not be verified.");
    const result = await response.json();
    if (result?.ok !== true || result.required !== true)
      throw new Error("A current manager clearance approval is required.");
    return result.grant;
  };
}
module.exports = { createHostedClearanceVerifier };
