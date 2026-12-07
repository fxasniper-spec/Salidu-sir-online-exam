-- ============================================================================
-- SALIDU MADUKRISHAN | SINHALA PORTAL — PDF EXAM SUBMISSION & ATTEMPTS FIX
-- Fixes:
--   1. relation "public.pdf_exam_attempts" does not exist
--   2. POST /rest/v1/rpc/pdfx_submit_exam_safe 404 (Not Found)
-- Safe & Idempotent: Can be re-run safely in Supabase Dashboard -> SQL Editor.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ENSURE SCHEMA COLUMNS, TABLES & INDEXES EXIST
-- ----------------------------------------------------------------------------

ALTER TABLE IF EXISTS public.pdf_exams
  ADD COLUMN IF NOT EXISTS external_pdf_url text;

CREATE TABLE IF NOT EXISTS public.pdf_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES public.pdf_exams(id) ON DELETE CASCADE,
  student_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,
  flagged jsonb NOT NULL DEFAULT '{}'::jsonb,
  tab_switches integer NOT NULL DEFAULT 0,
  score numeric(8,2),
  correct_count integer,
  wrong_count integer,
  skipped_count integer,
  percentage numeric(5,2),
  time_taken_sec integer,
  auto_submitted boolean NOT NULL DEFAULT false
);

-- Ensure primary key / unique constraint on existing pdf_attempts without breaking existing data
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pdf_attempts'::regclass AND contype = 'p'
  ) THEN
    ALTER TABLE public.pdf_attempts ADD PRIMARY KEY (id);
  END IF;
EXCEPTION WHEN others THEN
  NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_pdf_attempts_exam_student
  ON public.pdf_attempts (exam_id, student_id);

CREATE INDEX IF NOT EXISTS idx_pdf_attempts_exam_submitted
  ON public.pdf_attempts (exam_id, submitted_at DESC);

-- ----------------------------------------------------------------------------
-- 2. ROW LEVEL SECURITY & POLICIES ON public.pdf_attempts
-- ----------------------------------------------------------------------------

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
  SELECT EXISTS (SELECT 1 FROM public.students WHERE auth_id = auth.uid());
$$;

ALTER TABLE public.pdf_attempts ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pdf_attempts' AND policyname = 'pdfx_attempts_student'
  ) THEN
    CREATE POLICY pdfx_attempts_student
      ON public.pdf_attempts FOR SELECT
      TO authenticated
      USING (student_id = auth.uid());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'pdf_attempts' AND policyname = 'pdfx_attempts_admin'
  ) THEN
    CREATE POLICY pdfx_attempts_admin
      ON public.pdf_attempts FOR SELECT
      TO authenticated
      USING (
        public.pdfx_is_admin()
        AND EXISTS (
          SELECT 1 FROM public.pdf_exams e
          WHERE e.id = pdf_attempts.exam_id
            AND e.owner_id = auth.uid()
        )
      );
  END IF;
END $$;

REVOKE ALL ON public.pdf_attempts FROM anon, authenticated;
GRANT SELECT ON public.pdf_attempts TO authenticated;

-- Compatibility view for any legacy queries referencing public.pdf_exam_attempts.
-- Uses security_invoker = true so RLS on public.pdf_attempts is strictly enforced.
DO $$
DECLARE
  v_kind "char";
BEGIN
  SELECT c.relkind INTO v_kind
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'pdf_exam_attempts';

  IF v_kind IS NULL OR v_kind = 'v' THEN
    EXECUTE 'CREATE OR REPLACE VIEW public.pdf_exam_attempts WITH (security_invoker = true) AS SELECT * FROM public.pdf_attempts';
    EXECUTE 'GRANT SELECT ON public.pdf_exam_attempts TO authenticated';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. PDF EXAM RPC FUNCTIONS (START, BATCH SAVE, SUBMIT, REVIEW)
-- ----------------------------------------------------------------------------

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
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Please sign in.';
  END IF;

  SELECT * INTO v_student
  FROM public.students
  WHERE auth_id = auth.uid() AND status = 'Active'
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active student account not found.';
  END IF;

  SELECT * INTO v_exam
  FROM public.pdf_exams
  WHERE id = p_exam AND is_published = true
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This exam is not available.';
  END IF;

  IF v_exam.exam_year_id IS NOT NULL
     AND v_exam.exam_year_id IS DISTINCT FROM v_student.exam_year_id THEN
    RAISE EXCEPTION 'You are not assigned to this exam year.';
  END IF;

  IF v_exam.starts_at IS NOT NULL AND now() < v_exam.starts_at THEN
    RAISE EXCEPTION 'This exam has not started yet.';
  END IF;
  IF v_exam.ends_at IS NOT NULL AND now() > v_exam.ends_at THEN
    RAISE EXCEPTION 'This exam has already closed.';
  END IF;

  SELECT * INTO v_attempt
  FROM public.pdf_attempts
  WHERE exam_id = p_exam AND student_id = auth.uid()
  LIMIT 1;

  IF NOT FOUND THEN
    INSERT INTO public.pdf_attempts (exam_id, student_id)
    VALUES (p_exam, auth.uid())
    RETURNING * INTO v_attempt;
  END IF;

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'started_at', v_attempt.started_at,
    'server_now', now(),
    'submitted_at', v_attempt.submitted_at,
    'answers', v_attempt.answers,
    'flagged', v_attempt.flagged,
    'tab_switches', v_attempt.tab_switches,
    'score', v_attempt.score,
    'correct_count', v_attempt.correct_count,
    'wrong_count', v_attempt.wrong_count,
    'skipped_count', v_attempt.skipped_count,
    'percentage', v_attempt.percentage,
    'auto_submitted', v_attempt.auto_submitted,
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
      'ends_at', v_exam.ends_at,
      'review_mode', v_exam.review_mode
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.pdfx_save_answer(
  p_attempt uuid,
  p_q_no integer,
  p_choice integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.pdf_attempts%rowtype;
  v_exam public.pdf_exams%rowtype;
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
  IF v_attempt.submitted_at IS NOT NULL THEN
    RAISE EXCEPTION 'This exam has already been submitted.';
  END IF;

  SELECT * INTO v_exam FROM public.pdf_exams WHERE id = v_attempt.exam_id;
  IF p_q_no < 1 OR p_q_no > v_exam.question_count THEN
    RAISE EXCEPTION 'Invalid question number.';
  END IF;
  IF p_choice < 1 OR p_choice > v_exam.option_count THEN
    RAISE EXCEPTION 'Invalid answer option.';
  END IF;
  IF now() > v_attempt.started_at + make_interval(mins => v_exam.duration_min) + interval '60 seconds' THEN
    RAISE EXCEPTION 'Time is over. Your exam will be submitted automatically.';
  END IF;

  UPDATE public.pdf_attempts
  SET answers = jsonb_set(coalesce(answers, '{}'::jsonb), array[p_q_no::text], to_jsonb(p_choice), true)
  WHERE id = p_attempt;

  RETURN jsonb_build_object('saved', true, 'saved_at', now());
END;
$$;

CREATE OR REPLACE FUNCTION public.pdfx_toggle_flag(
  p_attempt uuid,
  p_q_no integer,
  p_flag boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.pdf_attempts%rowtype;
  v_count integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_attempt
  FROM public.pdf_attempts
  WHERE id = p_attempt AND student_id = auth.uid()
  FOR UPDATE;
  IF NOT FOUND OR v_attempt.submitted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Attempt is not active.';
  END IF;

  SELECT question_count INTO v_count FROM public.pdf_exams WHERE id = v_attempt.exam_id;
  IF p_q_no < 1 OR p_q_no > v_count THEN
    RAISE EXCEPTION 'Invalid question number.';
  END IF;

  IF p_flag THEN
    UPDATE public.pdf_attempts
    SET flagged = coalesce(flagged, '{}'::jsonb) || jsonb_build_object(p_q_no::text, true)
    WHERE id = p_attempt;
  ELSE
    UPDATE public.pdf_attempts
    SET flagged = coalesce(flagged, '{}'::jsonb) - p_q_no::text
    WHERE id = p_attempt;
  END IF;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.pdfx_record_tab_switch(p_attempt uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  UPDATE public.pdf_attempts
  SET tab_switches = tab_switches + 1
  WHERE id = p_attempt AND student_id = auth.uid() AND submitted_at IS NULL
  RETURNING tab_switches INTO v_count;

  IF v_count IS NULL THEN
    RAISE EXCEPTION 'Attempt is not active.';
  END IF;
  RETURN v_count;
END;
$$;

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
  IF v_attempt.submitted_at IS NOT NULL THEN
    RAISE EXCEPTION 'This exam has already been submitted.';
  END IF;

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
  SET
    answers = v_answers,
    flagged = v_flagged,
    tab_switches = COALESCE(tab_switches, 0) + v_tabs
  WHERE id = p_attempt;

  RETURN jsonb_build_object('ok', true, 'saved', v_saved);
END;
$$;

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

  IF v_attempt.submitted_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'already_submitted', true,
      'score', v_attempt.score,
      'correct_count', v_attempt.correct_count,
      'wrong_count', v_attempt.wrong_count,
      'skipped_count', v_attempt.skipped_count,
      'percentage', v_attempt.percentage,
      'time_taken_sec', v_attempt.time_taken_sec,
      'auto_submitted', v_attempt.auto_submitted,
      'submitted_at', v_attempt.submitted_at
    );
  END IF;

  SELECT * INTO v_exam FROM public.pdf_exams WHERE id = v_attempt.exam_id;
  v_elapsed := GREATEST(0, floor(extract(epoch FROM (v_submitted_at - v_attempt.started_at)))::integer);
  v_auto := v_submitted_at >= v_attempt.started_at + make_interval(mins => v_exam.duration_min);

  IF NOT v_auto
     AND (SELECT count(*) FROM jsonb_object_keys(coalesce(v_attempt.answers, '{}'::jsonb))) < v_exam.question_count THEN
    RAISE EXCEPTION 'Please answer every question before submitting.';
  END IF;

  -- Single set-based join & aggregation across all questions instead of N per-question queries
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
    'score', v_score,
    'correct_count', v_correct,
    'wrong_count', v_wrong,
    'skipped_count', v_skipped,
    'percentage', v_pct,
    'time_taken_sec', least(v_elapsed, v_exam.duration_min * 60),
    'auto_submitted', v_auto,
    'submitted_at', v_submitted_at
  );
END;
$$;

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
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  -- Serialize concurrent submit retries for the same attempt
  PERFORM pg_advisory_xact_lock(hashtext(p_attempt::text));

  SELECT * INTO v_attempt
  FROM public.pdf_attempts
  WHERE id = p_attempt AND student_id = auth.uid()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt not found.';
  END IF;

  IF v_attempt.submitted_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'already_submitted', true,
      'score', v_attempt.score,
      'correct_count', v_attempt.correct_count,
      'wrong_count', v_attempt.wrong_count,
      'skipped_count', v_attempt.skipped_count,
      'percentage', v_attempt.percentage,
      'time_taken_sec', v_attempt.time_taken_sec,
      'auto_submitted', v_attempt.auto_submitted,
      'submitted_at', v_attempt.submitted_at,
      'idempotent', true
    );
  END IF;

  SELECT * INTO v_exam FROM public.pdf_exams WHERE id = v_attempt.exam_id;

  v_answers := COALESCE(v_attempt.answers, '{}'::jsonb);
  v_flagged := COALESCE(v_attempt.flagged, '{}'::jsonb);

  -- Merge any remaining dirty client answers/flags within a 60s network grace window
  -- using set-based JSONB aggregation so timer-expiry auto-submits never stall.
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
    'score', v_score,
    'correct_count', v_correct,
    'wrong_count', v_wrong,
    'skipped_count', v_skipped,
    'percentage', v_pct,
    'time_taken_sec', least(v_elapsed, v_exam.duration_min * 60),
    'auto_submitted', v_auto,
    'submitted_at', v_submitted_at
  );
END;
$$;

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

  IF v_exam.review_mode = 'never' THEN
    RAISE EXCEPTION 'Answer review is disabled for this exam.';
  END IF;
  IF v_exam.review_mode = 'after_close'
     AND v_exam.ends_at IS NOT NULL AND now() < v_exam.ends_at THEN
    RAISE EXCEPTION 'Answer review will be available after the exam closes.';
  END IF;

  SELECT coalesce(jsonb_object_agg(q_no::text, correct), '{}'::jsonb)
  INTO v_key
  FROM public.pdf_exam_keys
  WHERE exam_id = v_exam.id;

  RETURN jsonb_build_object('answers', v_attempt.answers, 'correct_answers', v_key);
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. FUNCTION PERMISSIONS & POSTGREST SCHEMA RELOAD
-- ----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.pdfx_is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_is_admin() TO authenticated;

REVOKE ALL ON FUNCTION public.pdfx_is_student() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_is_student() TO authenticated;

REVOKE ALL ON FUNCTION public.pdfx_start_exam(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_start_exam(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.pdfx_save_answer(uuid, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_save_answer(uuid, integer, integer) TO authenticated;

REVOKE ALL ON FUNCTION public.pdfx_toggle_flag(uuid, integer, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_toggle_flag(uuid, integer, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.pdfx_record_tab_switch(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_record_tab_switch(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.pdfx_save_answers_batch(uuid, jsonb, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_save_answers_batch(uuid, jsonb, jsonb, integer) TO authenticated;

REVOKE ALL ON FUNCTION public.pdfx_submit_exam(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_submit_exam(uuid, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.pdfx_submit_exam_safe(uuid, boolean, jsonb, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_submit_exam_safe(uuid, boolean, jsonb, jsonb, integer) TO authenticated;

REVOKE ALL ON FUNCTION public.pdfx_get_review(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_get_review(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
