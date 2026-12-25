import { expect, it, vi } from "vitest";
import { createCataloguePageReader } from "../catalogue-batch";
import { readHostedCataloguePages } from "../catalogue-read";

const missing = { code: "PGRST202", message: "Could not find the function public.pos_catalogue_page in the schema cache" };
const old = () => vi.fn(async () => ({ data: [], error: null }));
const product = (id: string) => ({ id, verified_receiving_catalogue_store_ids: ["A"], initial_purchase_cost: null });
const ok = { data: { rows: [product("a")], count: 1 }, error: null };

it("keeps the narrow legacy reader on terminals and uses a per-load fallback for an older web database", async () => {
  const original = old();
  await createCataloguePageReader(null, original)("",250,true);
  const batch = vi.fn(async () => ({ data:null, error:missing }));
  const read = createCataloguePageReader(batch, original);
  await read("",250,true);
  await read("a",500,false,"b");
  expect(batch).toHaveBeenCalledOnce();
  expect(original).toHaveBeenCalledTimes(3);
  expect(original).toHaveBeenLastCalledWith("a",500,false,"b");
  expect((await createCataloguePageReader(async () => ok, original)("",250,true)).data).toEqual(ok.data.rows);
});

it("keeps the chosen reader even if the function disappears during pagination", async () => {
  const original = old();
  const read = createCataloguePageReader(async after => after ? { error: missing, data:null } : ok, original);
  expect(await readHostedCataloguePages(read,vi.fn(),() => true)).toMatchObject({data:null,error:missing});
  expect(original).not.toHaveBeenCalled();
});

it.each(["42501","57014","42883","PGRST301","PGRST202"])("preserves %s failures and refuses downgrade", async code => {
  const original = old();
  const failure = { error:{code, message:"missing public.another_function"}, status:403, data:null };
  expect(await createCataloguePageReader(async () => failure,original)("",250,true)).toEqual(failure);
  expect(original).not.toHaveBeenCalled();
});

it.each([null, {}, { rows:[],count:2 }, { rows:[{}],count:1 }, { rows:[{id:"a"}],count:1 },
  { rows:[product("a")],count:0 },{ rows:[{ ...product("a"), initial_purchase_cost:"invalid" }],count:1 }])(
  "rejects incomplete batch %j", async data => {
    const read = createCataloguePageReader(async () => ({data,error:null}), old());
    await expect(read("",250,true)).rejects.toThrow("invalid batch");
  });

it("does not publish a response after the user or store changes", async () => {
  let current = true;
  const read = createCataloguePageReader(async () => { current=false; return ok; }, old());
  await expect(readHostedCataloguePages(read,vi.fn(),()=>current)).rejects.toThrow("superseded");
});

it("retains every product across 50000 IDs, bounded pages and both empty end probes", async () => {
  const rows = Array.from({length:50000},(_,i) =>
    product((i*85000).toString(16).padStart(8,"0")+"-0000-4000-8000-000000000000"));
  const original = old();
  let probes=0, counts=0, active=0, peak=0;
  const read = createCataloguePageReader<typeof rows[number]>(async (after,size,count,through) => {
    peak=Math.max(peak,++active);
    await Promise.resolve();
    expect(size).toBeLessThanOrEqual(500);
    const offset = after ? Math.floor(parseInt(after.slice(0,8),16)/85000)+1 : 0;
    const page=rows.slice(offset,offset+size).filter(x=>!through || x.id<=through);
    if (!page.length) probes++;
    if (count) counts++;
    active--;
    return { data:{ rows:page,count:count?rows.length:null },error:null };
  }, original);
  const result=await readHostedCataloguePages(read,vi.fn(),()=>true,{parallelRanges:true});
  expect([peak,probes,counts]).toEqual([2,2,1]);
  expect(result.data).toEqual(rows);
  expect(original).not.toHaveBeenCalled();
});
