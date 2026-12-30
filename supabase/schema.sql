-- ============================================================================
-- Smart Doorbell IoT - Supabase (PostgreSQL) Schema
-- Table: doorbell_logs
-- ============================================================================

-- Enable UUID generation extension if not already enabled
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Enum-like check constraint for doorbell notification lifecycle
CREATE TABLE IF NOT EXISTS public.doorbell_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL DEFAULT 'esp32-bell-01',
  status TEXT NOT NULL DEFAULT 'DELIVERED'
    CHECK (status IN ('SENDING', 'DELIVERED', 'READ', 'REPLIED', 'EXPIRED')),
  reply_type TEXT
    CHECK (reply_type IS NULL OR reply_type IN ('QUICK', 'CUSTOM')),
  reply_message TEXT,
  ring_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ,
  replied_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for fast dashboard queries and event correlation
CREATE INDEX IF NOT EXISTS idx_doorbell_logs_ring_at
  ON public.doorbell_logs (ring_at DESC);

CREATE INDEX IF NOT EXISTS idx_doorbell_logs_device_status
  ON public.doorbell_logs (device_id, status);

CREATE INDEX IF NOT EXISTS idx_doorbell_logs_event_id
  ON public.doorbell_logs (event_id);

-- Automatically update updated_at timestamp on row changes
CREATE OR REPLACE FUNCTION public.set_doorbell_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_doorbell_logs_updated_at ON public.doorbell_logs;
CREATE TRIGGER trg_doorbell_logs_updated_at
  BEFORE UPDATE ON public.doorbell_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_doorbell_updated_at();

-- Enable Row Level Security (RLS)
ALTER TABLE public.doorbell_logs ENABLE ROW LEVEL SECURITY;

-- Note:
-- The Express.js backend uses SUPABASE_SERVICE_ROLE_KEY (which bypasses RLS safely on the server).
-- If you also want read-only public/anon dashboard access directly via Supabase client,
-- keep the SELECT policy below; otherwise restrict it to authenticated users.
DROP POLICY IF EXISTS "Allow read doorbell_logs for dashboard" ON public.doorbell_logs;
CREATE POLICY "Allow read doorbell_logs for dashboard"
  ON public.doorbell_logs
  FOR SELECT
  USING (true);

-- Convenience view for latest doorbell status
CREATE OR REPLACE VIEW public.latest_doorbell_event AS
SELECT
  id,
  event_id,
  device_id,
  status,
  reply_type,
  reply_message,
  ring_at,
  read_at,
  replied_at
FROM public.doorbell_logs
ORDER BY ring_at DESC
LIMIT 1;

-- Explicit table & schema grants for Supabase Data API roles (required on newer projects)
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.doorbell_logs TO service_role;
GRANT SELECT ON TABLE public.doorbell_logs TO anon, authenticated;
GRANT SELECT ON TABLE public.latest_doorbell_event TO anon, authenticated, service_role;
