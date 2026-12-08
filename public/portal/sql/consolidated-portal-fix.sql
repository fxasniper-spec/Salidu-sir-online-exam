-- ============================================================================
-- SALIDU MADUKRISHAN | A/L SINHALA PORTAL — CONSOLIDATED IDEMPOTENT SQL FIX
-- Safe & Non-Destructive: Uses IF NOT EXISTS, ADD COLUMN IF NOT EXISTS,
-- and CREATE OR REPLACE in exact dependency order.
--
-- Fixes & installs everything required by the current codebase:
--   1. public.students extra columns (institute, district, nic, whatsapp, address, exam_year_id) + indexes
--   2. public.pdf_exams extra columns (target_batches, external_pdf_url, answers_released, max_attempts) + updated guard trigger
--   2b. public.papers extra columns (starts_at, ends_at, review_mode, answers_released, max_attempts)
--   3. public.mcq_attempts & public.pdf_attempts multi-attempt indexes & public.results.idempotency_key + RLS
--   4. Multi-batch & Institute targeting + updated RLS on papers, questions & pdf_exams
--   5. Latest RPCs: get_student_bootstrap, mcq_start_exam, mcq_save_answers, mcq_submit_exam_safe,
--      submit_exam, result_review, pdfx_start_exam, pdfx_list_student_exams, pdfx_list_student_results,
--      pdfx_save_answers_batch, pdfx_submit_exam, pdfx_submit_exam_safe, pdfx_get_review
--   6. public.ranking_groups + public.ranking_group_exams (with all columns + FK) + RLS + RPCs
--   7. Ends with ANALYZE; and NOTIFY pgrst, 'reload schema';
--
-- Run once in Supabase Dashboard -> SQL Editor.
-- ============================================================================

SET check_function_bodies = off;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ----------------------------------------------------------------------------
-- 1. CORE ACCESS HELPER FUNCTIONS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid());
$$;

CREATE OR REPLACE FUNCTION public.pdfx_is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid());
$$;

CREATE OR REPLACE FUNCTION public.pdfx_is_student()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.students
    WHERE auth_id = auth.uid() AND status = 'Active'
  );
$$;

CREATE OR REPLACE FUNCTION public.my_batch()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT batch FROM public.students WHERE auth_id = auth.uid() AND status = 'Active';
$$;

CREATE OR REPLACE FUNCTION public.my_student_id()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id FROM public.students WHERE auth_id = auth.uid() AND status = 'Active';
$$;

-- ----------------------------------------------------------------------------
-- 2. ADDITIVE SCHEMA COLUMNS & MISSING TABLES
-- ----------------------------------------------------------------------------

-- 2a. public.students columns
ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS exam_year_id uuid REFERENCES public.exam_years(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS birthday text,
  ADD COLUMN IF NOT EXISTS nic text,
  ADD COLUMN IF NOT EXISTS whatsapp text,
  ADD COLUMN IF NOT EXISTS address text,
  ADD COLUMN IF NOT EXISTS institute text,
  ADD COLUMN IF NOT EXISTS district text;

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

CREATE INDEX IF NOT EXISTS idx_students_auth_id ON public.students (auth_id);
CREATE INDEX IF NOT EXISTS idx_students_exam_year_status ON public.students (exam_year_id, status);
CREATE INDEX IF NOT EXISTS idx_students_institute ON public.students (institute) WHERE institute IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_students_district ON public.students (district) WHERE district IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_students_birthday ON public.students (birthday) WHERE birthday IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_students_nic ON public.students (nic) WHERE nic IS NOT NULL;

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

-- 2b. public.published_exam_history (ensure table & exam_year column)
CREATE TABLE IF NOT EXISTS public.published_exam_history (
  id text PRIMARY KEY,
  exam_id text NOT NULL,
  exam_type text NOT NULL CHECK (exam_type IN ('PDF', 'MCQ')),
  exam_name text NOT NULL,
  exam_year text,
  published_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'Published',
  created_by uuid DEFAULT auth.uid()
);

ALTER TABLE public.published_exam_history
  ADD COLUMN IF NOT EXISTS exam_year text;

CREATE INDEX IF NOT EXISTS idx_pub_history_type_date
  ON public.published_exam_history (exam_type, published_at DESC);

REVOKE ALL ON TABLE public.published_exam_history FROM PUBLIC, anon;
GRANT ALL ON TABLE public.published_exam_history TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.published_exam_history TO authenticated;

ALTER TABLE public.published_exam_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view published exam history" ON public.published_exam_history;
CREATE POLICY "Admins can view published exam history"
  ON public.published_exam_history FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Admins can insert published exam history" ON public.published_exam_history;
CREATE POLICY "Admins can insert published exam history"
  ON public.published_exam_history FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Admins can update published exam history" ON public.published_exam_history;
CREATE POLICY "Admins can update published exam history"
  ON public.published_exam_history FOR UPDATE TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Admins can delete published exam history" ON public.published_exam_history;
CREATE POLICY "Admins can delete published exam history"
  ON public.published_exam_history FOR DELETE TO authenticated
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.admin_delete_published_exam_history(p_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted_id text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(trim(p_id), '') = '' THEN
    RETURN false;
  END IF;
  DELETE FROM public.published_exam_history
  WHERE id = trim(p_id)
  RETURNING id INTO v_deleted_id;
  RETURN v_deleted_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_published_exam_history(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_delete_published_exam_history(text) TO authenticated;

-- 2c. public.pdf_exams & public.papers columns + indexes + R2/CDN-safe guard trigger
ALTER TABLE IF EXISTS public.pdf_exams
  ADD COLUMN IF NOT EXISTS target_batches text[],
  ADD COLUMN IF NOT EXISTS external_pdf_url text,
  ADD COLUMN IF NOT EXISTS answers_released boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS max_attempts integer DEFAULT 1;

ALTER TABLE IF EXISTS public.papers
  ADD COLUMN IF NOT EXISTS starts_at timestamptz,
  ADD COLUMN IF NOT EXISTS ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_mode text NOT NULL DEFAULT 'immediately',
  ADD COLUMN IF NOT EXISTS answers_released boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS max_attempts integer DEFAULT 1;

DO $$
BEGIN
  IF to_regclass('public.papers') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.papers'::regclass
      AND conname = 'papers_review_mode_check'
  ) THEN
    ALTER TABLE public.papers
      ADD CONSTRAINT papers_review_mode_check
      CHECK (review_mode IN ('immediately', 'after_close', 'never'));
  END IF;
  IF to_regclass('public.papers') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.papers'::regclass
      AND conname = 'papers_max_attempts_check'
  ) THEN
    ALTER TABLE public.papers
      ADD CONSTRAINT papers_max_attempts_check
      CHECK (max_attempts IS NULL OR max_attempts >= 1);
  END IF;
  IF to_regclass('public.pdf_exams') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pdf_exams'::regclass
      AND conname = 'pdf_exams_max_attempts_check'
  ) THEN
    ALTER TABLE public.pdf_exams
      ADD CONSTRAINT pdf_exams_max_attempts_check
      CHECK (max_attempts IS NULL OR max_attempts >= 1);
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$
BEGIN
  IF to_regclass('public.pdf_exams') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_exams_target_batches ON public.pdf_exams USING GIN (target_batches)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_exams_pub_created ON public.pdf_exams (is_published, created_at DESC)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_exams_year ON public.pdf_exams (exam_year_id) WHERE is_published = true';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.pdfx_exam_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF tg_op = 'UPDATE' THEN
    IF (new.question_count <> old.question_count
        OR new.option_count <> old.option_count
        OR new.marks_per_question <> old.marks_per_question
        OR new.negative_marks <> old.negative_marks
        OR new.pdf_path IS DISTINCT FROM old.pdf_path
        OR new.external_pdf_url IS DISTINCT FROM old.external_pdf_url)
       AND EXISTS (SELECT 1 FROM public.pdf_attempts WHERE exam_id = old.id) THEN
      RAISE EXCEPTION 'Students have already started this exam. Questions, options, marks and the PDF can no longer be changed.';
    END IF;
    DELETE FROM public.pdf_exam_keys
      WHERE exam_id = new.id AND (q_no > new.question_count OR correct > new.option_count);
  END IF;

  IF new.is_published THEN
    IF coalesce(nullif(trim(new.pdf_path), ''), nullif(trim(new.external_pdf_url), '')) IS NULL THEN
      RAISE EXCEPTION 'Upload the question paper PDF before publishing.';
    END IF;
    IF (SELECT count(*) FROM public.pdf_exam_keys WHERE exam_id = new.id) < new.question_count THEN
      RAISE EXCEPTION 'The answer key is incomplete. Set the correct answer for every question before publishing.';
    END IF;
  END IF;
  RETURN new;
END;
$$;

-- 2d. public.results idempotency & public.mcq_attempts
ALTER TABLE IF EXISTS public.results
  ADD COLUMN IF NOT EXISTS idempotency_key text;

CREATE UNIQUE INDEX IF NOT EXISTS results_idempotency_key_uq
  ON public.results (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.mcq_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  paper_id text NOT NULL REFERENCES public.papers(id) ON DELETE CASCADE,
  student_id text NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_saved_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz NULL,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,
  flagged jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted')),
  result_id text NULL,
  submission_nonce text NULL
);

ALTER TABLE public.mcq_attempts ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'mcq_attempts' AND policyname = 'mcq_attempts_student_select_own'
  ) THEN
    CREATE POLICY mcq_attempts_student_select_own
      ON public.mcq_attempts FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.students s
          WHERE s.id = mcq_attempts.student_id AND s.auth_id = auth.uid()
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'mcq_attempts' AND policyname = 'mcq_attempts_admin_all'
  ) THEN
    CREATE POLICY mcq_attempts_admin_all
      ON public.mcq_attempts FOR ALL TO authenticated
      USING (public.is_admin()) WITH CHECK (public.is_admin());
  END IF;
END $$;

REVOKE ALL ON public.mcq_attempts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.mcq_attempts TO authenticated;

CREATE INDEX IF NOT EXISTS idx_papers_status_created ON public.papers (status, created_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_questions_paper_pos ON public.questions (paper_id, position, id);
CREATE INDEX IF NOT EXISTS idx_question_answers_qid ON public.question_answers (question_id);
CREATE INDEX IF NOT EXISTS idx_results_student_submitted ON public.results (student_id, submitted_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_results_paper_submitted ON public.results (paper_id, submitted_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mcq_attempts_active_per_student ON public.mcq_attempts (paper_id, student_id) WHERE status = 'in_progress';
CREATE INDEX IF NOT EXISTS idx_mcq_attempts_student_paper ON public.mcq_attempts (student_id, paper_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mcq_attempts_nonce ON public.mcq_attempts (submission_nonce) WHERE submission_nonce IS NOT NULL;

DO $$
DECLARE
  v_rec record;
BEGIN
  IF to_regclass('public.pdf_exam_keys') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_exam_keys_exam_q ON public.pdf_exam_keys (exam_id, q_no)';
  END IF;
  IF to_regclass('public.pdf_attempts') IS NOT NULL THEN
    -- Drop any legacy full-table UNIQUE constraint/index on (exam_id, student_id) so multi-attempt PDF exams work
    FOR v_rec IN
      SELECT c.conname, true AS is_con
      FROM pg_constraint c
      WHERE c.conrelid = 'public.pdf_attempts'::regclass
        AND c.contype = 'u'
        AND (
          SELECT array_agg(a.attname::text ORDER BY a.attname::text)
          FROM unnest(c.conkey) AS k(attnum)
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
        ) = ARRAY['exam_id', 'student_id']
      UNION ALL
      SELECT ic.relname AS conname, false AS is_con
      FROM pg_index ix
      JOIN pg_class ic ON ic.oid = ix.indexrelid
      WHERE ix.indrelid = 'public.pdf_attempts'::regclass
        AND ix.indisunique = true
        AND ix.indisprimary = false
        AND ix.indpred IS NULL
        AND NOT EXISTS (SELECT 1 FROM pg_constraint c2 WHERE c2.conindid = ix.indexrelid)
        AND (
          SELECT array_agg(a.attname::text ORDER BY a.attname::text)
          FROM unnest(ix.indkey) AS k(attnum)
          JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
        ) = ARRAY['exam_id', 'student_id']
    LOOP
      IF v_rec.is_con THEN
        EXECUTE format('ALTER TABLE public.pdf_attempts DROP CONSTRAINT IF EXISTS %I', v_rec.conname);
      ELSE
        EXECUTE format('DROP INDEX IF EXISTS public.%I', v_rec.conname);
      END IF;
    END LOOP;

    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_attempts_exam_student ON public.pdf_attempts (exam_id, student_id)';
    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS idx_pdf_attempts_active_per_student ON public.pdf_attempts (exam_id, student_id) WHERE submitted_at IS NULL';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_attempts_exam_submitted ON public.pdf_attempts (exam_id, submitted_at DESC)';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. MULTI-BATCH + INSTITUTE TARGETING & RLS ALIGNMENT
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.classpro_student_matches_targets(
  p_targets text[],
  p_year_label text,
  p_institute text,
  p_fallback_year_id uuid DEFAULT NULL,
  p_student_year_id uuid DEFAULT NULL,
  p_empty_allows_all boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_year_norm text := lower(trim(coalesce(p_year_label, '')));
  v_year_digits text := '';
  v_inst_norm text := lower(trim(coalesce(p_institute, '')));
  v_tok text;
  v_sep integer;
  v_tok_year text;
  v_tok_inst text;
  v_matched_digits text[];
BEGIN
  IF v_year_norm <> '' THEN
    v_matched_digits := regexp_match(v_year_norm, '(\d{4})');
    IF v_matched_digits IS NOT NULL THEN
      v_year_digits := v_matched_digits[1];
      IF v_year_norm ~ '^\d{4}$' THEN
        v_year_norm := v_year_digits || ' a/l';
      END IF;
    END IF;
  END IF;

  IF p_targets IS NULL OR coalesce(array_length(p_targets, 1), 0) = 0 THEN
    IF p_fallback_year_id IS NOT NULL THEN
      RETURN p_student_year_id IS NOT DISTINCT FROM p_fallback_year_id;
    END IF;
    RETURN p_empty_allows_all;
  END IF;

  FOREACH v_tok IN ARRAY p_targets
  LOOP
    v_tok := trim(coalesce(v_tok, ''));
    IF v_tok = '' THEN
      CONTINUE;
    END IF;

    IF lower(v_tok) IN ('all', 'all years', 'all students', 'all batches') THEN
      RETURN true;
    END IF;

    v_sep := strpos(v_tok, ' - ');
    IF v_sep > 0 THEN
      v_tok_year := lower(trim(substr(v_tok, 1, v_sep - 1)));
      v_tok_inst := lower(trim(substr(v_tok, v_sep + 3)));

      IF (
        v_year_norm = ''
        OR v_tok_year = v_year_norm
        OR (v_year_digits <> '' AND v_tok_year = v_year_digits)
        OR (v_year_digits <> '' AND v_tok_year = v_year_digits || ' a/l')
      ) AND (
        v_tok_inst = ''
        OR v_tok_inst IN ('all', 'all institutes', 'all classes')
        OR (v_inst_norm <> '' AND v_tok_inst = v_inst_norm)
      ) THEN
        RETURN true;
      END IF;
    ELSE
      IF v_year_norm = ''
        OR lower(v_tok) = v_year_norm
        OR (v_year_digits <> '' AND lower(v_tok) = v_year_digits)
        OR (v_year_digits <> '' AND lower(v_tok) = v_year_digits || ' a/l')
      THEN
        RETURN true;
      END IF;
    END IF;
  END LOOP;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.classpro_student_matches_targets(text[], text, text, uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classpro_student_matches_targets(text[], text, text, uuid, uuid, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.classpro_auth_matches_exam_targets(
  p_targets text[],
  p_fallback_year_id uuid DEFAULT NULL,
  p_empty_allows_all boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_student record;
  v_year_label text := '';
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  SELECT s.* INTO v_student
  FROM public.students s
  WHERE s.auth_id = v_uid AND s.status = 'Active'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_student.exam_year_id IS NOT NULL THEN
    SELECT (ey.year::text || ' A/L') INTO v_year_label
    FROM public.exam_years ey
    WHERE ey.id = v_student.exam_year_id
    LIMIT 1;
  END IF;
  IF coalesce(v_year_label, '') = '' THEN
    v_year_label := coalesce(v_student.batch, '');
  END IF;

  RETURN public.classpro_student_matches_targets(
    p_targets,
    v_year_label,
    v_student.institute,
    p_fallback_year_id,
    v_student.exam_year_id,
    p_empty_allows_all
  );
END;
$$;

REVOKE ALL ON FUNCTION public.classpro_auth_matches_exam_targets(text[], uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classpro_auth_matches_exam_targets(text[], uuid, boolean) TO authenticated;

-- Update student read policies on papers, questions, and pdf_exams to respect compound targets
DROP POLICY IF EXISTS "student sees own papers" ON public.papers;
CREATE POLICY "student sees own papers"
  ON public.papers FOR SELECT
  TO authenticated
  USING (
    status = 'Published'::text
    AND public.classpro_auth_matches_exam_targets(target_batches, NULL, false)
  );

DROP POLICY IF EXISTS "student sees questions" ON public.questions;
CREATE POLICY "student sees questions"
  ON public.questions FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.papers p
      WHERE p.id = questions.paper_id
        AND p.status = 'Published'::text
        AND public.classpro_auth_matches_exam_targets(p.target_batches, NULL, false)
    )
  );

DROP POLICY IF EXISTS pdfx_exams_student_read ON public.pdf_exams;
CREATE POLICY pdfx_exams_student_read
  ON public.pdf_exams FOR SELECT
  TO authenticated
  USING (
    is_published = true
    AND public.pdfx_is_student()
    AND public.classpro_auth_matches_exam_targets(target_batches, exam_year_id, true)
  );

-- ----------------------------------------------------------------------------
-- 4. BOOTSTRAP, MCQ & PDF EXAM RPCs (TARGETING-AWARE + ATTEMPT LIMITS + RELEASE MASKING)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.classpro_results_released(
  p_review_mode text,
  p_answers_released boolean,
  p_ends_at timestamptz
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT
    COALESCE(p_answers_released, false)
    OR COALESCE(NULLIF(lower(trim(p_review_mode)), ''), 'immediately') = 'immediately'
    OR (
      lower(trim(COALESCE(p_review_mode, ''))) = 'after_close'
      AND p_ends_at IS NOT NULL
      AND now() >= p_ends_at
    );
$$;

REVOKE ALL ON FUNCTION public.classpro_results_released(text, boolean, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.classpro_results_released(text, boolean, timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_student_bootstrap()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_student record;
  v_year_label text := '';
  v_settings jsonb := '{}'::jsonb;
  v_exam_years jsonb := '[]'::jsonb;
  v_papers jsonb := '[]'::jsonb;
  v_results jsonb := '[]'::jsonb;
  v_pdf_results jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_student FROM public.students WHERE auth_id = v_uid LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Student profile not found'; END IF;
  IF v_student.status = 'Inactive' THEN RAISE EXCEPTION 'Account is inactive'; END IF;

  SELECT COALESCE(data, '{}'::jsonb) INTO v_settings FROM public.settings WHERE id = 1;
  SELECT COALESCE(jsonb_agg(to_jsonb(ey) ORDER BY ey.year ASC), '[]'::jsonb) INTO v_exam_years FROM public.exam_years ey;

  IF v_student.exam_year_id IS NOT NULL THEN
    SELECT (ey.year::text || ' A/L') INTO v_year_label FROM public.exam_years ey WHERE ey.id = v_student.exam_year_id LIMIT 1;
  END IF;
  IF COALESCE(v_year_label, '') = '' THEN
    v_year_label := COALESCE(v_student.batch, '');
  END IF;

  SELECT COALESCE(jsonb_agg(p_obj ORDER BY created_at DESC, id ASC), '[]'::jsonb)
  INTO v_papers
  FROM (
    SELECT
      p.created_at,
      p.id,
      jsonb_build_object(
        'id', p.id,
        'title', p.title,
        'subject', p.subject,
        'instructions', p.instructions,
        'duration', p.duration,
        'pass_mark', p.pass_mark,
        'status', p.status,
        'target_batches', p.target_batches,
        'starts_at', p.starts_at,
        'ends_at', p.ends_at,
        'review_mode', COALESCE(p.review_mode, 'immediately'),
        'answers_released', COALESCE(p.answers_released, false),
        'max_attempts', p.max_attempts,
        'attempts_used', COALESCE((SELECT count(*)::integer FROM public.results r WHERE r.paper_id = p.id AND r.student_id = v_student.id), 0),
        'has_in_progress', EXISTS (SELECT 1 FROM public.mcq_attempts ma WHERE ma.paper_id = p.id AND ma.student_id = v_student.id AND ma.status = 'in_progress'),
        'created_at', p.created_at,
        'question_count', COALESCE((SELECT count(*) FROM public.questions q WHERE q.paper_id = p.id), 0),
        'total_marks', COALESCE((SELECT sum(q.marks) FROM public.questions q WHERE q.paper_id = p.id), 0)
      ) AS p_obj
    FROM public.papers p
    WHERE p.status = 'Published'
      AND (
        v_year_label = ''
        OR public.classpro_student_matches_targets(
          p.target_batches, v_year_label, v_student.institute, NULL, v_student.exam_year_id, false
        )
      )
  ) sub;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', r.id,
      'student_id', r.student_id,
      'student_name', r.student_name,
      'paper_id', r.paper_id,
      'paper_title', r.paper_title,
      'subject', r.subject,
      'score', CASE WHEN rel THEN r.score ELSE NULL END,
      'total_marks', r.total_marks,
      'percentage', CASE WHEN rel THEN r.percentage ELSE NULL END,
      'passed', CASE WHEN rel THEN r.passed ELSE NULL END,
      'time_taken_sec', r.time_taken_sec,
      'submitted_at', r.submitted_at,
      'review_mode', COALESCE(p.review_mode, 'immediately'),
      'answers_released', COALESCE(p.answers_released, false),
      'ends_at', p.ends_at,
      'results_released', rel,
      'is_pending', NOT rel
    )
    ORDER BY r.submitted_at ASC, r.id ASC
  ), '[]'::jsonb)
  INTO v_results
  FROM public.results r
  LEFT JOIN public.papers p ON p.id = r.paper_id
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN p.id IS NULL THEN true
      ELSE public.classpro_results_released(p.review_mode, p.answers_released, p.ends_at)
    END AS rel
  ) rel_calc
  WHERE r.student_id = v_student.id;

  IF to_regclass('public.pdf_attempts') IS NOT NULL AND to_regclass('public.pdf_exams') IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', pa.id,
        'exam_id', pa.exam_id,
        'exam_title', pe.title,
        'subject', pe.subject,
        'grade', pe.grade,
        'duration_min', pe.duration_min,
        'question_count', pe.question_count,
        'marks_per_question', pe.marks_per_question,
        'total_marks', round((COALESCE(pe.question_count, 0) * COALESCE(pe.marks_per_question, 1))::numeric, 2),
        'score', CASE WHEN rel THEN pa.score ELSE NULL END,
        'correct_count', CASE WHEN rel THEN pa.correct_count ELSE NULL END,
        'wrong_count', CASE WHEN rel THEN pa.wrong_count ELSE NULL END,
        'skipped_count', CASE WHEN rel THEN pa.skipped_count ELSE NULL END,
        'percentage', CASE WHEN rel THEN pa.percentage ELSE NULL END,
        'time_taken_sec', pa.time_taken_sec,
        'auto_submitted', pa.auto_submitted,
        'submitted_at', pa.submitted_at,
        'review_mode', COALESCE(pe.review_mode, 'immediately'),
        'answers_released', COALESCE(pe.answers_released, false),
        'ends_at', pe.ends_at,
        'results_released', rel,
        'is_pending', NOT rel
      )
      ORDER BY pa.submitted_at ASC, pa.id ASC
    ), '[]'::jsonb)
    INTO v_pdf_results
    FROM public.pdf_attempts pa
    JOIN public.pdf_exams pe ON pe.id = pa.exam_id
    CROSS JOIN LATERAL (
      SELECT public.classpro_results_released(pe.review_mode, pe.answers_released, pe.ends_at) AS rel
    ) rel_calc
    WHERE pa.student_id = v_uid
      AND pa.submitted_at IS NOT NULL;
  END IF;

  RETURN jsonb_build_object(
    'student', to_jsonb(v_student),
    'settings', COALESCE(v_settings, '{}'::jsonb),
    'exam_years', v_exam_years,
    'papers', v_papers,
    'results', v_results,
    'pdf_results', v_pdf_results,
    'server_now', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_bootstrap() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_student_bootstrap() TO authenticated;

CREATE OR REPLACE FUNCTION public.mcq_start_exam(p_paper text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_student record;
  v_paper record;
  v_year_label text := '';
  v_attempt record;
  v_submitted_count integer := 0;
  v_questions jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;

  SELECT * INTO v_student FROM public.students WHERE auth_id = v_uid LIMIT 1;
  IF NOT FOUND OR v_student.status = 'Inactive' THEN RAISE EXCEPTION 'Unauthorized student account'; END IF;

  SELECT * INTO v_paper FROM public.papers WHERE id = p_paper LIMIT 1;
  IF NOT FOUND OR v_paper.status <> 'Published' THEN RAISE EXCEPTION 'Exam paper is not published'; END IF;

  IF v_student.exam_year_id IS NOT NULL THEN
    SELECT (ey.year::text || ' A/L') INTO v_year_label FROM public.exam_years ey WHERE ey.id = v_student.exam_year_id;
  END IF;
  IF COALESCE(v_year_label, '') = '' THEN v_year_label := COALESCE(v_student.batch, ''); END IF;

  IF v_year_label <> '' AND NOT public.classpro_student_matches_targets(
    v_paper.target_batches, v_year_label, v_student.institute, NULL, v_student.exam_year_id, false
  ) THEN
    RAISE EXCEPTION 'Access denied for your Exam Year / Institute';
  END IF;

  IF v_paper.starts_at IS NOT NULL AND now() < v_paper.starts_at THEN
    RAISE EXCEPTION 'This exam has not started yet.';
  END IF;
  IF v_paper.ends_at IS NOT NULL AND now() > v_paper.ends_at THEN
    RAISE EXCEPTION 'This exam has already closed.';
  END IF;

  SELECT count(*)::integer INTO v_submitted_count
  FROM public.results
  WHERE paper_id = p_paper AND student_id = v_student.id;

  SELECT * INTO v_attempt FROM public.mcq_attempts
  WHERE paper_id = p_paper AND student_id = v_student.id AND status = 'in_progress'
  LIMIT 1;

  IF NOT FOUND THEN
    IF v_paper.max_attempts IS NOT NULL AND v_submitted_count >= v_paper.max_attempts THEN
      RAISE EXCEPTION 'You have already used all % allowed attempt(s) for this exam.', v_paper.max_attempts;
    END IF;

    INSERT INTO public.mcq_attempts (paper_id, student_id)
    VALUES (p_paper, v_student.id)
    ON CONFLICT (paper_id, student_id) WHERE status = 'in_progress'
    DO UPDATE SET last_saved_at = now()
    RETURNING * INTO v_attempt;
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', q.id, 'text', q.text, 'options', q.options, 'marks', q.marks, 'position', q.position
    ) ORDER BY q.position ASC, q.id ASC
  ), '[]'::jsonb)
  INTO v_questions
  FROM public.questions q
  WHERE q.paper_id = p_paper;

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'started_at', v_attempt.started_at,
    'server_now', now(),
    'duration', v_paper.duration,
    'starts_at', v_paper.starts_at,
    'ends_at', v_paper.ends_at,
    'review_mode', COALESCE(v_paper.review_mode, 'immediately'),
    'answers_released', COALESCE(v_paper.answers_released, false),
    'max_attempts', v_paper.max_attempts,
    'attempts_used', v_submitted_count,
    'answers', COALESCE(v_attempt.answers, '{}'::jsonb),
    'flagged', COALESCE(v_attempt.flagged, '{}'::jsonb),
    'questions', v_questions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.mcq_start_exam(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mcq_start_exam(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.mcq_save_answers(
  p_attempt uuid,
  p_answers jsonb DEFAULT NULL,
  p_flagged jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_saved_at timestamptz;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;

  UPDATE public.mcq_attempts ma
  SET
    answers = CASE WHEN p_answers IS NOT NULL THEN COALESCE(ma.answers, '{}'::jsonb) || p_answers ELSE ma.answers END,
    flagged = CASE WHEN p_flagged IS NOT NULL THEN COALESCE(ma.flagged, '{}'::jsonb) || p_flagged ELSE ma.flagged END,
    last_saved_at = now()
  FROM public.students s
  WHERE ma.id = p_attempt AND ma.student_id = s.id AND s.auth_id = v_uid AND ma.status = 'in_progress'
  RETURNING ma.last_saved_at INTO v_saved_at;

  IF v_saved_at IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_in_progress'); END IF;
  RETURN jsonb_build_object('ok', true, 'last_saved_at', v_saved_at);
END;
$$;

REVOKE ALL ON FUNCTION public.mcq_save_answers(uuid, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mcq_save_answers(uuid, jsonb, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.mcq_submit_exam_safe(
  p_paper text,
  p_attempt uuid DEFAULT NULL,
  p_answers jsonb DEFAULT NULL,
  p_time_taken integer DEFAULT NULL,
  p_nonce text DEFAULT NULL
)
RETURNS public.results
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_student record;
  v_paper record;
  v_attempt record;
  v_attempt_id uuid := NULL;
  v_started_at timestamptz := NULL;
  v_existing public.results;
  v_final_answers jsonb := COALESCE(p_answers, '{}'::jsonb);
  v_score numeric := 0;
  v_total numeric := 0;
  v_pct integer := 0;
  v_passed boolean := false;
  v_elapsed integer := 1;
  v_res_id text;
  v_out public.results;
  v_submitted_count integer := 0;
  v_released boolean := true;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;

  SELECT * INTO v_student FROM public.students WHERE auth_id = v_uid LIMIT 1;
  IF NOT FOUND OR v_student.status = 'Inactive' THEN RAISE EXCEPTION 'Unauthorized student account'; END IF;

  SELECT * INTO v_paper FROM public.papers WHERE id = p_paper LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exam paper not found'; END IF;

  v_released := public.classpro_results_released(v_paper.review_mode, v_paper.answers_released, v_paper.ends_at);

  IF COALESCE(p_nonce, '') <> '' THEN
    SELECT * INTO v_existing FROM public.results WHERE idempotency_key = p_nonce AND student_id = v_student.id LIMIT 1;
    IF FOUND THEN
      IF NOT v_released THEN
        v_existing.score := NULL;
        v_existing.percentage := NULL;
        v_existing.passed := NULL;
        v_existing.answers := NULL;
      END IF;
      RETURN v_existing;
    END IF;
  END IF;

  IF p_attempt IS NOT NULL THEN
    SELECT * INTO v_attempt FROM public.mcq_attempts WHERE id = p_attempt AND student_id = v_student.id FOR UPDATE;
    IF FOUND THEN
      v_attempt_id := v_attempt.id;
      v_started_at := v_attempt.started_at;
      IF v_attempt.status = 'submitted' AND v_attempt.result_id IS NOT NULL THEN
        SELECT * INTO v_existing FROM public.results WHERE id = v_attempt.result_id LIMIT 1;
        IF FOUND THEN
          IF NOT v_released THEN
            v_existing.score := NULL;
            v_existing.percentage := NULL;
            v_existing.passed := NULL;
            v_existing.answers := NULL;
          END IF;
          RETURN v_existing;
        END IF;
      END IF;
      v_final_answers := COALESCE(v_attempt.answers, '{}'::jsonb) || COALESCE(p_answers, '{}'::jsonb);
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('mcq_sub:' || v_student.id || ':' || p_paper));

  SELECT count(*)::integer INTO v_submitted_count
  FROM public.results
  WHERE paper_id = p_paper AND student_id = v_student.id;

  IF v_paper.max_attempts IS NOT NULL AND v_submitted_count >= v_paper.max_attempts THEN
    RAISE EXCEPTION 'Maximum attempts (%) reached for this exam.', v_paper.max_attempts;
  END IF;

  SELECT
    COALESCE(sum(q.marks), 0),
    COALESCE(sum(
      CASE
        WHEN (v_final_answers ->> q.id) ~ '^[0-9]+$'
         AND ((v_final_answers ->> q.id)::integer = qa.correct_index)
        THEN q.marks ELSE 0
      END
    ), 0)
  INTO v_total, v_score
  FROM public.questions q
  LEFT JOIN public.question_answers qa ON qa.question_id = q.id
  WHERE q.paper_id = p_paper;

  v_pct := CASE WHEN v_total > 0 THEN round((v_score / v_total) * 100)::integer ELSE 0 END;
  v_passed := v_pct >= COALESCE(v_paper.pass_mark, 50);

  IF v_started_at IS NOT NULL THEN
    v_elapsed := GREATEST(1, LEAST(COALESCE(v_paper.duration, 60) * 60, floor(extract(epoch FROM (now() - v_started_at)))::integer));
  ELSE
    v_elapsed := GREATEST(1, LEAST(COALESCE(v_paper.duration, 60) * 60, COALESCE(p_time_taken, 1)));
  END IF;

  v_res_id := 'RES-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));

  INSERT INTO public.results (
    id, student_id, student_name, paper_id, paper_title, subject,
    score, total_marks, percentage, passed, time_taken_sec, submitted_at, answers, idempotency_key
  )
  VALUES (
    v_res_id, v_student.id, v_student.name, v_paper.id, v_paper.title, v_paper.subject,
    v_score, v_total, v_pct, v_passed, v_elapsed, now(), v_final_answers, NULLIF(p_nonce, '')
  )
  RETURNING * INTO v_out;

  IF v_attempt_id IS NOT NULL THEN
    UPDATE public.mcq_attempts
    SET answers = v_final_answers, status = 'submitted', submitted_at = now(), last_saved_at = now(),
        result_id = v_out.id, submission_nonce = NULLIF(p_nonce, '')
    WHERE id = v_attempt_id;
  END IF;

  IF NOT v_released THEN
    v_out.score := NULL;
    v_out.percentage := NULL;
    v_out.passed := NULL;
    v_out.answers := NULL;
  END IF;

  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.mcq_submit_exam_safe(text, uuid, jsonb, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mcq_submit_exam_safe(text, uuid, jsonb, integer, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.submit_exam(p_paper text, p_answers jsonb, p_time_taken integer DEFAULT NULL::integer)
RETURNS public.results
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  st public.students%rowtype;
  pp public.papers%rowtype;
  v_year_label text := '';
  v_total int;
  v_got int;
  v_pct int;
  v_submitted_count integer := 0;
  v_released boolean := true;
  r public.results;
BEGIN
  SELECT * INTO st FROM public.students WHERE auth_id = auth.uid() AND status = 'Active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Not an active student'; END IF;

  IF st.exam_year_id IS NOT NULL THEN
    SELECT (ey.year::text || ' A/L') INTO v_year_label FROM public.exam_years ey WHERE ey.id = st.exam_year_id LIMIT 1;
  END IF;
  IF COALESCE(v_year_label, '') = '' THEN v_year_label := COALESCE(st.batch, ''); END IF;

  SELECT * INTO pp FROM public.papers
  WHERE id = p_paper
    AND status = 'Published'
    AND (
      v_year_label = ''
      OR public.classpro_student_matches_targets(target_batches, v_year_label, st.institute, NULL, st.exam_year_id, false)
    );
  IF NOT FOUND THEN RAISE EXCEPTION 'This exam is not available for your Exam Year / Institute'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('mcq_sub:' || st.id || ':' || p_paper));

  SELECT count(*)::integer INTO v_submitted_count
  FROM public.results
  WHERE paper_id = p_paper AND student_id = st.id;

  IF pp.max_attempts IS NOT NULL AND v_submitted_count >= pp.max_attempts THEN
    RAISE EXCEPTION 'Maximum attempts (%) reached for this exam.', pp.max_attempts;
  END IF;

  SELECT coalesce(sum(q.marks), 0)::int,
         coalesce(sum(CASE WHEN (p_answers ->> q.id) ~ '^[0-9]+$'
                           THEN (CASE WHEN (p_answers ->> q.id)::int = a.correct_index THEN q.marks ELSE 0 END)
                           ELSE 0 END), 0)::int
    INTO v_total, v_got
  FROM public.questions q
  JOIN public.question_answers a ON a.question_id = q.id
  WHERE q.paper_id = p_paper;

  v_pct := CASE WHEN v_total > 0 THEN round(v_got * 100.0 / v_total)::int ELSE 0 END;

  INSERT INTO public.results (id, student_id, student_name, paper_id, paper_title, subject,
                              score, total_marks, percentage, passed, time_taken_sec, answers)
  VALUES ('RES-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)),
          st.id, st.name, pp.id, pp.title, pp.subject,
          v_got, v_total, v_pct, v_pct >= pp.pass_mark, p_time_taken, p_answers)
  RETURNING * INTO r;

  v_released := public.classpro_results_released(pp.review_mode, pp.answers_released, pp.ends_at);
  IF NOT v_released THEN
    r.score := NULL;
    r.percentage := NULL;
    r.passed := NULL;
    r.answers := NULL;
  END IF;

  RETURN r;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_exam(text, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_exam(text, jsonb, integer) TO authenticated;

DROP FUNCTION IF EXISTS public.result_review(text);
CREATE OR REPLACE FUNCTION public.result_review(p_result text)
RETURNS TABLE (
  question_id text,
  correct_index integer,
  explanation text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_admin boolean := public.is_admin();
  v_result public.results%rowtype;
  v_paper public.papers%rowtype;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_result FROM public.results WHERE id = p_result LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Result not found';
  END IF;

  IF NOT v_is_admin AND NOT EXISTS (
    SELECT 1 FROM public.students s
    WHERE s.id = v_result.student_id AND s.auth_id = v_uid AND s.status = 'Active'
  ) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  SELECT * INTO v_paper FROM public.papers WHERE id = v_result.paper_id LIMIT 1;
  IF NOT v_is_admin AND FOUND THEN
    IF NOT public.classpro_results_released(v_paper.review_mode, v_paper.answers_released, v_paper.ends_at) THEN
      IF COALESCE(v_paper.review_mode, 'immediately') = 'never' THEN
        RAISE EXCEPTION 'Answer review is not released yet for this exam.';
      END IF;
      RAISE EXCEPTION 'Answer review will be available after the exam closes.';
    END IF;
  END IF;

  RETURN QUERY
  SELECT qa.question_id, qa.correct_index::integer, qa.explanation
  FROM public.questions q
  JOIN public.question_answers qa ON qa.question_id = q.id
  WHERE q.paper_id = v_result.paper_id
  ORDER BY q.position ASC, q.id ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.result_review(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.result_review(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdfx_start_exam(p_exam uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student public.students%rowtype;
  v_exam public.pdf_exams%rowtype;
  v_attempt public.pdf_attempts%rowtype;
  v_year_label text := '';
  v_submitted_count integer := 0;
  v_released boolean := true;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Please sign in.'; END IF;

  SELECT * INTO v_student FROM public.students WHERE auth_id = auth.uid() AND status = 'Active' LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active student account not found.'; END IF;

  SELECT * INTO v_exam FROM public.pdf_exams WHERE id = p_exam AND is_published = true LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'This exam is not available.'; END IF;

  IF v_student.exam_year_id IS NOT NULL THEN
    SELECT (ey.year::text || ' A/L') INTO v_year_label FROM public.exam_years ey WHERE ey.id = v_student.exam_year_id LIMIT 1;
  END IF;
  IF COALESCE(v_year_label, '') = '' THEN v_year_label := COALESCE(v_student.batch, ''); END IF;

  IF NOT public.classpro_student_matches_targets(
    v_exam.target_batches, v_year_label, v_student.institute, v_exam.exam_year_id, v_student.exam_year_id, true
  ) THEN
    RAISE EXCEPTION 'You are not assigned to this exam year / institute.';
  END IF;

  IF v_exam.starts_at IS NOT NULL AND now() < v_exam.starts_at THEN RAISE EXCEPTION 'This exam has not started yet.'; END IF;
  IF v_exam.ends_at IS NOT NULL AND now() > v_exam.ends_at THEN RAISE EXCEPTION 'This exam has already closed.'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('pdfx_start:' || p_exam::text || ':' || auth.uid()::text));

  SELECT count(*)::integer INTO v_submitted_count
  FROM public.pdf_attempts
  WHERE exam_id = p_exam AND student_id = auth.uid() AND submitted_at IS NOT NULL;

  SELECT * INTO v_attempt
  FROM public.pdf_attempts
  WHERE exam_id = p_exam AND student_id = auth.uid() AND submitted_at IS NULL
  ORDER BY started_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    IF v_exam.max_attempts IS NOT NULL AND v_submitted_count >= v_exam.max_attempts THEN
      RAISE EXCEPTION 'You have already used all % allowed attempt(s) for this exam.', v_exam.max_attempts;
    END IF;
    INSERT INTO public.pdf_attempts (exam_id, student_id)
    VALUES (p_exam, auth.uid())
    RETURNING * INTO v_attempt;
  END IF;

  v_released := public.classpro_results_released(v_exam.review_mode, v_exam.answers_released, v_exam.ends_at);

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'started_at', v_attempt.started_at,
    'server_now', now(),
    'submitted_at', v_attempt.submitted_at,
    'answers', v_attempt.answers,
    'flagged', v_attempt.flagged,
    'tab_switches', v_attempt.tab_switches,
    'results_released', v_released,
    'is_pending', NOT v_released,
    'score', CASE WHEN v_attempt.submitted_at IS NULL OR v_released THEN v_attempt.score ELSE NULL END,
    'correct_count', CASE WHEN v_attempt.submitted_at IS NULL OR v_released THEN v_attempt.correct_count ELSE NULL END,
    'wrong_count', CASE WHEN v_attempt.submitted_at IS NULL OR v_released THEN v_attempt.wrong_count ELSE NULL END,
    'skipped_count', CASE WHEN v_attempt.submitted_at IS NULL OR v_released THEN v_attempt.skipped_count ELSE NULL END,
    'percentage', CASE WHEN v_attempt.submitted_at IS NULL OR v_released THEN v_attempt.percentage ELSE NULL END,
    'auto_submitted', v_attempt.auto_submitted,
    'max_attempts', v_exam.max_attempts,
    'attempts_used', v_submitted_count,
    'exam', jsonb_build_object(
      'id', v_exam.id,
      'title', v_exam.title,
      'subject', v_exam.subject,
      'grade', v_exam.grade,
      'duration_min', v_exam.duration_min,
      'question_count', v_exam.question_count,
      'marks_per_question', v_exam.marks_per_question,
      'negative_marks', v_exam.negative_marks,
      'option_count', v_exam.option_count,
      'pdf_path', v_exam.pdf_path,
      'external_pdf_url', v_exam.external_pdf_url,
      'target_batches', v_exam.target_batches,
      'starts_at', v_exam.starts_at,
      'ends_at', v_exam.ends_at,
      'review_mode', v_exam.review_mode,
      'answers_released', COALESCE(v_exam.answers_released, false),
      'max_attempts', v_exam.max_attempts
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.pdfx_start_exam(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_start_exam(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdfx_list_student_exams()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_student public.students%rowtype;
  v_year_label text := '';
  v_rows jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_student
  FROM public.students
  WHERE auth_id = v_uid AND status = 'Active'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN '[]'::jsonb;
  END IF;

  IF v_student.exam_year_id IS NOT NULL THEN
    SELECT (ey.year::text || ' A/L') INTO v_year_label
    FROM public.exam_years ey
    WHERE ey.id = v_student.exam_year_id
    LIMIT 1;
  END IF;
  IF COALESCE(v_year_label, '') = '' THEN
    v_year_label := COALESCE(v_student.batch, '');
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', pe.id,
      'title', pe.title,
      'subject', pe.subject,
      'grade', pe.grade,
      'duration_min', pe.duration_min,
      'question_count', pe.question_count,
      'marks_per_question', pe.marks_per_question,
      'negative_marks', pe.negative_marks,
      'option_count', pe.option_count,
      'exam_year_id', pe.exam_year_id,
      'target_batches', pe.target_batches,
      'exam_code', pe.exam_code,
      'pdf_path', pe.pdf_path,
      'pdf_size', pe.pdf_size,
      'external_pdf_url', pe.external_pdf_url,
      'starts_at', pe.starts_at,
      'ends_at', pe.ends_at,
      'is_published', pe.is_published,
      'review_mode', pe.review_mode,
      'answers_released', COALESCE(pe.answers_released, false),
      'max_attempts', pe.max_attempts,
      'attempts_used', COALESCE(att.submitted_count, 0),
      'has_in_progress', COALESCE(att.has_in_progress, false)
    ) ORDER BY pe.created_at DESC
  ), '[]'::jsonb)
  INTO v_rows
  FROM public.pdf_exams pe
  LEFT JOIN LATERAL (
    SELECT
      count(*) FILTER (WHERE pa.submitted_at IS NOT NULL)::integer AS submitted_count,
      bool_or(pa.submitted_at IS NULL) AS has_in_progress
    FROM public.pdf_attempts pa
    WHERE pa.exam_id = pe.id AND pa.student_id = v_uid
  ) att ON true
  WHERE pe.is_published = true
    AND (
      v_student.exam_year_id IS NULL
      OR pe.exam_year_id IS NULL
      OR pe.exam_year_id = v_student.exam_year_id
    )
    AND public.classpro_student_matches_targets(
      pe.target_batches, v_year_label, v_student.institute, pe.exam_year_id, v_student.exam_year_id, true
    );

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.pdfx_list_student_exams() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_list_student_exams() TO authenticated;

CREATE OR REPLACE FUNCTION public.pdfx_list_student_results()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rows jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF NOT public.pdfx_is_student() THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', pa.id,
      'exam_id', pa.exam_id,
      'exam_title', pe.title,
      'subject', pe.subject,
      'grade', pe.grade,
      'duration_min', pe.duration_min,
      'question_count', pe.question_count,
      'marks_per_question', pe.marks_per_question,
      'total_marks', round((COALESCE(pe.question_count, 0) * COALESCE(pe.marks_per_question, 1))::numeric, 2),
      'score', CASE WHEN rel THEN pa.score ELSE NULL END,
      'correct_count', CASE WHEN rel THEN pa.correct_count ELSE NULL END,
      'wrong_count', CASE WHEN rel THEN pa.wrong_count ELSE NULL END,
      'skipped_count', CASE WHEN rel THEN pa.skipped_count ELSE NULL END,
      'percentage', CASE WHEN rel THEN pa.percentage ELSE NULL END,
      'time_taken_sec', pa.time_taken_sec,
      'auto_submitted', pa.auto_submitted,
      'submitted_at', pa.submitted_at,
      'review_mode', COALESCE(pe.review_mode, 'immediately'),
      'answers_released', COALESCE(pe.answers_released, false),
      'ends_at', pe.ends_at,
      'results_released', rel,
      'is_pending', NOT rel
    )
    ORDER BY pa.submitted_at ASC, pa.id ASC
  ), '[]'::jsonb)
  INTO v_rows
  FROM public.pdf_attempts pa
  JOIN public.pdf_exams pe ON pe.id = pa.exam_id
  CROSS JOIN LATERAL (
    SELECT public.classpro_results_released(pe.review_mode, pe.answers_released, pe.ends_at) AS rel
  ) rel_calc
  WHERE pa.student_id = v_uid
    AND pa.submitted_at IS NOT NULL;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.pdfx_list_student_results() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_list_student_results() TO authenticated;

CREATE OR REPLACE FUNCTION public.pdfx_save_answers_batch(
  p_attempt uuid,
  p_answers jsonb DEFAULT '{}'::jsonb,
  p_flagged jsonb DEFAULT NULL,
  p_tab_delta integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.pdf_attempts%rowtype;
  v_exam public.pdf_exams%rowtype;
  v_answers jsonb;
  v_flagged jsonb;
  v_saved integer := 0;
  v_tabs integer := GREATEST(0, LEAST(COALESCE(p_tab_delta, 0), 20));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;

  SELECT * INTO v_attempt FROM public.pdf_attempts WHERE id = p_attempt AND student_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Attempt not found.'; END IF;
  IF v_attempt.submitted_at IS NOT NULL THEN RAISE EXCEPTION 'This exam has already been submitted.'; END IF;

  SELECT * INTO v_exam FROM public.pdf_exams WHERE id = v_attempt.exam_id;
  IF now() > v_attempt.started_at + make_interval(mins => v_exam.duration_min) + interval '60 seconds' THEN
    RAISE EXCEPTION 'Time is over. Your exam will be submitted automatically.';
  END IF;

  v_answers := COALESCE(v_attempt.answers, '{}'::jsonb);
  v_flagged := COALESCE(v_attempt.flagged, '{}'::jsonb);

  IF p_answers IS NOT NULL AND jsonb_typeof(p_answers) = 'object' THEN
    WITH valid_answers AS (
      SELECT kv.key::integer::text AS qk, kv.value::integer AS choice
      FROM jsonb_each_text(p_answers) AS kv(key, value)
      WHERE kv.key ~ '^[0-9]+$'
        AND kv.value ~ '^[0-9]+$'
        AND kv.key::integer BETWEEN 1 AND v_exam.question_count
        AND kv.value::integer BETWEEN 1 AND v_exam.option_count
    )
    SELECT
      v_answers || COALESCE(jsonb_object_agg(qk, to_jsonb(choice)), '{}'::jsonb),
      count(*)::integer
    INTO v_answers, v_saved
    FROM valid_answers;
  END IF;

  IF p_flagged IS NOT NULL AND jsonb_typeof(p_flagged) = 'object' THEN
    WITH parsed_flags AS (
      SELECT kv.key::integer::text AS qk, kv.value AS fv
      FROM jsonb_each_text(p_flagged) AS kv(key, value)
      WHERE kv.key ~ '^[0-9]+$'
        AND kv.value IN ('true', 'false')
        AND kv.key::integer BETWEEN 1 AND v_exam.question_count
    ),
    to_add AS (
      SELECT COALESCE(jsonb_object_agg(qk, true), '{}'::jsonb) AS obj
      FROM parsed_flags WHERE fv = 'true'
    ),
    to_del AS (
      SELECT COALESCE(array_agg(qk), ARRAY[]::text[]) AS keys
      FROM parsed_flags WHERE fv = 'false'
    )
    SELECT (v_flagged - to_del.keys) || to_add.obj
    INTO v_flagged
    FROM to_add, to_del;
  END IF;

  UPDATE public.pdf_attempts
  SET answers = v_answers, flagged = v_flagged, tab_switches = COALESCE(tab_switches, 0) + v_tabs
  WHERE id = p_attempt;

  RETURN jsonb_build_object('ok', true, 'saved', v_saved);
END;
$$;

REVOKE ALL ON FUNCTION public.pdfx_save_answers_batch(uuid, jsonb, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_save_answers_batch(uuid, jsonb, jsonb, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdfx_submit_exam(
  p_attempt uuid,
  p_auto boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.pdf_attempts%rowtype;
  v_exam public.pdf_exams%rowtype;
  v_correct integer := 0;
  v_wrong integer := 0;
  v_skipped integer := 0;
  v_score numeric(8,2) := 0;
  v_total integer := 0;
  v_elapsed integer;
  v_auto boolean;
  v_pct numeric(5,2);
  v_submitted_at timestamptz := now();
  v_submitted_count integer := 0;
  v_released boolean := true;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_attempt
  FROM public.pdf_attempts
  WHERE id = p_attempt AND student_id = auth.uid()
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt not found.';
  END IF;

  SELECT * INTO v_exam FROM public.pdf_exams WHERE id = v_attempt.exam_id;
  v_released := public.classpro_results_released(v_exam.review_mode, v_exam.answers_released, v_exam.ends_at);

  IF v_attempt.submitted_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'already_submitted', true,
      'attempt_id', v_attempt.id,
      'exam_id', v_attempt.exam_id,
      'results_released', v_released,
      'is_pending', NOT v_released,
      'review_mode', COALESCE(v_exam.review_mode, 'immediately'),
      'answers_released', COALESCE(v_exam.answers_released, false),
      'ends_at', v_exam.ends_at,
      'score', CASE WHEN v_released THEN v_attempt.score ELSE NULL END,
      'correct_count', CASE WHEN v_released THEN v_attempt.correct_count ELSE NULL END,
      'wrong_count', CASE WHEN v_released THEN v_attempt.wrong_count ELSE NULL END,
      'skipped_count', CASE WHEN v_released THEN v_attempt.skipped_count ELSE NULL END,
      'percentage', CASE WHEN v_released THEN v_attempt.percentage ELSE NULL END,
      'time_taken_sec', v_attempt.time_taken_sec,
      'auto_submitted', v_attempt.auto_submitted,
      'submitted_at', v_attempt.submitted_at
    );
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('pdfx_sub:' || v_attempt.exam_id::text || ':' || auth.uid()::text));

  SELECT count(*)::integer INTO v_submitted_count
  FROM public.pdf_attempts
  WHERE exam_id = v_attempt.exam_id AND student_id = auth.uid() AND submitted_at IS NOT NULL;

  IF v_exam.max_attempts IS NOT NULL AND v_submitted_count >= v_exam.max_attempts THEN
    RAISE EXCEPTION 'Maximum attempts (%) reached for this exam.', v_exam.max_attempts;
  END IF;

  v_elapsed := GREATEST(0, floor(extract(epoch FROM (v_submitted_at - v_attempt.started_at)))::integer);
  v_auto := v_submitted_at >= v_attempt.started_at + make_interval(mins => v_exam.duration_min);

  IF NOT v_auto
     AND (SELECT count(*) FROM jsonb_object_keys(coalesce(v_attempt.answers, '{}'::jsonb))) < v_exam.question_count THEN
    RAISE EXCEPTION 'Please answer every question before submitting.';
  END IF;

  -- Single set-based join & aggregation across all questions
  SELECT
    count(*) FILTER (WHERE choice IS NULL)::integer,
    count(*) FILTER (WHERE choice IS NOT NULL AND key_correct IS NOT NULL AND choice = key_correct)::integer,
    count(*) FILTER (WHERE choice IS NOT NULL AND (key_correct IS NULL OR choice <> key_correct))::integer,
    coalesce(sum(
      CASE
        WHEN choice IS NULL THEN 0
        WHEN key_correct IS NOT NULL AND choice = key_correct THEN v_exam.marks_per_question
        ELSE -v_exam.negative_marks
      END
    ), 0)::numeric(8,2)
  INTO v_skipped, v_correct, v_wrong, v_score
  FROM (
    SELECT
      gs.q_no,
      CASE
        WHEN nullif(v_attempt.answers ->> gs.q_no::text, '') ~ '^[0-9]+$'
        THEN (v_attempt.answers ->> gs.q_no::text)::integer
        ELSE NULL
      END AS choice,
      k.correct AS key_correct
    FROM generate_series(1, GREATEST(0, coalesce(v_exam.question_count, 0))) AS gs(q_no)
    LEFT JOIN public.pdf_exam_keys k
      ON k.exam_id = v_exam.id AND k.q_no = gs.q_no
  ) graded;

  v_total := v_exam.question_count;
  v_score := GREATEST(0, v_score);
  v_pct := round((v_correct::numeric / nullif(v_total, 0)) * 100, 2);

  UPDATE public.pdf_attempts
  SET
    submitted_at = v_submitted_at,
    score = v_score,
    correct_count = v_correct,
    wrong_count = v_wrong,
    skipped_count = v_skipped,
    percentage = v_pct,
    time_taken_sec = least(v_elapsed, v_exam.duration_min * 60),
    auto_submitted = v_auto
  WHERE id = p_attempt;

  RETURN jsonb_build_object(
    'already_submitted', false,
    'attempt_id', v_attempt.id,
    'exam_id', v_attempt.exam_id,
    'results_released', v_released,
    'is_pending', NOT v_released,
    'review_mode', COALESCE(v_exam.review_mode, 'immediately'),
    'answers_released', COALESCE(v_exam.answers_released, false),
    'ends_at', v_exam.ends_at,
    'score', CASE WHEN v_released THEN v_score ELSE NULL END,
    'correct_count', CASE WHEN v_released THEN v_correct ELSE NULL END,
    'wrong_count', CASE WHEN v_released THEN v_wrong ELSE NULL END,
    'skipped_count', CASE WHEN v_released THEN v_skipped ELSE NULL END,
    'percentage', CASE WHEN v_released THEN v_pct ELSE NULL END,
    'time_taken_sec', least(v_elapsed, v_exam.duration_min * 60),
    'auto_submitted', v_auto,
    'submitted_at', v_submitted_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.pdfx_submit_exam(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_submit_exam(uuid, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdfx_submit_exam_safe(
  p_attempt uuid,
  p_auto boolean DEFAULT false,
  p_answers jsonb DEFAULT NULL,
  p_flagged jsonb DEFAULT NULL,
  p_tab_delta integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.pdf_attempts%rowtype;
  v_exam public.pdf_exams%rowtype;
  v_answers jsonb;
  v_flagged jsonb;
  v_tabs integer := GREATEST(0, LEAST(COALESCE(p_tab_delta, 0), 20));
  v_correct integer := 0;
  v_wrong integer := 0;
  v_skipped integer := 0;
  v_score numeric(8,2) := 0;
  v_total integer := 0;
  v_elapsed integer;
  v_auto boolean;
  v_pct numeric(5,2);
  v_submitted_at timestamptz := now();
  v_submitted_count integer := 0;
  v_released boolean := true;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(p_attempt::text));

  SELECT * INTO v_attempt FROM public.pdf_attempts WHERE id = p_attempt AND student_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Attempt not found.'; END IF;

  SELECT * INTO v_exam FROM public.pdf_exams WHERE id = v_attempt.exam_id;
  v_released := public.classpro_results_released(v_exam.review_mode, v_exam.answers_released, v_exam.ends_at);

  IF v_attempt.submitted_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'already_submitted', true,
      'attempt_id', v_attempt.id,
      'exam_id', v_attempt.exam_id,
      'results_released', v_released,
      'is_pending', NOT v_released,
      'review_mode', COALESCE(v_exam.review_mode, 'immediately'),
      'answers_released', COALESCE(v_exam.answers_released, false),
      'ends_at', v_exam.ends_at,
      'score', CASE WHEN v_released THEN v_attempt.score ELSE NULL END,
      'correct_count', CASE WHEN v_released THEN v_attempt.correct_count ELSE NULL END,
      'wrong_count', CASE WHEN v_released THEN v_attempt.wrong_count ELSE NULL END,
      'skipped_count', CASE WHEN v_released THEN v_attempt.skipped_count ELSE NULL END,
      'percentage', CASE WHEN v_released THEN v_attempt.percentage ELSE NULL END,
      'time_taken_sec', v_attempt.time_taken_sec,
      'auto_submitted', v_attempt.auto_submitted,
      'submitted_at', v_attempt.submitted_at,
      'idempotent', true
    );
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('pdfx_sub:' || v_attempt.exam_id::text || ':' || auth.uid()::text));

  SELECT count(*)::integer INTO v_submitted_count
  FROM public.pdf_attempts
  WHERE exam_id = v_attempt.exam_id AND student_id = auth.uid() AND submitted_at IS NOT NULL;

  IF v_exam.max_attempts IS NOT NULL AND v_submitted_count >= v_exam.max_attempts THEN
    RAISE EXCEPTION 'Maximum attempts (%) reached for this exam.', v_exam.max_attempts;
  END IF;

  v_answers := COALESCE(v_attempt.answers, '{}'::jsonb);
  v_flagged := COALESCE(v_attempt.flagged, '{}'::jsonb);

  IF (p_answers IS NOT NULL OR p_flagged IS NOT NULL)
     AND v_submitted_at <= v_attempt.started_at + make_interval(mins => v_exam.duration_min) + interval '60 seconds' THEN
    IF p_answers IS NOT NULL AND jsonb_typeof(p_answers) = 'object' THEN
      v_answers := v_answers || COALESCE((
        SELECT jsonb_object_agg(kv.key::integer::text, to_jsonb(kv.value::integer))
        FROM jsonb_each_text(p_answers) AS kv(key, value)
        WHERE kv.key ~ '^[0-9]+$'
          AND kv.value ~ '^[0-9]+$'
          AND kv.key::integer BETWEEN 1 AND v_exam.question_count
          AND kv.value::integer BETWEEN 1 AND v_exam.option_count
      ), '{}'::jsonb);
    END IF;

    IF p_flagged IS NOT NULL AND jsonb_typeof(p_flagged) = 'object' THEN
      WITH parsed_flags AS (
        SELECT kv.key::integer::text AS qk, kv.value AS fv
        FROM jsonb_each_text(p_flagged) AS kv(key, value)
        WHERE kv.key ~ '^[0-9]+$'
          AND kv.value IN ('true', 'false')
          AND kv.key::integer BETWEEN 1 AND v_exam.question_count
      ),
      to_add AS (
        SELECT COALESCE(jsonb_object_agg(qk, true), '{}'::jsonb) AS obj
        FROM parsed_flags WHERE fv = 'true'
      ),
      to_del AS (
        SELECT COALESCE(array_agg(qk), ARRAY[]::text[]) AS keys
        FROM parsed_flags WHERE fv = 'false'
      )
      SELECT (v_flagged - to_del.keys) || to_add.obj
      INTO v_flagged
      FROM to_add, to_del;
    END IF;
  END IF;

  v_elapsed := GREATEST(0, floor(extract(epoch FROM (v_submitted_at - v_attempt.started_at)))::integer);
  v_auto := v_submitted_at >= v_attempt.started_at + make_interval(mins => v_exam.duration_min);

  IF NOT v_auto
     AND (SELECT count(*) FROM jsonb_object_keys(v_answers)) < v_exam.question_count THEN
    RAISE EXCEPTION 'Please answer every question before submitting.';
  END IF;

  -- Single set-based join & aggregation across all questions + single attempt UPDATE
  SELECT
    count(*) FILTER (WHERE choice IS NULL)::integer,
    count(*) FILTER (WHERE choice IS NOT NULL AND key_correct IS NOT NULL AND choice = key_correct)::integer,
    count(*) FILTER (WHERE choice IS NOT NULL AND (key_correct IS NULL OR choice <> key_correct))::integer,
    coalesce(sum(
      CASE
        WHEN choice IS NULL THEN 0
        WHEN key_correct IS NOT NULL AND choice = key_correct THEN v_exam.marks_per_question
        ELSE -v_exam.negative_marks
      END
    ), 0)::numeric(8,2)
  INTO v_skipped, v_correct, v_wrong, v_score
  FROM (
    SELECT
      gs.q_no,
      CASE
        WHEN nullif(v_answers ->> gs.q_no::text, '') ~ '^[0-9]+$'
        THEN (v_answers ->> gs.q_no::text)::integer
        ELSE NULL
      END AS choice,
      k.correct AS key_correct
    FROM generate_series(1, GREATEST(0, coalesce(v_exam.question_count, 0))) AS gs(q_no)
    LEFT JOIN public.pdf_exam_keys k
      ON k.exam_id = v_exam.id AND k.q_no = gs.q_no
  ) graded;

  v_total := v_exam.question_count;
  v_score := GREATEST(0, v_score);
  v_pct := round((v_correct::numeric / nullif(v_total, 0)) * 100, 2);

  UPDATE public.pdf_attempts
  SET
    answers = v_answers,
    flagged = v_flagged,
    tab_switches = COALESCE(tab_switches, 0) + v_tabs,
    submitted_at = v_submitted_at,
    score = v_score,
    correct_count = v_correct,
    wrong_count = v_wrong,
    skipped_count = v_skipped,
    percentage = v_pct,
    time_taken_sec = least(v_elapsed, v_exam.duration_min * 60),
    auto_submitted = v_auto
  WHERE id = p_attempt;

  RETURN jsonb_build_object(
    'already_submitted', false,
    'attempt_id', v_attempt.id,
    'exam_id', v_attempt.exam_id,
    'results_released', v_released,
    'is_pending', NOT v_released,
    'review_mode', COALESCE(v_exam.review_mode, 'immediately'),
    'answers_released', COALESCE(v_exam.answers_released, false),
    'ends_at', v_exam.ends_at,
    'score', CASE WHEN v_released THEN v_score ELSE NULL END,
    'correct_count', CASE WHEN v_released THEN v_correct ELSE NULL END,
    'wrong_count', CASE WHEN v_released THEN v_wrong ELSE NULL END,
    'skipped_count', CASE WHEN v_released THEN v_skipped ELSE NULL END,
    'percentage', CASE WHEN v_released THEN v_pct ELSE NULL END,
    'time_taken_sec', least(v_elapsed, v_exam.duration_min * 60),
    'auto_submitted', v_auto,
    'submitted_at', v_submitted_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.pdfx_submit_exam_safe(uuid, boolean, jsonb, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_submit_exam_safe(uuid, boolean, jsonb, jsonb, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.pdfx_get_review(p_attempt uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.pdf_attempts%rowtype;
  v_exam public.pdf_exams%rowtype;
  v_key jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_attempt
  FROM public.pdf_attempts
  WHERE id = p_attempt AND student_id = auth.uid();

  IF NOT FOUND OR v_attempt.submitted_at IS NULL THEN
    RAISE EXCEPTION 'No submitted attempt found.';
  END IF;

  SELECT * INTO v_exam FROM public.pdf_exams WHERE id = v_attempt.exam_id;

  IF NOT public.classpro_results_released(v_exam.review_mode, v_exam.answers_released, v_exam.ends_at) THEN
    IF v_exam.review_mode = 'never' THEN
      RAISE EXCEPTION 'Answer review is not released yet for this exam.';
    END IF;
    RAISE EXCEPTION 'Answer review will be available after the exam closes.';
  END IF;

  SELECT coalesce(jsonb_object_agg(q_no::text, correct), '{}'::jsonb)
  INTO v_key
  FROM public.pdf_exam_keys
  WHERE exam_id = v_exam.id;

  RETURN jsonb_build_object(
    'answers', v_attempt.answers,
    'correct_answers', v_key,
    'score', v_attempt.score,
    'correct_count', v_attempt.correct_count,
    'wrong_count', v_attempt.wrong_count,
    'skipped_count', v_attempt.skipped_count,
    'percentage', v_attempt.percentage,
    'time_taken_sec', v_attempt.time_taken_sec,
    'auto_submitted', v_attempt.auto_submitted,
    'submitted_at', v_attempt.submitted_at,
    'question_count', v_exam.question_count,
    'marks_per_question', v_exam.marks_per_question,
    'exam_title', v_exam.title,
    'subject', v_exam.subject
  );
END;
$$;

REVOKE ALL ON FUNCTION public.pdfx_get_review(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_get_review(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. RANKING SYSTEM TABLES, FOREIGN KEYS, RLS & RPCs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ranking_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  description text,
  exam_year_id uuid REFERENCES public.exam_years(id) ON DELETE SET NULL,
  attempt_rule text NOT NULL DEFAULT 'best' CHECK (attempt_rule IN ('best', 'first', 'latest')),
  combine_mode text NOT NULL DEFAULT 'best_sitting' CHECK (combine_mode IN ('best_sitting', 'sum', 'average', 'weighted')),
  tie_breaker_time boolean NOT NULL DEFAULT true,
  is_published boolean NOT NULL DEFAULT false,
  published_at timestamptz,
  top_limit integer CHECK (top_limit IS NULL OR top_limit > 0),
  show_marks boolean NOT NULL DEFAULT true,
  show_institute boolean NOT NULL DEFAULT true,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ranking_groups
  ADD COLUMN IF NOT EXISTS title text,
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS exam_year_id uuid REFERENCES public.exam_years(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS attempt_rule text NOT NULL DEFAULT 'best',
  ADD COLUMN IF NOT EXISTS combine_mode text NOT NULL DEFAULT 'best_sitting',
  ADD COLUMN IF NOT EXISTS tie_breaker_time boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_published boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS published_at timestamptz,
  ADD COLUMN IF NOT EXISTS top_limit integer,
  ADD COLUMN IF NOT EXISTS show_marks boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS show_institute boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_by uuid DEFAULT auth.uid(),
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS public.ranking_group_exams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.ranking_groups(id) ON DELETE CASCADE,
  exam_type text NOT NULL CHECK (exam_type IN ('MCQ', 'PDF')),
  exam_id text NOT NULL,
  session_label text,
  weight numeric(6,2) NOT NULL DEFAULT 100 CHECK (weight > 0),
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, exam_type, exam_id)
);

ALTER TABLE public.ranking_group_exams
  ADD COLUMN IF NOT EXISTS group_id uuid,
  ADD COLUMN IF NOT EXISTS exam_type text,
  ADD COLUMN IF NOT EXISTS exam_id text,
  ADD COLUMN IF NOT EXISTS session_label text,
  ADD COLUMN IF NOT EXISTS weight numeric(6,2) NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS position integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.ranking_group_exams'::regclass
      AND contype = 'f'
      AND confrelid = 'public.ranking_groups'::regclass
  ) THEN
    ALTER TABLE public.ranking_group_exams
      ADD CONSTRAINT ranking_group_exams_group_id_fkey
      FOREIGN KEY (group_id) REFERENCES public.ranking_groups(id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_ranking_groups_published ON public.ranking_groups (is_published, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ranking_group_exams_group ON public.ranking_group_exams (group_id, position ASC, created_at ASC);

CREATE OR REPLACE FUNCTION public.ranking_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  IF NEW.is_published = true AND (TG_OP = 'INSERT' OR OLD.is_published IS DISTINCT FROM NEW.is_published) THEN
    NEW.published_at := coalesce(NEW.published_at, now());
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ranking_groups_touch_trg ON public.ranking_groups;
CREATE TRIGGER ranking_groups_touch_trg
  BEFORE INSERT OR UPDATE ON public.ranking_groups
  FOR EACH ROW
  EXECUTE FUNCTION public.ranking_touch_updated_at();

ALTER TABLE public.ranking_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ranking_group_exams ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ranking_groups_student_read_published ON public.ranking_groups;
DROP POLICY IF EXISTS ranking_group_exams_student_read_published ON public.ranking_group_exams;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ranking_groups' AND policyname = 'ranking_groups_admin_all'
  ) THEN
    CREATE POLICY ranking_groups_admin_all
      ON public.ranking_groups FOR ALL TO authenticated
      USING (public.is_admin()) WITH CHECK (public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ranking_group_exams' AND policyname = 'ranking_group_exams_admin_all'
  ) THEN
    CREATE POLICY ranking_group_exams_admin_all
      ON public.ranking_group_exams FOR ALL TO authenticated
      USING (public.is_admin()) WITH CHECK (public.is_admin());
  END IF;
END $$;

REVOKE ALL ON public.ranking_groups FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ranking_groups TO authenticated;

REVOKE ALL ON public.ranking_group_exams FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ranking_group_exams TO authenticated;

CREATE OR REPLACE FUNCTION public.get_ranking_group_leaderboard(
  p_group_id uuid,
  p_institute text DEFAULT NULL,
  p_batch text DEFAULT NULL,
  p_district text DEFAULT NULL,
  p_date_from timestamptz DEFAULT NULL,
  p_date_to timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_admin boolean := public.is_admin();
  v_my_student_id text;
  v_group public.ranking_groups%ROWTYPE;
  v_exam_count integer := 0;
  v_total_weight numeric := 0;
  v_group_max_marks numeric := 0;
  v_total_participants integer := 0;
  v_rows jsonb := '[]'::jsonb;
  v_my_entry jsonb := NULL;
  v_institutes jsonb := '[]'::jsonb;
  v_batches jsonb := '[]'::jsonb;
  v_districts jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;

  IF NOT v_is_admin THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_group FROM public.ranking_groups WHERE id = p_group_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ranking group not found'; END IF;

  SELECT count(*), coalesce(sum(rge.weight), 0)
  INTO v_exam_count, v_total_weight
  FROM public.ranking_group_exams rge
  WHERE rge.group_id = p_group_id;

  IF v_exam_count = 0 THEN
    RETURN jsonb_build_object(
      'group', to_jsonb(v_group),
      'total_participants', 0,
      'rows', '[]'::jsonb,
      'my_entry', NULL,
      'filters', jsonb_build_object('institutes', '[]'::jsonb, 'batches', '[]'::jsonb, 'districts', '[]'::jsonb)
    );
  END IF;

  SELECT coalesce(sum(
    CASE
      WHEN rge.exam_type = 'MCQ' THEN coalesce((SELECT sum(q.marks)::numeric FROM public.questions q WHERE q.paper_id = rge.exam_id), (SELECT max(res.total_marks)::numeric FROM public.results res WHERE res.paper_id = rge.exam_id), 0)
      WHEN rge.exam_type = 'PDF' THEN coalesce((SELECT (pe.question_count * pe.marks_per_question)::numeric FROM public.pdf_exams pe WHERE pe.id::text = rge.exam_id), 0)
      ELSE 0
    END
  ), 0)
  INTO v_group_max_marks
  FROM public.ranking_group_exams rge
  WHERE rge.group_id = p_group_id;

  WITH group_exams AS (
    SELECT
      rge.id AS link_id,
      rge.exam_type,
      rge.exam_id,
      rge.weight,
      CASE
        WHEN rge.exam_type = 'MCQ' THEN coalesce((SELECT sum(q.marks)::numeric FROM public.questions q WHERE q.paper_id = rge.exam_id), (SELECT max(res.total_marks)::numeric FROM public.results res WHERE res.paper_id = rge.exam_id), 0)
        WHEN rge.exam_type = 'PDF' THEN coalesce((SELECT (pe.question_count * pe.marks_per_question)::numeric FROM public.pdf_exams pe WHERE pe.id::text = rge.exam_id), 0)
        ELSE 0
      END AS exam_max_marks
    FROM public.ranking_group_exams rge
    WHERE rge.group_id = p_group_id
  ),
  raw_attempts AS (
    SELECT
      s.id AS student_id,
      s.name AS student_name,
      coalesce(nullif(trim(s.institute), ''), 'Unassigned') AS institute,
      s.batch AS batch,
      coalesce(nullif(trim(s.district), ''), '') AS district,
      ge.exam_type,
      ge.exam_id,
      ge.weight,
      r.score::numeric AS score,
      greatest(r.total_marks::numeric, ge.exam_max_marks, 1) AS max_marks,
      r.percentage::numeric AS percentage,
      coalesce(r.time_taken_sec, 0) AS time_taken_sec,
      r.submitted_at
    FROM group_exams ge
    JOIN public.results r ON ge.exam_type = 'MCQ' AND r.paper_id = ge.exam_id
    JOIN public.students s ON s.id = r.student_id
    WHERE (p_date_from IS NULL OR r.submitted_at >= p_date_from)
      AND (p_date_to IS NULL OR r.submitted_at <= p_date_to)

    UNION ALL

    SELECT
      s.id AS student_id,
      s.name AS student_name,
      coalesce(nullif(trim(s.institute), ''), 'Unassigned') AS institute,
      s.batch AS batch,
      coalesce(nullif(trim(s.district), ''), '') AS district,
      ge.exam_type,
      ge.exam_id,
      ge.weight,
      coalesce(pa.score, 0)::numeric AS score,
      greatest(ge.exam_max_marks, 1) AS max_marks,
      coalesce(pa.percentage, CASE WHEN ge.exam_max_marks > 0 THEN round((coalesce(pa.score, 0) / ge.exam_max_marks) * 100, 2) ELSE 0 END)::numeric AS percentage,
      coalesce(pa.time_taken_sec, 0) AS time_taken_sec,
      pa.submitted_at
    FROM group_exams ge
    JOIN public.pdf_attempts pa ON ge.exam_type = 'PDF' AND pa.exam_id::text = ge.exam_id
    JOIN public.students s ON s.auth_id = pa.student_id
    WHERE pa.submitted_at IS NOT NULL
      AND (p_date_from IS NULL OR pa.submitted_at >= p_date_from)
      AND (p_date_to IS NULL OR pa.submitted_at <= p_date_to)
  ),
  filtered_attempts AS (
    SELECT * FROM raw_attempts ra
    WHERE (nullif(trim(coalesce(p_institute, '')), '') IS NULL OR lower(ra.institute) = lower(trim(p_institute)))
      AND (nullif(trim(coalesce(p_batch, '')), '') IS NULL OR lower(ra.batch) = lower(trim(p_batch)))
      AND (nullif(trim(coalesce(p_district, '')), '') IS NULL OR lower(ra.district) = lower(trim(p_district)))
  ),
  per_exam_picked AS (
    SELECT DISTINCT ON (fa.student_id, fa.exam_type, fa.exam_id) fa.*
    FROM filtered_attempts fa
    ORDER BY
      fa.student_id, fa.exam_type, fa.exam_id,
      CASE WHEN v_group.attempt_rule = 'best' THEN fa.percentage END DESC NULLS LAST,
      CASE WHEN v_group.attempt_rule = 'best' THEN fa.score END DESC NULLS LAST,
      CASE WHEN v_group.attempt_rule = 'best' THEN coalesce(nullif(fa.time_taken_sec, 0), 9999999) END ASC,
      CASE WHEN v_group.attempt_rule = 'first' THEN fa.submitted_at END ASC,
      CASE WHEN v_group.attempt_rule = 'latest' THEN fa.submitted_at END DESC,
      fa.submitted_at ASC
  ),
  best_sitting_picked AS (
    SELECT DISTINCT ON (pep.student_id) pep.*
    FROM per_exam_picked pep
    ORDER BY
      pep.student_id,
      CASE WHEN v_group.attempt_rule = 'best' THEN pep.percentage END DESC NULLS LAST,
      CASE WHEN v_group.attempt_rule = 'best' THEN pep.score END DESC NULLS LAST,
      CASE WHEN v_group.attempt_rule = 'best' THEN coalesce(nullif(pep.time_taken_sec, 0), 9999999) END ASC,
      CASE WHEN v_group.attempt_rule = 'first' THEN pep.submitted_at END ASC,
      CASE WHEN v_group.attempt_rule = 'latest' THEN pep.submitted_at END DESC,
      pep.submitted_at ASC
  ),
  aggregated AS (
    SELECT
      pep.student_id,
      max(pep.student_name) AS student_name,
      max(pep.institute) AS institute,
      max(pep.batch) AS batch,
      max(pep.district) AS district,
      CASE
        WHEN v_group.combine_mode = 'best_sitting' THEN max(bsp.score)
        WHEN v_group.combine_mode = 'sum' THEN sum(pep.score)
        WHEN v_group.combine_mode = 'average' THEN round(sum(pep.score), 2)
        WHEN v_group.combine_mode = 'weighted' THEN round(sum(pep.percentage * pep.weight) / nullif(v_total_weight, 0), 2)
        ELSE sum(pep.score)
      END AS final_score,
      CASE
        WHEN v_group.combine_mode = 'best_sitting' THEN max(bsp.max_marks)
        WHEN v_group.combine_mode = 'sum' THEN greatest(v_group_max_marks, sum(pep.max_marks), 1)
        WHEN v_group.combine_mode = 'average' THEN greatest(v_group_max_marks, sum(pep.max_marks), 1)
        WHEN v_group.combine_mode = 'weighted' THEN 100::numeric
        ELSE greatest(v_group_max_marks, 1)
      END AS final_total_marks,
      CASE
        WHEN v_group.combine_mode = 'best_sitting' THEN round(max(bsp.percentage), 2)
        WHEN v_group.combine_mode = 'sum' THEN
          CASE WHEN greatest(v_group_max_marks, sum(pep.max_marks)) > 0
            THEN round((sum(pep.score) / greatest(v_group_max_marks, sum(pep.max_marks))) * 100, 2)
            ELSE 0 END
        WHEN v_group.combine_mode = 'average' THEN round(sum(pep.percentage) / nullif(v_exam_count, 0), 2)
        WHEN v_group.combine_mode = 'weighted' THEN round(sum(pep.percentage * pep.weight) / nullif(v_total_weight, 0), 2)
        ELSE 0
      END AS final_percentage,
      CASE
        WHEN v_group.combine_mode = 'best_sitting' THEN max(bsp.time_taken_sec)
        ELSE sum(pep.time_taken_sec)::integer
      END AS total_time_sec,
      count(*)::integer AS exams_completed,
      max(pep.submitted_at) AS last_submitted_at
    FROM per_exam_picked pep
    LEFT JOIN best_sitting_picked bsp ON bsp.student_id = pep.student_id
    GROUP BY pep.student_id
  ),
  ranked AS (
    SELECT
      CASE
        WHEN v_group.tie_breaker_time THEN
          rank() OVER (ORDER BY round(a.final_percentage, 2) DESC, round(a.final_score, 2) DESC, coalesce(nullif(a.total_time_sec, 0), 9999999) ASC)
        ELSE
          rank() OVER (ORDER BY round(a.final_percentage, 2) DESC, round(a.final_score, 2) DESC)
      END AS rank,
      a.student_id, a.student_name, a.institute, a.batch, a.district,
      round(a.final_score, 2) AS score,
      round(a.final_total_marks, 2) AS total_marks,
      round(a.final_percentage, 2) AS percentage,
      a.total_time_sec AS time_taken_sec,
      a.exams_completed,
      a.last_submitted_at
    FROM aggregated a
  ),
  facets AS (
    SELECT
      coalesce((SELECT jsonb_agg(DISTINCT ra.institute ORDER BY ra.institute) FROM raw_attempts ra WHERE ra.institute <> ''), '[]'::jsonb) AS institutes,
      coalesce((SELECT jsonb_agg(DISTINCT ra.batch ORDER BY ra.batch) FROM raw_attempts ra WHERE coalesce(ra.batch, '') <> ''), '[]'::jsonb) AS batches,
      coalesce((SELECT jsonb_agg(DISTINCT ra.district ORDER BY ra.district) FROM raw_attempts ra WHERE coalesce(ra.district, '') <> ''), '[]'::jsonb) AS districts
  )
  SELECT
    (SELECT count(*)::integer FROM ranked),
    coalesce((
      SELECT jsonb_agg(
        jsonb_build_object(
          'rank', r.rank,
          'student_id', r.student_id,
          'student_name', r.student_name,
          'institute', CASE WHEN v_is_admin OR v_group.show_institute THEN r.institute ELSE NULL END,
          'batch', r.batch,
          'district', r.district,
          'score', CASE WHEN v_is_admin OR v_group.show_marks THEN r.score ELSE NULL END,
          'total_marks', CASE WHEN v_is_admin OR v_group.show_marks THEN r.total_marks ELSE NULL END,
          'percentage', CASE WHEN v_is_admin OR v_group.show_marks THEN r.percentage ELSE NULL END,
          'time_taken_sec', r.time_taken_sec,
          'exams_completed', r.exams_completed,
          'last_submitted_at', r.last_submitted_at,
          'is_me', (v_my_student_id IS NOT NULL AND r.student_id = v_my_student_id)
        )
        ORDER BY r.rank ASC, coalesce(nullif(r.time_taken_sec, 0), 9999999) ASC, r.student_name ASC
      )
      FROM ranked r
      WHERE v_is_admin OR v_group.top_limit IS NULL OR r.rank <= v_group.top_limit
    ), '[]'::jsonb),
    (
      SELECT jsonb_build_object(
        'rank', r.rank, 'student_id', r.student_id, 'student_name', r.student_name,
        'institute', CASE WHEN v_group.show_institute THEN r.institute ELSE NULL END,
        'batch', r.batch, 'score', r.score, 'total_marks', r.total_marks,
        'percentage', r.percentage, 'time_taken_sec', r.time_taken_sec
      )
      FROM ranked r
      WHERE v_my_student_id IS NOT NULL AND r.student_id = v_my_student_id
      LIMIT 1
    ),
    f.institutes, f.batches, f.districts
  INTO v_total_participants, v_rows, v_my_entry, v_institutes, v_batches, v_districts
  FROM facets f;

  RETURN jsonb_build_object(
    'group', to_jsonb(v_group),
    'total_participants', coalesce(v_total_participants, 0),
    'rows', coalesce(v_rows, '[]'::jsonb),
    'my_entry', v_my_entry,
    'filters', jsonb_build_object(
      'institutes', coalesce(v_institutes, '[]'::jsonb),
      'batches', coalesce(v_batches, '[]'::jsonb),
      'districts', coalesce(v_districts, '[]'::jsonb)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_ranking_group_leaderboard(uuid, text, text, text, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_ranking_group_leaderboard(uuid, text, text, text, timestamptz, timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_get_exam_ranking(
  p_exam_type text,
  p_exam_id text,
  p_attempt_rule text DEFAULT 'best',
  p_tie_breaker_time boolean DEFAULT true,
  p_institute text DEFAULT NULL,
  p_batch text DEFAULT NULL,
  p_district text DEFAULT NULL,
  p_date_from timestamptz DEFAULT NULL,
  p_date_to timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_institutes jsonb := '[]'::jsonb;
  v_batches jsonb := '[]'::jsonb;
  v_districts jsonb := '[]'::jsonb;
  v_exam_title text := '';
  v_exam_max numeric := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  IF p_exam_type = 'MCQ' THEN
    SELECT p.title INTO v_exam_title FROM public.papers p WHERE p.id = p_exam_id;
    SELECT coalesce(sum(q.marks)::numeric, 0) INTO v_exam_max FROM public.questions q WHERE q.paper_id = p_exam_id;
  ELSIF p_exam_type = 'PDF' THEN
    SELECT pe.title, (pe.question_count * pe.marks_per_question)::numeric
    INTO v_exam_title, v_exam_max
    FROM public.pdf_exams pe WHERE pe.id::text = p_exam_id;
  ELSE
    RAISE EXCEPTION 'Invalid exam type: %', p_exam_type;
  END IF;

  WITH raw_attempts AS (
    SELECT
      s.id AS student_id, s.name AS student_name,
      coalesce(nullif(trim(s.institute), ''), 'Unassigned') AS institute,
      s.batch,
      coalesce(nullif(trim(s.district), ''), '') AS district,
      r.score::numeric AS score,
      greatest(r.total_marks::numeric, v_exam_max, 1) AS total_marks,
      r.percentage::numeric AS percentage,
      coalesce(r.time_taken_sec, 0) AS time_taken_sec,
      r.submitted_at
    FROM public.results r
    JOIN public.students s ON s.id = r.student_id
    WHERE p_exam_type = 'MCQ' AND r.paper_id = p_exam_id
      AND (p_date_from IS NULL OR r.submitted_at >= p_date_from)
      AND (p_date_to IS NULL OR r.submitted_at <= p_date_to)

    UNION ALL

    SELECT
      s.id AS student_id, s.name AS student_name,
      coalesce(nullif(trim(s.institute), ''), 'Unassigned') AS institute,
      s.batch,
      coalesce(nullif(trim(s.district), ''), '') AS district,
      coalesce(pa.score, 0)::numeric AS score,
      greatest(v_exam_max, 1) AS total_marks,
      coalesce(pa.percentage, CASE WHEN v_exam_max > 0 THEN round((coalesce(pa.score, 0) / v_exam_max) * 100, 2) ELSE 0 END)::numeric AS percentage,
      coalesce(pa.time_taken_sec, 0) AS time_taken_sec,
      pa.submitted_at
    FROM public.pdf_attempts pa
    JOIN public.students s ON s.auth_id = pa.student_id
    WHERE p_exam_type = 'PDF' AND pa.exam_id::text = p_exam_id AND pa.submitted_at IS NOT NULL
      AND (p_date_from IS NULL OR pa.submitted_at >= p_date_from)
      AND (p_date_to IS NULL OR pa.submitted_at <= p_date_to)
  ),
  filtered AS (
    SELECT * FROM raw_attempts ra
    WHERE (nullif(trim(coalesce(p_institute, '')), '') IS NULL OR lower(ra.institute) = lower(trim(p_institute)))
      AND (nullif(trim(coalesce(p_batch, '')), '') IS NULL OR lower(ra.batch) = lower(trim(p_batch)))
      AND (nullif(trim(coalesce(p_district, '')), '') IS NULL OR lower(ra.district) = lower(trim(p_district)))
  ),
  picked AS (
    SELECT DISTINCT ON (f.student_id) f.* FROM filtered f
    ORDER BY
      f.student_id,
      CASE WHEN p_attempt_rule = 'best' THEN f.percentage END DESC NULLS LAST,
      CASE WHEN p_attempt_rule = 'best' THEN f.score END DESC NULLS LAST,
      CASE WHEN p_attempt_rule = 'best' THEN coalesce(nullif(f.time_taken_sec, 0), 9999999) END ASC,
      CASE WHEN p_attempt_rule = 'first' THEN f.submitted_at END ASC,
      CASE WHEN p_attempt_rule = 'latest' THEN f.submitted_at END DESC,
      f.submitted_at ASC
  ),
  ranked AS (
    SELECT
      CASE
        WHEN p_tie_breaker_time THEN
          rank() OVER (ORDER BY round(p.percentage, 2) DESC, round(p.score, 2) DESC, coalesce(nullif(p.time_taken_sec, 0), 9999999) ASC)
        ELSE
          rank() OVER (ORDER BY round(p.percentage, 2) DESC, round(p.score, 2) DESC)
      END AS rank,
      p.*
    FROM picked p
  ),
  facets AS (
    SELECT
      coalesce((SELECT jsonb_agg(DISTINCT ra.institute ORDER BY ra.institute) FROM raw_attempts ra WHERE ra.institute <> ''), '[]'::jsonb) AS institutes,
      coalesce((SELECT jsonb_agg(DISTINCT ra.batch ORDER BY ra.batch) FROM raw_attempts ra WHERE coalesce(ra.batch, '') <> ''), '[]'::jsonb) AS batches,
      coalesce((SELECT jsonb_agg(DISTINCT ra.district ORDER BY ra.district) FROM raw_attempts ra WHERE coalesce(ra.district, '') <> ''), '[]'::jsonb) AS districts
  )
  SELECT
    (SELECT count(*)::integer FROM ranked),
    coalesce((
      SELECT jsonb_agg(
        jsonb_build_object(
          'rank', r.rank, 'student_id', r.student_id, 'student_name', r.student_name,
          'institute', r.institute, 'batch', r.batch, 'district', r.district,
          'score', round(r.score, 2), 'total_marks', round(r.total_marks, 2),
          'percentage', round(r.percentage, 2), 'time_taken_sec', r.time_taken_sec,
          'last_submitted_at', r.submitted_at
        )
        ORDER BY r.rank ASC, coalesce(nullif(r.time_taken_sec, 0), 9999999) ASC, r.student_name ASC
      )
      FROM ranked r
    ), '[]'::jsonb),
    f.institutes, f.batches, f.districts
  INTO v_total, v_rows, v_institutes, v_batches, v_districts
  FROM facets f;

  RETURN jsonb_build_object(
    'exam_title', coalesce(v_exam_title, 'Exam Ranking'),
    'total_participants', coalesce(v_total, 0),
    'rows', coalesce(v_rows, '[]'::jsonb),
    'filters', jsonb_build_object(
      'institutes', coalesce(v_institutes, '[]'::jsonb),
      'batches', coalesce(v_batches, '[]'::jsonb),
      'districts', coalesce(v_districts, '[]'::jsonb)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_exam_ranking(text, text, text, boolean, text, text, text, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_exam_ranking(text, text, text, boolean, text, text, text, timestamptz, timestamptz) TO authenticated;

ANALYZE;
NOTIFY pgrst, 'reload schema';
