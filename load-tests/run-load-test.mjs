/**
 * Controlled Load Testing Runner — ClassPro Exam Portal
 *
 * Tests 50, 100, 200, 300, and 500 concurrent virtual students across all 7 scenarios:
 *  1. Simultaneous login
 *  2. Simultaneous examination loading (bootstrap)
 *  3. Simultaneous question loading (MCQ)
 *  4. Simultaneous answer saving (MCQ + PDF OMR coalesced batches)
 *  5. Simultaneous PDF loading (first download + Browser Cache API hit)
 *  6. Simultaneous examination submissions (jittered + duplicate retry idempotency check)
 *  7. Simultaneous result generation & answer review
 *
 * Usage:
 *   Local simulator (default — safe, zero impact on production):
 *     node load-tests/run-load-test.mjs
 *
 *   Staging Supabase project (only with dedicated test credentials):
 *     TARGET_MODE=staging SUPABASE_URL=https://... SUPABASE_ANON_KEY=... TEST_CREDENTIALS_JSON=./creds.json node load-tests/run-load-test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { createMockSupabaseServer } from './mock-supabase-server.mjs';

const TARGET_MODE = process.env.TARGET_MODE === 'staging' ? 'staging' : 'local-simulator';
const LEVELS = [50, 100, 200, 300, 500];

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)].toFixed(2);
}

function avg(arr) {
  if (!arr.length) return 0;
  return +(arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2);
}

async function timedFetch(url, opts = {}) {
  const t0 = performance.now();
  try {
    const res = await fetch(url, opts);
    const buf = await res.arrayBuffer();
    const dt = performance.now() - t0;
    let json = null;
    if ((res.headers.get('content-type') || '').includes('application/json')) {
      try { json = JSON.parse(Buffer.from(buf).toString('utf8')); } catch {}
    }
    return { ok: res.ok, status: res.status, ms: dt, bytes: buf.byteLength, json };
  } catch (err) {
    return { ok: false, status: 0, ms: performance.now() - t0, bytes: 0, err: err.message };
  }
}

async function runConcurrentUsers(count, fn) {
  return Promise.all(Array.from({ length: count }, (_, idx) => fn(idx)));
}

async function runScenarioLevel(baseUrl, anonKey, nStudents, resetFn, getSummaryFn, credentials) {
  resetFn();
  const levelStart = performance.now();
  const rssStartMB = +(process.memoryUsage().rss / (1024 * 1024)).toFixed(1);

  const authHeaders = (token) => ({
    'apikey': anonKey,
    'Authorization': `Bearer ${token}`,
    'Content-Type': 'application/json'
  });

  // Scenario 1: Simultaneous login (unique client IP per student simulating classroom/home IPs)
  const logins = await runConcurrentUsers(nStudents, async (i) => {
    const cred = credentials[i % credentials.length];
    return timedFetch(`${baseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        'apikey': anonKey,
        'Content-Type': 'application/json',
        'X-Forwarded-For': `10.10.${Math.floor(i / 250)}.${(i % 250) + 1}`
      },
      body: JSON.stringify({ email: cred.email, password: cred.password })
    });
  });

  const tokens = logins.map((r, i) => (r.json && r.json.access_token) || `mock-token-STU-${1001 + i}`);

  // Security check (sample 5 students trying unauthorized direct access to answer keys)
  const rlsChecks = await runConcurrentUsers(Math.min(5, nStudents), async (i) => {
    return timedFetch(`${baseUrl}/rest/v1/question_answers?select=*`, {
      headers: authHeaders(tokens[i])
    });
  });

  // Scenario 2: Simultaneous examination loading (single get_student_bootstrap RPC + pdf_exams list)
  const examLoads = await runConcurrentUsers(nStudents, async (i) => {
    const t0 = performance.now();
    const [boot, pdfList] = await Promise.all([
      timedFetch(`${baseUrl}/rest/v1/rpc/get_student_bootstrap`, {
        method: 'POST',
        headers: authHeaders(tokens[i]),
        body: '{}'
      }),
      timedFetch(`${baseUrl}/rest/v1/pdf_exams?is_published=eq.true`, {
        headers: authHeaders(tokens[i])
      })
    ]);
    return {
      ok: boot.ok && pdfList.ok,
      ms: performance.now() - t0,
      boot,
      pdfList
    };
  });

  // Scenario 3: Simultaneous question loading (lazy MCQ start + PDF start)
  const questionLoads = await runConcurrentUsers(nStudents, async (i) => {
    const r = await timedFetch(`${baseUrl}/rest/v1/rpc/mcq_start_exam`, {
      method: 'POST',
      headers: authHeaders(tokens[i]),
      body: JSON.stringify({ p_paper: 'PAP-1' })
    });
    return r;
  });
  const attemptIds = questionLoads.map((r) => r.json && r.json.attempt_id);

  const pdfStarts = await runConcurrentUsers(nStudents, async (i) => {
    return timedFetch(`${baseUrl}/rest/v1/rpc/pdfx_start_exam`, {
      method: 'POST',
      headers: authHeaders(tokens[i]),
      body: JSON.stringify({ p_exam: 'PDFEX-1' })
    });
  });
  const pdfAttemptIds = pdfStarts.map((r) => r.json && r.json.attempt_id);

  // Scenario 4: Simultaneous answer saving (3 coalesced batches per student instead of 40 per-click calls)
  const answerSaves = await runConcurrentUsers(nStudents, async (i) => {
    const answersPayload = {};
    for (let q = 1; q <= 15; q++) answersPayload[`Q-${q}`] = q % 4;
    const [mcqBatch, pdfBatch] = await Promise.all([
      timedFetch(`${baseUrl}/rest/v1/rpc/mcq_save_answers`, {
        method: 'POST',
        headers: authHeaders(tokens[i]),
        body: JSON.stringify({ p_attempt: attemptIds[i], p_answers: answersPayload, p_flagged: { 'Q-2': true } })
      }),
      timedFetch(`${baseUrl}/rest/v1/rpc/pdfx_save_answers_batch`, {
        method: 'POST',
        headers: authHeaders(tokens[i]),
        body: JSON.stringify({
          p_attempt: pdfAttemptIds[i],
          p_answers: { '1': 2, '2': 3, '3': 1, '4': 4, '5': 2 },
          p_flagged: { '3': true },
          p_tab_delta: 0
        })
      })
    ]);
    return {
      ok: mcqBatch.ok && pdfBatch.ok,
      ms: Math.max(mcqBatch.ms, pdfBatch.ms)
    };
  });

  // Scenario 5: Simultaneous PDF loading (first download; simulated repeat refresh uses browser Cache API = 0 network requests)
  const pdfLoads = await runConcurrentUsers(nStudents, async (i) => {
    const t0 = performance.now();
    const s = await timedFetch(`${baseUrl}/storage/v1/object/sign/exam-pdfs/admin/sample-paper.pdf`, {
      method: 'POST',
      headers: authHeaders(tokens[i]),
      body: JSON.stringify({ expiresIn: 3600 })
    });
    if (!s.ok || !s.json) return { ok: false, ms: performance.now() - t0 };
    const dl = await timedFetch(`${baseUrl}${s.json.signedUrl}`);
    return { ok: dl.ok, ms: performance.now() - t0, bytes: dl.bytes };
  });

  // Scenario 6 & 7: Simultaneous jittered exam submission + idempotent duplicate retry + result review
  const fullAnswers = {};
  for (let q = 1; q <= 40; q++) fullAnswers[`Q-${q}`] = (q - 1) % 4;

  const submissions = await runConcurrentUsers(nStudents, async (i) => {
    // Realistic client jitter (0-1.5s for test suite runtime; production portal uses 0-3.5s)
    await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 1500)));
    const nonce = `TEST-NONCE-${nStudents}-${i}`;
    const t0 = performance.now();
    const sub1 = await timedFetch(`${baseUrl}/rest/v1/rpc/mcq_submit_exam_safe`, {
      method: 'POST',
      headers: authHeaders(tokens[i]),
      body: JSON.stringify({
        p_paper: 'PAP-1',
        p_attempt: attemptIds[i],
        p_answers: fullAnswers,
        p_time_taken: 1800,
        p_nonce: nonce
      })
    });
    // Simulate duplicate double-click/network retry on first 10% of students
    let duplicateOk = true;
    if (i < Math.ceil(nStudents * 0.1)) {
      const retry = await timedFetch(`${baseUrl}/rest/v1/rpc/mcq_submit_exam_safe`, {
        method: 'POST',
        headers: authHeaders(tokens[i]),
        body: JSON.stringify({
          p_paper: 'PAP-1',
          p_attempt: attemptIds[i],
          p_answers: fullAnswers,
          p_time_taken: 1800,
          p_nonce: nonce
        })
      });
      duplicateOk = retry.ok && retry.json && sub1.json && retry.json.id === sub1.json.id;
    }

    const pdfSub = await timedFetch(`${baseUrl}/rest/v1/rpc/pdfx_submit_exam_safe`, {
      method: 'POST',
      headers: authHeaders(tokens[i]),
      body: JSON.stringify({
        p_attempt: pdfAttemptIds[i],
        p_auto: true,
        p_answers: { '40': 1 },
        p_tab_delta: 0
      })
    });

    // Scenario 7: Result review generation
    const review = sub1.ok && sub1.json
      ? await timedFetch(`${baseUrl}/rest/v1/rpc/result_review`, {
          method: 'POST',
          headers: authHeaders(tokens[i]),
          body: JSON.stringify({ p_result: sub1.json.id })
        })
      : { ok: false, ms: 0 };

    return {
      ok: sub1.ok && pdfSub.ok && duplicateOk,
      submitMs: sub1.ms,
      reviewOk: review.ok,
      reviewMs: review.ms,
      totalMs: performance.now() - t0
    };
  });

  const rssEndMB = +(process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
  const summary = getSummaryFn();

  const summarize = (arr, field = 'ms') => {
    const failed = arr.filter((x) => !x.ok).length;
    const vals = arr.map((x) => x[field]);
    return {
      requests: arr.length,
      failed,
      errorRatePct: +((failed / Math.max(1, arr.length)) * 100).toFixed(2),
      avgMs: avg(vals),
      p95Ms: percentile(vals, 95)
    };
  };

  const allActionLatencies = [
    ...logins.map((x) => x.ms),
    ...examLoads.map((x) => x.ms),
    ...questionLoads.map((x) => x.ms),
    ...answerSaves.map((x) => x.ms),
    ...pdfLoads.map((x) => x.ms),
    ...submissions.map((x) => x.submitMs),
    ...submissions.map((x) => x.reviewMs)
  ];

  const totalFailed =
    logins.filter((x) => !x.ok).length +
    examLoads.filter((x) => !x.ok).length +
    questionLoads.filter((x) => !x.ok).length +
    answerSaves.filter((x) => !x.ok).length +
    pdfLoads.filter((x) => !x.ok).length +
    submissions.filter((x) => !x.ok).length;

  const totalChecks = logins.length + examLoads.length + questionLoads.length + answerSaves.length + pdfLoads.length + submissions.length;
  const subSuccessCount = submissions.filter((x) => x.ok).length;

  return {
    concurrentStudents: nStudents,
    durationSec: +((performance.now() - levelStart) / 1000).toFixed(2),
    overall: {
      avgResponseMs: avg(allActionLatencies),
      p95ResponseMs: percentile(allActionLatencies, 95),
      errorRatePct: +((totalFailed / Math.max(1, totalChecks)) * 100).toFixed(2),
      failedRequests: totalFailed,
      submissionSuccessRatePct: +((subSuccessCount / Math.max(1, submissions.length)) * 100).toFixed(2),
      avgDbResponseMs: summary.avgDbLatencyMs,
      p95DbResponseMs: summary.p95DbLatencyMs,
      maxDbQueueDepth: summary.maxDbQueueDepth,
      memoryRssMB: Math.max(rssStartMB, rssEndMB),
      dbEgressMB: summary.dbEgressMB,
      storageEgressMB: summary.storageEgressMB,
      duplicateSubmissionsBlocked: summary.duplicateSubmissionsBlocked,
      rlsDeniedKeyReadsCount: rlsChecks.filter((r) => r.status === 403).length
    },
    scenarios: {
      '1_login': summarize(logins),
      '2_exam_load': summarize(examLoads),
      '3_question_load': summarize(questionLoads),
      '4_answer_save_batch': summarize(answerSaves),
      '5_pdf_load': summarize(pdfLoads),
      '6_exam_submit': summarize(submissions, 'submitMs'),
      '7_result_review': summarize(submissions.map((x) => ({ ok: x.reviewOk, ms: x.reviewMs })))
    }
  };
}

/**
 * Also benchmarks the BEFORE (Unoptimized) architecture at 200 users on the same simulator
 * so we have an exact A/B comparison of RPC count, latency, and egress.
 */
async function runLegacyComparison200(baseUrl, anonKey, resetFn, getSummaryFn) {
  resetFn();
  const n = 200;
  const t0 = performance.now();
  const headers = (i) => ({
    'apikey': anonKey,
    'Authorization': `Bearer mock-token-STU-${1001 + i}`,
    'Content-Type': 'application/json'
  });

  // Old login bootstrap (6 parallel table reads incl. all questions)
  const boot = await runConcurrentUsers(n, async (i) => {
    const start = performance.now();
    const res = await Promise.all([
      timedFetch(`${baseUrl}/rest/v1/students`, { headers: headers(i) }),
      timedFetch(`${baseUrl}/rest/v1/papers`, { headers: headers(i) }),
      timedFetch(`${baseUrl}/rest/v1/questions`, { headers: headers(i) }),
      timedFetch(`${baseUrl}/rest/v1/results`, { headers: headers(i) }),
      timedFetch(`${baseUrl}/rest/v1/settings`, { headers: headers(i) }),
      timedFetch(`${baseUrl}/rest/v1/exam_years`, { headers: headers(i) })
    ]);
    return { ok: res.every((r) => r.ok), ms: performance.now() - start };
  });

  // Old PDF unbuffered answer clicks (simulate 15 clicks per student)
  const clicks = await runConcurrentUsers(n, async (i) => {
    const start = performance.now();
    let ok = true;
    for (let q = 1; q <= 15; q++) {
      const r = await timedFetch(`${baseUrl}/rest/v1/rpc/pdfx_save_answer`, {
        method: 'POST',
        headers: headers(i),
        body: JSON.stringify({ p_attempt: 'att-' + i, p_q_no: q, p_choice: 1 })
      });
      if (!r.ok) ok = false;
    }
    return { ok, ms: performance.now() - start };
  });

  const s = getSummaryFn();
  return {
    mode: 'BEFORE_UNOPTIMIZED_200_USERS',
    durationSec: +((performance.now() - t0) / 1000).toFixed(2),
    httpRequests: s.httpRequests,
    dbOps: s.dbOps,
    dbEgressMB: s.dbEgressMB,
    avgBootMs: avg(boot.map((x) => x.ms)),
    p95BootMs: percentile(boot.map((x) => x.ms), 95),
    avg15ClickSaveTotalMs: avg(clicks.map((x) => x.ms)),
    p95DbLatencyMs: s.p95DbLatencyMs
  };
}

async function main() {
  let baseUrl = process.env.SUPABASE_URL || '';
  let anonKey = process.env.SUPABASE_ANON_KEY || 'mock-anon-key';
  let credentials = Array.from({ length: 500 }, (_, i) => ({
    email: `stu-${1001 + i}@students.classpro.local`,
    password: 'test-password'
  }));
  let sim = null;

  if (TARGET_MODE === 'staging') {
    if (!baseUrl || !process.env.SUPABASE_ANON_KEY || !process.env.TEST_CREDENTIALS_JSON) {
      throw new Error('For staging mode, set SUPABASE_URL, SUPABASE_ANON_KEY, and TEST_CREDENTIALS_JSON.');
    }
    credentials = JSON.parse(fs.readFileSync(process.env.TEST_CREDENTIALS_JSON, 'utf8'));
  } else {
    sim = createMockSupabaseServer({ enforceSingleIpAuthLimit: false });
    await new Promise((resolve) => sim.server.listen(0, '127.0.0.1', resolve));
    const addr = sim.server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  console.log(`\n=== ClassPro Load Test Suite (${TARGET_MODE}) ===`);
  console.log(`Target: ${baseUrl}\n`);

  const resetFn = () => (sim ? sim.resetMetrics() : null);
  const getSummaryFn = () => (sim ? sim.getSummary() : { avgDbLatencyMs: 0, p95DbLatencyMs: 0, dbEgressMB: 0, storageEgressMB: 0, maxDbQueueDepth: 0, duplicateSubmissionsBlocked: 0 });

  const results = [];
  for (const n of LEVELS) {
    process.stdout.write(`Running ${n} concurrent students... `);
    const r = await runScenarioLevel(baseUrl, anonKey, n, resetFn, getSummaryFn, credentials);
    results.push(r);
    console.log(
      `Done (${r.durationSec}s) | Avg=${r.overall.avgResponseMs}ms | P95=${r.overall.p95ResponseMs}ms | ` +
      `Err=${r.overall.errorRatePct}% | SubmitOK=${r.overall.submissionSuccessRatePct}% | ` +
      `DB_P95=${r.overall.p95DbResponseMs}ms | Egress(DB/PDF)=${r.overall.dbEgressMB}/${r.overall.storageEgressMB}MB`
    );
  }

  let legacyComparison = null;
  if (sim) {
    process.stdout.write('\nRunning BEFORE (unoptimized) baseline at 200 users for A/B comparison... ');
    legacyComparison = await runLegacyComparison200(baseUrl, anonKey, resetFn, getSummaryFn);
    console.log(`Done (${legacyComparison.httpRequests} HTTP calls, DB Egress=${legacyComparison.dbEgressMB}MB)`);
    sim.server.close();
  }

  const report = {
    generatedAt: new Date().toISOString(),
    environment: TARGET_MODE,
    disclaimer: TARGET_MODE === 'local-simulator'
      ? 'Executed against local Node.js Supabase Free Plan simulator (modeling 20-worker DB pooler, Nano latency, RLS checks, and 1.5MB PDF egress). Staging Supabase project run pending user staging credentials.'
      : 'Executed against staging Supabase project.',
    levels: results,
    legacyComparison200: legacyComparison
  };

  const outPath = path.resolve(process.cwd(), 'load-tests/results-report.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nSaved benchmark report -> ${outPath}\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
