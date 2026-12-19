-- Additive local storage. The host owns the transaction. Upload progress
-- belongs to sync_change_journal, never to a second queue or to this cache.
IF OBJECT_ID(N'dbo.wholesale_grants', N'U') IS NULL
CREATE TABLE dbo.wholesale_grants(
 grant_id uniqueidentifier NOT NULL PRIMARY KEY,
 branch_id nvarchar(128) NOT NULL, terminal_id uniqueidentifier NOT NULL,
 installation uniqueidentifier NOT NULL, actor_id uniqueidentifier NOT NULL,
 grant_json nvarchar(max) NOT NULL CHECK(ISJSON(grant_json)=1),
 grant_digest char(64) NOT NULL, closed bit NOT NULL DEFAULT(0)
);
IF OBJECT_ID(N'dbo.wholesale_units', N'U') IS NULL
CREATE TABLE dbo.wholesale_units(
 grant_id uniqueidentifier NOT NULL REFERENCES dbo.wholesale_grants(grant_id),
 product_id uniqueidentifier NOT NULL, units int NOT NULL CHECK(units>=0),
 PRIMARY KEY(grant_id,product_id)
);
IF OBJECT_ID(N'dbo.wholesale_documents',N'U') IS NULL
CREATE TABLE dbo.wholesale_documents(
 operation_id uniqueidentifier NOT NULL PRIMARY KEY,
 grant_id uniqueidentifier NOT NULL REFERENCES dbo.wholesale_grants(grant_id),
 document_no bigint NOT NULL UNIQUE, command_digest char(64) NOT NULL,
 signed_json nvarchar(max) NOT NULL CHECK(ISJSON(signed_json)=1),
 accepted_json nvarchar(max) NULL CHECK(accepted_json IS NULL OR ISJSON(accepted_json)=1)
);

IF OBJECT_ID(N'dbo.wholesale_plans',N'U') IS NULL
CREATE TABLE dbo.wholesale_plans(
 grant_id uniqueidentifier NOT NULL PRIMARY KEY, branch_id nvarchar(128) NOT NULL,
 terminal_id uniqueidentifier NOT NULL, installation uniqueidentifier NOT NULL,
 actor_id uniqueidentifier NOT NULL, own_plan bit NOT NULL,
 lines nvarchar(max) NOT NULL CHECK(ISJSON(lines)=1),
 phase varchar(12) NOT NULL CHECK(phase IN('intent','protected','granted','returning','checking','closed'))
);
-- A peer never receives the issuing till's invoice numbers or customer records.
EXEC sys.sp_executesql N'CREATE OR ALTER VIEW dbo.wholesale_floors AS
 SELECT product_id,branch_id,SUM(CONVERT(bigint,units)) held FROM (
  SELECT u.product_id,g.branch_id,u.units FROM dbo.wholesale_units u
    JOIN dbo.wholesale_grants g ON g.grant_id=u.grant_id WHERE u.units>0 AND g.closed=0
  UNION ALL
  SELECT item.productId,p.branch_id,item.quantity FROM dbo.wholesale_plans p
    CROSS APPLY OPENJSON(p.lines) WITH(productId uniqueidentifier,quantity int) item
    WHERE p.phase IN (''protected'',''returning'') AND NOT EXISTS
      (SELECT 1 FROM dbo.wholesale_grants g WHERE g.grant_id=p.grant_id)
 ) s GROUP BY product_id,branch_id;';
EXEC sys.sp_executesql N'CREATE OR ALTER TRIGGER dbo.wholesale_reservation_floor ON dbo.products AFTER UPDATE, DELETE AS
BEGIN
 SET NOCOUNT ON;
 -- A peer that has seen closure must catch up before spending stale stock.
 -- Only a canonical download can replace the pending snapshot. All active
 -- holds remain protected for every writer, including the download itself.
 IF OBJECT_ID(N''tempdb..#wholesale_stock_download'') IS NULL AND EXISTS(
   SELECT 1 FROM dbo.wholesale_plans p WITH(HOLDLOCK)
     CROSS APPLY OPENJSON(p.lines) WITH(productId uniqueidentifier) l
     JOIN deleted d ON l.productId=d.id LEFT JOIN inserted i ON i.id=d.id
   WHERE p.phase=''checking'' AND (i.id IS NULL OR i.stock_by_store<>d.stock_by_store
     OR i.stock_quantity<>d.stock_quantity OR i.is_archived=1 OR i.deleted_at IS NOT NULL)
 ) THROW 51203, ''Synchronize the closed wholesale allocation before issuing this item.'',1;
 IF EXISTS (
  SELECT 1 FROM deleted d
   LEFT JOIN inserted i ON i.id=d.id
   JOIN dbo.wholesale_floors limits WITH(HOLDLOCK) ON limits.product_id=d.id
   OUTER APPLY(SELECT TRY_CONVERT(bigint,[value]) actual FROM OPENJSON(i.stock_by_store)
     WHERE [key] COLLATE Latin1_General_100_BIN2=limits.branch_id COLLATE Latin1_General_100_BIN2) inventory
   WHERE i.id IS NULL OR i.is_archived=1 OR i.deleted_at IS NOT NULL OR inventory.actual IS NULL OR inventory.actual<limits.held
     OR (i.stock_quantity<d.stock_quantity AND i.stock_by_store=d.stock_by_store)
 ) THROW 51201, ''Some units are reserved for wholesale. Verify availability before issuing stock.'',1;
END;';
EXEC sys.sp_executesql N'CREATE OR ALTER VIEW dbo.wholesale_free AS
 SELECT f.product_id,f.branch_id,stock.actual-f.held-ISNULL(booked.units,0) free_units
   FROM dbo.wholesale_floors f LEFT JOIN dbo.products p ON p.id=f.product_id AND p.is_archived=0 AND p.deleted_at IS NULL
   OUTER APPLY (SELECT TRY_CONVERT(bigint,[value]) actual FROM OPENJSON(p.stock_by_store)
     WHERE [key] COLLATE Latin1_General_100_BIN2=f.branch_id COLLATE Latin1_General_100_BIN2) stock
   OUTER APPLY (SELECT SUM(CONVERT(bigint,l.qty)) units FROM dbo.bookings b
     CROSS APPLY OPENJSON(b.lines) WITH (productId nvarchar(100),qty int,credit bit) l
     WHERE b.store_id=f.branch_id AND b.status=N''active'' AND ISNULL(l.credit,0)=0
       AND TRY_CONVERT(uniqueidentifier,l.productId)=f.product_id) booked;';
EXEC sys.sp_executesql N'CREATE OR ALTER TRIGGER dbo.wholesale_booking_floor ON dbo.bookings AFTER INSERT,UPDATE AS
BEGIN
 SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted i CROSS APPLY OPENJSON(i.lines) j
   JOIN dbo.wholesale_plans p WITH(HOLDLOCK) ON p.branch_id=i.store_id
   CROSS APPLY OPENJSON(p.lines) WITH(productId uniqueidentifier) l
   WHERE i.status=N''active'' AND p.phase=''checking'' AND l.productId=TRY_CONVERT(uniqueidentifier,JSON_VALUE(j.value,''$.productId'')))
   THROW 51203, ''Synchronize the closed wholesale allocation before booking this item.'',1;
 IF EXISTS(SELECT 1 FROM inserted i CROSS APPLY OPENJSON(i.lines) j JOIN dbo.wholesale_free f WITH(HOLDLOCK)
   ON TRY_CONVERT(uniqueidentifier,JSON_VALUE(j.value,''$.productId''))=f.product_id AND f.branch_id=i.store_id
   WHERE i.status=N''active'' AND (f.free_units IS NULL OR f.free_units<0))
   THROW 51202, ''Some units are reserved for wholesale. Check the booking quantity.'',1;
END;';
