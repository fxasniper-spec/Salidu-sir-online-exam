-- ============================================================================
-- SALIDU MADUKRISHAN | SINHALA PORTAL — MULTI-BATCH + INSTITUTE EXAM TARGETING MIGRATION
-- Safe & Non-Destructive: Additive only (IF NOT EXISTS / CREATE OR REPLACE).
-- Supports:
--   1. target_batches text[] on public.pdf_exams (matching public.papers)
--   2. Year-wide tokens ("2028 A/L") AND compound Year + Institute tokens
--      ("2028 A/L - ගුරුමණ්ඩල", "2028 A/L - Znergy") plus "All" / "All Years"
--   3. Updated get_student_bootstrap(), mcq_start_exam(), and pdfx_start_exam()
--      so students only see and enter exams matching their Exam Year & Institute
-- Run once in Supabase Dashboard -> SQL Editor.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ADDITIVE SCHEMA COLUMN & INDEX ON public.pdf_exams
-- ----------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.pdf_exams
  ADD COLUMN IF NOT EXISTS target_batches text[];

DO $$
BEGIN
  IF to_regclass('public.pdf_exams') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pdf_exams_target_batches ON public.pdf_exams USING GIN (target_batches)';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. SHARED MATCHING HELPER FOR YEAR + INSTITUTE TARGETING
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

  -- When target_batches is empty/null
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

-- ----------------------------------------------------------------------------
-- 3. UPDATE get_student_bootstrap() TO RESPECT COMPOUND YEAR + INSTITUTE TARGETS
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
        'created_at', p.created_at,
        'question_count', COALESCE((SELECT count(*) FROM public.questions q WHERE q.paper_id = p.id), 0),
        'total_marks', COALESCE((SELECT sum(q.marks) FROM public.questions q WHERE q.paper_id = p.id), 0)
      ) AS p_obj
    FROM public.papers p
    WHERE p.status = 'Published'
      AND (
        v_year_label = ''
        OR public.classpro_student_matches_targets(
          p.target_batches,
          v_year_label,
          v_student.institute,
          NULL,
          v_student.exam_year_id,
          false
        )
      )
  ) sub;

  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.submitted_at ASC, r.id ASC), '[]'::jsonb)
  INTO v_results
  FROM public.results r
  WHERE r.student_id = v_student.id;

  RETURN jsonb_build_object(
    'student', to_jsonb(v_student),
    'settings', COALESCE(v_settings, '{}'::jsonb),
    'exam_years', v_exam_years,
    'papers', v_papers,
    'results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_bootstrap() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_student_bootstrap() TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. UPDATE mcq_start_exam() TO ENFORCE COMPOUND YEAR + INSTITUTE TARGETS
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

  IF v_year_label <> '' AND NOT public.classpro_student_matches_targets(
    v_paper.target_batches,
    v_year_label,
    v_student.institute,
    NULL,
    v_student.exam_year_id,
    false
  ) THEN
    RAISE EXCEPTION 'Access denied for your Exam Year / Institute';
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
    'duration', v_paper.duration,
    'answers', COALESCE(v_attempt.answers, '{}'::jsonb),
    'flagged', COALESCE(v_attempt.flagged, '{}'::jsonb),
    'questions', v_questions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.mcq_start_exam(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mcq_start_exam(text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. UPDATE pdfx_start_exam() TO ENFORCE target_batches + LEGACY exam_year_id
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
  v_year_label text := '';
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

  IF v_student.exam_year_id IS NOT NULL THEN
    SELECT (ey.year::text || ' A/L') INTO v_year_label
    FROM public.exam_years ey
    WHERE ey.id = v_student.exam_year_id
    LIMIT 1;
  END IF;
  IF COALESCE(v_year_label, '') = '' THEN
    v_year_label := COALESCE(v_student.batch, '');
  END IF;

  IF NOT public.classpro_student_matches_targets(
    v_exam.target_batches,
    v_year_label,
    v_student.institute,
    v_exam.exam_year_id,
    v_student.exam_year_id,
    true
  ) THEN
    RAISE EXCEPTION 'You are not assigned to this exam year / institute.';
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
      'target_batches', v_exam.target_batches,
      'ends_at', v_exam.ends_at,
      'review_mode', v_exam.review_mode
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.pdfx_start_exam(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pdfx_start_exam(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
