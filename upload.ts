import crypto from 'node:crypto';
import path from 'node:path';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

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

async function verifyAdminToken(authHeader: string | null): Promise<{ ok: true; userId: string } | { ok: false; status: number; error: string }> {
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

export async function POST(request: Request): Promise<Response> {
  const auth = await verifyAdminToken(request.headers.get('authorization'));
  if (!auth.ok) {
    return Response.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const contentType = (request.headers.get('content-type') || '').toLowerCase();
    let pdfBuffer: Buffer;
    let originalName: unknown = request.headers.get('x-file-name');

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const fileEntry = formData.get('file');
      if (
        !fileEntry ||
        typeof fileEntry !== 'object' ||
        typeof (fileEntry as Blob).arrayBuffer !== 'function'
      ) {
        return Response.json({ error: 'No PDF file found in multipart form field "file".' }, { status: 400 });
      }
      const blob = fileEntry as File;
      if (typeof blob.name === 'string' && blob.name) {
        originalName = blob.name;
      }
      if (blob.size > MAX_PDF_BYTES) {
        return Response.json({ error: 'PDF exceeds the 10 MB limit.' }, { status: 413 });
      }
      pdfBuffer = Buffer.from(await blob.arrayBuffer());
    } else if (contentType.includes('application/pdf')) {
      pdfBuffer = Buffer.from(await request.arrayBuffer());
    } else {
      return Response.json(
        { error: 'Unsupported Content-Type. Expected multipart/form-data or application/pdf.' },
        { status: 415 }
      );
    }

    if (pdfBuffer.length < 100) {
      return Response.json({ error: 'Uploaded file is not a valid PDF.' }, { status: 400 });
    }
    if (pdfBuffer.length > MAX_PDF_BYTES) {
      return Response.json({ error: 'PDF exceeds the 10 MB limit.' }, { status: 413 });
    }
    if (pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      return Response.json({ error: 'File header is not a valid PDF.' }, { status: 400 });
    }

    const cfg = getR2Config();
    const s3 = new S3Client({
      region: 'auto',
      endpoint: cfg.endpoint,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });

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
    return Response.json(
      {
        publicUrl,
        key: fileName,
        size: pdfBuffer.length,
      },
      { status: 200 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cloudflare R2 upload failed.';
    return Response.json({ error: message }, { status: 500 });
  }
}
