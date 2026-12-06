-- ============================================================================
-- Student & Class Management Upgrade Migration (Idempotent)
-- Adds NIC support and indexes for fast 2-level (Exam Year + Institute) filtering.
-- Run this in Supabase SQL Editor.
-- ============================================================================

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS nic text;

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS institute text;

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS district text;

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS whatsapp text;

CREATE INDEX IF NOT EXISTS idx_students_institute
  ON public.students (institute)
  WHERE institute IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_students_nic
  ON public.students (nic)
  WHERE nic IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_students_exam_year_institute
  ON public.students (exam_year_id, institute);

-- Ensure settings singleton row exists for storing managed institutes list
INSERT INTO public.settings (id, data)
VALUES (1, '{}'::jsonb)
ON CONFLICT (id) DO NOTHING;
