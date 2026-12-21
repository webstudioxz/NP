-- Add an optional authenticated owner to plan payment tickets.
-- Existing tickets remain unchanged; deleting an auth user preserves the ticket.
ALTER TABLE public.pagos_planes
  ADD COLUMN IF NOT EXISTS owner_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'pagos_planes_owner_id_fkey'
      AND conrelid = 'public.pagos_planes'::regclass
  ) THEN
    ALTER TABLE public.pagos_planes
      ADD CONSTRAINT pagos_planes_owner_id_fkey
      FOREIGN KEY (owner_id)
      REFERENCES auth.users(id)
      ON DELETE SET NULL;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS pagos_planes_owner_id_idx
  ON public.pagos_planes(owner_id)
  WHERE owner_id IS NOT NULL;
