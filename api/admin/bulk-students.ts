import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://ambzljoujgrubdzydyhs.supabase.co').replace(/\/+$/, '');
const SUPABASE_PUBLISHABLE_KEY =
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  'sb_publishable_OpNR3OJm2-tl1zu1J8ZzuQ_PXWrXvQz';

const MAX_BATCH_SIZE = 500;
const AUTH_CONCURRENCY = 8;

interface IncomingStudent {
  full_name?: unknown;
  birthday?: unknown;
  dob?: unknown;
  birth_date?: unknown;
  date_of_birth?: unknown;
  batch?: unknown;
  exam_year?: unknown;
  exam_year_id?: unknown;
  institute?: unknown;
  district?: unknown;
  email?: unknown;
  student_code?: unknown;
  student_id?: unknown;
  password?: unknown;
  status?: unknown;
}

interface CreatedStudentCredential {
  full_name: string;
  student_code: string;
  username_or_email: string;
  birthday: string;
  password: string;
  batch: string;
  exam_year_id: string | null;
  institute: string;
  district: string;
  email: string;
  status: string;
}

interface SkippedOrFailedRow {
  student_code: string;
  full_name: string;
  reason: string;
}

function getServiceRoleKey(): string {
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!key) {
    throw new Error(
      'Missing SUPABASE_SERVICE_ROLE_KEY environment variable. Add it in Vercel Project Settings -> Environment Variables.'
    );
  }
  if (key.startsWith('sb_publishable_')) {
    throw new Error(
      'SUPABASE_SERVICE_ROLE_KEY is set to a publishable (anon) key. Replace it with your Supabase service_role / sb_secret_ key.'
    );
  }
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { role?: string };
      if (payload?.role && payload.role !== 'service_role') {
        throw new Error(
          `SUPABASE_SERVICE_ROLE_KEY has JWT role "${payload.role}" instead of "service_role". Update it in Vercel Environment Variables.`
        );
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes('SUPABASE_SERVICE_ROLE_KEY')) throw e;
    }
  }
  return key;
}

async function verifyAdminToken(
  authHeader: string | null
): Promise<{ ok: true; userId: string } | { ok: false; status: number; error: string }> {
  const match = (authHeader || '').match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  if (!token) {
    return { ok: false, status: 401, error: 'Authentication required.' };
  }

  try {
    const userResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!userResp.ok) {
      return { ok: false, status: 401, error: 'Invalid or expired session.' };
    }
    const user = (await userResp.json()) as { id?: string };
    if (!user || typeof user.id !== 'string' || !user.id) {
      return { ok: false, status: 401, error: 'Invalid user session.' };
    }

    const adminResp = await fetch(
      `${SUPABASE_URL}/rest/v1/admins?user_id=eq.${encodeURIComponent(user.id)}&select=user_id`,
      {
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${token}`,
        },
      }
    );
    if (!adminResp.ok) {
      return { ok: false, status: 403, error: 'Admin verification failed.' };
    }
    const admins = (await adminResp.json()) as Array<{ user_id?: string }>;
    if (!Array.isArray(admins) || admins.length === 0 || admins[0].user_id !== user.id) {
      return { ok: false, status: 403, error: 'Admin access required.' };
    }

    return { ok: true, userId: user.id };
  } catch {
    return { ok: false, status: 502, error: 'Could not verify admin session.' };
  }
}

function normalizeStudentCode(raw: unknown): string {
  return String(raw == null ? '' : raw)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
}

function isValidCalendarDate(y: number, m: number, d: number): boolean {
  const maxYear = new Date().getFullYear();
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1940 || y > maxYear || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normalizeBirthday(raw: unknown): string {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  let y = 0;
  let m = 0;
  let d = 0;

  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (iso) {
    y = Number.parseInt(iso[1], 10);
    m = Number.parseInt(iso[2], 10);
    d = Number.parseInt(iso[3], 10);
  } else {
    const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmy) {
      d = Number.parseInt(dmy[1], 10);
      m = Number.parseInt(dmy[2], 10);
      y = Number.parseInt(dmy[3], 10);
    } else if (/^\d{8}$/.test(s)) {
      if (s.startsWith('19') || s.startsWith('20')) {
        y = Number.parseInt(s.slice(0, 4), 10);
        m = Number.parseInt(s.slice(4, 6), 10);
        d = Number.parseInt(s.slice(6, 8), 10);
      } else {
        d = Number.parseInt(s.slice(0, 2), 10);
        m = Number.parseInt(s.slice(2, 4), 10);
        y = Number.parseInt(s.slice(4, 8), 10);
      }
    }
  }

  if (!isValidCalendarDate(y, m, d)) return '';
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function parseExamYearNumber(raw: unknown): number | null {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  const m4 = s.match(/(?:^|\D)(20\d{2})(?:\D|$)/);
  if (m4) return Number.parseInt(m4[1], 10);
  const m2 = s.match(/(?:^|\D)(2[0-9]|3\d)(?:\D|$)/);
  if (m2) return 2000 + Number.parseInt(m2[1], 10);
  return null;
}

function normalizeBatchText(raw: unknown): string {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const yNum = parseExamYearNumber(s);
  if (yNum !== null && (/^\d{2,4}$/.test(s) || /^(?:20)?\d{2}\s*a\/?l$/i.test(s))) {
    return `${yNum} A/L`;
  }
  return s.slice(0, 60);
}

function normalizeStatus(raw: unknown): 'Active' | 'Inactive' {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  return s === 'inactive' ? 'Inactive' : 'Active';
}

function cleanString(raw: unknown, maxLen: number): string {
  return String(raw == null ? '' : raw).trim().slice(0, maxLen);
}

function extractMissingColumnName(message: string): string | null {
  const pgMatch = message.match(/column\s+"([a-z0-9_]+)"\s+of\s+relation/i);
  if (pgMatch?.[1]) return pgMatch[1];
  const scMatch = message.match(/Could not find the '([a-z0-9_]+)' column/i);
  if (scMatch?.[1]) return scMatch[1];
  return null;
}

export async function POST(request: Request): Promise<Response> {
  const auth = await verifyAdminToken(request.headers.get('authorization'));
  if (!auth.ok) {
    return Response.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const serviceRoleKey = getServiceRoleKey();
    const body = (await request.json().catch(() => null)) as {
      students?: unknown;
      default_exam_year_id?: unknown;
      default_batch?: unknown;
      default_institute?: unknown;
    } | null;

    if (!body || !Array.isArray(body.students) || body.students.length === 0) {
      return Response.json({ error: 'Please provide a non-empty "students" array.' }, { status: 400 });
    }
    if (body.students.length > MAX_BATCH_SIZE) {
      return Response.json(
        { error: `Maximum ${MAX_BATCH_SIZE} students per request.` },
        { status: 400 }
      );
    }

    const supabaseAdmin = createClient(SUPABASE_URL, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    // Load exam_years so batch / exam_year values map cleanly to exam_year_id
    const { data: examYearsData } = await supabaseAdmin
      .from('exam_years')
      .select('id, year, label');
    const examYears = Array.isArray(examYearsData) ? examYearsData : [];

    const defaultExamYearId =
      typeof body.default_exam_year_id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        body.default_exam_year_id.trim()
      )
        ? body.default_exam_year_id.trim()
        : null;
    const defaultYearRec = defaultExamYearId
      ? examYears.find((y) => y.id === defaultExamYearId) || null
      : null;
    const defaultBatch =
      normalizeBatchText(body.default_batch) ||
      (defaultYearRec ? `${defaultYearRec.year} A/L` : '2026 A/L');
    const defaultInstitute = cleanString(body.default_institute, 120);

    // Load existing students to prevent duplicates and pick safe per-batch SM{YY}{NNN} codes if blank
    const existingIds = new Set<string>();
    const existingNameBirthdays = new Set<string>();
    const seqMaxByYy = new Map<string, number>();

    let existingRowsRes = await supabaseAdmin.from('students').select('id, name, birthday');
    if (existingRowsRes.error && /birthday|column.*does not exist/i.test(existingRowsRes.error.message || '')) {
      existingRowsRes = (await supabaseAdmin.from('students').select('id, name')) as typeof existingRowsRes;
    }
    if (existingRowsRes.error) {
      const errMsg = existingRowsRes.error.message || 'Unknown error';
      const permHint = /permission denied/i.test(errMsg)
        ? ' Verify SUPABASE_SERVICE_ROLE_KEY is a valid service_role key and run public/portal/sql/student-management-upgrade.sql in Supabase SQL Editor.'
        : '';
      return Response.json(
        { error: `Could not read existing students: ${errMsg}.${permHint}` },
        { status: 500 }
      );
    }

    for (const row of existingRowsRes.data || []) {
      const sid = String(row.id || '').trim().toUpperCase();
      if (sid) existingIds.add(sid);
      const bday = normalizeBirthday((row as { birthday?: unknown }).birthday);
      if (row.name && bday) {
        existingNameBirthdays.add(`${String(row.name).trim().toLowerCase()}|${bday}`);
      }
      const smMatch = /^SM(\d{2})(\d+)$/.exec(sid);
      if (smMatch) {
        const yy = smMatch[1];
        const tail = Number.parseInt(smMatch[2], 10);
        if (Number.isFinite(tail) && tail > (seqMaxByYy.get(yy) || 0)) {
          seqMaxByYy.set(yy, tail);
        }
      }
    }

    const reservedExplicitCodes = new Set<string>();
    for (const rawItem of body.students as IncomingStudent[]) {
      const rc = normalizeStudentCode(rawItem?.student_code ?? rawItem?.student_id);
      if (rc) reservedExplicitCodes.add(rc);
    }

    const sortedExamYears = examYears.slice().sort((a, b) => Number(a.year || 0) - Number(b.year || 0));
    const defaultYearNum =
      (defaultYearRec && Number(defaultYearRec.year)) ||
      parseExamYearNumber(defaultBatch) ||
      (sortedExamYears[0] ? Number(sortedExamYears[0].year) : null) ||
      new Date().getFullYear();

    function nextSequentialCode(yy: string): string {
      let seq = seqMaxByYy.get(yy) || 0;
      let candidate = '';
      do {
        seq += 1;
        candidate = `SM${yy}${String(seq).padStart(3, '0')}`;
      } while (existingIds.has(candidate) || reservedExplicitCodes.has(candidate));
      seqMaxByYy.set(yy, seq);
      return candidate;
    }

    function resolveExamYear(
      batchRaw: string,
      rowYearId: unknown
    ): { batch: string; examYearId: string | null; yearNum: number } {
      const uuidValid =
        typeof rowYearId === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rowYearId.trim());
      const byId = uuidValid ? examYears.find((y) => y.id === String(rowYearId).trim()) || null : null;

      const norm = normalizeBatchText(batchRaw);
      if (norm) {
        const lower = norm.toLowerCase();
        const parsedYear = parseExamYearNumber(norm);
        if (byId && parsedYear !== null && Number(byId.year) === parsedYear) {
          return { batch: `${byId.year} A/L`, examYearId: byId.id, yearNum: Number(byId.year) };
        }
        const matched = examYears.find(
          (y) =>
            (parsedYear !== null && Number(y.year) === parsedYear) ||
            String(y.label || '').trim().toLowerCase() === lower ||
            `${y.year} a/l` === lower
        );
        if (matched) {
          return { batch: `${matched.year} A/L`, examYearId: matched.id, yearNum: Number(matched.year) };
        }
        if (parsedYear !== null) {
          return { batch: `${parsedYear} A/L`, examYearId: null, yearNum: parsedYear };
        }
        if (byId) {
          return { batch: `${byId.year} A/L`, examYearId: byId.id, yearNum: Number(byId.year) };
        }
        return { batch: norm, examYearId: null, yearNum: defaultYearNum };
      }

      if (byId) {
        return { batch: `${byId.year} A/L`, examYearId: byId.id, yearNum: Number(byId.year) };
      }
      if (defaultYearRec) {
        return {
          batch: `${defaultYearRec.year} A/L`,
          examYearId: defaultYearRec.id,
          yearNum: Number(defaultYearRec.year),
        };
      }
      return {
        batch: `${defaultYearNum} A/L`,
        examYearId: defaultExamYearId,
        yearNum: defaultYearNum,
      };
    }

    interface PreparedRow {
      full_name: string;
      birthday: string;
      contact_email: string;
      batch: string;
      exam_year_id: string | null;
      student_code: string;
      auth_email: string;
      password: string;
      institute: string;
      district: string;
      status: 'Active' | 'Inactive';
    }

    const prepared: PreparedRow[] = [];
    const skipped: SkippedOrFailedRow[] = [];
    const failed: SkippedOrFailedRow[] = [];

    for (const rawItem of body.students as IncomingStudent[]) {
      const fullName = cleanString(rawItem?.full_name, 120);
      const birthday = normalizeBirthday(
        rawItem?.birthday ?? rawItem?.dob ?? rawItem?.birth_date ?? rawItem?.date_of_birth
      );
      const contactEmail = cleanString(rawItem?.email, 160).toLowerCase();
      const rawCode = normalizeStudentCode(rawItem?.student_code ?? rawItem?.student_id);
      const institute = cleanString(rawItem?.institute, 120) || defaultInstitute;
      const district = cleanString(rawItem?.district, 80);
      const rawPassword = cleanString(rawItem?.password, 64);
      const status = normalizeStatus(rawItem?.status);

      if (!fullName) {
        failed.push({
          student_code: rawCode || '—',
          full_name: '(blank)',
          reason: 'Missing full_name.',
        });
        continue;
      }

      if (!birthday) {
        failed.push({
          student_code: rawCode || '—',
          full_name: fullName,
          reason: 'Missing or invalid birthday (use YYYY-MM-DD).',
        });
        continue;
      }

      if (rawPassword && rawPassword.length < 6) {
        failed.push({
          student_code: rawCode || '—',
          full_name: fullName,
          reason: 'Password must be at least 6 characters.',
        });
        continue;
      }

      const nameBirthdayKey = `${fullName.toLowerCase()}|${birthday}`;
      if (existingNameBirthdays.has(nameBirthdayKey)) {
        skipped.push({
          student_code: rawCode || '—',
          full_name: fullName,
          reason: 'Duplicate Full Name and Birthday.',
        });
        continue;
      }

      if (rawCode && existingIds.has(rawCode)) {
        skipped.push({
          student_code: rawCode,
          full_name: fullName,
          reason: 'Student ID already exists.',
        });
        continue;
      }

      const batchSource =
        typeof rawItem?.exam_year === 'string' && rawItem.exam_year.trim()
          ? rawItem.exam_year
          : typeof rawItem?.batch === 'string'
            ? rawItem.batch
            : '';
      const resolved = resolveExamYear(batchSource, rawItem?.exam_year_id);
      const yy = String(resolved.yearNum).slice(-2);

      const studentCode = rawCode || nextSequentialCode(yy);
      if (!/^[A-Z0-9_-]{3,32}$/.test(studentCode)) {
        failed.push({
          student_code: studentCode,
          full_name: fullName,
          reason: 'Invalid student_id (use 3-32 letters, numbers, _ or -).',
        });
        continue;
      }

      if (existingIds.has(studentCode)) {
        skipped.push({
          student_code: studentCode,
          full_name: fullName,
          reason: 'Student ID already exists.',
        });
        continue;
      }

      existingIds.add(studentCode);
      existingNameBirthdays.add(nameBirthdayKey);

      const effectivePassword = rawPassword || birthday.replace(/-/g, '');

      prepared.push({
        full_name: fullName,
        birthday,
        contact_email: contactEmail,
        batch: resolved.batch,
        exam_year_id: resolved.examYearId,
        student_code: studentCode,
        auth_email: `${studentCode.toLowerCase()}@students.classpro.app`,
        password: effectivePassword,
        institute,
        district,
        status,
      });
    }

    const created: CreatedStudentCredential[] = [];
    let cursor = 0;

    async function worker(): Promise<void> {
      while (cursor < prepared.length) {
        const idx = cursor++;
        const item = prepared[idx];
        let createdAuthId: string | null = null;

        try {
          const authRes = await supabaseAdmin.auth.admin.createUser({
            email: item.auth_email,
            password: item.password,
            email_confirm: true,
            user_metadata: {
              student_code: item.student_code,
              full_name: item.full_name,
              birthday: item.birthday,
              batch: item.batch,
              institute: item.institute || undefined,
            },
          });

          if (authRes.error || !authRes.data?.user?.id) {
            const msg = authRes.error?.message || 'Auth user creation failed.';
            if (/already.*registered|already exists|duplicate/i.test(msg)) {
              skipped.push({
                student_code: item.student_code,
                full_name: item.full_name,
                reason: 'Auth login already exists.',
              });
            } else {
              failed.push({
                student_code: item.student_code,
                full_name: item.full_name,
                reason: msg,
              });
            }
            continue;
          }

          createdAuthId = authRes.data.user.id;

          const insertPayload: Record<string, unknown> = {
            id: item.student_code,
            auth_id: createdAuthId,
            name: item.full_name,
            birthday: item.birthday,
            email: item.contact_email || null,
            batch: item.batch,
            status: item.status,
          };
          if (item.exam_year_id) insertPayload.exam_year_id = item.exam_year_id;
          if (item.institute) insertPayload.institute = item.institute;
          if (item.district) insertPayload.district = item.district;

          let insRes = await supabaseAdmin.from('students').insert(insertPayload);
          const optionalCols = new Set(['birthday', 'institute', 'district', 'exam_year_id']);
          for (let attempt = 0; attempt < 5 && insRes.error; attempt++) {
            const errMessage = insRes.error.message || '';
            const missingCol = extractMissingColumnName(errMessage);
            if (missingCol && optionalCols.has(missingCol)) {
              delete insertPayload[missingCol];
              insRes = await supabaseAdmin.from('students').insert(insertPayload);
              continue;
            }
            if (/null value in column "phone"/i.test(errMessage)) {
              insertPayload.phone = '';
              insRes = await supabaseAdmin.from('students').insert(insertPayload);
              continue;
            }
            break;
          }

          if (insRes.error) {
            await supabaseAdmin.auth.admin.deleteUser(createdAuthId).catch(() => {});
            if (insRes.error.code === '23505') {
              skipped.push({
                student_code: item.student_code,
                full_name: item.full_name,
                reason: 'Student ID already exists.',
              });
            } else {
              failed.push({
                student_code: item.student_code,
                full_name: item.full_name,
                reason: insRes.error.message,
              });
            }
            continue;
          }

          created.push({
            full_name: item.full_name,
            student_code: item.student_code,
            username_or_email: item.auth_email,
            birthday: item.birthday,
            password: item.password,
            batch: item.batch,
            exam_year_id: item.exam_year_id,
            institute: item.institute,
            district: item.district,
            email: item.contact_email,
            status: item.status,
          });
        } catch (err) {
          if (createdAuthId) {
            await supabaseAdmin.auth.admin.deleteUser(createdAuthId).catch(() => {});
          }
          failed.push({
            student_code: item.student_code,
            full_name: item.full_name,
            reason: err instanceof Error ? err.message : 'Unexpected error creating student.',
          });
        }
      }
    }

    const workers = Array.from(
      { length: Math.min(AUTH_CONCURRENCY, Math.max(1, prepared.length)) },
      () => worker()
    );
    await Promise.all(workers);

    return Response.json(
      {
        ok: true,
        created,
        skipped,
        failed,
      },
      { status: 200 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Bulk student import failed.';
    return Response.json({ error: message }, { status: 500 });
  }
}
