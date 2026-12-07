-- ============================================================================
-- SALIDU MADUKRISHAN | SINHALA PORTAL — SUPABASE FREE PLAN CAPACITY & SECURITY MIGRATION
-- Target: 200+ concurrent students on Supabase Free Plan (Nano 512MB RAM)
-- Safe & Non-Destructive: Additive only (IF NOT EXISTS / CREATE OR REPLACE).
-- Does NOT drop tables, delete student data, or weaken RLS.
-- Run in Supabase Dashboard -> SQL Editor.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ADDITIVE SCHEMA ENHANCEMENTS
-- ----------------------------------------------------------------------------

-- Optional CDN/external PDF link to offload 5GB/mo Supabase uncached egress
ALTER TABLE IF EXISTS public.pdf_exams
  ADD COLUMN IF NOT EXISTS external_pdf_url text;

-- Idempotency key on MCQ results to prevent duplicate submissions on retries
ALTER TABLE IF EXISTS public.results
  ADD COLUMN IF NOT EXISTS idempotency_key text;

CREATE UNIQUE INDEX IF NOT EXISTS results_idempotency_key_uq
  ON public.results (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Track active standard MCQ exam attempts server-side for refresh recovery &
-- server-authoritative timing without trusting client timers.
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
      ON public.mcq_attempts FOR SELECT
      TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.students s
          WHERE s.id = mcq_attempts.student_id
            AND s.auth_id = auth.uid()
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'mcq_attempts' AND policyname = 'mcq_attempts_admin_all'
  ) THEN
    CREATE POLICY mcq_attempts_admin_all
      ON public.mcq_attempts FOR ALL
      TO authenticated
      USING (
        EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid())
      )
      WITH CHECK (
        EXISTS (SELECT 1 FROM public.admins a WHERE a.user_id = auth.uid())
      );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. HIGH-IMPACT COMPOSITE & PARTIAL INDEXES (Lowers Nano CPU & RAM usage)
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_students_auth_id
  ON public.students (auth_id);

CREATE INDEX IF NOT EXISTS idx_students_exam_year_status
  ON public.students (exam_year_id, status);

CREATE INDEX IF NOT EXISTS idx_papers_status_created
  ON public.papers (status, created_at DESC, id);

CREATE INDEX IF NOT EXISTS idx_questions_paper_pos
  ON public.questions (paper_id, position, id);

CREATE INDEX IF NOT EXISTS idx_question_answers_qid
  ON public.question_answers (question_id);

CREATE INDEX IF NOT EXISTS idx_results_student_submitted
  ON public.results (student_id, submitted_at DESC, id);

CREATE INDEX IF NOT EXISTS idx_results_paper_submitted
  ON public.results (paper_id, submitted_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mcq_attempts_active_per_student
  ON public.mcq_attempts (paper_id, student_id)
  WHERE status = 'in_progress';

CREATE INDEX IF NOT EXISTS idx_mcq_attempts_student_paper
  ON public.mcq_attempts (student_id, paper_id, started_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mcq_attempts_nonce
  ON public.mcq_attempts (submission_nonce)
  WHERE submission_nonce IS NOT NULL;

DO $$
BEGIN
  IF to_regclass('public.published_exam_history') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pub_history_type_date ON public.published_exam_history (exam_type, published_at DESC)';
  END IF;
  IF to_regclass('public.pdf_exams') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_exams_pub_created ON public.pdf_exams (is_published, created_at DESC)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_exams_year ON public.pdf_exams (exam_year_id) WHERE is_published = true';
  END IF;
  IF to_regclass('public.pdf_exam_keys') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_exam_keys_exam_q ON public.pdf_exam_keys (exam_id, q_no)';
  END IF;
  IF to_regclass('public.pdf_attempts') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_attempts_exam_student ON public.pdf_attempts (exam_id, student_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_attempts_exam_submitted ON public.pdf_attempts (exam_id, submitted_at DESC)';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. SINGLE-ROUND-TRIP STUDENT BOOTSTRAP RPC (Eliminates 6x fetchAll on login)
-- ----------------------------------------------------------------------------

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
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_student
  FROM public.students
  WHERE auth_id = v_uid
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile not found';
  END IF;

  IF v_student.status = 'Inactive' THEN
    RAISE EXCEPTION 'Account is inactive';
  END IF;

  SELECT COALESCE(data, '{}'::jsonb) INTO v_settings
  FROM public.settings
  WHERE id = 1;

  SELECT COALESCE(jsonb_agg(to_jsonb(ey) ORDER BY ey.year ASC), '[]'::jsonb)
  INTO v_exam_years
  FROM public.exam_years ey;

  IF v_student.exam_year_id IS NOT NULL THEN
    SELECT (ey.year::text || ' A/L') INTO v_year_label
    FROM public.exam_years ey
    WHERE ey.id = v_student.exam_year_id
    LIMIT 1;
  END IF;

  -- Fallback to student's batch string if exam_year_id was not yet linked
  IF COALESCE(v_year_label, '') = '' THEN
    v_year_label := COALESCE(v_student.batch, '');
  END IF;

  -- Return ONLY published papers matching the student's batch, WITH summary counts,
  -- WITHOUT eager-loading every paper's questions payload.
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
        'created_at', p.created_at,
        'question_count', COALESCE((SELECT count(*) FROM public.questions q WHERE q.paper_id = p.id), 0),
        'total_marks', COALESCE((SELECT sum(q.marks) FROM public.questions q WHERE q.paper_id = p.id), 0)
      ) AS p_obj
    FROM public.papers p
    WHERE p.status = 'Published'
      AND (
        v_year_label = ''
        OR p.target_batches @> ARRAY[v_year_label]::text[]
        OR EXISTS (
          SELECT 1 FROM unnest(COALESCE(p.target_batches, ARRAY[]::text[])) tb
          WHERE lower(tb) = lower(v_year_label)
        )
      )
  ) sub;

  SELECT COALESCE(jsonb_agg((to_jsonb(r) - 'answers') ORDER BY r.submitted_at ASC, r.id ASC), '[]'::jsonb)
  INTO v_results
  FROM public.results r
  WHERE r.student_id = v_student.id;

  RETURN jsonb_build_object(
    'student', to_jsonb(v_student),
    'settings', COALESCE(v_settings, '{}'::jsonb),
    'exam_years', v_exam_years,
    'papers', v_papers,
    'results', v_results,
    'server_now', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_bootstrap() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_student_bootstrap() TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. STANDARD MCQ SERVER-TRACKED SESSION, BATCH SAVE & IDEMPOTENT SUBMIT
-- ----------------------------------------------------------------------------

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
  v_questions jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_student FROM public.students WHERE auth_id = v_uid LIMIT 1;
  IF NOT FOUND OR v_student.status = 'Inactive' THEN
    RAISE EXCEPTION 'Unauthorized student account';
  END IF;

  SELECT * INTO v_paper FROM public.papers WHERE id = p_paper LIMIT 1;
  IF NOT FOUND OR v_paper.status <> 'Published' THEN
    RAISE EXCEPTION 'Exam paper is not published';
  END IF;

  IF v_student.exam_year_id IS NOT NULL THEN
    SELECT (ey.year::text || ' A/L') INTO v_year_label FROM public.exam_years ey WHERE ey.id = v_student.exam_year_id;
  END IF;
  IF COALESCE(v_year_label, '') = '' THEN
    v_year_label := COALESCE(v_student.batch, '');
  END IF;

  IF v_year_label <> '' AND NOT EXISTS (
    SELECT 1 FROM unnest(COALESCE(v_paper.target_batches, ARRAY[]::text[])) tb
    WHERE lower(tb) = lower(v_year_label)
  ) THEN
    RAISE EXCEPTION 'Access denied for your Exam Year';
  END IF;

  SELECT * INTO v_attempt
  FROM public.mcq_attempts
  WHERE paper_id = p_paper AND student_id = v_student.id AND status = 'in_progress'
  LIMIT 1;

  IF NOT FOUND THEN
    INSERT INTO public.mcq_attempts (paper_id, student_id)
    VALUES (p_paper, v_student.id)
    ON CONFLICT (paper_id, student_id) WHERE status = 'in_progress'
    DO UPDATE SET last_saved_at = now()
    RETURNING * INTO v_attempt;
  END IF;

  -- Strictly omit correct_index and explanation before submission
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', q.id,
      'text', q.text,
      'options', q.options,
      'marks', q.marks,
      'position', q.position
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
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE public.mcq_attempts ma
  SET
    answers = CASE WHEN p_answers IS NOT NULL THEN COALESCE(ma.answers, '{}'::jsonb) || p_answers ELSE ma.answers END,
    flagged = CASE WHEN p_flagged IS NOT NULL THEN COALESCE(ma.flagged, '{}'::jsonb) || p_flagged ELSE ma.flagged END,
    last_saved_at = now()
  FROM public.students s
  WHERE ma.id = p_attempt
    AND ma.student_id = s.id
    AND s.auth_id = v_uid
    AND ma.status = 'in_progress'
  RETURNING ma.last_saved_at INTO v_saved_at;

  IF v_saved_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_in_progress');
  END IF;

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
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_student FROM public.students WHERE auth_id = v_uid LIMIT 1;
  IF NOT FOUND OR v_student.status = 'Inactive' THEN
    RAISE EXCEPTION 'Unauthorized student account';
  END IF;

  -- Idempotency check via nonce
  IF COALESCE(p_nonce, '') <> '' THEN
    SELECT * INTO v_existing FROM public.results
    WHERE idempotency_key = p_nonce AND student_id = v_student.id LIMIT 1;
    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  -- Lock attempt row if provided to prevent race conditions
  IF p_attempt IS NOT NULL THEN
    SELECT * INTO v_attempt
    FROM public.mcq_attempts
    WHERE id = p_attempt AND student_id = v_student.id
    FOR UPDATE;

    IF FOUND THEN
      v_attempt_id := v_attempt.id;
      v_started_at := v_attempt.started_at;
      IF v_attempt.status = 'submitted' AND v_attempt.result_id IS NOT NULL THEN
        SELECT * INTO v_existing FROM public.results WHERE id = v_attempt.result_id LIMIT 1;
        IF FOUND THEN
          RETURN v_existing;
        END IF;
      END IF;
      v_final_answers := COALESCE(v_attempt.answers, '{}'::jsonb) || COALESCE(p_answers, '{}'::jsonb);
    END IF;
  END IF;

  SELECT * INTO v_paper FROM public.papers WHERE id = p_paper LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam paper not found';
  END IF;

  -- Server-side authoritative marking from question_answers
  SELECT
    COALESCE(sum(q.marks), 0),
    COALESCE(sum(
      CASE
        WHEN (v_final_answers ->> q.id) ~ '^[0-9]+$'
         AND ((v_final_answers ->> q.id)::integer = qa.correct_index)
        THEN q.marks
        ELSE 0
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
    SET
      answers = v_final_answers,
      status = 'submitted',
      submitted_at = now(),
      last_saved_at = now(),
      result_id = v_out.id,
      submission_nonce = NULLIF(p_nonce, '')
    WHERE id = v_attempt_id;
  END IF;

  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.mcq_submit_exam_safe(text, uuid, jsonb, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mcq_submit_exam_safe(text, uuid, jsonb, integer, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. PDF MCQ BATCH SYNC & IDEMPOTENT SUBMIT WRAPPERS
--    Reduces 40-50 per-click RPCs per student down to ~3-6 coalesced batches
--    while remaining 100% compatible with existing pdf_attempts & RPCs.
-- ----------------------------------------------------------------------------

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
  SET answers = v_answers, flagged = v_flagged, tab_switches = tab_switches + v_tabs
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
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;

  SELECT * INTO v_attempt
  FROM public.pdf_attempts
  WHERE id = p_attempt AND student_id = auth.uid()
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Attempt not found.'; END IF;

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
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(p_attempt::text));

  SELECT * INTO v_attempt FROM public.pdf_attempts WHERE id = p_attempt AND student_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Attempt not found.'; END IF;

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

REVOKE ALL ON FUNCTION public.pdfx_submit_exam_safe(uuid, boolean, jsonb, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_submit_exam_safe(uuid, boolean, jsonb, jsonb, integer) TO authenticated;

-- Update query planner statistics after creating indexes
ANALYZE;
