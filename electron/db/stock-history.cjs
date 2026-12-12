const {randomUUID}=require('node:crypto');
const contract=require('./stock-history-contract.cjs');
const shape=require('./stock-history-schema.json');
const schemaObjects=require('./stock-history-schema-objects.json');
const {catalogSql,physicalObjects}=require('./stock-history-schema-check.cjs');
const {withStockHistoryReadSession,stockHistoryReadRequest}=require('./stock-history-read-session.cjs');
const {movementRequest,movementPage,readVerifiedMovements}=require('./stock-history-movements.cjs');
const {productCreationEffect,sourceManifestForMovement}=require('./stock-source-capture.cjs');
const CAPABILITIES=new WeakMap();
const CAPTURES=new WeakMap();
const readPageSql=require('node:fs').readFileSync(require('node:path').join(__dirname,'stock-history-page.sql'),'utf8');
const tableList=contract.TABLES.map(name=>`N'${name}'`).join(',');
const unavailable=(reason)=>Object.freeze({available:false,reason});
const columnKey=row=>JSON.stringify([row.table,row.column,row.type,Number(row.length),Number(row.precision),Number(row.scale),!!row.nullable]);
const expected=shape.columns.map(columnKey).sort();
const SOURCE_TABLES={item_activity_logs:{id:'id',delta:'quantity_delta'},stock_adjustments:{id:'id',delta:'delta'},stock_delta_applied:{id:'movement_id',delta:'delta'}};
function physicalShape(rows){return rows.map(columnKey).sort().join('\n')===expected.join('\n');}
function productsIn(operations){
  const ids=new Set(),refs=[];let unbounded=false;
  for(const op of operations??[]){
    if(SOURCE_TABLES[op.table]&&['insert','upsert'].includes(op.kind)){
      for(const row of op.rows??(op.values?[op.values]:[])){
        try{ids.add(contract.identifier(row.product_id,true));refs.push({table:op.table,id:contract.identifier(row[SOURCE_TABLES[op.table].id],true)});}catch{unbounded=true;}
      }
    }
    if(op.table!=='products')continue;
    const rows=op.rows??(op.values?[op.values]:[]);
    const stockWrite=['insert','upsert','delete'].includes(op.kind)||['stock_by_store','stock_quantity','owner_store_id'].some(column=>Object.hasOwn(op.values??{},column));
    if(!stockWrite)continue;
    const candidates=['insert','upsert'].includes(op.kind)?rows:[op.match??{}];
    for(const row of candidates){
      try{ids.add(contract.identifier(row.id,true));}catch{unbounded=true;}
    }
  }
  if(ids.size>2000)contract.fail('ESTOCK_HISTORY_OVERSIZED');
  return {ids:[...ids].sort(),unbounded,...(refs.length?{refs}: {})};
}
class StockHistoryStore{
 constructor(manager,{assertCurrent=()=>{},authorizeRead=null,readContext=null,prepareWrite=null,expectedDatabaseGuid=null,canCapture=()=>true}={}){
  this.manager=manager;this.assertCurrent=assertCurrent;this.authorizeRead=authorizeRead;this.readContext=readContext;this.prepareWrite=prepareWrite;this.expectedDatabaseGuid=expectedDatabaseGuid;this.canCapture=canCapture;
 }
 request(tx){return stockHistoryReadRequest(tx)??new(this.manager.sql().Request)(tx);}
 invalidateCapability(){if(this.manager.pool)CAPABILITIES.delete(this.manager.pool);}
 async identity(tx){
  const row=(await this.request(tx).query(`SELECT CONVERT(nvarchar(36),database_guid) database_guid,
   CONCAT(COALESCE((SELECT MAX(version) FROM dbo.pos_schema_migrations),0),N':',
    COALESCE((SELECT CONVERT(nvarchar(40),MAX(modify_date),127) FROM sys.objects WHERE schema_id=SCHEMA_ID(N'dbo')
     AND (name IN(${tableList}) OR parent_object_id IN(SELECT object_id FROM sys.tables WHERE schema_id=SCHEMA_ID(N'dbo') AND name IN(${tableList})))),N'absent')) schema_generation
   FROM sys.database_recovery_status WHERE database_id=DB_ID();`)).recordset?.[0];
  if(!row?.database_guid)contract.fail('ESTOCK_HISTORY_DATABASE_UNVERIFIED');
  return `${contract.identifier(row.database_guid,true)}:${String(row.schema_generation)}`;
 }
 async capability(tx){
  const pool=this.manager.pool,identity=await this.identity(tx);this.assertCurrent();
  if(this.expectedDatabaseGuid && identity.split(':',1)[0]!==this.expectedDatabaseGuid)return unavailable('DATABASE_SCOPE_CHANGED');
  const prior=CAPABILITIES.get(pool);
  if(prior?.identity===identity)return prior.value;
  const result=await this.request(tx).query(`SELECT t.name [table],c.name [column],ty.name [type],
    c.max_length [length],c.precision [precision],c.scale [scale],c.is_nullable nullable
    FROM sys.tables t JOIN sys.columns c ON c.object_id=t.object_id JOIN sys.types ty ON ty.user_type_id=c.user_type_id
    WHERE t.schema_id=SCHEMA_ID(N'dbo') AND t.name IN(${tableList});`);
  this.assertCurrent();if(this.manager.pool!==pool)contract.fail('ESTOCK_HISTORY_CONTEXT_CHANGED');
  const rows=result.recordset??[],count=new Set(rows.map(row=>row.table)).size;
  let value=count===0?unavailable('SCHEMA_NOT_INSTALLED'):count!==contract.TABLES.length?unavailable('PARTIAL_SCHEMA'):
    !physicalShape(rows)?unavailable('UNKNOWN_SCHEMA'):null;
  if(value==null){const objects=(await this.request(tx).query(catalogSql)).recordset??[];
   value=physicalObjects(objects,schemaObjects)?Object.freeze({available:true,databaseKey:identity}):unavailable('UNKNOWN_SCHEMA');}
  this.assertCurrent();if(this.manager.pool!==pool)contract.fail('ESTOCK_HISTORY_CONTEXT_CHANGED');
  CAPABILITIES.set(pool,{identity,value});return value;
 }
 async snapshot(tx,ids){
  if(!ids.length)return[];
  const request=this.request(tx);ids.forEach((id,n)=>request.input('stock_product_'+n,id));
  return(await request.query(`SELECT id,name,sku,barcode,owner_store_id,stock_by_store
   FROM dbo.products WITH(UPDLOCK,HOLDLOCK) WHERE id IN(${ids.map((_,n)=>'@stock_product_'+n).join(',')}) ORDER BY id;`)).recordset??[];
 }
 async sources(tx,refs=[]){
  const result=[];
  for(const [table,columns]of Object.entries(SOURCE_TABLES)){
   const ids=[...new Set(refs.filter(ref=>ref.table===table).map(ref=>ref.id))].sort();if(!ids.length)continue;
   const request=this.request(tx);ids.forEach((id,n)=>request.input('source_'+n,id));
   const rows=(await request.query(`SELECT [${columns.id}] id,product_id,store_id,CONVERT(nvarchar(50),[${columns.delta}]) delta
     FROM dbo.[${table}] WITH(UPDLOCK,HOLDLOCK) WHERE [${columns.id}] IN(${ids.map((_,n)=>'@source_'+n).join(',')});`)).recordset??[];
   result.push(...rows.map(row=>({table,id:String(row.id).toLowerCase(),productId:String(row.product_id).toLowerCase(),branchId:row.store_id,delta:row.delta})));
  }
  return result;
 }
 async begin(tx,operations,input){
  if(!this.canCapture())return null;
  const products=productsIn(operations);if(!products.ids.length&&!products.unbounded)return null;
  const capability=await this.capability(tx);if(!capability.available)return null;
  const observed=this.prepareWrite?await this.prepareWrite(tx,operations,input):this.readContext?.();
  if(this.prepareWrite&&!observed)return null;
  const source=observed?Object.freeze({...observed}):null;
  if(source&&(!source.key||source.branchId!==input.branchId||source.terminalId!==input.terminalId))contract.fail('ESTOCK_HISTORY_CONTEXT_CHANGED');
  const writerKnown=contract.KINDS.has(input.kind)&&input.kind!=='general'&&source?.writerKnown!==false;
  const captureInput=Object.freeze({...input,kind:contract.KINDS.has(input.kind)?input.kind:'general',...(source?{actorId:source.actorId,clockState:source.clockState}:{})});
  contract.identifier(captureInput.operationId,true);contract.identifier(captureInput.branchId);contract.identifier(captureInput.terminalId);
  if(captureInput.effectiveAt)contract.instant(captureInput.effectiveAt);
  const before=await this.snapshot(tx,products.ids),beforeSources=await this.sources(tx,products.refs);this.assertCurrent();
  this.assertWriter(source);
  const sourceOperations=operations.map(op=>Object.freeze({kind:op.kind,table:op.table,
   rows:Object.freeze((op.rows??[op.values??{}]).map(row=>Object.freeze({id:row.id??op.match?.id})))}));
  const token=Object.freeze({});CAPTURES.set(token,{tx,pool:this.manager.pool,databaseKey:capability.databaseKey,input:captureInput,products,before,beforeSources,source,writerKnown,sourceOperations});
  return token;
 }
 assertWriter(source){
  if(!source)return;
  if(source.assertCurrent)source.assertCurrent();
  else if(this.readContext?.()?.key!==source.key)contract.fail('ESTOCK_HISTORY_CONTEXT_CHANGED');
 }
 async invalidateCoverage(tx,branch,reason){
  await this.ensureHead(tx,branch);
  await this.request(tx).input('history_branch',branch).input('history_reason',reason)
   .query(`UPDATE dbo.stock_history_heads SET coverage_state=N'incomplete',coverage_generation=coverage_generation+1,
    updated_at=SYSDATETIMEOFFSET() WHERE store_id=@history_branch
     AND CONVERT(varbinary(max),store_id)=CONVERT(varbinary(max),@history_branch);`);
 }
 async ensureHead(tx,branch){
  await this.request(tx).input('history_branch',branch).query(`IF NOT EXISTS(SELECT 1 FROM dbo.stock_history_heads WITH(UPDLOCK,HOLDLOCK) WHERE store_id=@history_branch)
   INSERT dbo.stock_history_heads(store_id) VALUES(@history_branch);`);
 }
 async finish(tx,token,finalizedSale){
  if(token==null)return {captured:0,available:false};
  const saved=CAPTURES.get(token);
  if(!saved||saved.tx!==tx||saved.pool!==this.manager.pool)contract.fail('ESTOCK_HISTORY_CONTEXT_CHANGED');
  this.assertCurrent();
  this.assertWriter(saved.source);
  const missingFinancialOrigin=saved.source?.verifyFinancialSale&&!saved.source.verifyFinancialSale(finalizedSale);
  const author=missingFinancialOrigin?null:saved.source?.author;
  const current=await this.identity(tx);if(current!==saved.databaseKey)contract.fail('ESTOCK_HISTORY_CONTEXT_CHANGED');
  const after=await this.snapshot(tx,saved.products.ids),seen=new Set(saved.beforeSources.map(row=>row.table+':'+row.id));
  const claims=(await this.sources(tx,saved.products.refs)).filter(row=>!seen.has(row.table+':'+row.id));
  const clock=(await this.request(tx).query("SELECT CONVERT(nvarchar(40),SYSUTCDATETIME(),127)+N'Z' recorded_at;")).recordset?.[0];
  // Default physical time is measured after the business effects, immediately
  // before durable evidence/commit, not an old invoice date or upload arrival.
  const context=contract.normalizeContext(saved.input,clock?.recorded_at);let rows;
  try{rows=contract.changes(context,saved.before,after,claims);}catch(error){
   if(error.code!=='ESTOCK_HISTORY_STOCK_INVALID'&&error.code!=='ESTOCK_HISTORY_INVALID')throw error;
   await this.invalidateCoverage(tx,context.branchId,'UNVERIFIED_STOCK_SHAPE');
   CAPTURES.delete(token);return {captured:0,available:true,incomplete:true};
  }
  const unverifiedBranches=new Set();
  if(!saved.writerKnown||missingFinancialOrigin)unverifiedBranches.add(context.branchId);
  if(context.kind==='product'){
   // Catalog import has no stock effect for a zero birth or a metadata edit.
   // A merge writes its master and each deletion independently. Preserve only
   // the actual stock leg and keep its branch incomplete without a proved origin.
   for(const row of rows){
    if(!productCreationEffect(row,saved.before,after,context.branchId))unverifiedBranches.add(row.store_id);
   }
   rows=rows.filter(row=>row.local_delta!=='0');
  }
  // A prepared Main-only signer freezes proof in this original transaction.
  // Missing enrollment/vault material keeps unsigned evidence for review;
  // it must not fabricate the later uploading cashier or block offline sales.
  const sourceManifests=[];
  if(author){const signed=[];for(const row of rows){
   try{
    const sourceManifestJson=await sourceManifestForMovement({
     action:author.action,row,operations:saved.sourceOperations,before:saved.before,after,claims,request:()=>this.request(tx),
     branchId:context.branchId,
     ...(context.arrivalReason!==undefined?{arrivalReason:context.arrivalReason}:{})});
    sourceManifests.push(sourceManifestJson);
    this.assertCurrent();this.assertWriter(saved.source);
    if(saved.source.requireSourceManifests&&!sourceManifestJson){signed.push(row);continue;}
    signed.push(Object.freeze({...row,author_proof_json:JSON.stringify(author.signMovement(row,sourceManifestJson??undefined))}));
   }
   catch(error){
    if(!['ESYNC_SHIFT_AUTHOR_ENROLLMENT_PENDING','ESYNC_SHIFT_AUTHOR_KEY_MISSING','ESYNC_SHIFT_AUTHOR_KEY_UNAVAILABLE','ESYNC_SHIFT_AUTHOR_VAULT_UNAVAILABLE','ESTOCK_AUTHOR_PERMISSION_REVOKED','ESTOCK_SOURCE_OVERSIZED'].includes(error?.code))throw error;
    if(sourceManifests.length<signed.length+1)sourceManifests.push(null);
    signed.push(row);
   }
  }rows=signed;}
  let sourceCohort;
  try{
   sourceCohort=await require('./stock-history-cohort.cjs').persistSourceCohort(this,tx,{rows,manifests:sourceManifests,author,
    databaseKey:saved.databaseKey,assertCurrent:()=>{this.assertCurrent();this.assertWriter(saved.source);}});
  }catch(error){
   if(!['ESYNC_SHIFT_AUTHOR_ENROLLMENT_PENDING','ESYNC_SHIFT_AUTHOR_KEY_MISSING','ESYNC_SHIFT_AUTHOR_KEY_UNAVAILABLE','ESYNC_SHIFT_AUTHOR_VAULT_UNAVAILABLE',
    'ESTOCK_AUTHOR_PERMISSION_REVOKED','ESTOCK_SOURCE_OVERSIZED','ESTOCK_SOURCE_COHORT_OVERSIZED'].includes(error?.code))throw error;
   // Preserve original movement/source review evidence; never replace its
   // author at retry or fail ordinary checkout because its vault is unavailable.
  }
  if(context.arrivalReason!==undefined&&!sourceCohort)contract.fail('ESTOCK_ARRIVAL_SOURCE_REQUIRED');
  for(const branch of [...new Set(rows.map(row=>row.store_id))].sort()){
   await this.ensureHead(tx,branch);
   await this.insertMovements(tx,branch,rows.filter(row=>row.store_id===branch));
  }
  if(saved.products.unbounded)await this.invalidateCoverage(tx,context.branchId,'UNBOUNDED_STOCK_WRITE');
  for(const branch of [...unverifiedBranches].sort())await this.invalidateCoverage(tx,branch,'UNVERIFIED_STOCK_WRITER');
  const previous=new Map(saved.before.map(product=>[String(product.id).toLowerCase(),product])),currentProducts=new Map(after.map(product=>[String(product.id).toLowerCase(),product]));
  const cohortChanged=previous.size!==currentProducts.size||[...previous].some(([id,product])=>!currentProducts.has(id)||
   (product.owner_store_id??null)!==(currentProducts.get(id).owner_store_id??null));
  if(cohortChanged)await this.invalidateCoverage(tx,context.branchId,'STOCK_PRODUCT_COHORT_CHANGED');
  this.assertCurrent();this.assertWriter(saved.source);
  CAPTURES.delete(token);return {captured:rows.length,available:true,incomplete:saved.products.unbounded||unverifiedBranches.size>0||cohortChanged};
 }
 async insertMovements(tx,branch,rows){
  if(!rows.length)return;
  if(rows.some(row=>row.operation_id!==rows[0].operation_id||row.store_id!==branch))contract.fail();
  const payload=JSON.stringify(rows.map(row=>({...row,recorded_ticks:String(contract.instant(row.recorded_at_raw))})));
  if(Buffer.byteLength(payload,'utf8')>6*1024*1024)contract.fail('ESTOCK_HISTORY_OVERSIZED');
  await this.request(tx).input('history_rows',payload).input('history_branch',branch)
   .input('history_upload_aggregate',contract.uploadAggregateId(rows[0].operation_id,branch)).query(`
   DECLARE @history_candidates table(id uniqueidentifier,operation_id uniqueidentifier,product_id uniqueidentifier,store_id nvarchar(128),terminal_id nvarchar(128),actor_id nvarchar(128),source_kind nvarchar(20),
    quantity_delta decimal(38,0),effective_at_raw nvarchar(28),effective_ticks decimal(20,0),recorded_at_raw nvarchar(28),recorded_ticks decimal(20,0),product_name nvarchar(max),sku nvarchar(max),barcode nvarchar(max),clock_state nvarchar(16),payload_hash char(64),payload_json nvarchar(max),author_proof_json nvarchar(max));
   INSERT @history_candidates SELECT * FROM OPENJSON(@history_rows) WITH(
    id uniqueidentifier,operation_id uniqueidentifier,product_id uniqueidentifier,store_id nvarchar(128),terminal_id nvarchar(128),actor_id nvarchar(128),source_kind nvarchar(20),
    quantity_delta decimal(38,0),effective_at_raw nvarchar(28),effective_ticks decimal(20,0),recorded_at_raw nvarchar(28),recorded_ticks decimal(20,0),product_name nvarchar(max),sku nvarchar(max),barcode nvarchar(max),clock_state nvarchar(16),payload_hash char(64),payload_json nvarchar(max),author_proof_json nvarchar(max));
   IF EXISTS(SELECT id FROM @history_candidates GROUP BY id HAVING COUNT(*)<>1) OR EXISTS(SELECT 1 FROM @history_candidates WHERE store_id<>@history_branch)
    THROW 51031,'STOCK_HISTORY_INVALID_BATCH',1;
   IF EXISTS(SELECT 1 FROM @history_candidates r JOIN dbo.stock_history_movements m WITH(UPDLOCK,HOLDLOCK) ON m.id=r.id
    WHERE m.payload_hash<>r.payload_hash OR DATALENGTH(m.payload_json)<>DATALENGTH(r.payload_json)
     OR CONVERT(varbinary(max),m.payload_json)<>CONVERT(varbinary(max),r.payload_json)
     OR (m.author_proof_json IS NULL AND r.author_proof_json IS NOT NULL) OR (m.author_proof_json IS NOT NULL AND r.author_proof_json IS NULL)
     OR DATALENGTH(m.author_proof_json)<>DATALENGTH(r.author_proof_json)
     OR CONVERT(varbinary(max),m.author_proof_json)<>CONVERT(varbinary(max),r.author_proof_json)) THROW 51031,'STOCK_HISTORY_REPLAY_CONFLICT',1;
   DELETE r FROM @history_candidates r WHERE EXISTS(SELECT 1 FROM dbo.stock_history_movements m WITH(UPDLOCK,HOLDLOCK) WHERE m.id=r.id);
   DECLARE @history_count bigint=(SELECT COUNT_BIG(*) FROM @history_candidates);
   DECLARE @history_position table([cursor] bigint);
   IF @history_count>0 BEGIN
   UPDATE dbo.stock_history_heads SET local_committed_cursor=local_committed_cursor+@history_count,updated_at=SYSDATETIMEOFFSET()
    OUTPUT inserted.local_committed_cursor INTO @history_position WHERE store_id=@history_branch;
   DECLARE @history_inserted table(id uniqueidentifier);
   INSERT dbo.stock_history_movements(id,operation_id,product_id,store_id,terminal_id,actor_id,source_kind,quantity_delta,effective_at_raw,effective_ticks,
    recorded_at_raw,recorded_ticks,product_name,sku,barcode,clock_state,payload_hash,payload_json,local_cursor,author_proof_json,upload_aggregate_id)
    OUTPUT inserted.id INTO @history_inserted
    SELECT id,operation_id,product_id,store_id,terminal_id,actor_id,source_kind,quantity_delta,effective_at_raw,effective_ticks,recorded_at_raw,recorded_ticks,
     product_name,sku,barcode,clock_state,payload_hash,payload_json,(SELECT [cursor] FROM @history_position)-@history_count+ROW_NUMBER() OVER(ORDER BY id),author_proof_json,CONVERT(uniqueidentifier,@history_upload_aggregate) FROM @history_candidates;
   INSERT dbo.sync_change_journal(entity_type,entity_id,operation,branch_id,entity_version,aggregate_id)
    SELECT N'stock_history_movements',CONCAT(N'{"id":"',CONVERT(nvarchar(36),r.id),N'"}'),N'insert',r.store_id,1,CONVERT(uniqueidentifier,@history_upload_aggregate)
    FROM @history_candidates r JOIN @history_inserted inserted ON inserted.id=r.id;
   UPDATE h SET coverage_state=N'incomplete',coverage_generation=coverage_generation+1 FROM dbo.stock_history_heads h
    JOIN dbo.stock_history_baselines b ON b.id=h.baseline_id AND b.store_id=h.store_id WHERE h.store_id=@history_branch
     AND EXISTS(SELECT 1 FROM @history_candidates r WHERE r.effective_ticks<=b.cutoff_ticks);
   END;
  `);
 }
 async readMovements(input){
  const request=movementRequest(input);
  const {after:_after,productId:_productId,...reportInput}=request;
  return movementPage(request,await this.readPage(reportInput,request));
 }
 async readPage(input={},movements=null){
  if(typeof this.authorizeRead!=='function')contract.fail('PERMISSION_DENIED');
  const observedScope=await this.authorizeRead(input.export===true),scope=observedScope?Object.freeze({...observedScope}):null;
  if(!scope?.canViewInventory||typeof scope.contextKey!=='string'||!scope.contextKey||(input.export===true&&!scope.canExportReports))contract.fail('PERMISSION_DENIED');
  const branch=contract.identifier(scope.branchId),pool=this.manager.pool;
  const recheckRead=async()=>{
   const currentScope=await this.authorizeRead(input.export===true);this.assertCurrent();
   if(this.manager.pool!==pool||currentScope?.branchId!==scope.branchId||currentScope?.contextKey!==scope.contextKey||!currentScope.canViewInventory||
     (input.export===true&&!currentScope.canExportReports))contract.fail('ESTOCK_HISTORY_CONTEXT_CHANGED');
  };
  if(input.branchId!=null&&contract.identifier(input.branchId)!==branch)contract.fail('SYNC_BRANCH_FORBIDDEN');
  let cutoff=input.closedShiftId?null:contract.canonicalInstant(input.cutoff);
  const closedShift=input.closedShiftId?contract.identifier(input.closedShiftId,true):null;
  if(closedShift&&scope.canViewShiftHistory!==true)contract.fail('PERMISSION_DENIED');
  const zone=input.timeZone;if(typeof zone!=='string'||zone.length>100)contract.fail();
  try{new Intl.DateTimeFormat('en',{timeZone:zone}).format(0);}catch{contract.fail();}
  const limit=input.limit??100;if(!Number.isInteger(limit)||limit<1||limit>500)contract.fail();
  if(input.sourceRevision!=null&&(typeof input.sourceRevision!=='string'||input.sourceRevision.length>512))contract.fail();
  const after=input.after?contract.identifier(input.after,true):null;
  const page=await withStockHistoryReadSession(this.manager,()=>{
   this.assertCurrent();if(this.manager.pool!==pool)contract.fail('ESTOCK_HISTORY_CONTEXT_CHANGED');
  },async tx=>{
   if(closedShift){
    const shift=(await this.request(tx).input('history_shift',closedShift).input('history_branch',branch).query(`
      SELECT CONVERT(nvarchar(40),SWITCHOFFSET(CONVERT(datetimeoffset(7),closed_at),'+00:00'),127) closed_at
      FROM dbo.shifts WITH(HOLDLOCK,NOWAIT) WHERE id=CONVERT(uniqueidentifier,@history_shift) AND store_id=@history_branch AND CONVERT(varbinary(max),store_id)=CONVERT(varbinary(max),@history_branch)
       AND closed_at IS NOT NULL AND LOWER(status) IN(N'closed',N'completed');`)).recordset?.[0];
    if(!shift?.closed_at)contract.fail('ESTOCK_HISTORY_SHIFT_UNAVAILABLE');cutoff=contract.canonicalInstant(shift.closed_at);
   }
   if(movements&&cutoff!==movements.cutoff)contract.fail('ESTOCK_HISTORY_SOURCE_CHANGED');
   const cutoffTicks=String(contract.instant(cutoff));
   const period=require('./stock-history-period.cjs').stockHistoryPeriod(input.periodStart,cutoff,zone);
   const baselineLimit=period?String(contract.instant(period.start)-1n):cutoffTicks;
   const cap=await this.capability(tx);
   if(!cap.available)return {status:'unavailable',reasons:[cap.reason],cutoff,timeZone:zone,branchId:branch,...(period?{period}:{}),rows:[],next:null};
   const request=this.request(tx).input('history_branch',branch).input('history_ticks',cutoffTicks).input('history_after',after).input('history_limit',limit+1)
    .input('history_baseline_limit',baselineLimit).input('history_period_start',period?String(contract.instant(period.start)):null);
   const meta=(await request.query(`SELECT b.id baseline_id,h.coverage_state,CONVERT(nvarchar(30),h.committed_cursor) committed_cursor,
     CONVERT(nvarchar(30),h.local_committed_cursor) local_committed_cursor,CONVERT(nvarchar(30),h.coverage_generation) coverage_generation,
     CONVERT(nvarchar(30),h.coverage_from_ticks) coverage_from_ticks,CONVERT(nvarchar(30),h.coverage_through_ticks) coverage_through_ticks,
     CASE WHEN EXISTS(SELECT 1 FROM OPENJSON(h.terminal_watermarks) parsed
      WHERE parsed.[key] COLLATE Latin1_General_100_BIN2=N'stockHistoryDownload') THEN 1 ELSE 0 END download_present,
     JSON_VALUE(h.terminal_watermarks,'$.stockHistoryDownload.recorded') recorded_history,
     JSON_VALUE(h.terminal_watermarks,'$.stockHistoryDownload.headCursor') recorded_cursor,
     CONVERT(nvarchar(30),TRY_CONVERT(decimal(20,0),JSON_VALUE(h.terminal_watermarks,'$.stockHistoryDownload.automationThrough'))) automation_through,
     JSON_VALUE(h.terminal_watermarks,'$.stockHistoryDownload.projectOrigin') download_project,
     JSON_VALUE(h.terminal_watermarks,'$.stockHistoryDownload.terminalId') download_terminal,
     b.cutoff_at_raw,CONVERT(nvarchar(30),b.cutoff_ticks) cutoff_ticks,b.captured_at_raw,CONVERT(nvarchar(30),b.source_cursor) source_cursor,b.expected_pairs,b.verification_state,b.opening_kind,
     CONVERT(nvarchar(40),SYSUTCDATETIME(),127)+N'Z' read_at,
     (SELECT COUNT_BIG(*) FROM dbo.stock_history_movements m WITH(HOLDLOCK,NOWAIT)
      WHERE m.store_id=h.store_id AND CONVERT(varbinary(max),m.store_id)=CONVERT(varbinary(max),h.store_id)
       AND m.ingested_cursor IS NULL
       AND (m.clock_state<>N'verified' OR m.effective_ticks<=CONVERT(decimal(20,0),@history_ticks))) pending_at_cutoff,
     (SELECT COUNT_BIG(*) FROM dbo.stock_history_movements m WITH(HOLDLOCK,NOWAIT) WHERE m.store_id=h.store_id AND CONVERT(varbinary(max),m.store_id)=CONVERT(varbinary(max),h.store_id) AND m.ingested_cursor<=h.committed_cursor
      AND m.effective_ticks>b.cutoff_ticks AND m.effective_ticks<=CONVERT(decimal(20,0),@history_ticks) AND m.clock_state<>N'verified') uncertain_count,
     (SELECT COUNT_BIG(*) FROM dbo.stock_history_movements m WITH(HOLDLOCK,NOWAIT) WHERE m.store_id=h.store_id AND CONVERT(varbinary(max),m.store_id)=CONVERT(varbinary(max),h.store_id) AND m.ingested_cursor<=h.committed_cursor
      AND m.ingested_cursor>b.source_cursor AND m.effective_ticks<=b.cutoff_ticks) baseline_changed_count,
     (SELECT COUNT_BIG(*) FROM dbo.stock_history_movements m WITH(HOLDLOCK,NOWAIT) WHERE m.store_id=h.store_id AND CONVERT(varbinary(max),m.store_id)=CONVERT(varbinary(max),h.store_id) AND m.ingested_cursor<=h.committed_cursor
      AND m.effective_ticks<=CONVERT(decimal(20,0),@history_ticks)
      AND NOT EXISTS(SELECT 1 FROM dbo.stock_history_openings missing WITH(HOLDLOCK,NOWAIT) WHERE missing.baseline_id=b.id AND missing.store_id=h.store_id AND CONVERT(varbinary(max),missing.store_id)=CONVERT(varbinary(max),h.store_id) AND missing.product_id=m.product_id)) missing_opening_count,
     (SELECT COUNT_BIG(*) FROM dbo.stock_history_openings o WITH(HOLDLOCK,NOWAIT) WHERE o.store_id=h.store_id AND CONVERT(varbinary(max),o.store_id)=CONVERT(varbinary(max),h.store_id) AND o.baseline_id=b.id) actual_pairs
     FROM dbo.stock_history_heads h WITH(HOLDLOCK,NOWAIT)
     OUTER APPLY(SELECT TOP(1) prior.id FROM dbo.stock_history_baselines prior WITH(HOLDLOCK,NOWAIT)
      WHERE prior.store_id=h.store_id AND CONVERT(varbinary(max),prior.store_id)=CONVERT(varbinary(max),h.store_id) AND prior.verification_state=N'verified'
       AND (JSON_QUERY(h.terminal_watermarks,'$.stockHistoryDownload') IS NULL OR prior.id=h.baseline_id)
       AND prior.cutoff_ticks<=CONVERT(decimal(20,0),@history_baseline_limit)
      ORDER BY prior.cutoff_ticks DESC,prior.id DESC) eligible
     LEFT JOIN dbo.stock_history_baselines b WITH(HOLDLOCK,NOWAIT) ON b.id=COALESCE(eligible.id,h.baseline_id) AND b.store_id=h.store_id AND CONVERT(varbinary(max),b.store_id)=CONVERT(varbinary(max),h.store_id)
     WHERE h.store_id=@history_branch AND CONVERT(varbinary(max),h.store_id)=CONVERT(varbinary(max),@history_branch);`)).recordset?.[0];
   const downloadMatches=Boolean(scope.projectOrigin&&scope.terminalId&&
    meta?.download_project===scope.projectOrigin&&meta.download_terminal===scope.terminalId);
   if(meta?.download_present===1&&!downloadMatches)return{
    status:'unavailable',reasons:['STOCK_HISTORY_REPLICA_MISMATCH'],cutoff,timeZone:zone,
    branchId:branch,...(period?{period}:{}),rows:[],next:null,
   };
   if(scope.requiresReplicaProof&&!downloadMatches)return{
    status:'unavailable',reasons:[meta?.baseline_id?'UNVERIFIED_OPENING':'NO_VERIFIED_OPENING'],cutoff,timeZone:zone,
    branchId:branch,...(period?{period}:{}),rows:[],next:null,
   };
   const recordedProof=Boolean(meta?.coverage_state==='incomplete'&&
    meta.recorded_history==='true'&&meta.recorded_cursor===meta.committed_cursor&&meta.coverage_through_ticks!=null&&
    downloadMatches);
   const exactOpening=recordedProof&&!period&&meta.cutoff_ticks===cutoffTicks&&
    BigInt(String(meta.baseline_changed_count??0))===0n;
   const recorded=recordedProof&&!exactOpening&&!input.verifiedOnly&&!input.export&&!closedShift&&!movements;
   const automationThrough=downloadMatches&&meta.recorded_cursor===meta.committed_cursor&&meta.automation_through!=null
    ?BigInt(meta.automation_through):null;
   const quiet=automationThrough!==null&&meta.coverage_state==='complete'&&meta.committed_cursor===meta.source_cursor&&
    !input.verifiedOnly&&!input.export&&!closedShift&&!movements&&meta.coverage_through_ticks!=null&&
    BigInt(cutoffTicks)>BigInt(meta.coverage_through_ticks)&&BigInt(cutoffTicks)<=automationThrough;
   const verifiedRecorded=(recorded&&automationThrough!==null&&BigInt(cutoffTicks)<=automationThrough)||quiet;
   const through=quiet?String(automationThrough):meta?.coverage_through_ticks;
   const readAt=recorded?contract.utc(BigInt(meta.coverage_through_ticks)):meta?.read_at;
   const reasons=[];
   if(!recorded&&readAt&&contract.instant(cutoff)>contract.instant(readAt))reasons.push('FUTURE_CUTOFF');
   if(!meta?.baseline_id||!meta.cutoff_at_raw)reasons.push('NO_VERIFIED_OPENING');
   else{
    if(meta.verification_state!=='verified'||String(meta.expected_pairs)!==String(meta.actual_pairs))reasons.push('UNVERIFIED_OPENING');
    if(contract.instant(cutoff)<contract.instant(meta.cutoff_at_raw)||(period&&contract.instant(period.start)<=contract.instant(meta.cutoff_at_raw)))reasons.push('BEFORE_BASELINE');
    if((!recorded&&!exactOpening&&meta.coverage_state!=='complete')||meta.coverage_from_ticks==null||through==null||
      BigInt(String(meta.coverage_from_ticks??0))>BigInt(String(meta.cutoff_ticks??0))||BigInt(through)<BigInt(cutoffTicks))reasons.push('INCOMPLETE_MOVEMENTS');
    if(BigInt(String(meta.pending_at_cutoff??0))>0n)reasons.push('PENDING_UPLOADS');
    if(!recorded&&BigInt(String(meta.uncertain_count??0))>0n)reasons.push('CLOCK_UNVERIFIED');
    if(!recorded&&BigInt(String(meta.baseline_changed_count??0))>0n)reasons.push('BASELINE_PREHISTORY_CHANGED');
    if(!recorded&&BigInt(String(meta.missing_opening_count??0))>0n)reasons.push('MISSING_OPENING');
   }
   const interval=period?`period:${period.start}:${cutoff}`:`point:${cutoff}`;
   const revision=meta?`${recorded||quiet?'recorded:':''}${cap.databaseKey}:${branch}:${meta.committed_cursor}:${meta.local_committed_cursor}:${meta.coverage_generation}:${meta.baseline_id??''}:${interval}:${zone}`:null;
   if(input.sourceRevision!=null&&input.sourceRevision!==revision)contract.fail('ESTOCK_HISTORY_SOURCE_CHANGED');
   if(reasons.length){
    const latestRecorded=recorded&&reasons.length===1&&reasons[0]==='INCOMPLETE_MOVEMENTS'&&BigInt(cutoffTicks)>BigInt(meta.coverage_through_ticks);
    return{status:reasons.some(reason=>['BEFORE_BASELINE','FUTURE_CUTOFF'].includes(reason))?'unsupported':'incomplete',reasons,cutoff,timeZone:zone,branchId:branch,
     baselineAt:meta?.cutoff_at_raw??null,coverageThroughTicks:meta?.coverage_through_ticks==null||(input.verifiedOnly&&recordedProof)?null:String(meta.coverage_through_ticks),
     pendingCount:String(meta?.pending_at_cutoff??0),sourceRevision:revision,...(period?{period}:{}),
     ...(latestRecorded?{readAt,recordedThrough:readAt}:{}),rows:[],next:null};}
   if(movements){
    return {status:'complete',reasons:[],baselineAt:meta.cutoff_at_raw,...await readVerifiedMovements(this.request(tx),movements,meta)};
   }
   request.input('history_baseline',meta.baseline_id).input('history_cursor',String(meta.committed_cursor)).input('history_baseline_ticks',String(meta.cutoff_ticks)).input('history_page_size',limit)
    .input('history_recorded',recorded?1:0).input('history_opening_cursor',String(meta.source_cursor));
   const result=await request.query(readPageSql),wire=result.recordset?.[0];
   if(!wire||typeof wire.rows_json!=='string'||Buffer.byteLength(wire.rows_json,'utf8')>245760)contract.fail('ESTOCK_HISTORY_OVERSIZED');
   const rows=JSON.parse(wire.rows_json);
   if(!Array.isArray(rows)||rows.length>limit)contract.fail();
   return{status:recorded&&!verifiedRecorded?'incomplete':'complete',reasons:recorded&&!verifiedRecorded?['WRITER_COVERAGE_UNKNOWN']:[],cutoff,timeZone:zone,branchId:branch,baselineAt:meta.cutoff_at_raw,
    ...(!period&&meta.cutoff_ticks===cutoffTicks&&['physical_count','system_snapshot'].includes(meta.opening_kind)
     ?{openingBasis:meta.opening_kind}:{}),
    readAt:contract.canonicalInstant(readAt),sourceRevision:revision,pendingCount:'0',restatable:true,
    ...(recorded||quiet?{coverageThroughTicks:String(through),coverage:{acceptedLedger:'complete',writers:verifiedRecorded?'confirmed':'unknown',
     balanceGrade:verifiedRecorded?'verified':'recorded_provisional',timeGrade:'recorded'}}:{}),
    ...(period?{period}:{}),rows,next:wire.next_id?String(wire.next_id).toLowerCase():null};
  });
  await recheckRead();return page;
 }
}
module.exports={StockHistoryStore,physicalShape,productsIn,newOperationId:randomUUID};
