import crypto from 'node:crypto';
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
  nic?: unknown;
  phone?: unknown;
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
  password: string;
  nic: string;
  batch: string;
  exam_year_id: string | null;
  institute: string;
  district: string;
  phone: string;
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

function generateNumericPin(): string {
  return String(crypto.randomInt(100000, 1000000));
}

function normalizeStudentCode(raw: unknown): string {
  return String(raw == null ? '' : raw)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
}

function normalizeNic(raw: unknown): string {
  return String(raw == null ? '' : raw)
    .trim()
    .replace(/\s+/g, '')
    .toUpperCase()
    .slice(0, 32);
}

function normalizeBatchText(raw: unknown): string {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const m = s.match(/\b(20\d{2})\b/);
  if (m && /^\d{4}$/.test(s)) return `${m[1]} A/L`;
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

    // Load existing students to prevent duplicates and pick safe sequential codes if blank
    const existingIds = new Set<string>();
    const existingNamePhones = new Set<string>();
    const existingNics = new Set<string>();
    let seqMax = 0;
    const yearPrefix = `STU-${new Date().getFullYear()}-`;

    let existingRowsRes = await supabaseAdmin.from('students').select('id, name, phone, nic');
    if (existingRowsRes.error && /nic|column.*does not exist/i.test(existingRowsRes.error.message || '')) {
      existingRowsRes = (await supabaseAdmin.from('students').select('id, name, phone')) as typeof existingRowsRes;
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
      const sid = String(row.id || '').toUpperCase();
      if (sid) existingIds.add(sid);
      const np =
        String(row.name || '').trim().toLowerCase() +
        '|' +
        String(row.phone || '').replace(/\s+/g, '');
      if (row.name && row.phone) existingNamePhones.add(np);
      const existingNic = normalizeNic((row as { nic?: unknown }).nic);
      if (existingNic) existingNics.add(existingNic);
      if (sid.startsWith(yearPrefix)) {
        const tail = Number.parseInt(sid.slice(yearPrefix.length), 10);
        if (Number.isFinite(tail) && tail > seqMax) seqMax = tail;
      }
    }

    function nextSequentialCode(): string {
      let candidate = '';
      do {
        seqMax += 1;
        candidate = `${yearPrefix}${String(seqMax).padStart(3, '0')}`;
      } while (existingIds.has(candidate));
      return candidate;
    }

    function resolveExamYear(batchRaw: string, rowYearId: unknown): { batch: string; examYearId: string | null } {
      if (
        typeof rowYearId === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rowYearId.trim())
      ) {
        const matched = examYears.find((y) => y.id === rowYearId.trim());
        if (matched) {
          return { batch: `${matched.year} A/L`, examYearId: matched.id };
        }
      }
      const norm = normalizeBatchText(batchRaw);
      if (norm) {
        const lower = norm.toLowerCase();
        const yearNumMatch = norm.match(/\b(20\d{2})\b/);
        const matched = examYears.find(
          (y) =>
            String(y.year) === (yearNumMatch ? yearNumMatch[1] : '') ||
            String(y.label || '').trim().toLowerCase() === lower ||
            `${y.year} a/l` === lower
        );
        if (matched) {
          return { batch: `${matched.year} A/L`, examYearId: matched.id };
        }
        return { batch: norm, examYearId: defaultExamYearId };
      }
      return { batch: defaultBatch, examYearId: defaultExamYearId };
    }

    interface PreparedRow {
      full_name: string;
      nic: string;
      phone: string;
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
      const nic = normalizeNic(rawItem?.nic);
      const phone = cleanString(rawItem?.phone, 30);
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

      if (rawPassword && rawPassword.length < 6) {
        failed.push({
          student_code: rawCode || '—',
          full_name: fullName,
          reason: 'Password must be at least 6 characters.',
        });
        continue;
      }

      const studentCode = rawCode || nextSequentialCode();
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

      if (nic && existingNics.has(nic)) {
        skipped.push({
          student_code: studentCode,
          full_name: fullName,
          reason: `NIC ${nic} already exists.`,
        });
        continue;
      }

      const normPhone = phone.replace(/\s+/g, '');
      const namePhoneKey = `${fullName.toLowerCase()}|${normPhone}`;
      if (normPhone && existingNamePhones.has(namePhoneKey)) {
        skipped.push({
          student_code: studentCode,
          full_name: fullName,
          reason: 'Duplicate name and phone number.',
        });
        continue;
      }

      existingIds.add(studentCode);
      if (nic) existingNics.add(nic);
      if (normPhone) existingNamePhones.add(namePhoneKey);

      const batchSource =
        typeof rawItem?.exam_year === 'string' && rawItem.exam_year.trim()
          ? rawItem.exam_year
          : typeof rawItem?.batch === 'string'
            ? rawItem.batch
            : '';
      const resolved = resolveExamYear(batchSource, rawItem?.exam_year_id);

      const effectivePassword =
        rawPassword || (nic.length >= 6 ? nic.slice(-6) : generateNumericPin());

      prepared.push({
        full_name: fullName,
        nic,
        phone,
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
            email: item.contact_email || null,
            phone: item.phone || null,
            whatsapp: item.phone || null,
            nic: item.nic || null,
            batch: item.batch,
            status: item.status,
          };
          if (item.exam_year_id) insertPayload.exam_year_id = item.exam_year_id;
          if (item.institute) insertPayload.institute = item.institute;
          if (item.district) insertPayload.district = item.district;

          let insRes = await supabaseAdmin.from('students').insert(insertPayload);
          const optionalCols = new Set(['nic', 'institute', 'district', 'whatsapp']);
          for (let attempt = 0; attempt < 4 && insRes.error; attempt++) {
            const missingCol = extractMissingColumnName(insRes.error.message || '');
            if (!missingCol || !optionalCols.has(missingCol)) break;
            delete insertPayload[missingCol];
            insRes = await supabaseAdmin.from('students').insert(insertPayload);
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
            password: item.password,
            nic: item.nic,
            batch: item.batch,
            exam_year_id: item.exam_year_id,
            institute: item.institute,
            district: item.district,
            phone: item.phone,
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
