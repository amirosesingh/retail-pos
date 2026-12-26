/** The newest receiving read owns each original row independently. Weak
 * keys release old rows without keeping a per-session catalogue cache. */
export function createReceivingRefresh<T extends { id: string }>() {
  const owners = new WeakMap<T, symbol>();
  return (start: T[], ids: string[]) => {
    const wanted = new Set(ids);
    const request = Symbol();
    for (const product of start) {
      if (wanted.has(product.id)) owners.set(product, request);
    }
    return (current: T[], fresh: T[]) => {
      const byId = new Map(fresh.map(product => [product.id, product]));
      let changed = false;
      const next = current.map(product => {
        if (owners.get(product) !== request) return product;
        const replacement = byId.get(product.id);
        if (!replacement) return product;
        changed = true;
        return replacement;
      });
      return changed ? next : current;
    };
  };
}
