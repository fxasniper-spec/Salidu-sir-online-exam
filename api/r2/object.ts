import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3';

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
    // Keep raw candidate if malformed URI sequence
  }
  if (!candidate || candidate.includes('..')) {
    return { key: null, externalSkipped: false };
  }
  if (!/^exam-pdfs\/[a-zA-Z0-9._-]+$/.test(candidate)) {
    return { key: null, externalSkipped: false };
  }
  return { key: candidate, externalSkipped: false };
}

export async function DELETE(request: Request): Promise<Response> {
  const auth = await verifyAdminToken(request.headers.get('authorization'));
  if (!auth.ok) {
    return Response.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const cfg = getR2Config();
    const reqUrl = new URL(request.url);
    const body = (await request.json().catch(() => ({}))) as {
      key?: unknown;
      url?: unknown;
    };
    const rawKey = body?.key ?? reqUrl.searchParams.get('key');
    const rawPdfUrl = body?.url ?? reqUrl.searchParams.get('url');
    const parsed = extractSafeR2Key(rawKey, rawPdfUrl, cfg.publicUrl);

    if (parsed.externalSkipped) {
      return Response.json(
        { ok: true, skipped: true, reason: 'URL does not belong to configured R2 public domain.' },
        { status: 200 }
      );
    }
    if (!parsed.key) {
      return Response.json({ error: 'No matching R2 exam PDF key provided.' }, { status: 400 });
    }

    const s3 = new S3Client({
      region: 'auto',
      endpoint: cfg.endpoint,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });

    await s3.send(
      new DeleteObjectCommand({
        Bucket: cfg.bucketName,
        Key: parsed.key,
      })
    );

    return Response.json({ ok: true, deletedKey: parsed.key }, { status: 200 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cloudflare R2 delete failed.';
    return Response.json({ error: message }, { status: 500 });
  }
}
