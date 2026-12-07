import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Busboy from 'busboy';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { createClient } from '@supabase/supabase-js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://ambzljoujgrubdzydyhs.supabase.co').replace(/\/+$/, '');
const SUPABASE_PUBLISHABLE_KEY =
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  'sb_publishable_OpNR3OJm2-tl1zu1J8ZzuQ_PXWrXvQz';

interface R2Config {
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string;
  bucketName: string;
  publicUrl: string;
}

function getR2Config(): R2Config {
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const endpoint = (process.env.R2_ENDPOINT || '').trim();
  const bucketName = (process.env.R2_BUCKET_NAME || '').trim();
  const publicUrl = (process.env.R2_PUBLIC_URL || '').trim().replace(/\/+$/, '');

  const missing: string[] = [];
  if (!accessKeyId) missing.push('R2_ACCESS_KEY_ID');
  if (!secretAccessKey) missing.push('R2_SECRET_ACCESS_KEY');
  if (!endpoint) missing.push('R2_ENDPOINT');
  if (!bucketName) missing.push('R2_BUCKET_NAME');
  if (!publicUrl) missing.push('R2_PUBLIC_URL');

  if (missing.length > 0) {
    throw new Error(`Missing Cloudflare R2 environment variables: ${missing.join(', ')}`);
  }

  for (const [name, raw] of [
    ['R2_ENDPOINT', endpoint],
    ['R2_PUBLIC_URL', publicUrl],
  ] as const) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error(`${name} must be a valid URL.`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(`${name} must use http:// or https://.`);
    }
  }

  return { accessKeyId, secretAccessKey, endpoint, bucketName, publicUrl };
}

function createR2Client(cfg: R2Config): S3Client {
  return new S3Client({
    region: 'auto',
    endpoint: cfg.endpoint,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });
}

async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  try {
    const userResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!userResp.ok) {
      res.status(401).json({ error: 'Invalid or expired session.' });
      return;
    }
    const user = (await userResp.json()) as { id?: string };
    if (!user || typeof user.id !== 'string' || !user.id) {
      res.status(401).json({ error: 'Invalid user session.' });
      return;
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
      res.status(403).json({ error: 'Admin verification failed.' });
      return;
    }
    const admins = (await adminResp.json()) as Array<{ user_id?: string }>;
    if (!Array.isArray(admins) || admins.length === 0 || admins[0].user_id !== user.id) {
      res.status(403).json({ error: 'Admin access required.' });
      return;
    }

    res.locals.adminUserId = user.id;
    next();
  } catch {
    res.status(502).json({ error: 'Could not verify admin session.' });
  }
}

function buildSafePdfKey(rawOriginalName: unknown): string {
  let nameStr = typeof rawOriginalName === 'string' ? rawOriginalName : '';
  try {
    nameStr = decodeURIComponent(nameStr);
  } catch {
    // Keep raw string if malformed URI sequence
  }
  const baseName = path.basename(nameStr).replace(/\.pdf$/i, '');
  const safeStem = baseName
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const rand = crypto.randomBytes(6).toString('hex');
  const filePart = safeStem ? `${Date.now()}-${rand}-${safeStem}.pdf` : `${Date.now()}-${rand}.pdf`;
  return `exam-pdfs/${filePart}`;
}

function extractSafeR2Key(
  rawKey: unknown,
  rawUrl: unknown,
  publicBase: string
): { key: string | null; externalSkipped: boolean } {
  let candidate = '';
  if (typeof rawKey === 'string' && rawKey.trim()) {
    candidate = rawKey.trim().replace(/^\/+/, '');
  } else if (typeof rawUrl === 'string' && rawUrl.trim()) {
    const trimmed = rawUrl.trim();
    if (!trimmed.startsWith(`${publicBase}/`)) {
      return { key: null, externalSkipped: true };
    }
    candidate = trimmed.slice(publicBase.length + 1).split('?')[0].split('#')[0];
  }
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    // Keep raw candidate
  }
  if (!candidate || candidate.includes('..')) {
    return { key: null, externalSkipped: false };
  }
  if (!/^exam-pdfs\/[a-zA-Z0-9._-]+$/.test(candidate)) {
    return { key: null, externalSkipped: false };
  }
  return { key: candidate, externalSkipped: false };
}

function parseMultipartPdf(req: Request): Promise<{ buffer: Buffer; filename: string }> {
  return new Promise((resolve, reject) => {
    const busboy = Busboy({
      headers: req.headers,
      limits: {
        fileSize: MAX_PDF_BYTES,
        files: 1,
      },
    });

    const chunks: Buffer[] = [];
    let filename = 'exam.pdf';
    let foundFile = false;
    let truncated = false;

    busboy.on('file', (fieldname, fileStream, info) => {
      if (fieldname !== 'file' || foundFile) {
        fileStream.resume();
        return;
      }
      foundFile = true;
      if (info && typeof info.filename === 'string' && info.filename) {
        filename = info.filename;
      }
      fileStream.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });
      fileStream.on('limit', () => {
        truncated = true;
      });
    });

    busboy.on('error', (err) => reject(err));
    busboy.on('finish', () => {
      if (truncated) {
        reject(Object.assign(new Error('PDF exceeds the 10 MB limit.'), { status: 413 }));
        return;
      }
      if (!foundFile) {
        reject(Object.assign(new Error('No PDF file found in multipart form field "file".'), { status: 400 }));
        return;
      }
      resolve({ buffer: Buffer.concat(chunks), filename });
    });

    req.pipe(busboy);
  });
}

async function startServer(): Promise<void> {
  const app = express();
  const httpServer = http.createServer(app);
  app.disable('x-powered-by');

  const rawPdfParser = express.raw({ type: 'application/pdf', limit: '11mb' });

  app.post('/api/r2/upload', requireAdmin, async (req: Request, res: Response) => {
    try {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      let pdfBuffer: Buffer;
      let originalName: unknown = req.headers['x-file-name'];

      if (contentType.includes('multipart/form-data')) {
        const parsed = await parseMultipartPdf(req);
        pdfBuffer = parsed.buffer;
        originalName = parsed.filename || originalName;
      } else if (contentType.includes('application/pdf')) {
        await new Promise<void>((resolve, reject) => {
          rawPdfParser(req, res, (err) => (err ? reject(err) : resolve()));
        });
        if (!Buffer.isBuffer(req.body)) {
          res.status(400).json({ error: 'Uploaded file is not a valid PDF.' });
          return;
        }
        pdfBuffer = req.body;
      } else {
        res.status(415).json({ error: 'Unsupported Content-Type. Expected multipart/form-data or application/pdf.' });
        return;
      }

      if (pdfBuffer.length < 100) {
        res.status(400).json({ error: 'Uploaded file is not a valid PDF.' });
        return;
      }
      if (pdfBuffer.length > MAX_PDF_BYTES) {
        res.status(413).json({ error: 'PDF exceeds the 10 MB limit.' });
        return;
      }
      if (pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
        res.status(400).json({ error: 'File header is not a valid PDF.' });
        return;
      }

      const cfg = getR2Config();
      const s3 = createR2Client(cfg);
      const fileName = buildSafePdfKey(originalName);

      await s3.send(
        new PutObjectCommand({
          Bucket: cfg.bucketName,
          Key: fileName,
          Body: pdfBuffer,
          ContentType: 'application/pdf',
          CacheControl: 'public, max-age=31536000, immutable',
        })
      );

      const publicUrl = `${cfg.publicUrl}/${fileName}`;
      res.json({
        publicUrl,
        key: fileName,
        size: pdfBuffer.length,
      });
    } catch (err) {
      const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 500;
      const message = err instanceof Error ? err.message : 'Cloudflare R2 upload failed.';
      res.status(status).json({ error: message });
    }
  });

  app.delete(
    '/api/r2/object',
    requireAdmin,
    express.json({ limit: '16kb' }),
    async (req: Request, res: Response) => {
      try {
        const cfg = getR2Config();
        const payload = (req.body && typeof req.body === 'object' ? req.body : {}) as {
          key?: unknown;
          url?: unknown;
        };
        const rawKey = payload.key ?? req.query?.key;
        const rawUrl = payload.url ?? req.query?.url;
        const parsed = extractSafeR2Key(rawKey, rawUrl, cfg.publicUrl);
        if (parsed.externalSkipped) {
          res.json({ ok: true, skipped: true, reason: 'URL does not belong to configured R2 public domain.' });
          return;
        }
        if (!parsed.key) {
          res.status(400).json({ error: 'No matching R2 exam PDF key provided.' });
          return;
        }

        const s3 = createR2Client(cfg);
        await s3.send(
          new DeleteObjectCommand({
            Bucket: cfg.bucketName,
            Key: parsed.key,
          })
        );
        res.json({ ok: true, deletedKey: parsed.key });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Cloudflare R2 delete failed.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/admin/bulk-students',
    requireAdmin,
    express.json({ limit: '2mb' }),
    async (req: Request, res: Response) => {
      try {
        const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
        if (!serviceRoleKey) {
          res.status(500).json({
            error: 'Missing SUPABASE_SERVICE_ROLE_KEY environment variable on the server.',
          });
          return;
        }
        if (serviceRoleKey.startsWith('sb_publishable_')) {
          res.status(500).json({
            error: 'SUPABASE_SERVICE_ROLE_KEY is set to a publishable (anon) key. Replace it with your Supabase service_role / sb_secret_ key.',
          });
          return;
        }
        const srParts = serviceRoleKey.split('.');
        if (srParts.length === 3) {
          try {
            const srPayload = JSON.parse(Buffer.from(srParts[1], 'base64url').toString('utf8')) as { role?: string };
            if (srPayload?.role && srPayload.role !== 'service_role') {
              res.status(500).json({
                error: `SUPABASE_SERVICE_ROLE_KEY has JWT role "${srPayload.role}" instead of "service_role".`,
              });
              return;
            }
          } catch {
            // Non-JSON payload; allow Supabase client to handle
          }
        }

        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
          students?: unknown;
          default_exam_year_id?: unknown;
          default_batch?: unknown;
          default_institute?: unknown;
        };
        if (!Array.isArray(body.students) || body.students.length === 0) {
          res.status(400).json({ error: 'Please provide a non-empty "students" array.' });
          return;
        }
        if (body.students.length > 500) {
          res.status(400).json({ error: 'Maximum 500 students per request.' });
          return;
        }

        const supabaseAdmin = createClient(SUPABASE_URL, serviceRoleKey, {
          auth: { autoRefreshToken: false, persistSession: false },
        });

        const { data: examYearsData } = await supabaseAdmin.from('exam_years').select('id, year, label');
        const examYears = Array.isArray(examYearsData) ? examYearsData : [];

        const defaultExamYearId =
          typeof body.default_exam_year_id === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.default_exam_year_id.trim())
            ? body.default_exam_year_id.trim()
            : null;
        const defaultYearRec = defaultExamYearId ? examYears.find((y) => y.id === defaultExamYearId) || null : null;
        const parseExamYearNumber = (raw: unknown): number | null => {
          const s = String(raw == null ? '' : raw).trim();
          if (!s) return null;
          const m4 = s.match(/(?:^|\D)(20\d{2})(?:\D|$)/);
          if (m4) return Number.parseInt(m4[1], 10);
          const m2 = s.match(/(?:^|\D)(2[0-9]|3\d)(?:\D|$)/);
          if (m2) return 2000 + Number.parseInt(m2[1], 10);
          return null;
        };
        const normBatch = (raw: unknown): string => {
          const s = String(raw == null ? '' : raw).trim();
          if (!s) return '';
          const yNum = parseExamYearNumber(s);
          if (yNum !== null && (/^\d{2,4}$/.test(s) || /^(?:20)?\d{2}\s*a\/?l$/i.test(s))) {
            return `${yNum} A/L`;
          }
          return s.slice(0, 60);
        };
        const isValidCalendarDate = (y: number, m: number, d: number): boolean => {
          const maxYear = new Date().getFullYear();
          if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
          if (y < 1940 || y > maxYear || m < 1 || m > 12 || d < 1) return false;
          const dt = new Date(Date.UTC(y, m - 1, d));
          return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
        };
        const normBirthday = (raw: unknown): string => {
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
        };
        const cleanStr = (raw: unknown, maxLen: number): string =>
          String(raw == null ? '' : raw).trim().slice(0, maxLen);
        const extractMissingCol = (message: string): string | null => {
          const pg = message.match(/column\s+"([a-z0-9_]+)"\s+of\s+relation/i);
          if (pg?.[1]) return pg[1];
          const sc = message.match(/Could not find the '([a-z0-9_]+)' column/i);
          if (sc?.[1]) return sc[1];
          return null;
        };

        const defaultBatch = normBatch(body.default_batch) || (defaultYearRec ? `${defaultYearRec.year} A/L` : '2026 A/L');
        const defaultInstitute = cleanStr(body.default_institute, 120);

        const existingIds = new Set<string>();
        const existingNameBirthdays = new Set<string>();
        const seqMaxByYy = new Map<string, number>();

        let existingRes = await supabaseAdmin.from('students').select('id, name, birthday');
        if (existingRes.error && /birthday|column.*does not exist/i.test(existingRes.error.message || '')) {
          existingRes = (await supabaseAdmin.from('students').select('id, name')) as typeof existingRes;
        }
        if (existingRes.error) {
          const errMsg = existingRes.error.message || 'Unknown error';
          const permHint = /permission denied/i.test(errMsg)
            ? ' Verify SUPABASE_SERVICE_ROLE_KEY is a valid service_role key and run public/portal/sql/student-management-upgrade.sql in Supabase SQL Editor.'
            : '';
          res.status(500).json({ error: `Could not read existing students: ${errMsg}.${permHint}` });
          return;
        }
        for (const row of existingRes.data || []) {
          const sid = String(row.id || '').trim().toUpperCase();
          if (sid) existingIds.add(sid);
          const bday = normBirthday((row as { birthday?: unknown }).birthday);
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
        for (const rawItem of body.students as Array<Record<string, unknown>>) {
          const rc = String(rawItem?.student_code ?? rawItem?.student_id ?? '')
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9_-]/g, '');
          if (rc) reservedExplicitCodes.add(rc);
        }

        const sortedExamYears = examYears.slice().sort((a, b) => Number(a.year || 0) - Number(b.year || 0));
        const defaultYearNum =
          (defaultYearRec && Number(defaultYearRec.year)) ||
          parseExamYearNumber(defaultBatch) ||
          (sortedExamYears[0] ? Number(sortedExamYears[0].year) : null) ||
          new Date().getFullYear();

        const nextCode = (yy: string): string => {
          let seq = seqMaxByYy.get(yy) || 0;
          let candidate = '';
          do {
            seq += 1;
            candidate = `SM${yy}${String(seq).padStart(3, '0')}`;
          } while (existingIds.has(candidate) || reservedExplicitCodes.has(candidate));
          seqMaxByYy.set(yy, seq);
          return candidate;
        };

        const resolveYear = (
          batchRaw: string,
          rowYearId: unknown
        ): { batch: string; examYearId: string | null; yearNum: number } => {
          const uuidValid = typeof rowYearId === 'string' && /^[0-9a-f-]{36}$/i.test(rowYearId.trim());
          const byId = uuidValid ? examYears.find((y) => y.id === String(rowYearId).trim()) || null : null;
          const nb = normBatch(batchRaw);
          if (nb) {
            const lower = nb.toLowerCase();
            const parsedYear = parseExamYearNumber(nb);
            if (byId && parsedYear !== null && Number(byId.year) === parsedYear) {
              return { batch: `${byId.year} A/L`, examYearId: byId.id, yearNum: Number(byId.year) };
            }
            const matched = examYears.find(
              (y) =>
                (parsedYear !== null && Number(y.year) === parsedYear) ||
                String(y.label || '').trim().toLowerCase() === lower ||
                `${y.year} a/l` === lower
            );
            if (matched) return { batch: `${matched.year} A/L`, examYearId: matched.id, yearNum: Number(matched.year) };
            if (parsedYear !== null) return { batch: `${parsedYear} A/L`, examYearId: null, yearNum: parsedYear };
            if (byId) return { batch: `${byId.year} A/L`, examYearId: byId.id, yearNum: Number(byId.year) };
            return { batch: nb, examYearId: null, yearNum: defaultYearNum };
          }
          if (byId) return { batch: `${byId.year} A/L`, examYearId: byId.id, yearNum: Number(byId.year) };
          if (defaultYearRec) {
            return { batch: `${defaultYearRec.year} A/L`, examYearId: defaultYearRec.id, yearNum: Number(defaultYearRec.year) };
          }
          return { batch: `${defaultYearNum} A/L`, examYearId: defaultExamYearId, yearNum: defaultYearNum };
        };

        const prepared: Array<{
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
        }> = [];
        const skipped: Array<{ student_code: string; full_name: string; reason: string }> = [];
        const failed: Array<{ student_code: string; full_name: string; reason: string }> = [];

        for (const rawItem of body.students as Array<Record<string, unknown>>) {
          const fullName = cleanStr(rawItem?.full_name, 120);
          const birthday = normBirthday(
            rawItem?.birthday ?? rawItem?.dob ?? rawItem?.birth_date ?? rawItem?.date_of_birth
          );
          const contactEmail = cleanStr(rawItem?.email, 160).toLowerCase();
          const rawCode = String(rawItem?.student_code ?? rawItem?.student_id ?? '')
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9_-]/g, '');
          const institute = cleanStr(rawItem?.institute, 120) || defaultInstitute;
          const district = cleanStr(rawItem?.district, 80);
          const rawPassword = cleanStr(rawItem?.password, 64);
          const status: 'Active' | 'Inactive' =
            String(rawItem?.status ?? '').trim().toLowerCase() === 'inactive' ? 'Inactive' : 'Active';

          if (!fullName) {
            failed.push({ student_code: rawCode || '—', full_name: '(blank)', reason: 'Missing full_name.' });
            continue;
          }
          if (!birthday) {
            failed.push({ student_code: rawCode || '—', full_name: fullName, reason: 'Missing or invalid birthday (use YYYY-MM-DD).' });
            continue;
          }
          if (rawPassword && rawPassword.length < 6) {
            failed.push({ student_code: rawCode || '—', full_name: fullName, reason: 'Password must be at least 6 characters.' });
            continue;
          }

          const nbKey = `${fullName.toLowerCase()}|${birthday}`;
          if (existingNameBirthdays.has(nbKey)) {
            skipped.push({ student_code: rawCode || '—', full_name: fullName, reason: 'Duplicate Full Name and Birthday.' });
            continue;
          }
          if (rawCode && existingIds.has(rawCode)) {
            skipped.push({ student_code: rawCode, full_name: fullName, reason: 'Student ID already exists.' });
            continue;
          }

          const batchSource =
            typeof rawItem?.exam_year === 'string' && rawItem.exam_year.trim()
              ? rawItem.exam_year
              : typeof rawItem?.batch === 'string'
                ? rawItem.batch
                : '';
          const resolved = resolveYear(batchSource, rawItem?.exam_year_id);
          const yy = String(resolved.yearNum).slice(-2);

          const studentCode = rawCode || nextCode(yy);
          if (!/^[A-Z0-9_-]{3,32}$/.test(studentCode)) {
            failed.push({ student_code: studentCode, full_name: fullName, reason: 'Invalid student_id.' });
            continue;
          }
          if (existingIds.has(studentCode)) {
            skipped.push({ student_code: studentCode, full_name: fullName, reason: 'Student ID already exists.' });
            continue;
          }
          existingIds.add(studentCode);
          existingNameBirthdays.add(nbKey);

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

        const created: Array<{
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
        }> = [];
        let cursor = 0;

        const worker = async () => {
          while (cursor < prepared.length) {
            const item = prepared[cursor++];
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
                  skipped.push({ student_code: item.student_code, full_name: item.full_name, reason: 'Auth login already exists.' });
                } else {
                  failed.push({ student_code: item.student_code, full_name: item.full_name, reason: msg });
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
                const missingCol = extractMissingCol(errMessage);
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
                  skipped.push({ student_code: item.student_code, full_name: item.full_name, reason: 'Student ID already exists.' });
                } else {
                  failed.push({ student_code: item.student_code, full_name: item.full_name, reason: insRes.error.message });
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
              if (createdAuthId) await supabaseAdmin.auth.admin.deleteUser(createdAuthId).catch(() => {});
              failed.push({
                student_code: item.student_code,
                full_name: item.full_name,
                reason: err instanceof Error ? err.message : 'Unexpected error creating student.',
              });
            }
          }
        };

        await Promise.all(Array.from({ length: Math.min(8, Math.max(1, prepared.length)) }, () => worker()));
        res.json({ ok: true, created, skipped, failed });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Bulk student import failed.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.use((req: Request, res: Response, next: NextFunction) => {
    if ((req.method === 'GET' || req.method === 'HEAD') && (req.path === '/portal' || req.path === '/portal/')) {
      const qsIndex = req.url.indexOf('?');
      const qs = qsIndex >= 0 ? req.url.slice(qsIndex) : '';
      res.redirect(301, `/portal/index.html${qs}`);
      return;
    }
    next();
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
  } else {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    if (hmrDisabled) {
      app.get('/@vite/client', (_req: Request, res: Response) => {
        res.type('application/javascript').send(
          [
            'export class ErrorOverlay {}',
            'export function createHotContext() {',
            '  return { accept(){}, dispose(){}, prune(){}, invalidate(){}, decline(){}, on(){}, off(){}, send(){}, data: {} };',
            '}',
            'export function injectQuery(url) { return url; }',
            'export function updateStyle() {}',
            'export function removeStyle() {}',
          ].join('\n')
        );
      });
    }
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : { server: httpServer },
      },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
