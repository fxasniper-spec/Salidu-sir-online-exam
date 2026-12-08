/* =====================================================================
   SALIDU MADUKRISHAN - PDF MCQ EXAM  |  ADMIN SIDE (Optimized for Supabase Free Plan)
   Preserves all features from pdf-exam-admin.js while adding:
   - Optional External CDN PDF URL (bypasses 5 GB/mo Supabase Storage egress)
   - Targeted answer-key quick-fill DOM updates (no full page re-renders)
   - Resilient RPC/query retries for transient network/429 errors
   ===================================================================== */
(function () {
  'use strict';
  var BUCKET = 'exam-pdfs', MAX_BYTES = 10 * 1024 * 1024, LET = 'ABCDEF';

  /* ---------- English / Sinhala labels ---------- */
  var D = {
    nav: ['PDF MCQ Exams', 'PDF බහුවරණ විභාග'],
    page: ['PDF MCQ Exams', 'PDF බහුවරණ විභාග'],
    sub: ['Upload a question paper PDF (or link a CDN PDF), set the answers, students mark them on screen.', 'ප්‍රශ්න පත්‍ර PDF එක උඩුගත කර (හෝ CDN සබැඳියක් දමා) පිළිතුරු සකසන්න; සිසුන් තිරයේම පිළිතුරු සලකුණු කරයි.'],
    create: ['New exam', 'නව විභාගය'], edit: ['Edit', 'සංස්කරණය'], none: ['No PDF exams yet. Press "New exam".', 'තවමත් විභාග නැත. "නව විභාගය" ඔබන්න.'],
    setup: ['Database is not set up yet. Run pdf-exam-stage1.sql in Supabase → SQL Editor, then refresh.', 'දත්ත ගබඩාව තවම සකසා නැත. Supabase → SQL Editor හි pdf-exam-stage1.sql ධාවනය කර නැවත පූරණය කරන්න.'],
    f_title: ['Exam title', 'විභාගයේ මාතෘකාව'], f_subject: ['Subject', 'විෂය'], f_grade: ['Grade', 'ශ්‍රේණිය'],
    f_dur: ['Duration (minutes)', 'කාලය (මිනිත්තු)'], f_qn: ['Number of questions', 'ප්‍රශ්න ගණන'],
    f_marks: ['Marks per question', 'ප්‍රශ්නයකට ලකුණු'], f_neg: ['Negative marking (marks lost per wrong answer, 0 = off)', 'වැරදි පිළිතුරකට අඩුවන ලකුණු (0 = නැත)'],
    f_opt: ['Options per question', 'ප්‍රශ්නයකට විකල්ප ගණන'], f_year: ['Exam year', 'විභාග වර්ෂය'], f_year_all: ['All students', 'සියලුම සිසුන්'],
    f_max_att: ['Max attempts per student', 'සිසුවෙකුට උපරිම උත්සාහයන්'], att_unlim: ['Unlimited', 'සීමාවක් නැත'],
    f_targets: ['Target Batches & Institutes (select 1 or more)', 'ඉලක්කගත කණ්ඩායම් සහ ආයතන (1ක් හෝ වැඩි ගණනක් තෝරන්න)'],
    e_targets: ['Please select at least one target Exam Year / Institute (or All).', 'කරුණාකර අවම වශයෙන් එක් විභාග වර්ෂයක් හෝ ආයතනයක් තෝරන්න.'],
    f_pdf: ['Question paper (PDF, max 10 MB)', 'ප්‍රශ්න පත්‍රය (PDF, උපරිම 10 MB)'], f_pdf_keep: ['Leave empty to keep the current PDF.', 'වත්මන් PDF එක තබා ගැනීමට හිස්ව තබන්න.'],
    f_cdn: ['External CDN PDF URL (optional — auto-filled when uploading to Cloudflare R2)', 'බාහිර CDN PDF සබැඳිය (විකල්ප — Cloudflare R2 වෙත උඩුගත කළ විට ස්වයංක්‍රීයව පිරේ)'],
    f_cdn_h: ['Uploaded PDFs are stored on Cloudflare R2. You can also paste an existing HTTPS PDF URL here.', 'උඩුගත කරන PDF ගොනු Cloudflare R2 හි සුරැකේ. වලංගු HTTPS PDF සබැඳියක්ද මෙහි ඇතුළත් කළ හැකිය.'],
    locked: ['Students already started this exam, so questions, options, marks and PDF are locked.', 'සිසුන් දැනටමත් ආරම්භ කර ඇත; ප්‍රශ්න, විකල්ප, ලකුණු සහ PDF වෙනස් කළ නොහැක.'],
    save: ['Save', 'සුරකින්න'], cancel: ['Cancel', 'අවලංගු'], del: ['Delete', 'මකන්න'], back: ['Back', 'ආපසු'],
    clone: ['Clone', 'අනුපිටපත්'],
    key: ['Answer key', 'පිළිතුරු පත්‍රය'], results: ['Results', 'ප්‍රතිඵල'], publish: ['Publish', 'පළ කරන්න'], unpublish: ['Unpublish', 'පළ කිරීම නවත්වන්න'],
    share: ['Share', 'බෙදාගන්න'], st_draft: ['Draft', 'කෙටුම්පත'], st_scheduled: ['Scheduled', 'කාලසටහන්'], st_live: ['Live', 'සජීවී'], st_ended: ['Ended', 'අවසන්'],
    min: ['min', 'මි.'], qs: ['questions', 'ප්‍රශ්න'], neg: ['negative', 'සෘණ'], submitted: ['submitted', 'යොමු කළ'], keyp: ['Key', 'පිළිතුරු'],
    open_pdf: ['Open PDF', 'PDF බලන්න'], quick: ['Quick fill', 'වේගයෙන් පුරවන්න'],
    quick_h: ['Type all answers in order, e.g. ABCDDA… (spaces ignored)', 'පිළිතුරු පිළිවෙලින් ටයිප් කරන්න, උදා: ABCDDA…'],
    apply: ['Apply', 'යොදන්න'], save_key: ['Save answer key', 'පිළිතුරු සුරකින්න'], set_n: ['set', 'සකසා ඇත'],
    f_start: ['Opens at (optional)', 'ආරම්භ වන වේලාව (විකල්ප)'], f_end: ['Closes at / Deadline (optional)', 'අවසන් වන වේලාව (විකල්ප)'],
    f_review: ['When can students see answers?', 'සිසුන්ට පිළිතුරු බැලිය හැක්කේ'],
    rv_immediately: ['Immediately after submission (View Answer Review)', 'යොමු කළ වහාම (පිළිතුරු බැලීමේ බොත්තමෙන්)'],
    rv_after_close: ['After exam period ends / Released by Admin', 'විභාග කාලය අවසන් වූ පසු / ගුරුතුමා මුදාහැරිය පසු'],
    rv_never: ['Hidden until Admin releases answers', 'ගුරුතුමා පිළිතුරු මුදාහරින තෙක් සඟවන්න'],
    f_rel_now: ['Release answers to students now', 'සිසුන්ට පිළිතුරු දැන් මුදාහරින්න'],
    rel_btn: ['Release Answers', 'පිළිතුරු මුදාහරින්න'], hide_btn: ['Hide Answers', 'පිළිතුරු සඟවන්න'],
    ok_rel: ['Answers released to submitted students.', 'පිළිතුරු සිසුන්ට මුදාහරින ලදී.'], ok_hide: ['Answers hidden again.', 'පිළිතුරු නැවත සඟවන ලදී.'],
    copy: ['Copy', 'පිටපත්'], copied: ['Copied', 'පිටපත් කළා'], link: ['Student link', 'සිසු සබැඳිය'], code: ['Exam code', 'විභාග කේතය'],
    s_sub: ['Submitted', 'යොමු කළ'], s_prog: ['In progress', 'කරමින්'], s_avg: ['Average', 'සාමාන්‍යය'], s_top: ['Highest', 'ඉහළම'],
    rank: ['Rank', 'ස්ථානය'], student: ['Student', 'සිසුවා'], score: ['Score', 'ලකුණු'], time: ['Time', 'කාලය'], tabs: ['Tab switches', 'ටැබ් මාරු'],
    perq: ['% correct per question', 'ප්‍රශ්නයකට නිවැරදි %'], export: ['Export CSV', 'CSV බාගන්න'], noatt: ['Nobody has submitted yet.', 'තවම කිසිවෙක් යොමු කර නැත.'],
    e_big: ['The PDF is bigger than 10 MB. Please compress it or host it via External CDN PDF URL.', 'PDF එක 10 MB ට වඩා විශාලයි. කරුණාකර කුඩා කරන්න හෝ External CDN URL භාවිතා කරන්න.'],
    e_pdf: ['That file is not a valid PDF.', 'එය වලංගු PDF ගොනුවක් නොවේ.'], e_need: ['Please choose a PDF file or enter a valid External CDN PDF URL.', 'කරුණාකර PDF ගොනුවක් තෝරන්න හෝ වලංගු External CDN PDF URL එකක් ඇතුළත් කරන්න.'],
    e_cdn: ['External CDN PDF URL must be a valid https:// URL.', 'බාහිර CDN PDF URL එක වලංගු https:// සබැඳියක් විය යුතුය.'],
    e_key: ['Set the answer for every question first (use Answer key).', 'පළමුව සියලු ප්‍රශ්නවල පිළිතුරු සකසන්න (පිළිතුරු පත්‍රය).'],
    e_dates: ['The closing time must be after the opening time.', 'අවසන් වේලාව ආරම්භයට පසුව විය යුතුයි.'], e_num: ['Please check the numbers you entered.', 'ඇතුළත් කළ සංඛ්‍යා පරීක්ෂා කරන්න.'],
    ok_saved: ['Saved.', 'සුරකින ලදී.'], ok_pub: ['Exam published.', 'විභාගය පළ කරන ලදී.'], ok_unpub: ['Exam unpublished.', 'පළ කිරීම නවත්වන ලදී.'], ok_del: ['Exam deleted.', 'විභාගය මකන ලදී.'],
    del_t: ['Delete this exam?', 'මෙම විභාගය මකන්නද?'], del_m: ['The PDF, answer key and all student results will be deleted permanently.', 'PDF, පිළිතුරු සහ සියලු ප්‍රතිඵල ස්ථිරවම මැකේ.'],
    retry: ['Retry', 'නැවත උත්සාහ කරන්න']
  };
  function getState() {
    return window.__classproGetState ? window.__classproGetState() : (typeof state !== 'undefined' ? state : null);
  }
  function L(k) { var v = D[k], st = getState(); return v ? v[st && st.lang === 'si' ? 1 : 0] : k; }
  function esc(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function $(id) { return document.getElementById(id); }
  function sb() { return window.__classproSb; }
  function resilient(fn, retries) {
    if (typeof window.__classproResilientCall === 'function') return window.__classproResilientCall(fn, retries || 2);
    return fn();
  }
  function fmtDT(iso) { return iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '\u2014'; }
  function fmtDateOnly(iso) { if (!iso) return '\u2014'; var d = new Date(iso); return isNaN(d.getTime()) ? '\u2014' : d.toLocaleDateString([], { year: 'numeric', month: 'short', day: '2-digit' }); }
  function fmtTimeOnly(iso) { if (!iso) return '\u2014'; var d = new Date(iso); return isNaN(d.getTime()) ? '\u2014' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
  function genHistoryId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return 'HIS-' + window.crypto.randomUUID();
    var a = crypto.getRandomValues(new Uint8Array(8));
    return 'HIS-' + Date.now().toString(36).toUpperCase() + '-' + Array.prototype.map.call(a, function (n) { return n.toString(16).padStart(2, '0'); }).join('').toUpperCase();
  }
  function mmss(s) { s = Math.max(0, s | 0); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function toLocalInput(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  }
  function genCode() { var cs = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', a = crypto.getRandomValues(new Uint8Array(6)); return Array.prototype.map.call(a, function (n) { return cs[n % cs.length]; }).join(''); }
  function letters(n) { return LET.slice(0, n).split('').join(''); }
  function isValidHttpsUrl(url) {
    if (!url) return false;
    try {
      var u = new URL(url);
      return u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'));
    } catch (_) { return false; }
  }

  var S = {
    exams: [], ov: {}, attemptStats: {}, history: [], historyMissing: false, historyError: '',
    loaded: false, loading: false, error: '', setup: false,
    view: 'list', id: null, draft: {}, saved: {}, stats: null,
    pubBusy: false, keyBusy: false, delBusy: false, resBusy: false, cloneBusy: false, relBusy: false
  };
  function byId(id) { return S.exams.find(function (e) { return e.id === id; }); }
  function ovOf(id) { return S.ov[id] || { keys_set: 0, submitted: 0, in_progress: 0 }; }
  function locked(id) { var o = ovOf(id); return (+o.submitted + +o.in_progress) > 0; }
  function status(e) {
    if (!e.is_published) return ['draft', 'bg-slate-100 text-slate-600'];
    var now = Date.now();
    if (e.starts_at && now < +new Date(e.starts_at)) return ['scheduled', 'bg-amber-50 text-amber-700'];
    if (e.ends_at && now > +new Date(e.ends_at)) return ['ended', 'bg-slate-200 text-slate-700'];
    return ['live', 'bg-emerald-50 text-emerald-700'];
  }
  var CARD = 'bg-white rounded-2xl border border-slate-200/80 shadow-sm';
  var INP = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm outline-none focus:border-[#1F3D2B] bg-white';
  var LAB = 'block text-xs font-bold uppercase text-slate-600 mb-1';
  function btn(label, fn, cls) { return '<button type="button" onclick="' + fn + '" class="px-3.5 py-2 rounded-xl text-xs font-bold ' + (cls || 'border border-slate-300 text-slate-700 hover:bg-slate-50') + '">' + label + '</button>'; }
  var BLUE = 'bg-[#1F3D2B] hover:bg-[#2F5A40] text-[#FBF7EC]', RED = 'border border-rose-200 text-rose-600 hover:bg-rose-50';

  async function fetchPdfExams(client) {
    var cols = ['id', 'title', 'subject', 'grade', 'duration_min', 'question_count', 'marks_per_question', 'negative_marks', 'option_count', 'exam_year_id', 'target_batches', 'exam_code', 'pdf_path', 'pdf_size', 'external_pdf_url', 'starts_at', 'ends_at', 'is_published', 'review_mode', 'answers_released', 'max_attempts', 'created_at'];
    var activeCols = cols.slice();
    var r = await client.from('pdf_exams').select(activeCols.join(',')).order('created_at', { ascending: false });
    for (var retry = 0; retry < 4 && r.error && /target_batches|external_pdf_url|answers_released|max_attempts|column.*does not exist|schema cache/i.test(r.error.message || ''); retry++) {
      var msg = r.error.message || '';
      if (/target_batches/i.test(msg)) activeCols = activeCols.filter(function (c) { return c !== 'target_batches'; });
      if (/external_pdf_url/i.test(msg)) activeCols = activeCols.filter(function (c) { return c !== 'external_pdf_url'; });
      if (/answers_released/i.test(msg)) activeCols = activeCols.filter(function (c) { return c !== 'answers_released'; });
      if (/max_attempts/i.test(msg)) activeCols = activeCols.filter(function (c) { return c !== 'max_attempts'; });
      r = await client.from('pdf_exams').select(activeCols.join(',')).order('created_at', { ascending: false });
    }
    return r;
  }

  async function fetchPdfHistory(client) {
    var r = await client.from('published_exam_history')
      .select('id,exam_id,exam_type,exam_name,exam_year,published_at,status')
      .eq('exam_type', 'PDF')
      .order('published_at', { ascending: false });
    if (r.error && /exam_year|column.*does not exist/i.test(r.error.message || '')) {
      r = await client.from('published_exam_history')
        .select('id,exam_id,exam_type,exam_name,published_at,status')
        .eq('exam_type', 'PDF')
        .order('published_at', { ascending: false });
    }
    return r;
  }

  async function fetchPdfAttemptStats(client) {
    try {
      var r = await client.from('pdf_attempts')
        .select('exam_id,percentage')
        .not('submitted_at', 'is', null);
      if (r && !r.error && Array.isArray(r.data)) {
        var map = {};
        r.data.forEach(function (row) {
          if (!row || !row.exam_id) return;
          if (!map[row.exam_id]) map[row.exam_id] = { count: 0, sum: 0, high: 0 };
          var pct = Number(row.percentage || 0);
          map[row.exam_id].count += 1;
          map[row.exam_id].sum += pct;
          if (pct > map[row.exam_id].high) map[row.exam_id].high = pct;
        });
        Object.keys(map).forEach(function (k) {
          map[k].avgScore = map[k].count ? Math.round(map[k].sum / map[k].count) : 0;
          map[k].highScore = map[k].count ? Math.round(map[k].high) : 0;
        });
        return map;
      }
    } catch (_) { /* non-fatal fallback to pdf_exam_overview */ }
    return {};
  }

  /* ---------- data ---------- */
  async function load(silent) {
    if (!silent) { S.loading = true; }
    try {
      var client = sb();
      if (!client) throw new Error('Supabase client is not ready yet.');
      var r = await Promise.all([
        resilient(function () { return fetchPdfExams(client); }, 2),
        resilient(function () { return client.from('pdf_exam_overview').select('exam_id,keys_set,submitted,in_progress'); }, 2),
        resilient(function () { return fetchPdfHistory(client); }, 2).then(function (x) { return x; }, function (err) { return { error: err }; }),
        fetchPdfAttemptStats(client)
      ]);
      if (r[0].error) {
        S.error = r[0].error.message;
        S.setup = /does not exist|schema cache|relation/i.test(S.error);
      } else {
        S.error = ''; S.setup = false;
        S.exams = r[0].data || [];
        S.ov = {};
        (r[1].data || []).forEach(function (o) { S.ov[o.exam_id] = o; });
        S.attemptStats = r[3] || {};
      }
      if (r[2] && r[2].error) {
        var hmsg = (r[2].error && r[2].error.message) || String(r[2].error);
        S.history = [];
        S.historyMissing = /does not exist|schema cache|relation/i.test(hmsg);
        S.historyError = S.historyMissing ? '' : hmsg;
      } else {
        S.history = (r[2] && r[2].data) || [];
        S.historyMissing = false;
        S.historyError = '';
      }
    } catch (err) {
      S.error = (err && err.message) || String(err);
      S.setup = /does not exist|schema cache|relation/i.test(S.error);
    } finally {
      S.loading = false;
      S.loaded = true;
    }
    refreshAdminRoute();
  }

  /* ---------- Native integration with the existing app ---------- */
  function refreshAdminRoute() {
    var appState = getState();
    if (appState && (appState.activeRoute === 'papers' || appState.activeRoute === 'pdf-exams' || appState.activeRoute === 'analytics')) {
      window.dispatchEvent(new Event('pdfx-admin-refresh'));
    }
  }

  function scrollTopPortal() {
    var m = document.getElementById('portal-main-scroll');
    if (m) m.scrollTop = 0;
    window.scrollTo(0, 0);
  }

  window.renderPdfExamAdminPage = function () {
    var appState = getState();
    if (!appState || !appState.currentUser || appState.currentUser.role !== 'admin') {
      S.loaded = false;
      S.history = [];
      S.historyMissing = false;
      S.historyError = '';
      return '<div class="p-6 rounded-2xl bg-white border text-rose-700">Admin access required.</div>';
    }
    if (!S.loaded && !S.loading && !S.error) load();
    return page();
  };

  /* ---------- pages ---------- */
  function page() {
    if (S.setup) return '<div class="p-4 rounded-2xl border border-rose-200 bg-rose-50 text-rose-800 text-sm font-semibold flex items-center justify-between gap-3"><span>' + L('setup') + '</span>' + btn(L('retry'), 'pdfx.reload()') + '</div>';
    if (S.error) return '<div class="p-4 rounded-2xl border border-rose-200 bg-rose-50 text-rose-800 text-sm flex items-center justify-between gap-3"><span>' + esc(S.error) + '</span>' + btn(L('retry'), 'pdfx.reload()') + '</div>';
    if (S.loading || !S.loaded) return '<div class="py-20 text-center text-slate-400 text-sm">Loading\u2026</div>';
    if (S.view === 'key') return pageKey();
    if (S.view === 'results') return pageResults();
    return pageList();
  }

  function chip(t) { return '<span class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700">' + t + '</span>'; }

  function getAnswerReleaseBadge(e) {
    var mode = String((e && e.review_mode) || 'immediately').toLowerCase();
    var released = !!(e && e.answers_released);
    if (mode === 'immediately') {
      return '<span class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700">Answers: Immediate</span>';
    }
    if (released) {
      return '<span class="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700">Answers: Released</span>';
    }
    if (mode === 'after_close') {
      var closedNow = e.ends_at && Date.now() >= new Date(e.ends_at).getTime();
      return closedNow
        ? '<span class="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700">Answers: Released (Closed)</span>'
        : '<span class="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800">Answers: After Close</span>';
    }
    return '<span class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-600">Answers: Hidden</span>';
  }

  function renderScheduleSummaryHtml(e) {
    if (!e || (!e.starts_at && !e.ends_at)) return '';
    var parts = [];
    if (e.starts_at) parts.push('Opens: ' + esc(fmtDT(e.starts_at)));
    if (e.ends_at) parts.push('Closes: ' + esc(fmtDT(e.ends_at)));
    return '<div class="mt-2.5 px-3 py-2 rounded-xl bg-slate-50 border border-slate-100 text-[11px] font-semibold text-slate-600 flex flex-wrap gap-x-3 gap-y-1">' +
      parts.map(function (p) { return '<span>' + p + '</span>'; }).join('') +
    '</div>';
  }

  function renderPdfCardHtml(e) {
    var o = ovOf(e.id), st = status(e), ok = +o.keys_set >= e.question_count;
    var targets = resolvePdfExamTargets(e);
    var targetBadgesHtml = window.renderExamTargetBadgesHtml
      ? window.renderExamTargetBadgesHtml(targets, 'All Years')
      : targets.map(function (t) { return chip(esc(t)); }).join('');
    var subMeta = [e.subject, e.grade].filter(Boolean).join(' \u00b7 ');
    var totalMarks = Math.round(Number(e.question_count || 0) * Number(e.marks_per_question || 1) * 100) / 100;
    var rm = String(e.review_mode || 'immediately').toLowerCase();
    var releaseBtnHtml = rm !== 'immediately'
      ? btn(e.answers_released ? L('hide_btn') : L('rel_btn'), "pdfx.toggleRelease('" + esc(e.id) + "')", e.answers_released ? 'border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100' : 'border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100')
      : '';
    return '<div class="' + CARD + ' flex flex-col justify-between hover:shadow-md transition overflow-hidden">' +
      '<div class="p-5 sm:p-6">' +
        '<div class="flex items-center justify-between gap-2 mb-3">' +
          '<div class="flex items-center gap-1.5 min-w-0 flex-wrap">' +
            '<span class="px-2 py-0.5 rounded-md bg-[#F1E2BE] border border-[#C9953A]/35 text-[#1F3D2B] text-[11px] font-extrabold uppercase tracking-wide shrink-0">PDF</span>' +
            (e.subject ? '<span class="px-2.5 py-0.5 rounded-lg bg-[#F3EEDC] text-[#2F5A40] text-xs font-bold truncate max-w-[160px]">' + esc(e.subject) + '</span>' : '') +
            (e.grade ? '<span class="text-xs font-semibold text-slate-500">' + esc(e.grade) + '</span>' : '') +
          '</div>' +
          '<span class="shrink-0 px-2.5 py-1 rounded-full text-xs font-bold ' + st[1] + '">' + L('st_' + st[0]) + '</span>' +
        '</div>' +
        '<h3 class="font-extrabold text-slate-900 text-base leading-snug mb-2">' + esc(e.title) + '</h3>' +
        (subMeta && !e.subject ? '<p class="text-xs text-slate-500 mb-2">' + esc(subMeta) + '</p>' : '') +
        '<div class="flex flex-wrap items-center gap-1.5 mb-3">' +
          '<span class="text-[11px] font-bold text-slate-400 mr-0.5">Target Classes:</span>' +
          targetBadgesHtml +
        '</div>' +
        '<div class="grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 text-center">' +
          '<div class="bg-slate-50 rounded-xl p-2"><div class="text-xs font-extrabold text-slate-900">' + e.question_count + '</div><div class="text-[10px] text-slate-500">Questions</div></div>' +
          '<div class="bg-slate-50 rounded-xl p-2"><div class="text-xs font-extrabold text-slate-900">' + totalMarks + '</div><div class="text-[10px] text-slate-500">Total Marks</div></div>' +
          '<div class="bg-slate-50 rounded-xl p-2"><div class="text-xs font-extrabold text-slate-900">' + e.duration_min + 'm</div><div class="text-[10px] text-slate-500">Duration</div></div>' +
        '</div>' +
        renderScheduleSummaryHtml(e) +
        '<div class="flex flex-wrap gap-1.5 mt-3 text-xs font-semibold">' +
          chip('A\u2013' + LET[e.option_count - 1]) +
          (+e.negative_marks > 0 ? chip('\u2212' + +e.negative_marks + ' ' + L('neg')) : '') +
          (function () {
            var ma = e.max_attempts === undefined ? 1 : (e.max_attempts === null ? null : Number(e.max_attempts));
            return chip(ma === null ? 'Attempts: Unlimited' : ('Max ' + ma + (ma === 1 ? ' attempt' : ' attempts')));
          })() +
          chip(L('code') + ': <span class="font-mono">' + esc(e.exam_code) + '</span>') +
          (e.external_pdf_url ? '<span class="px-2.5 py-1 rounded-lg bg-[#E4EBDD] text-[#1F3D2B]">CDN PDF</span>' : '') +
          '<span class="px-2.5 py-1 rounded-lg ' + (ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700') + '">' + L('keyp') + ' ' + o.keys_set + '/' + e.question_count + '</span>' +
          getAnswerReleaseBadge(e) +
          chip(o.submitted + ' ' + L('submitted')) +
        '</div>' +
      '</div>' +
      '<div class="px-5 py-3.5 bg-slate-50/80 border-t border-slate-100 flex flex-wrap items-center gap-1.5">' +
        btn(L('key'), "pdfx.key('" + esc(e.id) + "')", BLUE) +
        btn(L('results'), "pdfx.results('" + esc(e.id) + "')") +
        btn(e.is_published ? L('unpublish') + ' / ' + L('share') : L('publish'), "pdfx.pub('" + esc(e.id) + "')") +
        releaseBtnHtml +
        btn(L('edit'), "pdfx.edit('" + esc(e.id) + "')") +
        btn(L('clone'), "pdfx.clone('" + esc(e.id) + "')") +
        btn(L('del'), "pdfx.del('" + esc(e.id) + "')", RED) +
      '</div>' +
    '</div>';
  }

  function pageList() {
    var cards = S.exams.map(renderPdfCardHtml).join('');
    return '<div class="space-y-6"><div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3"><div><h1 class="text-2xl font-extrabold text-slate-900">' + L('page') + '</h1>' +
      '<p class="text-sm text-slate-500 mt-0.5">' + L('sub') + '</p></div>' +
      '<button type="button" onclick="pdfx.edit()" class="self-start px-4 py-2.5 rounded-xl text-sm font-bold ' + BLUE + ' shadow-sm">+ ' + L('create') + '</button></div>' +
      (cards ? '<div class="grid gap-4 lg:grid-cols-2">' + cards + '</div>' : '<div class="' + CARD + ' py-12 text-center text-slate-400 text-sm">' + L('none') + '</div>') +
      renderPdfPublishedHistory() + '</div>';
  }

  function resolvePdfExamTargets(e) {
    if (!e) return ['All'];
    if (Array.isArray(e.target_batches) && e.target_batches.length > 0) {
      return e.target_batches.slice();
    }
    if (e.exam_year_id) {
      var appState = getState();
      var years = (appState && appState.data && appState.data.examYears) || [];
      var y = years.find(function (yr) { return yr.id === e.exam_year_id; });
      if (y) return [y.year + ' A/L'];
    }
    return ['All'];
  }

  function resolvePdfExamYear(e) {
    var targets = resolvePdfExamTargets(e);
    if (!targets.length || (targets.length === 1 && /^all$/i.test(targets[0]))) return 'All Years';
    return targets.join(', ');
  }

  function matchesPdfExamYear(e, yearFilter, examYearsList) {
    if (!yearFilter || yearFilter === 'All') return true;
    if (yearFilter === 'none') return false;
    var years = Array.isArray(examYearsList) ? examYearsList : (((getState() || {}).data || {}).examYears || []);
    var y = years.find(function (yr) { return yr.id === yearFilter; });
    if (!y) return true;
    var yearCode = y.year + ' A/L';
    var targets = resolvePdfExamTargets(e);
    if (typeof window.paperMatchesExamYear === 'function') {
      return window.paperMatchesExamYear({ targetBatches: targets }, yearCode);
    }
    return targets.some(function (t) {
      return /^all$/i.test(String(t || '').trim()) || String(t || '').toLowerCase().indexOf(String(y.year)) !== -1;
    });
  }

  function renderYearBadges(yearText) {
    var raw = String(yearText || '').trim();
    if (!raw) return '<span class="text-xs text-slate-400">\u2014</span>';
    var parts = raw.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (!parts.length) return '<span class="text-xs text-slate-400">\u2014</span>';
    return '<div class="flex flex-wrap gap-1.5">' + parts.map(function (y) {
      return '<span class="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200/80 text-slate-700 text-[11px] font-bold whitespace-nowrap">' + esc(y) + '</span>';
    }).join('') + '</div>';
  }

  function renderPdfPublishedHistory() {
    var rows = (Array.isArray(S.history) ? S.history : [])
      .filter(function (item) { return item && item.exam_type === 'PDF'; })
      .slice()
      .sort(function (a, b) {
        var ta = new Date(a.published_at).getTime() || 0;
        var tb = new Date(b.published_at).getTime() || 0;
        if (ta !== tb) return ta - tb;
        return String(a.id || '').localeCompare(String(b.id || ''));
      })
      .map(function (item, idx) {
        return Object.assign({}, item, { _chronoNo: idx + 1 });
      })
      .reverse();

    var body;
    if (S.historyMissing) {
      body = '<div class="p-4 m-4 rounded-2xl border border-rose-200 bg-rose-50 text-rose-800 text-sm font-semibold flex flex-col sm:flex-row sm:items-center justify-between gap-3">' +
        '<span>Published History database setup is not done yet. Open Supabase \u2192 SQL Editor and run <span class="font-mono">published-exam-history.sql</span>, then refresh.</span>' +
        btn(L('retry'), 'pdfx.reload()') + '</div>';
    } else if (S.historyError) {
      body = '<div class="p-4 m-4 rounded-2xl border border-rose-200 bg-rose-50 text-rose-800 text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">' +
        '<span>' + esc(S.historyError) + '</span>' + btn(L('retry'), 'pdfx.reload()') + '</div>';
    } else {
      var trs = rows.length ? rows.map(function (item, idx) {
        var matchedExam = !item.exam_year ? byId(item.exam_id) : null;
        var yrText = item.exam_year || (matchedExam ? resolvePdfExamYear(matchedExam) : '');
        var displayNo = isFinite(item._chronoNo) ? item._chronoNo : (rows.length - idx);
        return '<tr class="hover:bg-slate-50/70 transition">' +
          '<td class="py-3.5 px-6 font-bold text-slate-500 tabular-nums">' + displayNo + '</td>' +
          '<td class="py-3.5 px-4 font-bold text-slate-900">' + esc(item.exam_name) + '</td>' +
          '<td class="py-3.5 px-4">' + renderYearBadges(yrText) + '</td>' +
          '<td class="py-3.5 px-4 text-slate-600 whitespace-nowrap">' + esc(fmtDateOnly(item.published_at)) + '</td>' +
          '<td class="py-3.5 px-4 text-slate-600 font-mono text-xs whitespace-nowrap">' + esc(fmtTimeOnly(item.published_at)) + '</td>' +
          '<td class="py-3.5 px-4 text-right whitespace-nowrap"><span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>' + esc(item.status || 'Published') + '</span></td>' +
          '<td class="py-3.5 pr-5 pl-2 text-right whitespace-nowrap">' +
            (item.id ? '<button type="button" data-history-id="' + esc(item.id) + '" data-history-name="' + esc(item.exam_name || 'this entry') + '" onclick="window.__classproConfirmDeleteHistoryRow && window.__classproConfirmDeleteHistoryRow(this)" title="Remove from history" aria-label="Remove ' + esc(item.exam_name || 'entry') + ' from published history" class="inline-flex items-center justify-center w-7 h-7 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition text-base leading-none font-semibold">&times;</button>' : '') +
          '</td>' +
          '</tr>';
      }).join('') : '<tr><td colspan="7" class="py-10 text-center text-slate-400">No PDF exams have been published yet.</td></tr>';

      body = '<div class="overflow-x-auto"><table class="w-full text-left border-collapse">' +
        '<thead><tr class="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200/70">' +
        '<th class="py-3.5 px-6 w-16">No.</th><th class="py-3.5 px-4">Paper Name</th><th class="py-3.5 px-4">Exam Year</th><th class="py-3.5 px-4">Published Date</th><th class="py-3.5 px-4">Published Time</th><th class="py-3.5 px-4 text-right">Status</th><th class="py-3.5 pr-5 pl-2 w-12 text-right"><span class="sr-only">Action</span></th>' +
        '</tr></thead><tbody class="divide-y divide-slate-100 text-sm">' + trs + '</tbody></table></div>';
    }

    return '<div class="' + CARD + ' overflow-hidden">' +
      '<div class="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">' +
        '<div><h2 class="text-lg font-extrabold text-slate-900">PDF Published History</h2>' +
        '<p class="text-xs text-slate-500 mt-0.5">Permanent record of published PDF examinations (newest at top, numbered 1\u2013' + (rows.length || 'N') + ' from oldest at bottom to newest at top).</p></div>' +
        '<span class="self-start sm:self-auto px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-xs font-bold">' + rows.length + ' ' + (rows.length === 1 ? 'record' : 'records') + '</span>' +
      '</div>' + body + '</div>';
  }

  function renderScheduleAndReleaseSection(startsIso, endsIso, reviewMode, answersReleased) {
    var rm = String(reviewMode || 'immediately').toLowerCase();
    var sel = function (val) { return rm === val ? ' selected' : ''; };
    var showRel = rm !== 'immediately';
    return '<div class="rounded-2xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-3">' +
      '<div class="text-xs font-extrabold uppercase tracking-wider text-slate-600">Availability Window &amp; Answer Release</div>' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        '<div><label class="' + LAB + '">' + L('f_start') + '</label><input id="px-st" type="datetime-local" value="' + toLocalInput(startsIso) + '" class="' + INP + '" /></div>' +
        '<div><label class="' + LAB + '">' + L('f_end') + '</label><input id="px-en" type="datetime-local" value="' + toLocalInput(endsIso) + '" class="' + INP + '" /></div>' +
      '</div>' +
      '<div>' +
        '<label class="' + LAB + '">' + L('f_review') + '</label>' +
        '<select id="px-rv" onchange="var w=document.getElementById(\'px-rel-wrap\');if(w)w.classList.toggle(\'hidden\',this.value===\'immediately\');" class="' + INP + '">' +
          '<option value="immediately"' + sel('immediately') + '>' + L('rv_immediately') + '</option>' +
          '<option value="after_close"' + sel('after_close') + '>' + L('rv_after_close') + '</option>' +
          '<option value="never"' + sel('never') + '>' + L('rv_never') + '</option>' +
        '</select>' +
        '<p class="text-[11px] text-slate-500 mt-1.5 leading-relaxed">Choosing <strong>After exam period ends</strong> unlocks answers automatically once the closing time passes, or anytime you click <strong>Release Answers</strong> on the exam card.</p>' +
      '</div>' +
      '<div id="px-rel-wrap" class="' + (showRel ? '' : 'hidden ') + 'pt-1">' +
        '<label class="inline-flex items-center gap-2 text-xs font-bold text-[#1F3D2B] cursor-pointer">' +
          '<input id="px-rel" type="checkbox" ' + (answersReleased ? 'checked ' : '') + 'class="w-4 h-4 accent-[#1F3D2B] rounded" />' +
          '<span>' + L('f_rel_now') + '</span>' +
        '</label>' +
      '</div>' +
    '</div>';
  }

  /* ----- create / edit modal ----- */
  function edit(id) {
    var e = id ? byId(id) : null, lk = e && locked(e.id), dis = lk ? ' disabled' : '';
    var v = function (k, d) { return e ? esc(e[k] == null ? '' : e[k]) : d; };
    var appState = getState();
    var years = (appState && appState.data && appState.data.examYears) || [];
    var activeFilterCode = (typeof window.examYearCode === 'function' && appState && appState.examYearFilter)
      ? window.examYearCode(appState.examYearFilter)
      : '';
    var selectedTargets = e
      ? resolvePdfExamTargets(e)
      : (activeFilterCode ? [activeFilterCode] : []);

    var targetPickerHtml = '';
    if (window.__classproExamTargets && typeof window.__classproExamTargets.renderPickerHtml === 'function') {
      targetPickerHtml =
        '<div class="flex items-center justify-between mb-1.5">' +
          '<label class="' + LAB + ' mb-0">' + L('f_targets') + '</label>' +
          '<div class="flex items-center gap-2 text-[11px] font-bold text-[#2F5A40]">' +
            '<button type="button" onclick="window.__classproExamTargets.selectAll(\'px-targets\', true)" class="hover:underline">All</button>' +
            '<span class="text-slate-300">|</span>' +
            '<button type="button" onclick="window.__classproExamTargets.selectAll(\'px-targets\', false)" class="hover:underline text-slate-500">Clear</button>' +
          '</div>' +
        '</div>' +
        window.__classproExamTargets.renderPickerHtml(selectedTargets, 'px-targets', { includeAllOption: true });
    } else {
      var yopts = '<option value="">' + L('f_year_all') + '</option>' + years.slice().sort(function (a, b) { return a.year - b.year; }).map(function (y) {
        return '<option value="' + esc(y.id) + '"' + (e && e.exam_year_id === y.id ? ' selected' : '') + '>' + esc(y.label || y.year) + '</option>';
      }).join('');
      targetPickerHtml = '<label class="' + LAB + '">' + L('f_year') + '</label><select id="px-year" class="' + INP + '">' + yopts + '</select>';
    }

    var oopts = [4, 5, 6].map(function (n) { return '<option value="' + n + '"' + ((e ? e.option_count : 4) === n ? ' selected' : '') + '>' + n + ' (A\u2013' + LET[n - 1] + ')</option>'; }).join('');
    var curMaxAtt = !e || e.max_attempts === undefined ? '1' : (e.max_attempts === null ? '' : String(e.max_attempts));
    var maxAttChoices = [
      { v: '1', label: '1 Attempt (Single try)' },
      { v: '2', label: '2 Attempts' },
      { v: '3', label: '3 Attempts' },
      { v: '5', label: '5 Attempts' },
      { v: '', label: L('att_unlim') }
    ];
    if (curMaxAtt && ['1', '2', '3', '5'].indexOf(curMaxAtt) < 0) {
      maxAttChoices.unshift({ v: curMaxAtt, label: curMaxAtt + ' Attempts' });
    }
    var maxAttOpts = maxAttChoices.map(function (c) {
      return '<option value="' + esc(c.v) + '"' + (curMaxAtt === c.v ? ' selected' : '') + '>' + esc(c.label) + '</option>';
    }).join('');
    var f = function (lab, inner) { return '<div><label class="' + LAB + '">' + lab + '</label>' + inner + '</div>'; };
    var num = function (k, id2, d, extra) { return '<input id="px-' + id2 + '" type="number" inputmode="decimal" ' + extra + ' value="' + v(k, d) + '" class="' + INP + '"' + (id2 === 'dur' ? '' : dis) + ' />'; };
    openCustomModal('<div class="bg-white rounded-2xl max-w-xl w-full max-h-[92vh] overflow-y-auto p-5 sm:p-6 shadow-2xl">' +
      '<h3 class="text-lg font-extrabold text-slate-900 mb-4">' + (e ? L('edit') : L('create')) + '</h3>' +
      '<form onsubmit="pdfx.save(event,\'' + (e ? esc(e.id) : '') + '\')" class="space-y-3.5">' +
      f(L('f_title'), '<input id="px-title" required maxlength="200" value="' + v('title', '') + '" class="' + INP + '" />') +
      '<div class="grid grid-cols-2 gap-3">' + f(L('f_subject'), '<input id="px-subject" maxlength="80" value="' + v('subject', '') + '" class="' + INP + '" />') +
      f(L('f_grade'), '<input id="px-grade" maxlength="40" value="' + v('grade', '') + '" class="' + INP + '" />') + '</div>' +
      '<div class="grid grid-cols-2 gap-3">' + f(L('f_dur'), num('duration_min', 'dur', '60', 'min="1" max="600" step="1" required')) +
      f(L('f_qn'), num('question_count', 'qn', '40', 'min="1" max="200" step="1" required')) + '</div>' +
      '<div class="grid grid-cols-2 gap-3">' + f(L('f_marks'), num('marks_per_question', 'marks', '1', 'min="0.25" step="0.25" required')) +
      f(L('f_opt'), '<select id="px-opt" class="' + INP + '"' + dis + '>' + oopts + '</select>') + '</div>' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        f(L('f_neg'), num('negative_marks', 'neg', '0', 'min="0" step="0.25"')) +
        f(L('f_max_att'), '<select id="px-max-att" class="' + INP + '">' + maxAttOpts + '</select>') +
      '</div>' +
      '<div>' + targetPickerHtml + '</div>' +
      renderScheduleAndReleaseSection(e && e.starts_at, e && e.ends_at, e && e.review_mode, e && e.answers_released) +
      f(L('f_pdf'), '<input id="px-file" type="file" accept="application/pdf,.pdf" ' + dis + ' class="' + INP + '" />' + (e ? '<p class="text-[11px] text-slate-500 mt-1">' + L('f_pdf_keep') + '</p>' : '')) +
      f(L('f_cdn'), '<input id="px-cdn" type="url" maxlength="500" placeholder="https://cdn.yoursite.lk/papers/exam.pdf" value="' + v('external_pdf_url', '') + '" class="' + INP + '" />' +
        '<p class="text-[11px] text-slate-500 mt-1">' + L('f_cdn_h') + '</p>') +
      (lk ? '<p class="text-xs font-semibold text-amber-700 bg-amber-50 rounded-xl p-3">' + L('locked') + '</p>' : '') +
      '<div id="px-modal-err" role="alert" class="hidden rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700"></div>' +
      '<div class="pt-3 flex justify-end gap-2 border-t border-slate-100">' + btn(L('cancel'), 'closeCustomModal()') +
      '<button type="submit" id="px-save" class="px-5 py-2 rounded-xl text-sm font-bold ' + BLUE + '">' + L('save') + '</button></div></form></div>');
  }

  async function checkPdf(f) {
    if (!f) return null;
    if (f.size > MAX_BYTES) return L('e_big');
    if (f.size < 100) return L('e_pdf');
    var h = new Uint8Array(await f.slice(0, 5).arrayBuffer());
    return String.fromCharCode.apply(null, h) === '%PDF-' ? null : L('e_pdf');
  }

  async function getAccessToken() {
    var sessRes = await sb().auth.getSession();
    var token = sessRes && sessRes.data && sessRes.data.session && sessRes.data.session.access_token;
    if (!token) throw new Error('Your admin session expired. Please sign in again.');
    return token;
  }

  function setModalError(msg) {
    var box = $('px-modal-err');
    if (!box) return;
    if (!msg) {
      box.textContent = '';
      box.classList.add('hidden');
      return;
    }
    box.textContent = msg;
    box.classList.remove('hidden');
  }

  async function uploadPdfToR2(file) {
    var token = await getAccessToken();
    var formData = new FormData();
    formData.append('file', file, file.name || 'exam.pdf');

    var resp = await fetch('/api/r2/upload', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + token
      },
      body: formData
    });

    var rawText = '';
    var data = {};
    try {
      rawText = await resp.text();
      data = rawText ? JSON.parse(rawText) : {};
    } catch (_) {
      data = {};
    }

    if (!resp.ok) {
      if (resp.status === 413) {
        throw new Error('PDF file exceeds the server upload size limit (4.5 MB on standard Vercel plan). Please compress the PDF or paste a direct R2/CDN URL.');
      }
      var errMsg = (data && data.error)
        ? data.error
        : (resp.status === 404 || resp.status === 405
            ? 'PDF upload API route (/api/r2/upload) was not found or returned HTTP ' + resp.status + '.'
            : ('Cloudflare R2 upload failed (HTTP ' + resp.status + ').'));
      throw new Error(errMsg);
    }

    if (!data || typeof data.publicUrl !== 'string' || !isValidHttpsUrl(data.publicUrl)) {
      throw new Error('Cloudflare R2 upload did not return a valid public PDF URL. Exam was not saved.');
    }
    return data;
  }

  async function deleteR2Object(payload) {
    try {
      var token = await getAccessToken();
      var resp = await fetch('/api/r2/object', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify(payload)
      });
      var data = await resp.json().catch(function () { return {}; });
      if (!resp.ok) {
        return { ok: false, error: (data && data.error) || ('HTTP ' + resp.status) };
      }
      return { ok: true, skipped: !!data.skipped, deletedKey: data.deletedKey || null };
    } catch (err) {
      return { ok: false, error: (err && err.message) || 'R2 cleanup request failed.' };
    }
  }

  function isPdfSharedByOtherExam(examId, targetUrlOrPath) {
    if (!targetUrlOrPath) return false;
    return S.exams.some(function (other) {
      if (!other || other.id === examId) return false;
      return other.external_pdf_url === targetUrlOrPath || other.pdf_path === targetUrlOrPath;
    });
  }

  function resolveSingleYearIdFromTargets(targets) {
    var appState = getState();
    var years = (appState && appState.data && appState.data.examYears) || [];
    if (!Array.isArray(targets) || !targets.length) return null;
    if (targets.some(function (t) { return /^all$/i.test(String(t || '').trim()); })) return null;
    var yearSet = new Set();
    targets.forEach(function (tok) {
      var parsed = window.__classproExamTargets ? window.__classproExamTargets.parseToken(tok) : { yearCode: tok };
      if (parsed.yearCode) yearSet.add(parsed.yearCode.toLowerCase());
    });
    if (yearSet.size !== 1) return null;
    var onlyYearCode = Array.from(yearSet)[0];
    var yrObj = years.find(function (y) { return (y.year + ' a/l') === onlyYearCode; });
    return yrObj ? yrObj.id : null;
  }

  async function save(ev, id) {
    ev.preventDefault();
    setModalError('');
    var e = id ? byId(id) : null, lk = e && locked(e.id), g = function (k) { var el = $('px-' + k); return el ? el.value.trim() : ''; };
    var st = g('st'), en = g('en');
    if (st && en && new Date(en) <= new Date(st)) {
      setModalError(L('e_dates'));
      showToast(L('e_dates'), 'error');
      return;
    }
    var reviewMode = g('rv') || 'immediately';
    if (['immediately', 'after_close', 'never'].indexOf(reviewMode) < 0) reviewMode = 'immediately';
    var relEl = $('px-rel');
    var answersReleased = reviewMode === 'immediately' ? false : !!(relEl && relEl.checked);
    var rawMaxAtt = g('max-att');
    var maxAttempts = rawMaxAtt === '' ? null : Number(rawMaxAtt);

    var row = {
      title: g('title'),
      subject: g('subject') || null,
      grade: g('grade') || null,
      duration_min: +g('dur'),
      exam_year_id: null,
      starts_at: st ? new Date(st).toISOString() : null,
      ends_at: en ? new Date(en).toISOString() : null,
      review_mode: reviewMode,
      answers_released: answersReleased,
      max_attempts: maxAttempts
    };
    if (window.__classproExamTargets && document.querySelector('input[name="px-targets"]')) {
      var chosenTargets = window.__classproExamTargets.collectValues('px-targets');
      if (!chosenTargets.length) {
        setModalError(L('e_targets'));
        showToast(L('e_targets'), 'error');
        return;
      }
      row.target_batches = chosenTargets;
      row.exam_year_id = resolveSingleYearIdFromTargets(chosenTargets);
    } else {
      row.exam_year_id = g('year') || null;
    }

    var cdnUrl = g('cdn');
    if (cdnUrl && !isValidHttpsUrl(cdnUrl)) { setModalError(L('e_cdn')); showToast(L('e_cdn'), 'error'); return; }
    row.external_pdf_url = cdnUrl || null;

    var bad = !row.title || !(Number.isInteger(row.duration_min) && row.duration_min >= 1 && row.duration_min <= 600) ||
      !(maxAttempts === null || (Number.isInteger(maxAttempts) && maxAttempts >= 1 && maxAttempts <= 100));
    if (!lk) {
      row.question_count = +g('qn'); row.marks_per_question = +g('marks'); row.negative_marks = +(g('neg') || 0); row.option_count = +g('opt');
      bad = bad || !(Number.isInteger(row.question_count) && row.question_count >= 1 && row.question_count <= 200) ||
        !(row.marks_per_question > 0) || !(row.negative_marks >= 0) || [4, 5, 6].indexOf(row.option_count) < 0;
    }
    if (bad) { setModalError(L('e_num')); showToast(L('e_num'), 'error'); return; }
    var file = lk ? null : ($('px-file') && $('px-file').files[0]);
    if (!e && !file && !cdnUrl) { setModalError(L('e_need')); showToast(L('e_need'), 'error'); return; }
    var err = await checkPdf(file);
    if (err) { setModalError(err); showToast(err, 'error'); return; }
    var b = $('px-save'); b.disabled = true;
    var r2Key = null;
    var r2PublicUrl = null;
    var warnedTargetColMissing = false;
    var warnedReleaseColMissing = false;
    var warnedMaxAttColMissing = false;
    try {
      if (file) {
        var r2Res = await uploadPdfToR2(file);
        r2Key = r2Res.key || null;
        r2PublicUrl = r2Res.publicUrl;
        if (!isValidHttpsUrl(r2PublicUrl)) {
          throw new Error('Cloudflare R2 upload returned an invalid URL. Exam was not saved.');
        }
        row.external_pdf_url = r2PublicUrl;
        row.pdf_path = r2PublicUrl;
        row.pdf_size = r2Res.size || file.size;
      } else if (!e && cdnUrl) {
        row.pdf_path = row.pdf_path || cdnUrl;
        row.pdf_size = row.pdf_size || 0;
      }
      if (!e && !isValidHttpsUrl(row.external_pdf_url) && !isValidHttpsUrl(row.pdf_path)) {
        throw new Error('A valid PDF URL is required before saving this exam.');
      }

      async function writeExamRow(payloadObj, existingId) {
        var p = Object.assign({}, payloadObj);
        for (var attempt = 0; attempt < 5; attempt++) {
          var qRes = existingId
            ? await sb().from('pdf_exams').update(p).eq('id', existingId).select('id').single()
            : await sb().from('pdf_exams').insert(p).select('id').single();
          if (!qRes.error) return qRes;
          var emsg = qRes.error.message || '';
          if (/target_batches|external_pdf_url|answers_released|max_attempts|column.*does not exist|schema cache/i.test(emsg)) {
            if (/target_batches/i.test(emsg) && Object.prototype.hasOwnProperty.call(p, 'target_batches')) {
              delete p.target_batches;
              warnedTargetColMissing = true;
            }
            if (/external_pdf_url/i.test(emsg) && Object.prototype.hasOwnProperty.call(p, 'external_pdf_url')) {
              delete p.external_pdf_url;
            }
            if (/answers_released/i.test(emsg) && Object.prototype.hasOwnProperty.call(p, 'answers_released')) {
              if (p.answers_released) warnedReleaseColMissing = true;
              delete p.answers_released;
            }
            if (/max_attempts/i.test(emsg) && Object.prototype.hasOwnProperty.call(p, 'max_attempts')) {
              if (p.max_attempts !== 1) warnedMaxAttColMissing = true;
              delete p.max_attempts;
            }
            continue;
          }
          return qRes;
        }
        return { error: new Error('Could not save PDF exam.') };
      }

      var res;
      if (e) {
        res = await writeExamRow(row, e.id);
      } else {
        for (var i = 0; i < 5; i++) {
          row.exam_code = genCode();
          res = await writeExamRow(row, null);
          if (!res.error || res.error.code !== '23505') break;
        }
      }
      if (res.error) {
        if (r2Key) await deleteR2Object({ key: r2Key });
        throw res.error;
      }
      if (e && r2PublicUrl) {
        if (e.pdf_path && e.pdf_path.indexOf('external:') !== 0 && !isValidHttpsUrl(e.pdf_path)) {
          if (!isPdfSharedByOtherExam(e.id, e.pdf_path)) {
            await sb().storage.from(BUCKET).remove([e.pdf_path]);
          }
        } else if (e.external_pdf_url && e.external_pdf_url !== r2PublicUrl && !isPdfSharedByOtherExam(e.id, e.external_pdf_url)) {
          await deleteR2Object({ url: e.external_pdf_url });
        } else if (e.pdf_path && isValidHttpsUrl(e.pdf_path) && e.pdf_path !== r2PublicUrl && !isPdfSharedByOtherExam(e.id, e.pdf_path)) {
          await deleteR2Object({ url: e.pdf_path });
        }
      }
      closeCustomModal();
      if (warnedTargetColMissing || warnedReleaseColMissing || warnedMaxAttColMissing) {
        showToast('Saved! Run consolidated-portal-fix.sql in Supabase to enable full targeting, max attempts & manual answer-release support.', 'warning');
      } else {
        showToast(L('ok_saved'));
      }
      await load(true);
    } catch (x) {
      b.disabled = false;
      var msg = (x && x.message) ? x.message : String(x);
      setModalError('Upload / Save Error: ' + msg);
      showToast(msg, 'error');
    }
  }

  async function clone(id) {
    if (S.cloneBusy) return;
    var orig = byId(id);
    if (!orig) return;
    S.cloneBusy = true;
    try {
      showToast('Cloning PDF exam & answer key…', 'info');
      var keyRes = await resilient(function () {
        return sb().from('pdf_exam_keys').select('q_no,correct').eq('exam_id', orig.id);
      }, 2);
      if (keyRes.error) throw keyRes.error;

      var row = {
        title: String(orig.title || 'PDF Exam') + ' (Copy)',
        subject: orig.subject || null,
        grade: orig.grade || null,
        duration_min: Number(orig.duration_min || 60),
        question_count: Number(orig.question_count || 40),
        marks_per_question: Number(orig.marks_per_question || 1),
        negative_marks: Number(orig.negative_marks || 0),
        option_count: Number(orig.option_count || 4),
        exam_year_id: orig.exam_year_id || null,
        target_batches: resolvePdfExamTargets(orig),
        pdf_path: orig.pdf_path || orig.external_pdf_url || null,
        pdf_size: orig.pdf_size || 0,
        external_pdf_url: orig.external_pdf_url || null,
        review_mode: orig.review_mode || 'immediately',
        answers_released: false,
        max_attempts: orig.max_attempts === undefined ? 1 : orig.max_attempts,
        is_published: false
      };

      var insRes = null;
      for (var attempt = 0; attempt < 5; attempt++) {
        row.exam_code = genCode();
        var payload = Object.assign({}, row);
        insRes = await sb().from('pdf_exams').insert(payload).select('id').single();
        for (var cRetry = 0; cRetry < 4 && insRes.error && /target_batches|external_pdf_url|answers_released|max_attempts|column.*does not exist|schema cache/i.test(insRes.error.message || ''); cRetry++) {
          var cMsg = insRes.error.message || '';
          if (/target_batches/i.test(cMsg)) delete payload.target_batches;
          if (/external_pdf_url/i.test(cMsg)) delete payload.external_pdf_url;
          if (/answers_released/i.test(cMsg)) delete payload.answers_released;
          if (/max_attempts/i.test(cMsg)) delete payload.max_attempts;
          insRes = await sb().from('pdf_exams').insert(payload).select('id').single();
        }
        if (!insRes.error || insRes.error.code !== '23505') break;
      }
      if (!insRes || insRes.error) throw (insRes && insRes.error) || new Error('Failed to clone PDF exam.');

      var newExamId = insRes.data.id;
      var origKeys = keyRes.data || [];
      if (origKeys.length > 0) {
        var keyRows = origKeys.map(function (k) {
          return { exam_id: newExamId, q_no: k.q_no, correct: k.correct };
        });
        var kIns = await sb().from('pdf_exam_keys').upsert(keyRows, { onConflict: 'exam_id,q_no' });
        if (kIns.error) throw kIns.error;
      }

      await load(true);
      showToast('PDF exam cloned as Draft! Pick target class(es) and publish when ready.', 'success');
      edit(newExamId);
    } catch (err) {
      showToast((err && err.message) || String(err), 'error');
    } finally {
      S.cloneBusy = false;
    }
  }

  function del(id) {
    if (S.delBusy) return;
    var e = byId(id); if (!e) return;
    showConfirmDialog({ title: L('del_t'), message: L('del_m'), confirmText: L('del'), danger: true, onConfirm: async function () {
      if (S.delBusy) return;
      S.delBusy = true;
      try {
        var r = await sb().from('pdf_exams').delete().eq('id', id);
        if (r.error) { showToast(r.error.message, 'error'); return; }

        var cleanupTargets = [];
        if (e.external_pdf_url && isValidHttpsUrl(e.external_pdf_url) && !isPdfSharedByOtherExam(e.id, e.external_pdf_url)) {
          cleanupTargets.push(e.external_pdf_url);
        }
        if (e.pdf_path && isValidHttpsUrl(e.pdf_path) && cleanupTargets.indexOf(e.pdf_path) === -1 && !isPdfSharedByOtherExam(e.id, e.pdf_path)) {
          cleanupTargets.push(e.pdf_path);
        }

        var r2Deleted = false;
        var r2Warning = '';
        for (var i = 0; i < cleanupTargets.length; i++) {
          var cr = await deleteR2Object({ url: cleanupTargets[i] });
          if (cr && cr.ok && !cr.skipped) r2Deleted = true;
          else if (cr && !cr.ok && !r2Warning) r2Warning = cr.error || 'Cleanup failed';
        }

        if (!cleanupTargets.length && e.pdf_path && e.pdf_path.indexOf('external:') !== 0 && !isPdfSharedByOtherExam(e.id, e.pdf_path)) {
          if (/^exam-pdfs\/[a-zA-Z0-9._-]+$/.test(e.pdf_path)) {
            var kr = await deleteR2Object({ key: e.pdf_path });
            if (kr && kr.ok && !kr.skipped) r2Deleted = true;
          }
          await sb().storage.from(BUCKET).remove([e.pdf_path]).catch(function () {});
        }

        if (r2Warning) {
          showToast(L('ok_del') + ' (R2 cleanup warning: ' + r2Warning + ')', 'warning');
        } else if (r2Deleted) {
          showToast(L('ok_del') + ' PDF removed from R2 storage.', 'info');
        } else {
          showToast(L('ok_del'), 'info');
        }
        load(true);
      } finally {
        S.delBusy = false;
      }
    } });
  }

  /* ----- answer key ----- */
  async function key(id) {
    var r = await resilient(function () { return sb().from('pdf_exam_keys').select('q_no,correct').eq('exam_id', id); }, 2);
    if (r.error) { showToast(r.error.message, 'error'); return; }
    S.id = id; S.draft = {}; S.saved = {};
    (r.data || []).forEach(function (k) { S.draft[k.q_no] = k.correct; S.saved[k.q_no] = true; });
    S.view = 'key'; refreshAdminRoute(); scrollTopPortal();
  }
  function optCls(sel) { return 'h-11 w-11 rounded-xl border-2 font-extrabold text-sm ' + (sel ? 'bg-[#1F3D2B] border-[#1F3D2B] text-[#FBF7EC]' : 'border-slate-300 text-slate-700 hover:border-[#2F5A40]'); }
  function rowHtml(e, q) {
    var h = '<span class="w-9 shrink-0 text-sm font-extrabold text-slate-500">' + q + '</span><div class="flex flex-wrap gap-1.5">';
    for (var o = 1; o <= e.option_count; o++) h += '<button type="button" onclick="pdfx.pick(' + q + ',' + o + ')" class="' + optCls(S.draft[q] === o) + '">' + LET[o - 1] + '</button>';
    return h + '</div>';
  }
  function countKey() { return Object.keys(S.draft).length; }
  function pageKey() {
    var e = byId(S.id); if (!e) return pageList();
    var rows = '';
    for (var q = 1; q <= e.question_count; q++) rows += '<div id="kr-' + q + '" class="flex items-center gap-2 py-2 border-b border-slate-100">' + rowHtml(e, q) + '</div>';
    return '<div class="space-y-4 pb-24"><div class="flex items-center gap-3">' + btn('\u2190 ' + L('back'), "pdfx.back()") + '<div class="min-w-0"><h1 class="text-xl font-extrabold text-slate-900 truncate">' + L('key') + ' \u2013 ' + esc(e.title) + '</h1></div></div>' +
      '<div class="' + CARD + ' p-4"><div class="flex items-center justify-between gap-2 mb-2"><label class="' + LAB + ' mb-0">' + L('quick') + ' (' + letters(e.option_count) + ')</label>' + btn(L('open_pdf'), "pdfx.openPdf('" + esc(e.id) + "')") + '</div>' +
      '<div class="flex gap-2"><input id="px-quick" placeholder="ABCD\u2026" autocapitalize="characters" autocomplete="off" class="' + INP + ' font-mono" /><button type="button" onclick="pdfx.fill()" class="px-4 rounded-xl text-sm font-bold ' + BLUE + '">' + L('apply') + '</button></div>' +
      '<p class="text-[11px] text-slate-500 mt-1">' + L('quick_h') + '</p></div>' +
      '<div class="' + CARD + ' px-4 py-1">' + rows + '</div></div>' +
      '<div class="fixed bottom-0 inset-x-0 lg:left-64 z-30 bg-white/95 backdrop-blur border-t border-slate-200 p-3 flex items-center justify-between gap-3 no-print">' +
      '<span class="text-sm font-bold text-slate-700"><span id="kcount">' + countKey() + '</span>/' + e.question_count + ' ' + L('set_n') + '</span>' +
      '<button type="button" id="px-savekey" onclick="pdfx.saveKey()" class="px-5 py-2.5 rounded-xl text-sm font-bold ' + BLUE + '">' + L('save_key') + '</button></div>';
  }
  function pick(q, o) {
    var e = byId(S.id);
    if (!e) return;
    if (S.draft[q] === o) delete S.draft[q]; else S.draft[q] = o;
    var rowEl = $('kr-' + q);
    if (rowEl) rowEl.innerHTML = rowHtml(e, q);
    var kc = $('kcount');
    if (kc) kc.textContent = countKey();
  }
  function fill() {
    var e = byId(S.id), s = ($('px-quick').value || '').toUpperCase().replace(/[\s,.\-]/g, '');
    if (!e) return;
    var ok = new RegExp('^[' + letters(e.option_count) + ']+$').test(s);
    if (!ok) { showToast('Only letters ' + letters(e.option_count) + ' are allowed.', 'error'); return; }
    if (s.length !== e.question_count) { showToast('You typed ' + s.length + ' answers but the exam has ' + e.question_count + ' questions.', 'error'); return; }
    for (var q = 1; q <= s.length; q++) {
      S.draft[q] = LET.indexOf(s[q - 1]) + 1;
      var rowEl = $('kr-' + q);
      if (rowEl) rowEl.innerHTML = rowHtml(e, q);
    }
    var kc = $('kcount');
    if (kc) kc.textContent = countKey();
    showToast('Quick-filled ' + s.length + ' answers.', 'info');
  }
  async function saveKey() {
    if (S.keyBusy) return;
    var e = byId(S.id), b = $('px-savekey');
    if (!e) return;
    S.keyBusy = true;
    if (b) b.disabled = true;
    try {
      var rows = [], dels = [];
      for (var q = 1; q <= e.question_count; q++) { if (S.draft[q]) rows.push({ exam_id: e.id, q_no: q, correct: S.draft[q] }); else if (S.saved[q]) dels.push(q); }
      var r = rows.length ? await resilient(function () { return sb().from('pdf_exam_keys').upsert(rows, { onConflict: 'exam_id,q_no' }); }, 2) : { error: null };
      if (!r.error && dels.length) r = await resilient(function () { return sb().from('pdf_exam_keys').delete().eq('exam_id', e.id).in('q_no', dels); }, 2);
      if (r.error) { showToast(r.error.message, 'error'); return; }
      S.saved = {}; Object.keys(S.draft).forEach(function (k) { S.saved[k] = true; });
      showToast(L('ok_saved')); load(true);
    } finally {
      S.keyBusy = false;
      var bAfter = $('px-savekey');
      if (bAfter) bAfter.disabled = false;
    }
  }
  async function openPdf(id) {
    var e = byId(id); if (!e) return;
    var w = window.open('', '_blank');
    var directUrl = isValidHttpsUrl(e.external_pdf_url)
      ? e.external_pdf_url
      : (isValidHttpsUrl(e.pdf_path) ? e.pdf_path : '');
    if (directUrl) {
      if (w) w.location = directUrl; else showToast('Please allow pop-ups to open the PDF.', 'error');
      return;
    }
    var r = await resilient(function () { return sb().storage.from(BUCKET).createSignedUrl(e.pdf_path, 600); }, 2);
    if (r.error) { if (w) w.close(); showToast(r.error.message, 'error'); return; }
    if (w) w.location = r.data.signedUrl; else showToast('Please allow pop-ups to open the PDF.', 'error');
  }

  /* ----- publish / share ----- */
  function link(e) { return location.origin + location.pathname + '?exam=' + encodeURIComponent(e.exam_code); }
  function pub(id) {
    var e = byId(id), o = ovOf(id);
    var share = e.is_published ? '<div class="rounded-xl bg-[#FBF7EC] border border-[#E4EBDD] p-3 space-y-2">' +
      '<div><div class="' + LAB + '">' + L('link') + '</div><div class="flex gap-2"><input readonly id="px-link" value="' + esc(link(e)) + '" class="' + INP + ' text-xs" />' + btn(L('copy'), "pdfx.copy('px-link')") + '</div></div>' +
      '<div><div class="' + LAB + '">' + L('code') + '</div><div class="flex gap-2"><input readonly id="px-codev" value="' + esc(e.exam_code) + '" class="' + INP + ' font-mono tracking-widest text-lg font-extrabold" />' + btn(L('copy'), "pdfx.copy('px-codev')") + '</div></div></div>' : '';
    openCustomModal('<div class="bg-white rounded-2xl max-w-lg w-full max-h-[92vh] overflow-y-auto p-5 sm:p-6 shadow-2xl space-y-3.5">' +
      '<h3 class="text-lg font-extrabold text-slate-900">' + esc(e.title) + '</h3>' +
      (+o.keys_set < e.question_count ? '<p class="text-xs font-semibold text-rose-700 bg-rose-50 rounded-xl p-3">' + L('e_key') + '</p>' : '') + share +
      renderScheduleAndReleaseSection(e.starts_at, e.ends_at, e.review_mode, e.answers_released) +
      '<div id="px-pub-actions" class="pt-3 flex flex-wrap justify-end gap-2 border-t border-slate-100">' + btn(L('cancel'), 'closeCustomModal()') +
      (e.is_published ? btn(L('unpublish'), "pdfx.setPub('" + esc(id) + "',false)", RED) + btn(L('save'), "pdfx.setPub('" + esc(id) + "',true)", BLUE) : btn(L('publish'), "pdfx.setPub('" + esc(id) + "',true)", BLUE)) + '</div></div>');
  }
  async function setPub(id, on) {
    if (S.pubBusy) return;
    var e = byId(id); if (!e) return;
    var st = $('px-st').value, en = $('px-en').value;
    if (st && en && new Date(en) <= new Date(st)) { showToast(L('e_dates'), 'error'); return; }
    if (on && +ovOf(id).keys_set < e.question_count) { showToast(L('e_key'), 'error'); return; }
    var wasPublished = !!e.is_published;
    var rvMode = $('px-rv') ? $('px-rv').value : 'immediately';
    var relEl = $('px-rel');
    var relVal = rvMode === 'immediately' ? false : !!(relEl && relEl.checked);
    S.pubBusy = true;
    var act = $('px-pub-actions');
    if (act) Array.prototype.forEach.call(act.querySelectorAll('button'), function (b) { b.disabled = true; });
    try {
      var upd = {
        is_published: on,
        starts_at: st ? new Date(st).toISOString() : null,
        ends_at: en ? new Date(en).toISOString() : null,
        review_mode: rvMode,
        answers_released: relVal
      };
      var r = await sb().from('pdf_exams').update(upd).eq('id', id);
      if (r.error && /answers_released|column.*does not exist|schema cache/i.test(r.error.message || '')) {
        delete upd.answers_released;
        r = await sb().from('pdf_exams').update(upd).eq('id', id);
      }
      if (r.error) { showToast(r.error.message, 'error'); return; }
      var toastMsg = on ? L('ok_pub') : L('ok_unpub');
      var toastType = 'success';
      if (on && !wasPublished) {
        var histRow = {
          id: genHistoryId(),
          exam_id: String(e.id),
          exam_type: 'PDF',
          exam_name: String(e.title || 'Untitled Paper'),
          exam_year: resolvePdfExamYear(e) || null,
          published_at: new Date().toISOString(),
          status: 'Published'
        };
        var hr = await sb().from('published_exam_history').insert(histRow);
        if (hr.error && /exam_year|column.*does not exist/i.test(hr.error.message || '')) {
          var fallbackRow = Object.assign({}, histRow);
          delete fallbackRow.exam_year;
          hr = await sb().from('published_exam_history').insert(fallbackRow);
        }
        if (hr.error) {
          var hmsg = hr.error.message || 'Could not save PDF published history.';
          if (/does not exist|schema cache|relation/i.test(hmsg)) {
            S.historyMissing = true;
            toastMsg = 'Published, but run published-exam-history.sql in Supabase to enable PDF History.';
          } else {
            toastMsg = 'Published, but history save failed: ' + hmsg;
          }
          toastType = 'error';
        }
      }
      closeCustomModal();
      showToast(toastMsg, toastType);
      await load(true);
      if (on && !wasPublished) pub(id);
    } finally {
      S.pubBusy = false;
      var actAfter = $('px-pub-actions');
      if (actAfter) Array.prototype.forEach.call(actAfter.querySelectorAll('button'), function (b) { b.disabled = false; });
    }
  }
  async function toggleRelease(id) {
    if (S.relBusy) return;
    var e = byId(id); if (!e) return;
    var nextVal = !e.answers_released;
    S.relBusy = true;
    try {
      var r = await sb().from('pdf_exams').update({ answers_released: nextVal }).eq('id', id);
      if (r.error) {
        if (/answers_released|column.*does not exist|schema cache/i.test(r.error.message || '')) {
          showToast('Run consolidated-portal-fix.sql in Supabase SQL Editor to enable manual Answer Release.', 'error');
        } else {
          showToast(r.error.message || 'Could not update answer release setting.', 'error');
        }
        return;
      }
      showToast(nextVal ? L('ok_rel') : L('ok_hide'), nextVal ? 'success' : 'info');
      await load(true);
    } finally {
      S.relBusy = false;
    }
  }
  function copy(inputId) {
    var el = $(inputId); el.select();
    var done = function () { showToast(L('copied'), 'info'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(el.value).then(done, function () { document.execCommand('copy'); done(); });
    else { document.execCommand('copy'); done(); }
  }

  /* ----- results ----- */
  async function results(id) {
    if (S.resBusy) return;
    S.resBusy = true;
    try {
      var r = await resilient(function () { return sb().rpc('pdf_exam_stats', { p_exam: id }); }, 2);
      if (r.error) { showToast(r.error.message, 'error'); return; }
      S.id = id; S.stats = r.data; S.view = 'results'; refreshAdminRoute(); scrollTopPortal();
    } finally {
      S.resBusy = false;
    }
  }
  function tile(label, val) { return '<div class="' + CARD + ' p-4"><div class="text-[11px] font-bold uppercase text-slate-500">' + label + '</div><div class="text-2xl font-extrabold text-slate-900 mt-1">' + val + '</div></div>'; }
  function pageResults() {
    var e = byId(S.id), st = S.stats || { attempts: [], questions: [], in_progress: 0 }, a = st.attempts;
    var avg = a.length ? (a.reduce(function (s, x) { return s + +x.percentage; }, 0) / a.length).toFixed(1) + '%' : '\u2014';
    var top = a.length ? +a[0].score : '\u2014';
    var totalMarks = e ? (Number(e.question_count || 0) * Number(e.marks_per_question || 1)) : 0;
    var waApi = window.classproWhatsApp;
    var tbody = a.map(function (x) {
      var waBtn = '';
      if (waApi && typeof waApi.buildResultAnchorHtml === 'function') {
        waBtn = '<td class="py-2.5 px-3 text-right">' +
          waApi.buildResultAnchorHtml({
            studentId: x.student_code,
            studentName: x.name || 'Student',
            examTitle: e ? e.title : 'PDF Exam',
            score: x.score,
            totalMarks: totalMarks,
            percentage: x.percentage,
            rank: x.rank,
            totalParticipants: a.length
          }) + '</td>';
      }
      return '<tr class="border-t border-slate-100"><td class="py-2.5 px-3 font-extrabold">' + x.rank + '</td><td class="py-2.5 px-3"><div class="font-semibold">' + esc(x.name || '?') + '</div><div class="text-[11px] text-slate-500">' + esc(x.student_code || '') + '</div></td>' +
        '<td class="py-2.5 px-3 font-bold">' + +x.score + '</td><td class="py-2.5 px-3">' + +x.percentage + '%</td><td class="py-2.5 px-3 text-xs">' + x.correct_count + ' / ' + x.wrong_count + ' / ' + x.skipped_count + '</td>' +
        '<td class="py-2.5 px-3">' + mmss(x.time_taken_sec) + (x.auto_submitted ? ' <span class="text-[10px] font-bold text-amber-700">AUTO</span>' : '') + '</td>' +
        '<td class="py-2.5 px-3 ' + (x.tab_switches > 0 ? 'text-rose-600 font-bold' : 'text-slate-400') + '">' + x.tab_switches + '</td>' + waBtn + '</tr>';
    }).join('');
    var bars = st.questions.map(function (q) {
      var p = q.correct_pct, c = p == null ? 'bg-slate-300' : p < 40 ? 'bg-rose-500' : p < 70 ? 'bg-amber-500' : 'bg-emerald-500';
      return '<div class="flex items-center gap-2 text-xs"><span class="w-9 font-bold text-slate-500">Q' + q.q + '</span><div class="flex-1 h-2.5 bg-slate-100 rounded-full overflow-hidden"><div class="h-full ' + c + '" style="width:' + (p || 0) + '%"></div></div><span class="w-11 text-right font-semibold">' + (p == null ? '\u2014' : p + '%') + '</span></div>';
    }).join('');
    return '<div class="space-y-5"><div class="flex flex-wrap items-center gap-3">' + btn('\u2190 ' + L('back'), 'pdfx.back()') + '<h1 class="text-xl font-extrabold text-slate-900 flex-1 min-w-0 truncate">' + L('results') + ' \u2013 ' + esc(e.title) + '</h1>' + (a.length ? btn(L('export'), 'pdfx.csv()', BLUE) : '') + '</div>' +
      '<div class="grid grid-cols-2 lg:grid-cols-4 gap-3">' + tile(L('s_sub'), a.length) + tile(L('s_prog'), st.in_progress) + tile(L('s_avg'), avg) + tile(L('s_top'), top) + '</div>' +
      (a.length ? '<div class="' + CARD + ' overflow-x-auto"><table class="w-full text-left text-sm min-w-[680px]"><thead><tr class="bg-slate-50 text-[11px] font-bold uppercase text-slate-500"><th class="py-3 px-3">' + L('rank') + '</th><th class="py-3 px-3">' + L('student') + '</th><th class="py-3 px-3">' + L('score') + '</th><th class="py-3 px-3">%</th><th class="py-3 px-3">\u2713 / \u2717 / \u2013</th><th class="py-3 px-3">' + L('time') + '</th><th class="py-3 px-3">' + L('tabs') + '</th>' + (waApi ? '<th class="py-3 px-3 text-right">Share</th>' : '') + '</tr></thead><tbody>' + tbody + '</tbody></table></div>' +
        '<div class="' + CARD + ' p-4 space-y-2"><h3 class="font-extrabold text-slate-900 mb-1">' + L('perq') + '</h3>' + bars + '</div>'
        : '<div class="' + CARD + ' py-12 text-center text-slate-400 text-sm">' + L('noatt') + '</div>') + '</div>';
  }
  function csvCell(v) { var s = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }
  function csv() {
    var e = byId(S.id), rows = [['Rank', 'Student ID', 'Name', 'Score', 'Percentage', 'Correct', 'Wrong', 'Skipped', 'Time (sec)', 'Tab switches', 'Auto-submitted', 'Submitted at']];
    S.stats.attempts.forEach(function (x) { rows.push([x.rank, x.student_code, x.name, x.score, x.percentage, x.correct_count, x.wrong_count, x.skipped_count, x.time_taken_sec, x.tab_switches, x.auto_submitted ? 'yes' : 'no', x.submitted_at]); });
    var blob = new Blob(['\ufeff' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = (e.title.replace(/[^\w\-]+/g, '_') || 'exam') + '_results.csv'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }

  window.pdfx = {
    edit: edit, save: save, clone: clone, del: del, key: key, pick: pick, fill: fill, saveKey: saveKey, openPdf: openPdf,
    pub: pub, setPub: setPub, toggleRelease: toggleRelease, copy: copy, results: results, csv: csv,
    reload: function () { S.error = ''; S.setup = false; load(); refreshAdminRoute(); },
    back: function () { S.view = 'list'; S.id = null; load(true); refreshAdminRoute(); scrollTopPortal(); },
    ensureLoaded: function () {
      var appState = getState();
      if (!appState || !appState.currentUser || appState.currentUser.role !== 'admin') return;
      if (!S.loaded && !S.loading && !S.error) load();
    },
    getData: function () {
      return {
        exams: S.exams.slice(),
        ov: S.ov,
        attemptStats: S.attemptStats,
        history: S.history.slice(),
        historyMissing: S.historyMissing,
        historyError: S.historyError,
        loaded: S.loaded,
        loading: S.loading,
        error: S.error,
        setup: S.setup,
        view: S.view,
        id: S.id
      };
    },
    isInSubview: function () { return S.view === 'key' || S.view === 'results'; },
    resetView: function () { S.view = 'list'; S.id = null; },
    renderSubviewHtml: function () {
      if (S.view === 'key') return pageKey();
      if (S.view === 'results') return pageResults();
      return '';
    },
    renderCardHtml: renderPdfCardHtml,
    matchesYear: matchesPdfExamYear,
    resolveTargets: resolvePdfExamTargets,
    resolveYearLabel: resolvePdfExamYear,
    removeHistoryLocal: function (rowId) {
      var idStr = String(rowId || '');
      S.history = (Array.isArray(S.history) ? S.history : []).filter(function (item) {
        return String(item && item.id) !== idStr;
      });
    }
  };
})();
