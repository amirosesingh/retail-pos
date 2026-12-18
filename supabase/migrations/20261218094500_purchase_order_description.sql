-- Nullable for all existing receiving records and older clients.
ALTER TABLE public.purchase_orders ADD COLUMN IF NOT EXISTS description text;
NOTIFY pgrst, 'reload schema';
