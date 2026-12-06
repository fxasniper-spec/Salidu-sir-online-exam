-- ============================================================================
-- Student & Class Management Upgrade Migration (Idempotent)
-- Adds privacy-friendly Birthday login support, nullable phone/NIC, and
-- indexes for fast 2-level (Exam Year + Institute) filtering.
-- Run this in Supabase SQL Editor.
-- ============================================================================

ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS email text;

ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS phone text;

ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS birthday text;

ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS address text;

ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS exam_year_id uuid REFERENCES public.exam_years(id) ON DELETE RESTRICT;

ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS nic text;

ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS institute text;

ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS district text;

ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS whatsapp text;

DO $$
BEGIN
  ALTER TABLE IF EXISTS public.students ALTER COLUMN phone DROP NOT NULL;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE IF EXISTS public.students ALTER COLUMN nic DROP NOT NULL;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_students_auth_id
  ON public.students (auth_id);

CREATE INDEX IF NOT EXISTS idx_students_institute
  ON public.students (institute)
  WHERE institute IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_students_birthday
  ON public.students (birthday)
  WHERE birthday IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_students_nic
  ON public.students (nic)
  WHERE nic IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_students_exam_year_institute
  ON public.students (exam_year_id, institute);

-- Ensure admin helper function exists
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid());
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- Table-level grants & RLS policies for public.students
REVOKE ALL ON TABLE public.students FROM PUBLIC, anon;
GRANT ALL ON TABLE public.students TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.students TO authenticated;

ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS students_admin_all ON public.students;
CREATE POLICY students_admin_all
  ON public.students
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS students_student_select_own ON public.students;
CREATE POLICY students_student_select_own
  ON public.students
  FOR SELECT
  TO authenticated
  USING (auth_id = auth.uid());

-- Ensure settings singleton row exists for storing managed institutes list
INSERT INTO public.settings (id, data)
VALUES (1, '{}'::jsonb)
ON CONFLICT (id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
