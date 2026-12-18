IF COL_LENGTH(N'dbo.purchase_orders', N'description') IS NULL
  ALTER TABLE dbo.[purchase_orders] ADD [description] nvarchar(max) NULL;
IF NOT EXISTS(SELECT 1 FROM dbo.pos_schema_migrations WHERE version=25)
  INSERT dbo.pos_schema_migrations(version,name) VALUES(25,N'purchase_order_description');
