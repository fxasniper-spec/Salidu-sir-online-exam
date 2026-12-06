/**
 * Local Supabase Free Plan Simulator for Controlled Load Testing
 * Models PostgREST, GoTrue auth rate limits, Storage PDF egress,
 * Supavisor connection concurrency, indexed vs unindexed DB latency,
 * RLS isolation checks, and idempotent submission safety.
 *
 * Strictly for local controlled testing — never touches production data.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { URL } from 'node:url';

const PDF_SIZE_BYTES = 1.5 * 1024 * 1024; // 1.5 MB sample exam paper PDF
const SAMPLE_PDF_HEADER = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n');
const SAMPLE_PDF_BODY = Buffer.alloc(PDF_SIZE_BYTES);
SAMPLE_PDF_HEADER.copy(SAMPLE_PDF_BODY);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Simple concurrency semaphore simulating Postgres Nano (512 MB RAM / ~2-core burstable shared CPU)
 * Supavisor queues waiting connections up to poolMax rather than crashing Postgres immediately,
 * while CPU contention adds slight queue wait under high active queries.
 */
class DbPoolSimulator {
  constructor(concurrency = 18) {
    this.concurrency = concurrency;
    this.active = 0;
    this.queue = [];
    this.maxObservedQueue = 0;
    this.totalDbTimeMs = 0;
    this.dbOps = 0;
    this.dbLatencies = [];
  }

  async run(baseCostMs, fn) {
    const t0 = performance.now();
    if (this.active >= this.concurrency) {
      await new Promise((resolve) => {
        this.queue.push(resolve);
        if (this.queue.length > this.maxObservedQueue) {
          this.maxObservedQueue = this.queue.length;
        }
      });
    }
    this.active++;
    try {
      const jitter = Math.random() * (baseCostMs * 0.4);
      const loadPenalty = Math.max(0, (this.active - 8) * 0.7);
      await sleep(baseCostMs + jitter + loadPenalty);
      const out = await fn();
      const elapsed = performance.now() - t0;
      this.totalDbTimeMs += elapsed;
      this.dbOps++;
      this.dbLatencies.push(elapsed);
      return out;
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export function createMockSupabaseServer({ enforceSingleIpAuthLimit = false } = {}) {
  const db = new DbPoolSimulator(20);
  const store = {
    papers: [
      {
        id: 'PAP-1',
        title: '2026 A/L Sample Mock Paper I',
        subject: 'Sample Subject',
        instructions: 'Answer all 40 multiple choice questions.',
        duration: 60,
        pass_mark: 50,
        status: 'Published',
        target_batches: ['2026 A/L'],
        created_at: '2026-10-01T08:00:00Z'
      }
    ],
    questions: Array.from({ length: 40 }, (_, i) => ({
      id: `Q-${i + 1}`,
      paper_id: 'PAP-1',
      position: i,
      text: `Sample MCQ Question #${i + 1}`,
      options: ['Option A', 'Option B', 'Option C', 'Option D'],
      marks: 2.5,
      correct_index: i % 4,
      explanation: 'Sample answer explanation.'
    })),
    pdfExam: {
      id: 'PDFEX-1',
      title: '2026 A/L Structured & MCQ PDF Paper',
      subject: 'Sample Subject',
      grade: 'Grade 13',
      duration_min: 60,
      question_count: 40,
      marks_per_question: 1,
      negative_marks: 0,
      option_count: 4,
      exam_code: 'ACC26P',
      pdf_path: 'admin/sample-paper.pdf',
      pdf_size: PDF_SIZE_BYTES,
      starts_at: null,
      ends_at: null,
      is_published: true,
      review_mode: 'immediately'
    },
    mcqAttempts: new Map(),
    mcqResults: new Map(),
    mcqIdempotency: new Map(),
    pdfAttempts: new Map(),
    authRateWindow: new Map(),
    stats: {
      httpRequests: 0,
      dbBytesOut: 0,
      storageBytesOut: 0,
      authRateLimited429: 0,
      rlsDenied403: 0,
      duplicateSubmissionsBlocked: 0
    }
  };

  function getPercentile(arr, p) {
    if (!arr.length) return 0;
    const sorted = arr.slice().sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[idx];
  }

  function resetMetrics() {
    db.totalDbTimeMs = 0;
    db.dbOps = 0;
    db.dbLatencies = [];
    db.maxObservedQueue = 0;
    store.mcqAttempts.clear();
    store.mcqResults.clear();
    store.mcqIdempotency.clear();
    store.pdfAttempts.clear();
    store.authRateWindow.clear();
    store.stats = {
      httpRequests: 0,
      dbBytesOut: 0,
      storageBytesOut: 0,
      authRateLimited429: 0,
      rlsDenied403: 0,
      duplicateSubmissionsBlocked: 0
    };
  }

  function readJson(req) {
    return new Promise((resolve) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        try { resolve(raw ? JSON.parse(raw) : {}); }
        catch { resolve({}); }
      });
    });
  }

  function sendJson(res, status, obj) {
    const body = Buffer.from(JSON.stringify(obj));
    store.stats.dbBytesOut += body.length;
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': body.length
    });
    res.end(body);
  }

  function extractStudentId(req) {
    const auth = req.headers.authorization || '';
    const m = /Bearer mock-token-(.+)/.exec(auth);
    return m ? m[1] : null;
  }

  const server = http.createServer(async (req, res) => {
    store.stats.httpRequests++;
    const u = new URL(req.url, 'http://127.0.0.1');
    const path = u.pathname;
    const body = req.method === 'POST' || req.method === 'PATCH' ? await readJson(req) : {};

    // 1. GoTrue Auth Endpoint
    if (path === '/auth/v1/token') {
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1');
      if (enforceSingleIpAuthLimit) {
        const now = Date.now();
        const win = (store.authRateWindow.get(ip) || []).filter((t) => now - t < 60000);
        if (win.length >= 30) {
          store.stats.authRateLimited429++;
          return sendJson(res, 429, { error: 'over_request_rate_limit', message: 'Too many requests' });
        }
        win.push(now);
        store.authRateWindow.set(ip, win);
      }
      // Realistic bcrypt verify latency under GoTrue
      await sleep(18 + Math.random() * 14);
      const email = String(body.email || '');
      const sid = email.split('@')[0].toUpperCase() || 'STU-1001';
      return sendJson(res, 200, {
        access_token: `mock-token-${sid}`,
        token_type: 'bearer',
        expires_in: 3600,
        user: { id: `auth-${sid}`, email }
      });
    }

    // 2. Storage Signed URL & PDF Binary Download
    if (path.startsWith('/storage/v1/object/sign/exam-pdfs/')) {
      const signed = `/storage/v1/object/public/exam-pdfs/sample-paper.pdf?token=${crypto.randomBytes(6).toString('hex')}`;
      return sendJson(res, 200, { signedURL: signed, signedUrl: signed });
    }
    if (path.startsWith('/storage/v1/object/public/exam-pdfs/')) {
      const ifNoneMatch = req.headers['if-none-match'];
      if (ifNoneMatch === '"pdf-etag-1"') {
        res.writeHead(304, { ETag: '"pdf-etag-1"', 'Cache-Control': 'public, max-age=3600' });
        res.end();
        return;
      }
      await sleep(15 + Math.random() * 20);
      store.stats.storageBytesOut += SAMPLE_PDF_BODY.length;
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': SAMPLE_PDF_BODY.length,
        'ETag': '"pdf-etag-1"',
        'Cache-Control': 'public, max-age=3600'
      });
      res.end(SAMPLE_PDF_BODY);
      return;
    }

    const sid = extractStudentId(req);
    if (!sid) {
      store.stats.rlsDenied403++;
      return sendJson(res, 401, { message: 'Authentication required' });
    }

    // Security check: students must never read raw answer keys
    if (path === '/rest/v1/question_answers' || path === '/rest/v1/pdf_exam_keys') {
      store.stats.rlsDenied403++;
      return sendJson(res, 403, { code: '42501', message: 'RLS policy denies direct student access to answer keys' });
    }

    // 3. Optimized RPCs
    if (path === '/rest/v1/rpc/get_student_bootstrap') {
      const data = await db.run(4, () => ({
        student: { id: sid, name: `Test Student ${sid}`, batch: '2026 A/L', status: 'Active' },
        settings: { instituteName: 'සලිදු මදුක්‍රිශාන් | මාර්ගගත විභාග ද්වාරය', academicYear: '2026' },
        exam_years: [{ id: 'EY-2026', year: 2026, label: '2026 A/L', is_active: true }],
        papers: store.papers.map((p) => ({ ...p, question_count: 40, total_marks: 100 })),
        results: []
      }));
      return sendJson(res, 200, data);
    }

    if (path === '/rest/v1/rpc/mcq_start_exam') {
      const data = await db.run(5, () => {
        const key = `${sid}:${body.p_paper}`;
        let att = store.mcqAttempts.get(key);
        if (!att) {
          att = { id: crypto.randomUUID(), started_at: new Date().toISOString(), answers: {}, flagged: {}, status: 'in_progress' };
          store.mcqAttempts.set(key, att);
        }
        return {
          attempt_id: att.id,
          started_at: att.started_at,
          duration: 60,
          answers: att.answers,
          flagged: att.flagged,
          questions: store.questions.map(({ correct_index, explanation, ...safe }) => safe)
        };
      });
      return sendJson(res, 200, data);
    }

    if (path === '/rest/v1/rpc/mcq_save_answers') {
      const data = await db.run(3, () => ({ ok: true, last_saved_at: new Date().toISOString() }));
      return sendJson(res, 200, data);
    }

    if (path === '/rest/v1/rpc/mcq_submit_exam_safe') {
      const data = await db.run(6, () => {
        if (body.p_nonce && store.mcqIdempotency.has(body.p_nonce)) {
          store.stats.duplicateSubmissionsBlocked++;
          return store.mcqIdempotency.get(body.p_nonce);
        }
        const ans = body.p_answers || {};
        let score = 0;
        for (const q of store.questions) {
          if (Number(ans[q.id]) === q.correct_index) score += q.marks;
        }
        const result = {
          id: `RES-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          student_id: sid,
          student_name: `Test Student ${sid}`,
          paper_id: body.p_paper,
          paper_title: store.papers[0].title,
          subject: 'Sample Subject',
          score,
          total_marks: 100,
          percentage: Math.round(score),
          passed: score >= 50,
          time_taken_sec: body.p_time_taken || 1200,
          submitted_at: new Date().toISOString(),
          answers: ans
        };
        if (body.p_nonce) store.mcqIdempotency.set(body.p_nonce, result);
        store.mcqResults.set(`${sid}:${body.p_paper}`, result);
        return result;
      });
      return sendJson(res, 200, data);
    }

    if (path === '/rest/v1/rpc/result_review') {
      const data = await db.run(3, () => store.questions.map((q) => ({
        question_id: q.id,
        correct_index: q.correct_index,
        explanation: q.explanation
      })));
      return sendJson(res, 200, data);
    }

    // 4. PDF Exam RPCs
    if (path === '/rest/v1/rpc/pdfx_start_exam') {
      const data = await db.run(4, () => {
        const key = `${sid}:${body.p_exam}`;
        let att = store.pdfAttempts.get(key);
        if (!att) {
          att = { id: crypto.randomUUID(), started_at: new Date().toISOString(), answers: {}, flagged: {}, submitted_at: null };
          store.pdfAttempts.set(key, att);
        }
        return {
          attempt_id: att.id,
          started_at: att.started_at,
          answers: att.answers,
          flagged: att.flagged,
          submitted_at: att.submitted_at,
          exam: store.pdfExam
        };
      });
      return sendJson(res, 200, data);
    }

    if (path === '/rest/v1/rpc/pdfx_save_answer') {
      const data = await db.run(3, () => ({ ok: true }));
      return sendJson(res, 200, data);
    }

    if (path === '/rest/v1/rpc/pdfx_save_answers_batch') {
      const data = await db.run(4, () => ({ ok: true, saved: Object.keys(body.p_answers || {}).length }));
      return sendJson(res, 200, data);
    }

    if (path === '/rest/v1/rpc/pdfx_submit_exam_safe') {
      const data = await db.run(6, () => {
        const existing = [...store.pdfAttempts.values()].find((a) => a.id === body.p_attempt);
        if (existing && existing.submitted_at) {
          store.stats.duplicateSubmissionsBlocked++;
          return { ...existing.result, idempotent: true };
        }
        const resObj = {
          score: 32,
          correct_count: 32,
          wrong_count: 8,
          skipped_count: 0,
          percentage: 80,
          auto_submitted: !!body.p_auto
        };
        if (existing) {
          existing.submitted_at = new Date().toISOString();
          existing.result = resObj;
        }
        return resObj;
      });
      return sendJson(res, 200, data);
    }

    if (path === '/rest/v1/rpc/pdfx_get_review') {
      const correct_answers = {};
      for (let q = 1; q <= 40; q++) correct_answers[String(q)] = (q % 4) + 1;
      const data = await db.run(3, () => ({ answers: {}, correct_answers }));
      return sendJson(res, 200, data);
    }

    // 5. Legacy / REST table reads (unoptimized pattern simulation)
    if (path === '/rest/v1/students') {
      const data = await db.run(8, () => [{ id: sid, name: `Test Student ${sid}`, batch: '2026 A/L', status: 'Active' }]);
      return sendJson(res, 200, data);
    }
    if (path === '/rest/v1/papers') {
      const data = await db.run(6, () => store.papers);
      return sendJson(res, 200, data);
    }
    if (path === '/rest/v1/questions') {
      const safeQuestions = store.questions.map(({ correct_index, explanation, ...safe }) => safe);
      const data = await db.run(18, () => safeQuestions);
      return sendJson(res, 200, data);
    }
    if (path === '/rest/v1/results') {
      const data = await db.run(7, () => []);
      return sendJson(res, 200, data);
    }
    if (path === '/rest/v1/settings') {
      const data = await db.run(3, () => [{ id: 1, data: { instituteName: 'සලිදු මදුක්‍රිශාන් | මාර්ගගත විභාග ද්වාරය' } }]);
      return sendJson(res, 200, data);
    }
    if (path === '/rest/v1/exam_years') {
      const data = await db.run(3, () => [{ id: 'EY-2026', year: 2026, label: '2026 A/L', is_active: true }]);
      return sendJson(res, 200, data);
    }
    if (path === '/rest/v1/pdf_exams') {
      const data = await db.run(4, () => [store.pdfExam]);
      return sendJson(res, 200, data);
    }

    return sendJson(res, 404, { message: `Unknown route: ${path}` });
  });

  return {
    server,
    resetMetrics,
    getSummary() {
      return {
        httpRequests: store.stats.httpRequests,
        dbOps: db.dbOps,
        avgDbLatencyMs: db.dbOps ? +(db.totalDbTimeMs / db.dbOps).toFixed(2) : 0,
        p95DbLatencyMs: +getPercentile(db.dbLatencies, 95).toFixed(2),
        maxDbQueueDepth: db.maxObservedQueue,
        dbEgressMB: +(store.stats.dbBytesOut / (1024 * 1024)).toFixed(3),
        storageEgressMB: +(store.stats.storageBytesOut / (1024 * 1024)).toFixed(3),
        authRateLimited429: store.stats.authRateLimited429,
        rlsDenied403: store.stats.rlsDenied403,
        duplicateSubmissionsBlocked: store.stats.duplicateSubmissionsBlocked
      };
    }
  };
}
