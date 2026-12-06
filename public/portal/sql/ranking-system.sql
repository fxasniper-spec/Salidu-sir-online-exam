-- ============================================================================
-- SALIDU MADUKRISHAN | SINHALA PORTAL — COMPLETE RANKING SYSTEM MIGRATION
-- Safe & Non-Destructive: Additive only (IF NOT EXISTS / CREATE OR REPLACE).
-- Supports:
--   1. Single MCQ exams (public.results + public.papers)
--   2. Single PDF exams (public.pdf_attempts + public.pdf_exams)
--   3. Combined Ranking Groups across multiple sittings & mixed exam types
--   4. Student Institute & District fields + Filtering + Tie-breakers
--   5. Strict RLS + Admin-controlled Publish / Top N / Privacy flags
-- Run once in Supabase Dashboard -> SQL Editor.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. PREREQUISITE SECURITY HELPERS (Safe if already defined)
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

-- ----------------------------------------------------------------------------
-- 1. ADDITIVE STUDENT COLUMNS (Institute & District)
-- ----------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS institute text;

ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS district text;

CREATE INDEX IF NOT EXISTS idx_students_institute
  ON public.students (institute)
  WHERE institute IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_students_district
  ON public.students (district)
  WHERE district IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. RANKING GROUPS & ATTACHED EXAMS TABLES
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ranking_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  description text,
  exam_year_id uuid REFERENCES public.exam_years(id) ON DELETE SET NULL,
  attempt_rule text NOT NULL DEFAULT 'best'
    CHECK (attempt_rule IN ('best', 'first', 'latest')),
  combine_mode text NOT NULL DEFAULT 'best_sitting'
    CHECK (combine_mode IN ('best_sitting', 'sum', 'average', 'weighted')),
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

-- Ensure every column queried by GROUP_SELECT_COLS exists even if ranking_groups existed earlier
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

CREATE INDEX IF NOT EXISTS idx_ranking_groups_published
  ON public.ranking_groups (is_published, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ranking_group_exams_group
  ON public.ranking_group_exams (group_id, position ASC, created_at ASC);

-- Trigger to keep updated_at fresh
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

-- ----------------------------------------------------------------------------
-- 3. ROW LEVEL SECURITY (RLS) & GRANTS
-- ----------------------------------------------------------------------------
ALTER TABLE public.ranking_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ranking_group_exams ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'ranking_groups' AND policyname = 'ranking_groups_admin_all'
  ) THEN
    CREATE POLICY ranking_groups_admin_all
      ON public.ranking_groups FOR ALL
      TO authenticated
      USING (public.is_admin())
      WITH CHECK (public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'ranking_groups' AND policyname = 'ranking_groups_student_read_published'
  ) THEN
    CREATE POLICY ranking_groups_student_read_published
      ON public.ranking_groups FOR SELECT
      TO authenticated
      USING (is_published = true AND public.pdfx_is_student());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'ranking_group_exams' AND policyname = 'ranking_group_exams_admin_all'
  ) THEN
    CREATE POLICY ranking_group_exams_admin_all
      ON public.ranking_group_exams FOR ALL
      TO authenticated
      USING (public.is_admin())
      WITH CHECK (public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'ranking_group_exams' AND policyname = 'ranking_group_exams_student_read_published'
  ) THEN
    CREATE POLICY ranking_group_exams_student_read_published
      ON public.ranking_group_exams FOR SELECT
      TO authenticated
      USING (
        public.pdfx_is_student()
        AND EXISTS (
          SELECT 1 FROM public.ranking_groups rg
          WHERE rg.id = ranking_group_exams.group_id
            AND rg.is_published = true
        )
      );
  END IF;
END $$;

REVOKE ALL ON public.ranking_groups FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ranking_groups TO authenticated;

REVOKE ALL ON public.ranking_group_exams FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ranking_group_exams TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. RPC: COMPUTE & RETURN RANKING GROUP LEADERBOARD (ADMIN & STUDENT)
--    - Enforces is_published = true for non-admins
--    - Supports mixed MCQ + PDF exams, best/first/latest attempt rules
--    - Supports best_sitting, sum, average, weighted combination
--    - Deduplicates by student record (and falls back cleanly)
--    - Standard competition ranking (1, 2, 2, 4) with optional time tie-breaker
--    - Applies top_limit, show_marks, show_institute for students while always
--      returning my_entry ("Your rank: 12 / 340") for the logged-in student
-- ----------------------------------------------------------------------------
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
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_group
  FROM public.ranking_groups
  WHERE id = p_group_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ranking group not found';
  END IF;

  IF NOT v_is_admin THEN
    IF NOT public.pdfx_is_student() THEN
      RAISE EXCEPTION 'Student or Admin access required';
    END IF;
    IF NOT v_group.is_published THEN
      RAISE EXCEPTION 'This ranking is currently closed';
    END IF;
    SELECT s.id INTO v_my_student_id
    FROM public.students s
    WHERE s.auth_id = v_uid
    LIMIT 1;
  END IF;

  SELECT
    count(*),
    coalesce(sum(rge.weight), 0)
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

  -- Compute sum of max marks across all attached exams (used in 'sum' mode)
  SELECT coalesce(sum(
    CASE
      WHEN rge.exam_type = 'MCQ' THEN coalesce((
        SELECT sum(q.marks)::numeric FROM public.questions q WHERE q.paper_id = rge.exam_id
      ), (
        SELECT max(res.total_marks)::numeric FROM public.results res WHERE res.paper_id = rge.exam_id
      ), 0)
      WHEN rge.exam_type = 'PDF' THEN coalesce((
        SELECT (pe.question_count * pe.marks_per_question)::numeric
        FROM public.pdf_exams pe
        WHERE pe.id::text = rge.exam_id
      ), 0)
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
        WHEN rge.exam_type = 'MCQ' THEN coalesce((
          SELECT sum(q.marks)::numeric FROM public.questions q WHERE q.paper_id = rge.exam_id
        ), (
          SELECT max(res.total_marks)::numeric FROM public.results res WHERE res.paper_id = rge.exam_id
        ), 0)
        WHEN rge.exam_type = 'PDF' THEN coalesce((
          SELECT (pe.question_count * pe.marks_per_question)::numeric
          FROM public.pdf_exams pe
          WHERE pe.id::text = rge.exam_id
        ), 0)
        ELSE 0
      END AS exam_max_marks
    FROM public.ranking_group_exams rge
    WHERE rge.group_id = p_group_id
  ),
  raw_attempts AS (
    -- MCQ attempts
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

    -- PDF exam attempts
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
      coalesce(
        pa.percentage,
        CASE WHEN ge.exam_max_marks > 0 THEN round((coalesce(pa.score, 0) / ge.exam_max_marks) * 100, 2) ELSE 0 END
      )::numeric AS percentage,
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
    SELECT *
    FROM raw_attempts ra
    WHERE (nullif(trim(coalesce(p_institute, '')), '') IS NULL OR lower(ra.institute) = lower(trim(p_institute)))
      AND (nullif(trim(coalesce(p_batch, '')), '') IS NULL OR lower(ra.batch) = lower(trim(p_batch)))
      AND (nullif(trim(coalesce(p_district, '')), '') IS NULL OR lower(ra.district) = lower(trim(p_district)))
  ),
  per_exam_picked AS (
    SELECT DISTINCT ON (fa.student_id, fa.exam_type, fa.exam_id)
      fa.*
    FROM filtered_attempts fa
    ORDER BY
      fa.student_id,
      fa.exam_type,
      fa.exam_id,
      CASE WHEN v_group.attempt_rule = 'best' THEN fa.percentage END DESC NULLS LAST,
      CASE WHEN v_group.attempt_rule = 'best' THEN fa.score END DESC NULLS LAST,
      CASE WHEN v_group.attempt_rule = 'best' THEN coalesce(nullif(fa.time_taken_sec, 0), 9999999) END ASC,
      CASE WHEN v_group.attempt_rule = 'first' THEN fa.submitted_at END ASC,
      CASE WHEN v_group.attempt_rule = 'latest' THEN fa.submitted_at END DESC,
      fa.submitted_at ASC
  ),
  best_sitting_picked AS (
    SELECT DISTINCT ON (pep.student_id)
      pep.*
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
          rank() OVER (
            ORDER BY
              round(a.final_percentage, 2) DESC,
              round(a.final_score, 2) DESC,
              coalesce(nullif(a.total_time_sec, 0), 9999999) ASC
          )
        ELSE
          rank() OVER (
            ORDER BY
              round(a.final_percentage, 2) DESC,
              round(a.final_score, 2) DESC
          )
      END AS rank,
      a.student_id,
      a.student_name,
      a.institute,
      a.batch,
      a.district,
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
        'rank', r.rank,
        'student_id', r.student_id,
        'student_name', r.student_name,
        'institute', CASE WHEN v_group.show_institute THEN r.institute ELSE NULL END,
        'batch', r.batch,
        'score', r.score,
        'total_marks', r.total_marks,
        'percentage', r.percentage,
        'time_taken_sec', r.time_taken_sec
      )
      FROM ranked r
      WHERE v_my_student_id IS NOT NULL AND r.student_id = v_my_student_id
      LIMIT 1
    ),
    f.institutes,
    f.batches,
    f.districts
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

-- ----------------------------------------------------------------------------
-- 5. RPC: ADMIN SINGLE-EXAM LIVE RANKING (MCQ OR PDF)
-- ----------------------------------------------------------------------------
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
    FROM public.pdf_exams pe
    WHERE pe.id::text = p_exam_id;
  ELSE
    RAISE EXCEPTION 'Invalid exam type: %', p_exam_type;
  END IF;

  WITH raw_attempts AS (
    SELECT
      s.id AS student_id,
      s.name AS student_name,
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
    WHERE p_exam_type = 'MCQ'
      AND r.paper_id = p_exam_id
      AND (p_date_from IS NULL OR r.submitted_at >= p_date_from)
      AND (p_date_to IS NULL OR r.submitted_at <= p_date_to)

    UNION ALL

    SELECT
      s.id AS student_id,
      s.name AS student_name,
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
    WHERE p_exam_type = 'PDF'
      AND pa.exam_id::text = p_exam_id
      AND pa.submitted_at IS NOT NULL
      AND (p_date_from IS NULL OR pa.submitted_at >= p_date_from)
      AND (p_date_to IS NULL OR pa.submitted_at <= p_date_to)
  ),
  filtered AS (
    SELECT *
    FROM raw_attempts ra
    WHERE (nullif(trim(coalesce(p_institute, '')), '') IS NULL OR lower(ra.institute) = lower(trim(p_institute)))
      AND (nullif(trim(coalesce(p_batch, '')), '') IS NULL OR lower(ra.batch) = lower(trim(p_batch)))
      AND (nullif(trim(coalesce(p_district, '')), '') IS NULL OR lower(ra.district) = lower(trim(p_district)))
  ),
  picked AS (
    SELECT DISTINCT ON (f.student_id) f.*
    FROM filtered f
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
          'rank', r.rank,
          'student_id', r.student_id,
          'student_name', r.student_name,
          'institute', r.institute,
          'batch', r.batch,
          'district', r.district,
          'score', round(r.score, 2),
          'total_marks', round(r.total_marks, 2),
          'percentage', round(r.percentage, 2),
          'time_taken_sec', r.time_taken_sec,
          'last_submitted_at', r.submitted_at
        )
        ORDER BY r.rank ASC, coalesce(nullif(r.time_taken_sec, 0), 9999999) ASC, r.student_name ASC
      )
      FROM ranked r
    ), '[]'::jsonb),
    f.institutes,
    f.batches,
    f.districts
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

NOTIFY pgrst, 'reload schema';
