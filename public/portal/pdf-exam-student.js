/* =====================================================================
   SALIDU MADUKRISHAN - PDF MCQ EXAM | STUDENT SIDE (Optimized for 200+ Concurrent Students & Supabase Free Plan)
   Optimizations implemented:
   1. Persistent Browser PDF Caching (Cache API + IndexedDB LRU fallback) -> 0 bytes Storage egress on refreshes/re-opens
   2. External CDN PDF URL support -> bypasses Supabase 5 GB/mo egress when configured
   3. Memory-bounded PDF.js Canvas window (renders currentPage ± 1, evicts canvases > ±4 pages away)
   4. LocalStorage OMR Checkpoint + Coalesced Batch Writes (pdfx_save_answers_batch) + legacy RPC fallback
   5. Targeted OMR row/progress DOM patching (avoids rebuilding all 40-100 OMR rows on every click)
   6. Throttled tab-switch batching + Jittered resilient submit (pdfx_submit_exam_safe) + offline retry queue
   ===================================================================== */
(function () {
  'use strict';
  var sb = function () { return window.__classproSb; };
  var resilient = function (fn, retries) {
    if (typeof window.__classproResilientCall === 'function') return window.__classproResilientCall(fn, retries || 3);
    return fn();
  };
  var CACHE_NAME = 'classpro-pdf-cache-v1';
  var IDB_NAME = 'classpro_pdf_cache_db';
  var IDB_STORE = 'pdfs';
  var MAX_CACHED_PDFS = 5;
  var PDFJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  var PDFJS_WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  var PDFJS_CMAP_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/cmaps/';
  var pdfjsLoadPromise = null;
  var pdfDownloadInFlight = {};
  var pdfLoadInFlight = null;
  var signedUrlCache = {};
  var preconnectedOrigins = {};

  var S = {
    exams: [], loading: false, loaded: false, lastLoadedAt: 0, listPromise: null,
    attempt: null, exam: null,
    answers: {}, flagged: {}, dirtyAnswers: {}, dirtyFlagged: {}, pendingTabDelta: 0,
    currentQ: 1, prevQ: 1, page: 1, numPages: 0, pdf: null, pdfUrl: '', pdfError: '',
    zoom: 1, zoomMode: 'fit', filter: 'all', mobileOmrOpen: false, autoNext: false,
    busy: false, starting: false, autoSubmitting: false, seconds: 0, timer: null, timerTick: null,
    review: null, reviewLoading: false, reviewError: '', result: null, message: '',
    renderSeq: 0, pageMeta: {}, pageState: {}, pageTasks: {}, visiblePages: {}, observer: null,
    zoomTimer: null, prerenderTimer: null, lastScrollerWidth: 0, scrollDir: 1, lastScrollTop: 0,
    syncState: 'saved', submitFailed: false, batchRpcMissing: false
  };
  var LETTERS = 'ABCDEF';
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
  var getState = function () { return window.__classproGetState ? window.__classproGetState() : (typeof state !== 'undefined' ? state : null); };
  var isStudent = function () { var st = getState(); return !!(st && st.currentUser && st.currentUser.role === 'student'); };
  var card = 'bg-white rounded-2xl border border-slate-200 shadow-sm';
  var primary = 'bg-[#1F3D2B] hover:bg-[#2F5A40] text-[#FBF7EC]';

  function toast(msg, type) {
    if (typeof window.showToast === 'function') showToast(msg, type || 'info');
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function isValidHttpsUrl(url) {
    if (!url) return false;
    try {
      var u = new URL(url);
      return u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'));
    } catch (_) { return false; }
  }
  function injectPreconnect(url) {
    if (!url || typeof document === 'undefined' || !document.head) return;
    try {
      var origin = new URL(url).origin;
      if (!origin || preconnectedOrigins[origin]) return;
      preconnectedOrigins[origin] = true;
      var link = document.createElement('link');
      link.rel = 'preconnect';
      link.href = origin;
      link.crossOrigin = 'anonymous';
      document.head.appendChild(link);
    } catch (_) {}
  }
  var workerPreloadPromise = null;
  function warmWorkerScript() {
    if (workerPreloadPromise) return workerPreloadPromise;
    injectPreconnect(PDFJS_WORKER_URL);
    if (typeof document !== 'undefined' && document.head) {
      try {
        if (!document.querySelector('link[rel="preload"][href="' + PDFJS_WORKER_URL + '"]')) {
          var l = document.createElement('link');
          l.rel = 'preload';
          l.as = 'script';
          l.href = PDFJS_WORKER_URL;
          l.crossOrigin = 'anonymous';
          document.head.appendChild(l);
        }
      } catch (_) {}
    }
    workerPreloadPromise = fetch(PDFJS_WORKER_URL, { mode: 'cors', credentials: 'omit' })
      .then(function () { return true; }, function () { workerPreloadPromise = null; return false; });
    return workerPreloadPromise;
  }
  function ensurePdfJs() {
    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      return Promise.resolve(window.pdfjsLib);
    }
    if (pdfjsLoadPromise) return pdfjsLoadPromise;
    injectPreconnect(PDFJS_URL);
    warmWorkerScript();
    pdfjsLoadPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = PDFJS_URL;
      s.async = true;
      s.crossOrigin = 'anonymous';
      s.onload = function () {
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
          resolve(window.pdfjsLib);
        } else {
          pdfjsLoadPromise = null;
          reject(new Error('PDF.js failed to initialize.'));
        }
      };
      s.onerror = function (err) {
        pdfjsLoadPromise = null;
        reject(err || new Error('Failed to load PDF viewer library.'));
      };
      document.head.appendChild(s);
    });
    return pdfjsLoadPromise;
  }
  var warmScheduled = false;
  function warmPdfViewer() {
    if (warmScheduled) return;
    warmScheduled = true;
    var run = function () {
      ensurePdfJs().catch(function () {});
      S.exams.forEach(function (ex) {
        var u = getDirectExamPdfUrl(ex);
        if (u) injectPreconnect(u);
      });
    };
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: 1200 });
    } else {
      setTimeout(run, 120);
    }
  }
  function getServerNow() {
    return typeof window.__classproServerNow === 'function' ? window.__classproServerNow() : Date.now();
  }
  function fmtTime(n) {
    n = Math.max(0, n | 0);
    var h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), s = n % 60;
    if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }
  function stopTimer() {
    if (S.timer) clearInterval(S.timer);
    S.timer = null;
    S.timerTick = null;
  }
  function startTimer() {
    stopTimer();
    var started = new Date(S.attempt.started_at).getTime();
    if (!isFinite(started)) started = getServerNow();
    var limit = Number(S.exam.duration_min) * 60;
    var lastUrgent = null;
    function tick() {
      if (!S.attempt || S.result) { stopTimer(); return; }
      S.seconds = Math.max(0, limit - Math.floor((getServerNow() - started) / 1000));
      var el = $('pdfx-clock');
      if (el) {
        el.textContent = fmtTime(S.seconds);
        var isUrgent = S.seconds <= 120;
        if (isUrgent !== lastUrgent) {
          lastUrgent = isUrgent;
          el.className = isUrgent
            ? 'text-base sm:text-xl font-extrabold text-rose-600 tabular-nums animate-pulse'
            : 'text-base sm:text-xl font-extrabold text-slate-900 tabular-nums';
        }
      }
      if (S.seconds <= 0) { stopTimer(); submit(true); }
    }
    S.timerTick = tick;
    tick();
    if (S.seconds > 0) {
      S.timer = setInterval(tick, 1000);
    }
  }
  function cleanupPdfViewer() {
    S.renderSeq++;
    pdfLoadInFlight = null;
    clearTimeout(S.zoomTimer); S.zoomTimer = null;
    clearTimeout(S.prerenderTimer); S.prerenderTimer = null;
    if (S.observer) { S.observer.disconnect(); S.observer = null; }
    Object.keys(S.pageTasks).forEach(function (k) {
      try { if (S.pageTasks[k] && S.pageTasks[k].cancel) S.pageTasks[k].cancel(); } catch (_) {}
    });
    Object.keys(S.pageState).forEach(function (k) {
      var c = $('pdfx-canvas-' + k);
      if (c) { c.width = 0; c.height = 0; }
    });
    if (S.pdf) {
      try { if (typeof S.pdf.destroy === 'function') S.pdf.destroy(); } catch (_) {}
      S.pdf = null;
    }
    S.pageTasks = {};
    S.pageState = {};
    S.pageMeta = {};
    S.visiblePages = {};
    S.lastScrollerWidth = 0;
    S.numPages = 0;
  }

  /* ---------- Persistent OMR LocalStorage Checkpoint & Coalesced Queue ---------- */
  function cpKey(attemptId) {
    var st = getState();
    var uid = (st && st.currentUser && st.currentUser.id) || 'anon';
    return 'classpro_pdfx_cp_v1:' + uid + ':' + (attemptId || (S.attempt && S.attempt.id) || 'none');
  }
  function saveCheckpoint() {
    if (!S.attempt || S.result) return;
    try {
      localStorage.setItem(cpKey(), JSON.stringify({
        attemptId: S.attempt.id,
        examId: S.exam ? S.exam.id : null,
        answers: S.answers,
        flagged: S.flagged,
        dirtyAnswers: S.dirtyAnswers,
        dirtyFlagged: S.dirtyFlagged,
        pendingTabDelta: S.pendingTabDelta,
        submitFailed: !!S.submitFailed,
        updatedAt: getServerNow()
      }));
    } catch (_) {}
  }
  function loadCheckpoint(attemptId) {
    try {
      var raw = localStorage.getItem(cpKey(attemptId));
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }
  function clearCheckpoint(attemptId) {
    try { localStorage.removeItem(cpKey(attemptId)); } catch (_) {}
  }

  function updateSyncPill() {
    var el = $('pdfx-sync-pill');
    if (!el) return;
    if (S.syncState === 'syncing') {
      el.textContent = 'Syncing…';
      el.className = 'hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200';
    } else if (S.syncState === 'offline') {
      el.textContent = 'Saved locally';
      el.className = 'hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200';
    } else {
      el.textContent = 'Synced';
      el.className = 'hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200';
    }
  }

  var flushTimer = null;
  var flushing = false;
  function hasDirty() {
    return Object.keys(S.dirtyAnswers).length > 0 || Object.keys(S.dirtyFlagged).length > 0 || S.pendingTabDelta > 0;
  }
  function scheduleFlush(delayMs) {
    clearTimeout(flushTimer);
    if (Object.keys(S.dirtyAnswers).length >= 5) { flushQueue(); return; }
    flushTimer = setTimeout(flushQueue, typeof delayMs === 'number' ? delayMs : 2500);
  }
  async function flushViaLegacy(aSnap, fSnap, tabDelta) {
    var client = sb();
    var ops = [];
    Object.keys(aSnap).forEach(function (q) {
      ops.push(resilient(function () {
        return client.rpc('pdfx_save_answer', { p_attempt: S.attempt.id, p_q_no: Number(q), p_choice: Number(aSnap[q]) });
      }, 2));
    });
    Object.keys(fSnap).forEach(function (q) {
      ops.push(resilient(function () {
        return client.rpc('pdfx_toggle_flag', { p_attempt: S.attempt.id, p_q_no: Number(q), p_flag: !!fSnap[q] });
      }, 2));
    });
    for (var i = 0; i < tabDelta; i++) {
      ops.push(resilient(function () {
        return client.rpc('pdfx_record_tab_switch', { p_attempt: S.attempt.id });
      }, 2));
    }
    var results = await Promise.all(ops);
    var firstErr = results.find(function (r) { return r && r.error; });
    if (firstErr) throw firstErr.error;
  }
  async function flushQueue() {
    if (!S.attempt || S.result || flushing || !hasDirty()) return;
    flushing = true;
    S.syncState = 'syncing';
    updateSyncPill();
    var aSnap = Object.assign({}, S.dirtyAnswers);
    var fSnap = Object.assign({}, S.dirtyFlagged);
    var tabSnap = S.pendingTabDelta;
    try {
      if (!S.batchRpcMissing) {
        var r = await resilient(function () {
          return sb().rpc('pdfx_save_answers_batch', {
            p_attempt: S.attempt.id,
            p_answers: Object.keys(aSnap).length ? aSnap : null,
            p_flagged: Object.keys(fSnap).length ? fSnap : null,
            p_tab_delta: tabSnap
          });
        }, 2);
        if (r && r.error) {
          if (/could not find the function|schema cache|pdfx_save_answers_batch/i.test(r.error.message || '')) {
            S.batchRpcMissing = true;
            await flushViaLegacy(aSnap, fSnap, tabSnap);
          } else {
            throw r.error;
          }
        }
      } else {
        await flushViaLegacy(aSnap, fSnap, tabSnap);
      }
      Object.keys(aSnap).forEach(function (k) { if (S.dirtyAnswers[k] === aSnap[k]) delete S.dirtyAnswers[k]; });
      Object.keys(fSnap).forEach(function (k) { if (S.dirtyFlagged[k] === fSnap[k]) delete S.dirtyFlagged[k]; });
      S.pendingTabDelta = Math.max(0, S.pendingTabDelta - tabSnap);
      S.syncState = hasDirty() ? 'syncing' : 'saved';
      saveCheckpoint();
    } catch (_) {
      S.syncState = 'offline';
      saveCheckpoint();
    } finally {
      flushing = false;
      updateSyncPill();
    }
  }

  /* ---------- Persistent Browser PDF Cache (Cache API + IndexedDB LRU) ---------- */
  function openIdb() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') return reject(new Error('No IndexedDB'));
      var req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  async function getCachedPdfBytes(cacheKey) {
    if (typeof caches !== 'undefined') {
      try {
        var cache = await caches.open(CACHE_NAME);
        var match = await cache.match(new Request('https://classpro-cache.local/' + encodeURIComponent(cacheKey)));
        if (match) {
          var ab = await match.arrayBuffer();
          if (ab && ab.byteLength > 100) return new Uint8Array(ab);
        }
        return null;
      } catch (_) {}
    }
    try {
      var db = await openIdb();
      return await new Promise(function (resolve) {
        var tx = db.transaction(IDB_STORE, 'readonly');
        var req = tx.objectStore(IDB_STORE).get(cacheKey);
        req.onsuccess = function () {
          var row = req.result;
          resolve(row && row.bytes ? new Uint8Array(row.bytes) : null);
        };
        req.onerror = function () { resolve(null); };
      });
    } catch (_) { return null; }
  }
  async function putCachedPdfBytes(cacheKey, arrayBuffer) {
    try {
      if (typeof caches !== 'undefined') {
        var cache = await caches.open(CACHE_NAME);
        var reqUrl = new Request('https://classpro-cache.local/' + encodeURIComponent(cacheKey));
        await cache.put(reqUrl, new Response(arrayBuffer, { headers: { 'Content-Type': 'application/pdf' } }));
        var keys = await cache.keys();
        if (keys.length > MAX_CACHED_PDFS) {
          for (var i = 0; i < keys.length - MAX_CACHED_PDFS; i++) await cache.delete(keys[i]);
        }
        return;
      }
    } catch (_) {}
    try {
      var db = await openIdb();
      await new Promise(function (resolve) {
        var tx = db.transaction(IDB_STORE, 'readwrite');
        var store = tx.objectStore(IDB_STORE);
        store.put({ key: cacheKey, bytes: arrayBuffer, ts: Date.now() });
        var allReq = store.getAll();
        allReq.onsuccess = function () {
          var list = (allReq.result || []).sort(function (a, b) { return a.ts - b.ts; });
          while (list.length > MAX_CACHED_PDFS) {
            var victim = list.shift();
            if (victim && victim.key !== cacheKey) store.delete(victim.key);
          }
        };
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    } catch (_) {}
  }

  function formatMb(bytes) {
    return (Math.max(0, Number(bytes || 0)) / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function setPdfLoadStatus(phase, pct, loadedBytes, totalBytes) {
    S.loadStatus = {
      phase: phase || 'loading',
      pct: (typeof pct === 'number' && isFinite(pct)) ? Math.max(0, Math.min(100, Math.round(pct))) : null,
      loaded: Number(loadedBytes || 0),
      total: Number(totalBytes || 0)
    };
    updatePdfLoadingUi();
  }
  function getPdfLoadingCopy() {
    var st = S.loadStatus || { phase: 'preparing', pct: null, loaded: 0, total: 0 };
    var title = 'Preparing question paper…';
    var sub = 'Connecting to paper server…';
    var barWidth = 14;
    if (st.phase === 'resolving') {
      title = 'Preparing question paper…';
      sub = 'Fetching secure paper link…';
      barWidth = 18;
    } else if (st.phase === 'cached') {
      title = 'Opening cached paper…';
      sub = 'Loaded instantly from browser cache';
      barWidth = 85;
    } else if (st.phase === 'downloading') {
      title = 'Downloading question paper…';
      if (st.total > 0 && st.pct !== null) {
        barWidth = Math.max(15, Math.min(90, Math.round(15 + st.pct * 0.75)));
        sub = formatMb(st.loaded) + ' / ' + formatMb(st.total) + ' (' + st.pct + '%)';
      } else if (st.loaded > 0) {
        barWidth = 55;
        sub = formatMb(st.loaded) + ' downloaded…';
      } else {
        barWidth = 24;
        sub = 'Starting PDF download…';
      }
    } else if (st.phase === 'parsing') {
      title = 'Opening PDF pages…';
      sub = st.loaded > 0 ? ('Processing ' + formatMb(st.loaded) + ' paper…') : 'Preparing document structure…';
      barWidth = 93;
    } else if (st.phase === 'rendering') {
      title = 'Rendering Page 1…';
      sub = S.numPages ? ('Preparing page 1 of ' + S.numPages + '…') : 'Drawing first page…';
      barWidth = 98;
    }
    return { title: title, sub: sub, barWidth: barWidth };
  }
  function updatePdfLoadingUi() {
    var tEl = $('pdfx-load-title');
    var bEl = $('pdfx-load-bar');
    var sEl = $('pdfx-load-sub');
    if (!tEl && !bEl && !sEl) return;
    var c = getPdfLoadingCopy();
    if (tEl) tEl.textContent = c.title;
    if (bEl) bEl.style.width = c.barWidth + '%';
    if (sEl) sEl.textContent = c.sub;
  }

  function getExamCacheKey(exam) {
    if (!exam) return 'exam:none';
    return (exam.id || 'exam') + ':' + (exam.external_pdf_url || exam.pdf_path || '');
  }
  function getDirectExamPdfUrl(exam) {
    if (!exam) return '';
    if (isValidHttpsUrl(exam.external_pdf_url)) return exam.external_pdf_url;
    if (isValidHttpsUrl(exam.pdf_path)) return exam.pdf_path;
    return '';
  }
  async function resolveExamPdfUrl(exam) {
    var direct = getDirectExamPdfUrl(exam);
    if (direct) {
      injectPreconnect(direct);
      return direct;
    }
    var path = exam && exam.pdf_path;
    if (!path) throw new Error('Exam PDF path is missing.');
    var cached = signedUrlCache[path];
    if (cached && cached.expiresAt > Date.now() && cached.url) {
      injectPreconnect(cached.url);
      return cached.url;
    }
    var signed = await resilient(function () { return sb().storage.from('exam-pdfs').createSignedUrl(path, 3600); }, 2);
    if (signed.error) throw signed.error;
    var url = signed.data.signedUrl;
    signedUrlCache[path] = { url: url, expiresAt: Date.now() + 45 * 60 * 1000 };
    injectPreconnect(url);
    return url;
  }
  function isExamAvailable(e) {
    if (!e) return false;
    var now = getServerNow();
    var upcoming = e.starts_at && now < new Date(e.starts_at).getTime();
    var closed = e.ends_at && now > new Date(e.ends_at).getTime();
    return !upcoming && !closed;
  }
  async function readResponseWithProgress(resp, knownTotal, reportProgress) {
    if (!resp.body || typeof resp.body.getReader !== 'function') {
      var ab = await resp.arrayBuffer();
      if (reportProgress) reportProgress(ab.byteLength, knownTotal || ab.byteLength);
      return new Uint8Array(ab);
    }
    var reader = resp.body.getReader();
    var chunks = [];
    var loaded = 0;
    var lastReportAt = 0;
    if (reportProgress) reportProgress(0, knownTotal);
    for (;;) {
      var step = await reader.read();
      if (step.done) break;
      if (step.value && step.value.byteLength) {
        chunks.push(step.value);
        loaded += step.value.byteLength;
        var now = Date.now();
        if (reportProgress && (now - lastReportAt >= 80)) {
          lastReportAt = now;
          reportProgress(loaded, knownTotal);
        }
      }
    }
    if (reportProgress) reportProgress(loaded, knownTotal || loaded);
    if (chunks.length === 1) return chunks[0];
    var out = new Uint8Array(loaded);
    var offset = 0;
    for (var i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].byteLength;
    }
    return out;
  }
  function downloadPdfBytesDeduped(exam, cacheKey, reportProgress) {
    if (pdfDownloadInFlight[cacheKey]) return pdfDownloadInFlight[cacheKey];
    var targetExamId = exam && exam.id;
    pdfDownloadInFlight[cacheKey] = (async function () {
      if (reportProgress && S.exam && S.exam.id === targetExamId) {
        setPdfLoadStatus('resolving', 10, 0, Number((exam && exam.pdf_size) || 0));
      }
      var downloadUrl = await resolveExamPdfUrl(exam);
      if (exam === S.exam || (S.exam && S.exam.id === targetExamId)) S.pdfUrl = downloadUrl;
      var lastErr;
      for (var attempt = 0; attempt < 2; attempt++) {
        var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var tid = ctrl ? setTimeout(function () { ctrl.abort(); }, 45000) : null;
        try {
          var resp = await fetch(downloadUrl, {
            mode: 'cors',
            credentials: 'omit',
            signal: ctrl ? ctrl.signal : undefined
          });
          if (tid) clearTimeout(tid);
          if (!resp.ok) {
            if ((resp.status === 401 || resp.status === 403) && exam && exam.pdf_path) {
              delete signedUrlCache[exam.pdf_path];
            }
            var httpErr = new Error('HTTP ' + resp.status);
            httpErr.httpStatus = resp.status;
            throw httpErr;
          }
          var hdrLen = Number(resp.headers && resp.headers.get && resp.headers.get('content-length')) || 0;
          var knownTotal = hdrLen > 0 ? hdrLen : Number((exam && exam.pdf_size) || 0);
          var bytes = await readResponseWithProgress(resp, knownTotal, function (loaded, total) {
            if (S.exam && S.exam.id === targetExamId) {
              var pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null;
              setPdfLoadStatus('downloading', pct, loaded, total);
            }
          });
          if (!bytes || bytes.byteLength < 100) throw new Error('Downloaded PDF file appears empty.');
          // Cache asynchronously on a separate buffer copy so PDF.js worker transfer doesn't race with Cache API write
          var cacheCopy = bytes.slice().buffer;
          putCachedPdfBytes(cacheKey, cacheCopy).catch(function () {});
          return bytes;
        } catch (err) {
          if (tid) clearTimeout(tid);
          lastErr = err;
          var st = err && err.httpStatus;
          var nonRetryableHttp = st === 400 || st === 401 || st === 403 || st === 404 || st === 410 || st === 429;
          var isTimeoutAbort = err && err.name === 'AbortError';
          if (attempt === 1 || nonRetryableHttp || isTimeoutAbort || (S.exam && targetExamId && S.exam.id !== targetExamId)) break;
          await sleep(1200);
        }
      }
      throw lastErr || new Error('Failed to download PDF.');
    })().finally(function () {
      delete pdfDownloadInFlight[cacheKey];
    });
    return pdfDownloadInFlight[cacheKey];
  }
  async function getCachedOrDownloadPdfBytes(exam, cacheKey, reportProgress) {
    if (pdfDownloadInFlight[cacheKey]) {
      var sharedBytes = await pdfDownloadInFlight[cacheKey];
      if (sharedBytes && sharedBytes.byteLength > 100) return sharedBytes;
      var postCache = await getCachedPdfBytes(cacheKey);
      if (postCache) return postCache;
    }
    var cached = await getCachedPdfBytes(cacheKey);
    if (cached) {
      if (reportProgress) setPdfLoadStatus('cached', 85, cached.byteLength, cached.byteLength);
      return cached;
    }
    return await downloadPdfBytesDeduped(exam, cacheKey, reportProgress);
  }
  function prefetchExamPdf(examOrId) {
    var exam = typeof examOrId === 'string'
      ? S.exams.find(function (x) { return x.id === examOrId; })
      : examOrId;
    if (!exam || !isExamAvailable(exam)) return Promise.resolve(false);
    ensurePdfJs().catch(function () {});
    var cacheKey = getExamCacheKey(exam);
    if (pdfDownloadInFlight[cacheKey]) {
      return pdfDownloadInFlight[cacheKey].then(function () { return true; }, function () { return false; });
    }
    return getCachedPdfBytes(cacheKey).then(function (existing) {
      if (existing) return true;
      return downloadPdfBytesDeduped(exam, cacheKey, false).then(function () { return true; }, function () { return false; });
    });
  }

  /* ---------- Exam List & Start ---------- */
  function resolveStudentYearId(user, examYears) {
    var yrId = user && user.examYearId ? String(user.examYearId).trim() : '';
    if (!yrId && user && user.batch && Array.isArray(examYears) && examYears.length) {
      var norm = String(user.batch).trim().toLowerCase();
      var found = examYears.find(function (y) {
        return (String(y.year) + ' a/l') === norm || String(y.year).toLowerCase() === norm;
      });
      if (found && found.id) yrId = String(found.id).trim();
    }
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(yrId) ? yrId : '';
  }

  function getPdfAttemptMeta(e) {
    var maxAtt = (!e || e.max_attempts === undefined) ? 1 : (e.max_attempts === null ? null : Number(e.max_attempts));
    var used = Math.max(0, Number((e && e.attempts_used) || 0));
    var inProg = !!(e && e.has_in_progress);
    var exhausted = maxAtt !== null && used >= maxAtt && !inProg;
    var remaining = maxAtt === null ? null : Math.max(0, maxAtt - used);
    return {
      maxAttempts: maxAtt,
      used: used,
      inProgress: inProg,
      remaining: remaining,
      exhausted: exhausted
    };
  }

  function isExamExhausted(e) {
    return getPdfAttemptMeta(e).exhausted;
  }

  function examListSignature(list) {
    return (Array.isArray(list) ? list : []).map(function (e) {
      return [
        e.id, e.title, e.duration_min, e.question_count,
        e.starts_at || '', e.ends_at || '', e.review_mode || '',
        e.answers_released ? '1' : '0',
        e.max_attempts == null ? '' : String(e.max_attempts),
        e.attempts_used || 0,
        e.has_in_progress ? '1' : '0'
      ].join(':');
    }).join('|');
  }

  async function loadExams(silent) {
    if (S.listPromise) return S.listPromise;
    var isSilent = !!silent;
    var prevSig = examListSignature(S.exams);
    if (!isSilent) {
      S.loading = true;
      S.message = '';
      render();
    } else {
      S.loading = true;
      S.message = '';
    }
    S.listPromise = (async function () {
      try {
        var clockSyncPromise = (typeof window.__classproEnsureServerClock === 'function')
          ? window.__classproEnsureServerClock().catch(function () { return false; })
          : Promise.resolve(false);
        var st = getState();
        var user = st && st.currentUser;
        var examYears = (st && st.data && st.data.examYears) || [];
        var studentYearId = resolveStudentYearId(user, examYears);

        var listPair = await Promise.all([
          resilient(function () {
            return sb().rpc('pdfx_list_student_exams');
          }, 2),
          clockSyncPromise
        ]);
        var r = listPair[0];

        if (r && r.error && /could not find the function|schema cache|pdfx_list_student_exams/i.test(r.error.message || '')) {
          var activeCols = ['id', 'title', 'subject', 'grade', 'duration_min', 'question_count', 'marks_per_question', 'negative_marks', 'option_count', 'exam_year_id', 'target_batches', 'exam_code', 'pdf_path', 'pdf_size', 'external_pdf_url', 'starts_at', 'ends_at', 'is_published', 'review_mode', 'answers_released', 'max_attempts', 'created_at'];
          var runQuery = function () {
            var q = sb().from('pdf_exams').select(activeCols.join(',')).eq('is_published', true);
            if (studentYearId) {
              q = q.or('exam_year_id.eq.' + studentYearId + ',exam_year_id.is.null');
            }
            return q.order('created_at', { ascending: false });
          };
          var pair = await Promise.all([
            resilient(runQuery, 2),
            resilient(function () { return sb().from('pdf_attempts').select('exam_id,submitted_at'); }, 2)
              .then(function (x) { return x; }, function () { return { data: [] }; })
          ]);
          r = pair[0];
          for (var retry = 0; retry < 4 && r.error && /target_batches|external_pdf_url|answers_released|max_attempts|column.*does not exist|schema cache/i.test(r.error.message || ''); retry++) {
            var msg = r.error.message || '';
            if (/target_batches/i.test(msg)) activeCols = activeCols.filter(function (c) { return c !== 'target_batches'; });
            if (/external_pdf_url/i.test(msg)) activeCols = activeCols.filter(function (c) { return c !== 'external_pdf_url'; });
            if (/answers_released/i.test(msg)) activeCols = activeCols.filter(function (c) { return c !== 'answers_released'; });
            if (/max_attempts/i.test(msg)) activeCols = activeCols.filter(function (c) { return c !== 'max_attempts'; });
            r = await resilient(runQuery, 2);
          }
          if (!r.error && Array.isArray(r.data)) {
            var attRows = (pair[1] && Array.isArray(pair[1].data)) ? pair[1].data : [];
            var counts = {};
            attRows.forEach(function (a) {
              if (!a || !a.exam_id) return;
              if (!counts[a.exam_id]) counts[a.exam_id] = { used: 0, inProg: false };
              if (a.submitted_at) counts[a.exam_id].used += 1;
              else counts[a.exam_id].inProg = true;
            });
            r.data = r.data.map(function (ex) {
              var c = counts[ex.id] || { used: 0, inProg: false };
              return Object.assign({}, ex, {
                max_attempts: ex.max_attempts === undefined ? 1 : ex.max_attempts,
                attempts_used: c.used,
                has_in_progress: c.inProg
              });
            });
          }
        }
        if (r.error) {
          S.message = r.error.message;
          if (!S.loaded) S.exams = [];
        } else {
          S.message = '';
          var raw = Array.isArray(r.data) ? r.data : [];
          if (user && typeof window.canStudentMatchExamTargets === 'function') {
            S.exams = raw.filter(function (ex) {
              return window.canStudentMatchExamTargets(user, ex.target_batches, examYears, ex.exam_year_id, true);
            });
          } else {
            S.exams = raw;
          }
          S.loaded = true;
          S.lastLoadedAt = Date.now();
          if (S.exams.some(function (ex) { return isExamAvailable(ex) && !isExamExhausted(ex); })) {
            warmPdfViewer();
          }
        }
      } catch (err) {
        S.message = (err && err.message) || String(err);
        if (!S.loaded) S.exams = [];
      } finally {
        S.loading = false;
        S.listPromise = null;
      }
      var stAfter = getState();
      var nextSig = examListSignature(S.exams);
      var shouldRender = !isSilent || (silent !== 'bootstrap' && isStudent() && stAfter && (stAfter.activeRoute === 'available-exams' || stAfter.activeRoute === 'dashboard') && !S.attempt && !S.result && (nextSig !== prevSig || S.message));
      if (shouldRender) {
        render();
      }
      return S.exams;
    })();
    return S.listPromise;
  }

  function listPage() {
    if (S.loading) {
      return '<div class="space-y-5"><div><h1 class="text-2xl font-extrabold text-slate-900">PDF MCQ Exams</h1><p class="text-sm text-slate-500 mt-1">Published question papers assigned to your exam year & institute.</p></div>' +
        '<div class="' + card + ' p-10 text-center text-slate-400">Loading…</div></div>';
    }
    var now = getServerNow();
    var availableExams = S.exams.filter(function (e) { return !isExamExhausted(e); });
    var cards = availableExams.map(function (e) {
      var upcoming = e.starts_at && now < new Date(e.starts_at).getTime();
      var closed = e.ends_at && now > new Date(e.ends_at).getTime();
      var status = upcoming ? 'Not started' : closed ? 'Closed' : 'Available';
      var disabled = upcoming || closed;
      var attMeta = getPdfAttemptMeta(e);
      var targets = Array.isArray(e.target_batches) && e.target_batches.length ? e.target_batches : [];
      var badgesHtml = (targets.length && window.renderExamTargetBadgesHtml)
        ? '<div class="flex flex-wrap gap-1.5">' + window.renderExamTargetBadgesHtml(targets) + '</div>'
        : '';
      var schedParts = [];
      if (e.starts_at) schedParts.push('Opens: ' + esc(new Date(e.starts_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })));
      if (e.ends_at) schedParts.push('Deadline: ' + esc(new Date(e.ends_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })));
      var schedHtml = schedParts.length
        ? '<div class="text-xs font-semibold text-slate-600 bg-slate-50 border border-slate-100 rounded-xl px-3 py-2 flex flex-wrap gap-x-3 gap-y-1">' + schedParts.map(function (p) { return '<span>' + p + '</span>'; }).join('') + '</div>'
        : '';
      var attText = attMeta.maxAttempts === null
        ? (attMeta.used > 0 ? (attMeta.used + (attMeta.used === 1 ? ' attempt used' : ' attempts used') + ' · Unlimited') : 'Unlimited attempts')
        : (attMeta.used + ' of ' + attMeta.maxAttempts + (attMeta.maxAttempts === 1 ? ' attempt used' : ' attempts used'));
      var btnLabel = disabled ? status
        : (attMeta.inProgress ? 'Continue Exam'
          : (attMeta.used > 0 ? ('Retake Exam (' + (attMeta.remaining === null ? 'Unlimited' : attMeta.remaining + ' left') + ')') : 'Start Exam'));
      return '<article class="' + card + ' p-5 flex flex-col gap-4">' +
        '<div class="flex items-start justify-between gap-3"><div><h2 class="font-extrabold text-slate-900 text-lg">' + esc(e.title) + '</h2><p class="text-sm text-slate-500 mt-1">' + esc([e.subject, e.grade].filter(Boolean).join(' · ')) + '</p></div>' +
        '<span class="text-xs font-bold px-3 py-1 rounded-full ' + (disabled ? 'bg-amber-50 text-amber-700' : (attMeta.inProgress ? 'bg-[#F1E2BE] text-[#1F3D2B]' : 'bg-emerald-50 text-emerald-700')) + '">' + (attMeta.inProgress && !disabled ? 'In Progress' : status) + '</span></div>' +
        badgesHtml +
        schedHtml +
        '<div class="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-center"><div><b class="block text-slate-900">' + e.duration_min + '</b><small class="text-slate-500">Minutes</small></div><div><b class="block text-slate-900">' + e.question_count + '</b><small class="text-slate-500">Questions</small></div><div><b class="block text-slate-900">' + (Number(e.question_count) * Number(e.marks_per_question)) + '</b><small class="text-slate-500">Total marks</small></div></div>' +
        '<div class="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-600 bg-slate-50 border border-slate-100 rounded-xl px-3 py-2"><span>Attempts</span><span class="font-bold text-[#1F3D2B]">' + esc(attText) + '</span></div>' +
        (+e.negative_marks > 0 ? '<div class="text-xs font-semibold text-amber-700 bg-amber-50 rounded-xl px-3 py-2">Negative marking: −' + +e.negative_marks + ' mark(s) per wrong answer</div>' : '') +
        '<button type="button" ' + (disabled ? 'disabled' : '') + ' onpointerenter="pdfxStudent.prefetch(\'' + esc(e.id) + '\')" onfocus="pdfxStudent.prefetch(\'' + esc(e.id) + '\')" onclick="pdfxStudent.start(\'' + esc(e.id) + '\', this)" class="w-full rounded-xl px-4 py-3 text-sm font-bold ' + (disabled ? 'bg-slate-200 text-slate-500' : primary) + '">' + btnLabel + '</button></article>';
    }).join('');
    return '<div class="space-y-5"><div><h1 class="text-2xl font-extrabold text-slate-900">PDF MCQ Exams</h1><p class="text-sm text-slate-500 mt-1">Published question papers assigned to your exam year & institute.</p></div>' +
      (S.message ? '<div class="rounded-xl border border-rose-200 bg-rose-50 text-rose-700 p-4 text-sm">' + esc(S.message) + '</div>' : '') +
      (cards ? '<div class="grid gap-4 md:grid-cols-2">' + cards + '</div>' : '<div class="' + card + ' p-10 text-center text-slate-500">No available PDF exams remaining for you right now.</div>') + '</div>';
  }

  async function start(id, btnEl) {
    if (S.starting || S.busy) return;
    var preMeta = S.exams.find(function (x) { return x.id === id; });
    if (preMeta && isExamExhausted(preMeta)) {
      toast('You have already used all allowed attempts for this exam.', 'error');
      return;
    }
    S.starting = true;
    var origBtnHtml = '';
    if (btnEl && btnEl.tagName === 'BUTTON') {
      origBtnHtml = btnEl.innerHTML;
      btnEl.disabled = true;
      btnEl.innerHTML = '<span class="inline-flex items-center justify-center gap-2"><span class="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin inline-block"></span> Opening Exam…</span>';
    }
    try {
      // Kick off PDF.js loading AND PDF fetch/cache lookup immediately in parallel with pdfx_start_exam RPC
      var prePdfPromise = null;
      ensurePdfJs().catch(function () {});
      if (preMeta && isExamAvailable(preMeta)) {
        var preDirect = getDirectExamPdfUrl(preMeta);
        if (preDirect) injectPreconnect(preDirect);
        var preKey = getExamCacheKey(preMeta);
        prePdfPromise = getCachedOrDownloadPdfBytes(preMeta, preKey, false).catch(function () { return null; });
      }
      var t0 = Date.now();
      var r = await resilient(function () { t0 = Date.now(); return sb().rpc('pdfx_start_exam', { p_exam: id }); }, 3);
      var t1 = Date.now();
      if (r.error) throw r.error;
      var data = r.data;
      if (data && data.server_now && typeof window.__classproSyncServerClock === 'function') {
        window.__classproSyncServerClock(data.server_now, t0, t1);
      } else if (typeof window.__classproEnsureServerClock === 'function' && !(typeof window.__classproHasServerClock === 'function' && window.__classproHasServerClock())) {
        // Sync clock in background so it never stalls first-page PDF load
        window.__classproEnsureServerClock().catch(function () {});
      }
      cleanupPdfViewer();
      if (data.submitted_at) {
        clearCheckpoint(data.attempt_id);
        var listMetaSub = S.exams.find(function (x) { return x.id === id; });
        var subExam = Object.assign({}, listMetaSub || {}, data.exam || {});
        var relSub = typeof data.results_released === 'boolean' ? data.results_released : canShowReviewNow(subExam);
        S.attempt = { id: data.attempt_id, started_at: data.started_at };
        S.exam = subExam; S.answers = data.answers || {}; S.flagged = data.flagged || {};
        S.dirtyAnswers = {}; S.dirtyFlagged = {}; S.pendingTabDelta = 0; S.submitFailed = false;
        S.review = null; S.reviewLoading = false; S.reviewError = ''; S.autoSubmitting = false;
        S.result = {
          attempt_id: data.attempt_id,
          exam_id: subExam.id || id,
          submitted_at: data.submitted_at,
          results_released: relSub,
          is_pending: !relSub,
          score: relSub ? data.score : null,
          correct_count: relSub ? data.correct_count : null,
          wrong_count: relSub ? data.wrong_count : null,
          skipped_count: relSub ? data.skipped_count : null,
          percentage: relSub ? data.percentage : null,
          auto_submitted: data.auto_submitted
        };
        if (typeof window.__classproRefreshStudentPdfResults === 'function') {
          window.__classproRefreshStudentPdfResults(true);
        }
        render(); return;
      }
      var listMeta = S.exams.find(function (x) { return x.id === id; });
      S.attempt = { id: data.attempt_id, started_at: data.started_at };
      S.exam = Object.assign({}, listMeta || {}, data.exam || {});
      var cp = loadCheckpoint(data.attempt_id);
      S.answers = Object.assign({}, data.answers || {}, (cp && cp.answers) || {});
      S.flagged = Object.assign({}, data.flagged || {}, (cp && cp.flagged) || {});
      S.dirtyAnswers = (cp && cp.dirtyAnswers) || {};
      S.dirtyFlagged = (cp && cp.dirtyFlagged) || {};
      S.pendingTabDelta = (cp && cp.pendingTabDelta) || 0;
      S.submitFailed = !!(cp && cp.submitFailed);
      S.syncState = hasDirty() ? 'offline' : 'saved';

      S.pdfUrl = '';
      S.pdf = null; S.pdfError = ''; S.result = null; S.review = null; S.reviewLoading = false; S.reviewError = ''; S.autoSubmitting = false;
      S.page = 1; S.currentQ = 1; S.prevQ = 1; S.zoom = 1; S.zoomMode = 'fit'; S.filter = 'all'; S.mobileOmrOpen = false;
      S.loadStatus = { phase: 'preparing', pct: 12, loaded: 0, total: Number(S.exam.pdf_size || 0) };
      saveCheckpoint();
      render();
      startTimer();
      if (S.seconds > 0) {
        await loadPdf(prePdfPromise);
      }
      if (S.seconds > 0 && hasDirty()) scheduleFlush(400);
    } catch (e) {
      if (btnEl && btnEl.isConnected && !S.attempt && origBtnHtml) {
        btnEl.disabled = false;
        btnEl.innerHTML = origBtnHtml;
      }
      toast(e.message || String(e), 'error');
    } finally {
      S.starting = false;
      if (btnEl && btnEl.isConnected && !S.attempt && origBtnHtml) {
        btnEl.disabled = false;
        btnEl.innerHTML = origBtnHtml;
      }
    }
  }

  /* ---------- Persistent Cached & Deduplicated PDF Viewer ---------- */
  async function loadPdf(prePdfPromise) {
    var seq = S.renderSeq;
    if (pdfLoadInFlight && pdfLoadInFlight.seq === seq) {
      return pdfLoadInFlight.promise;
    }
    var run = (async function () {
      try {
        var cacheKey = getExamCacheKey(S.exam);
        setPdfLoadStatus('downloading', 15, 0, Number((S.exam && S.exam.pdf_size) || 0));
        var bytesPromise = prePdfPromise
          ? prePdfPromise.then(function (b) { return (b && b.byteLength > 100) ? b : getCachedOrDownloadPdfBytes(S.exam, cacheKey, true); })
          : getCachedOrDownloadPdfBytes(S.exam, cacheKey, true);
        var results = await Promise.all([
          ensurePdfJs(),
          bytesPromise
        ]);
        if (seq !== S.renderSeq) return;
        var pdfjs = results[0];
        var pdfBytes = results[1];
        if (!pdfBytes || pdfBytes.byteLength < 100) throw new Error('Could not download PDF.');
        setPdfLoadStatus('parsing', 92, pdfBytes.byteLength, pdfBytes.byteLength);
        if (S.pdf) {
          try { if (typeof S.pdf.destroy === 'function') S.pdf.destroy(); } catch (_) {}
          S.pdf = null;
        }
        var doc = await pdfjs.getDocument({
          data: pdfBytes,
          cMapUrl: PDFJS_CMAP_URL,
          cMapPacked: true
        }).promise;

        if (seq !== S.renderSeq) {
          try { if (doc && typeof doc.destroy === 'function') doc.destroy(); } catch (_) {}
          return;
        }
        S.pdf = doc;
        S.numPages = doc.numPages;
        S.pdfError = '';
        setPdfLoadStatus('rendering', 98, pdfBytes.byteLength, pdfBytes.byteLength);
        await buildPdfPages(seq);
      } catch (e) {
        if (seq !== S.renderSeq) return;
        S.pdfError = (e && e.message) || String(e);
        var host = $('pdfx-pages-host');
        if (host) {
          host.innerHTML = '<div class="p-8 text-center text-rose-700 text-sm bg-white rounded-2xl border border-rose-200 max-w-lg mx-auto space-y-3">' +
            '<div>PDF could not be displayed. ' + esc(S.pdfError) + '</div>' +
            '<button type="button" onclick="pdfxStudent.retryPdf()" class="px-4 py-2 rounded-xl bg-[#1F3D2B] text-[#FBF7EC] text-xs font-bold">Retry Download</button>' +
          '</div>';
        }
      } finally {
        if (pdfLoadInFlight && pdfLoadInFlight.seq === seq) {
          pdfLoadInFlight = null;
        }
      }
    })();
    pdfLoadInFlight = { seq: seq, promise: run };
    return run;
  }

  function getMaxCanvasScale() {
    return (typeof window !== 'undefined' && window.innerWidth < 768) ? 1.5 : 1.75;
  }

  function calcScale(baseWidth) {
    var scroller = $('pdfx-pdf-scroll');
    var padX = (typeof window !== 'undefined' && window.innerWidth >= 640) ? 40 : 16;
    if (scroller && typeof window.getComputedStyle === 'function') {
      var cs = window.getComputedStyle(scroller);
      var computedPad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      if (computedPad > 0) padX = computedPad;
    }
    var avail = scroller ? Math.max(240, scroller.clientWidth - padX) : 680;
    var fitScale = avail / baseWidth;
    if (S.zoomMode === 'fit') return Math.max(0.25, Math.min(1.75, fitScale));
    return Math.max(0.35, Math.min(2.2, fitScale * S.zoom));
  }

  function cancelPageRender(pageNum) {
    var k = String(pageNum);
    var task = S.pageTasks[k];
    if (task && typeof task.cancel === 'function') {
      try { task.cancel(); } catch (_) {}
    }
    delete S.pageTasks[k];
    if (S.pageState[k] === 'rendering') {
      S.pageState[k] = 'idle';
    }
  }

  function getKeepRadius() {
    return (typeof window !== 'undefined' && window.innerWidth < 768) ? 3 : 4;
  }

  function evictDistantPages(centerPage) {
    var keepRadius = getKeepRadius();
    Object.keys(S.pageState).forEach(function (k) {
      var pn = Number(k);
      if (Math.abs(pn - centerPage) > keepRadius && !S.visiblePages[pn] && (S.pageState[k] === 'done' || S.pageState[k] === 'rendering')) {
        cancelPageRender(pn);
        var c = $('pdfx-canvas-' + pn);
        if (c) { c.width = 0; c.height = 0; }
        S.pageState[k] = 'evicted';
      }
    });
  }

  function prerenderAdjacent(centerPage, seq) {
    clearTimeout(S.prerenderTimer);
    if (!S.pdf || seq !== S.renderSeq) return;
    var dir = S.scrollDir === -1 ? -1 : 1;
    var rawOrder = [centerPage + dir, centerPage + dir * 2, centerPage - dir];
    var queue = [];
    for (var i = 0; i < rawOrder.length; i++) {
      var p = rawOrder[i];
      if (p < 1 || p > S.numPages) continue;
      if (S.pageState[p] === 'done' || S.pageState[p] === 'rendering') continue;
      if (queue.indexOf(p) === -1) queue.push(p);
    }
    if (!queue.length) return;
    S.prerenderTimer = setTimeout(async function () {
      for (var j = 0; j < queue.length; j++) {
        if (!S.pdf || seq !== S.renderSeq) return;
        var pn = queue[j];
        if (Math.abs(pn - S.page) > 2 && !S.visiblePages[pn]) continue;
        if (S.pageState[pn] === 'done' || S.pageState[pn] === 'rendering') continue;
        await renderPdfPage(pn, seq, true);
      }
    }, 120);
  }

  function previewZoomCssScale(skipScrollRestore) {
    if (!S.numPages) return;
    var scroller = $('pdfx-pdf-scroll');
    var ratio = (!skipScrollRestore && scroller && scroller.scrollHeight > 0) ? (scroller.scrollTop / scroller.scrollHeight) : 0;
    var fallbackMeta = S.pageMeta[S.page || 1] || S.pageMeta[1];
    if (!fallbackMeta) return;
    var anyChanged = false;
    for (var p = 1; p <= S.numPages; p++) {
      var meta = S.pageMeta[p] || fallbackMeta;
      var sc = calcScale(meta.width);
      var w = Math.floor(meta.width * sc) + 'px', h = Math.floor(meta.height * sc) + 'px';
      var wrap = $('pdfx-page-wrap-' + p);
      var canvas = $('pdfx-canvas-' + p);
      if (wrap) {
        if (wrap.style.width !== w) { wrap.style.width = w; anyChanged = true; }
        if (wrap.style.minHeight !== h) { wrap.style.minHeight = h; anyChanged = true; }
      }
      if (canvas) {
        if (canvas.style.width !== w) { canvas.style.width = w; anyChanged = true; }
        if (canvas.style.height !== h) { canvas.style.height = h; anyChanged = true; }
      }
    }
    if (!skipScrollRestore && anyChanged && scroller && ratio > 0) {
      scroller.scrollTop = Math.round(ratio * scroller.scrollHeight);
    }
  }

  async function rerenderVisiblePages() {
    if (!S.attempt || S.result || !S.pdf) return;
    clearTimeout(S.prerenderTimer);
    S.renderSeq++;
    var seq = S.renderSeq;
    Object.keys(S.pageTasks).forEach(function (k) {
      cancelPageRender(k);
    });
    Object.keys(S.pageState).forEach(function (k) {
      if (S.pageState[k] !== 'evicted') S.pageState[k] = 'idle';
    });
    previewZoomCssScale();
    updatePageIndicator();
    var center = S.page || 1;
    await renderPdfPage(center, seq, false);
    if (seq !== S.renderSeq) return;
    Object.keys(S.visiblePages).forEach(function (k) {
      var pn = Number(k);
      if (pn !== center && S.visiblePages[k]) renderPdfPage(pn, seq, false);
    });
    prerenderAdjacent(center, seq);
  }

  function scheduleZoomRerender(delayMs) {
    clearTimeout(S.zoomTimer);
    S.zoomTimer = setTimeout(function () {
      S.zoomTimer = null;
      rerenderVisiblePages();
    }, typeof delayMs === 'number' ? delayMs : 250);
  }

  function updateZoomLabelOnly() {
    var ztxt = S.zoomMode === 'fit' ? 'Fit' : Math.round(S.zoom * 100) + '%';
    var z = $('pdfx-zoom-label');
    if (z && z.textContent !== ztxt) z.textContent = ztxt;
    var zm = $('pdfx-zoom-label-mob');
    if (zm && zm.textContent !== ztxt) zm.textContent = ztxt;
  }

  function attachPdfGestures() {
    var scroller = $('pdfx-pdf-scroll');
    if (!scroller) return;
    S.lastScrollerWidth = scroller.clientWidth;
    S.lastScrollTop = scroller.scrollTop;
    if (scroller.dataset.gesturesBound === '1') return;
    scroller.dataset.gesturesBound = '1';

    scroller.addEventListener('scroll', function () {
      var st = scroller.scrollTop;
      var delta = st - S.lastScrollTop;
      if (delta > 2) S.scrollDir = 1;
      else if (delta < -2) S.scrollDir = -1;
      S.lastScrollTop = st;
    }, { passive: true });

    var pinch = {
      active: false,
      startDist: 0,
      startZoom: 1,
      visualScale: 1,
      scrollerLeft: 0,
      scrollerTop: 0,
      hostOffsetX: 0,
      hostOffsetY: 0,
      startScrollLeft: 0,
      startScrollTop: 0,
      localX: 0,
      localY: 0,
      curMidX: 0,
      curMidY: 0,
      raf: 0
    };
    function touchDist(t0, t1) {
      var dx = t0.clientX - t1.clientX, dy = t0.clientY - t1.clientY;
      return Math.sqrt(dx * dx + dy * dy);
    }
    scroller.addEventListener('touchstart', function (ev) {
      if (!S.pdf || ev.touches.length !== 2) return;
      var host = $('pdfx-pages-host');
      if (!host) return;
      clearTimeout(S.zoomTimer);
      S.zoomTimer = null;
      clearTimeout(S.prerenderTimer);

      var scrollerRect = scroller.getBoundingClientRect();
      var hostRect = host.getBoundingClientRect();
      var midX = (ev.touches[0].clientX + ev.touches[1].clientX) * 0.5 - scrollerRect.left;
      var midY = (ev.touches[0].clientY + ev.touches[1].clientY) * 0.5 - scrollerRect.top;

      pinch.active = true;
      pinch.startDist = Math.max(10, touchDist(ev.touches[0], ev.touches[1]));
      pinch.startZoom = (S.zoomMode === 'fit') ? 1 : S.zoom;
      pinch.visualScale = 1;
      pinch.scrollerLeft = scrollerRect.left;
      pinch.scrollerTop = scrollerRect.top;
      pinch.startScrollLeft = scroller.scrollLeft;
      pinch.startScrollTop = scroller.scrollTop;
      pinch.hostOffsetX = hostRect.left - scrollerRect.left + pinch.startScrollLeft;
      pinch.hostOffsetY = hostRect.top - scrollerRect.top + pinch.startScrollTop;
      pinch.localX = pinch.startScrollLeft + midX - pinch.hostOffsetX;
      pinch.localY = pinch.startScrollTop + midY - pinch.hostOffsetY;
      pinch.curMidX = midX;
      pinch.curMidY = midY;

      host.style.transformOrigin = '0 0';
      host.style.willChange = 'transform';
    }, { passive: true });
    scroller.addEventListener('touchmove', function (ev) {
      if (!pinch.active || ev.touches.length !== 2 || !S.pdf) return;
      if (ev.cancelable) ev.preventDefault();
      var dist = touchDist(ev.touches[0], ev.touches[1]);
      var nextZoom = Math.max(0.6, Math.min(2.2, pinch.startZoom * (dist / pinch.startDist)));
      pinch.visualScale = nextZoom / pinch.startZoom;
      pinch.curMidX = (ev.touches[0].clientX + ev.touches[1].clientX) * 0.5 - pinch.scrollerLeft;
      pinch.curMidY = (ev.touches[0].clientY + ev.touches[1].clientY) * 0.5 - pinch.scrollerTop;
      S.zoomMode = 'custom';
      S.zoom = Math.round(nextZoom * 100) / 100;
      if (!pinch.raf) {
        pinch.raf = requestAnimationFrame(function () {
          pinch.raf = 0;
          if (!pinch.active) return;
          var host = $('pdfx-pages-host');
          if (host) {
            var tx = pinch.curMidX - (pinch.hostOffsetX - pinch.startScrollLeft) - pinch.localX * pinch.visualScale;
            var ty = pinch.curMidY - (pinch.hostOffsetY - pinch.startScrollTop) - pinch.localY * pinch.visualScale;
            host.style.transform = 'translate3d(' + tx.toFixed(1) + 'px,' + ty.toFixed(1) + 'px,0) scale(' + pinch.visualScale.toFixed(4) + ')';
          }
          updateZoomLabelOnly();
        });
      }
    }, { passive: false });
    function endPinch(ev) {
      if (!pinch.active) return;
      if (ev.touches && ev.touches.length >= 2) return;
      pinch.active = false;
      if (pinch.raf) {
        cancelAnimationFrame(pinch.raf);
        pinch.raf = 0;
      }
      var host = $('pdfx-pages-host');
      if (host) {
        host.style.transform = '';
        host.style.transformOrigin = '';
        host.style.willChange = '';
      }
      var vs = pinch.visualScale || 1;
      previewZoomCssScale(true);
      scroller.scrollTop = Math.max(0, Math.round(pinch.hostOffsetY + pinch.localY * vs - pinch.curMidY));
      scroller.scrollLeft = Math.max(0, Math.round((pinch.startScrollLeft + pinch.curMidX) * vs - pinch.curMidX));
      updatePageIndicator();
      scheduleZoomRerender(80);
    }
    scroller.addEventListener('touchend', endPinch, { passive: true });
    scroller.addEventListener('touchcancel', endPinch, { passive: true });
  }

  async function buildPdfPages(seq) {
    if (!S.pdf || seq !== S.renderSeq) return;
    var host = $('pdfx-pages-host');
    if (!host) return;
    S.pageTasks = {};
    S.pageState = {};
    S.visiblePages = {};
    S.scrollDir = 1;
    S.lastScrollTop = 0;
    clearTimeout(S.prerenderTimer);
    if (S.observer) { S.observer.disconnect(); S.observer = null; }

    var startPage = S.page || 1;
    var firstPage = await S.pdf.getPage(startPage);
    if (seq !== S.renderSeq) return;
    var vp1 = firstPage.getViewport({ scale: 1 });
    S.pageMeta[startPage] = { width: vp1.width, height: vp1.height };

    var html = '';
    for (var p = 1; p <= S.numPages; p++) {
      var meta = S.pageMeta[p] || vp1;
      var sc = calcScale(meta.width);
      var w = Math.floor(meta.width * sc), h = Math.floor(meta.height * sc);
      html += '<div id="pdfx-page-wrap-' + p + '" data-page="' + p + '" class="mx-auto bg-white rounded-xl shadow-sm border border-slate-200/80 overflow-hidden relative flex items-center justify-center" style="width:' + w + 'px;min-height:' + h + 'px">' +
        '<canvas id="pdfx-canvas-' + p + '" class="block"></canvas>' +
        '<span class="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/70 text-white text-[10px] font-bold pointer-events-none">Page ' + p + ' / ' + S.numPages + '</span>' +
        '</div>';
    }
    host.innerHTML = html;
    S.visiblePages[startPage] = true;
    updatePageIndicator();
    attachPdfGestures();

    // Prioritize Page 1 (or active page) render immediately before attaching observer or pre-rendering adjacent pages
    await renderPdfPage(startPage, seq, false);
    if (seq !== S.renderSeq) return;
    await new Promise(function (resolve) {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(function () { resolve(); });
      else resolve();
    });
    if (seq !== S.renderSeq) return;

    var scroller = $('pdfx-pdf-scroll');
    if (typeof IntersectionObserver !== 'undefined' && scroller) {
      S.observer = new IntersectionObserver(function (entries) {
        var bestPage = S.page, bestRatio = -1;
        var toRender = [];
        entries.forEach(function (entry) {
          var pn = Number(entry.target.getAttribute('data-page'));
          if (entry.isIntersecting) {
            S.visiblePages[pn] = true;
            if (S.pageState[pn] !== 'done' && S.pageState[pn] !== 'rendering') {
              toRender.push({ pn: pn, ratio: entry.intersectionRatio });
            }
            if (entry.intersectionRatio > bestRatio) { bestRatio = entry.intersectionRatio; bestPage = pn; }
          } else {
            delete S.visiblePages[pn];
            if (Math.abs(pn - S.page) > 2) {
              cancelPageRender(pn);
            }
          }
        });
        if (bestRatio > 0 && bestPage !== S.page) {
          if (bestPage > S.page) S.scrollDir = 1;
          else if (bestPage < S.page) S.scrollDir = -1;
          S.page = bestPage;
          updatePageIndicator();
          evictDistantPages(bestPage);
        }
        var dir = S.scrollDir === -1 ? -1 : 1;
        toRender.sort(function (a, b) {
          var aTier = a.pn === S.page ? 0 : (((a.pn - S.page) * dir > 0) ? 1 : 2);
          var bTier = b.pn === S.page ? 0 : (((b.pn - S.page) * dir > 0) ? 1 : 2);
          if (aTier !== bTier) return aTier - bTier;
          return Math.abs(a.pn - S.page) - Math.abs(b.pn - S.page) || (b.ratio - a.ratio);
        });
        if (toRender.length) {
          var primaryVisible = toRender[0].pn;
          renderPdfPage(primaryVisible, seq, false).then(function () {
            if (seq !== S.renderSeq) return;
            for (var j = 1; j < toRender.length; j++) {
              renderPdfPage(toRender[j].pn, seq, false);
            }
            prerenderAdjacent(S.page, seq);
          });
        } else {
          prerenderAdjacent(S.page, seq);
        }
      }, { root: scroller, rootMargin: '320px 0px', threshold: [0.05, 0.35, 0.7] });

      for (var i = 1; i <= S.numPages; i++) {
        var el = $('pdfx-page-wrap-' + i);
        if (el) S.observer.observe(el);
      }
    }
    prerenderAdjacent(startPage, seq);
  }

  async function renderPdfPage(pageNum, seq, isBackground) {
    if (!S.pdf || seq !== S.renderSeq) return;
    if (S.pageState[pageNum] === 'rendering' || S.pageState[pageNum] === 'done') return;
    S.pageState[pageNum] = 'rendering';
    try {
      var page = await S.pdf.getPage(pageNum);
      if (seq !== S.renderSeq || S.pageState[pageNum] !== 'rendering') return;
      if (pageNum !== S.page && !S.visiblePages[pageNum] && !(isBackground && Math.abs(pageNum - S.page) <= 2)) {
        S.pageState[pageNum] = 'idle';
        return;
      }

      var baseVp = page.getViewport({ scale: 1 });
      S.pageMeta[pageNum] = { width: baseVp.width, height: baseVp.height };

      var cssScale = calcScale(baseVp.width);
      var maxScale = getMaxCanvasScale();
      var rawDpr = Math.max(1, window.devicePixelRatio || 1);
      var dpr = Math.min(rawDpr, maxScale);
      var renderScale = Math.min(maxScale, Math.max(0.45, cssScale * dpr));

      var cssW = Math.floor(baseVp.width * cssScale);
      var cssH = Math.floor(baseVp.height * cssScale);
      var renderVp = page.getViewport({ scale: renderScale });

      var wrap = $('pdfx-page-wrap-' + pageNum);
      var canvas = $('pdfx-canvas-' + pageNum);
      if (!wrap || !canvas) return;
      wrap.style.width = cssW + 'px';
      wrap.style.minHeight = cssH + 'px';

      var targetW = Math.max(1, Math.floor(renderVp.width));
      var targetH = Math.max(1, Math.floor(renderVp.height));
      var hasExistingBitmap = canvas.width > 0 && canvas.height > 0;
      var drawCanvas = hasExistingBitmap ? document.createElement('canvas') : canvas;
      drawCanvas.width = targetW;
      drawCanvas.height = targetH;
      if (!hasExistingBitmap) {
        canvas.style.width = cssW + 'px';
        canvas.style.height = cssH + 'px';
      }

      var ctx = drawCanvas.getContext('2d', { alpha: false });
      var task = page.render({ canvasContext: ctx, viewport: renderVp });
      S.pageTasks[pageNum] = task;
      await task.promise;
      if (S.pageTasks[pageNum] === task) delete S.pageTasks[pageNum];
      if (seq !== S.renderSeq || S.pageState[pageNum] !== 'rendering') {
        if (hasExistingBitmap) { drawCanvas.width = 0; drawCanvas.height = 0; }
        return;
      }

      if (hasExistingBitmap) {
        canvas.width = targetW;
        canvas.height = targetH;
        canvas.style.width = cssW + 'px';
        canvas.style.height = cssH + 'px';
        var liveCtx = canvas.getContext('2d', { alpha: false });
        if (liveCtx) liveCtx.drawImage(drawCanvas, 0, 0);
        drawCanvas.width = 0;
        drawCanvas.height = 0;
      }
      S.pageState[pageNum] = 'done';
    } catch (err) {
      delete S.pageTasks[pageNum];
      if (err && err.name === 'RenderingCancelledException') {
        if (S.pageState[pageNum] === 'rendering') S.pageState[pageNum] = 'idle';
        return;
      }
      if (seq === S.renderSeq) S.pageState[pageNum] = 'error';
    }
  }

  function updatePageIndicator() {
    var txt = S.numPages ? (S.page + ' / ' + S.numPages) : '…';
    var el = $('pdfx-pages');
    if (el) el.textContent = txt;
    var mob = $('pdfx-pages-mob');
    if (mob) mob.textContent = txt;
    var ztxt = S.zoomMode === 'fit' ? 'Fit' : Math.round(S.zoom * 100) + '%';
    var z = $('pdfx-zoom-label');
    if (z) z.textContent = ztxt;
    var zm = $('pdfx-zoom-label-mob');
    if (zm) zm.textContent = ztxt;
  }

  function changePage(n) {
    if (!S.numPages) return;
    var prevPage = S.page;
    S.page = Math.min(S.numPages, Math.max(1, n));
    if (S.page !== prevPage) S.scrollDir = S.page > prevPage ? 1 : -1;
    if (prevPage !== S.page && !S.visiblePages[prevPage] && Math.abs(prevPage - S.page) > 2) {
      cancelPageRender(prevPage);
    }
    S.visiblePages[S.page] = true;
    updatePageIndicator();
    evictDistantPages(S.page);
    var target = $('pdfx-page-wrap-' + S.page);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    var seq = S.renderSeq;
    renderPdfPage(S.page, seq, false).then(function () {
      prerenderAdjacent(S.page, seq);
    });
  }

  function setZoom(modeOrDelta) {
    if (!S.pdf) return;
    if (modeOrDelta === 'fit') { S.zoomMode = 'fit'; S.zoom = 1; }
    else {
      var cur = S.zoomMode === 'fit' ? 1 : S.zoom;
      S.zoomMode = 'custom';
      S.zoom = Math.max(0.6, Math.min(2.2, Math.round((cur + modeOrDelta) * 100) / 100));
    }
    previewZoomCssScale();
    updatePageIndicator();
    scheduleZoomRerender(250);
  }

  /* ---------- Answering, Flagging & Targeted OMR DOM Patching ---------- */
  function omrRowInnerHtml(q) {
    var chosen = Number(S.answers[String(q)] || 0);
    var flg = !!S.flagged[String(q)];
    var optCount = Number(S.exam.option_count);
    var active = S.currentQ === q;
    var bubbles = '';
    for (var o = 1; o <= optCount; o++) {
      var sel = chosen === o;
      bubbles += '<button type="button" onclick="pdfxStudent.answer(' + q + ',' + o + ',false)" class="h-9 flex-1 min-w-0 max-w-[44px] rounded-xl border text-xs font-extrabold transition ' +
        (sel ? 'bg-[#1F3D2B] border-[#1F3D2B] text-[#FBF7EC] shadow-sm' : 'bg-white border-slate-300 text-slate-700 hover:border-[#2F5A40] hover:bg-[#FBF7EC]') + '">' + LETTERS[o - 1] + '</button>';
    }
    return '<span class="w-7 sm:w-8 shrink-0 text-xs font-extrabold ' + (active ? 'text-[#2F5A40]' : chosen ? 'text-[#1F3D2B]' : 'text-slate-500') + '">Q' + q + '</span>' +
      '<div class="flex flex-1 min-w-0 gap-1 sm:gap-1.5" onclick="event.stopPropagation()">' + bubbles + '</div>' +
      '<button type="button" onclick="event.stopPropagation();pdfxStudent.flag(' + q + ')" title="Flag for review" class="h-8 w-8 shrink-0 rounded-lg border flex items-center justify-center text-xs font-bold ' +
      (flg ? 'bg-amber-100 border-amber-300 text-amber-800' : 'bg-white border-slate-200 text-slate-400 hover:text-amber-600') + '">⚑</button>';
  }

  function omrRowClass(q) {
    var chosen = Number(S.answers[String(q)] || 0);
    var active = S.currentQ === q;
    return 'flex items-center gap-2 px-2.5 py-2 rounded-xl border cursor-pointer transition ' +
      (active ? 'bg-[#FBF7EC] border-[#C9953A] ring-1 ring-[#C9953A]'
        : chosen ? 'bg-[#E4EBDD]/50 border-[#5B7355]/40' : 'bg-white border-slate-200/80');
  }

  function updateOmrSummary() {
    if (!S.exam) return;
    var total = Number(S.exam.question_count);
    var answered = Object.keys(S.answers).length;
    var unanswered = Math.max(0, total - answered);
    var flaggedCount = Object.keys(S.flagged).length;

    var pct = total ? Math.round((answered / total) * 100) : 0;
    var progBar = $('pdfx-omr-progress');
    if (progBar) progBar.style.width = pct + '%';

    var countBadge = $('pdfx-answered-count');
    if (countBadge) countBadge.textContent = answered + ' / ' + total;
    var mobBadge = $('pdfx-mob-omr-count');
    if (mobBadge) mobBadge.textContent = answered + '/' + total;

    var labels = {
      all: 'All (' + total + ')',
      unanswered: 'Left (' + unanswered + ')',
      flagged: 'Flag (' + flaggedCount + ')'
    };

    ['pdfx-omr-filters', 'pdfx-mobile-omr-filters'].forEach(function (fid) {
      var fhost = $(fid);
      if (!fhost) return;
      var existingBtns = fhost.querySelectorAll('button[data-filter-id]');
      if (existingBtns.length === 3) {
        for (var i = 0; i < existingBtns.length; i++) {
          var b = existingBtns[i];
          var id = b.getAttribute('data-filter-id');
          var on = S.filter === id;
          b.textContent = labels[id] || '';
          b.className = 'flex-1 py-1.5 px-2 rounded-lg text-[11px] font-bold transition ' +
            (on ? 'bg-[#1F3D2B] text-[#FBF7EC] shadow-sm' : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70');
        }
        return;
      }
      var tab = function (id, label) {
        var on = S.filter === id;
        return '<button type="button" data-filter-id="' + id + '" onclick="pdfxStudent.setFilter(\'' + id + '\')" class="flex-1 py-1.5 px-2 rounded-lg text-[11px] font-bold transition ' +
          (on ? 'bg-[#1F3D2B] text-[#FBF7EC] shadow-sm' : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70') + '">' + label + '</button>';
      };
      fhost.innerHTML = tab('all', labels.all) +
        tab('unanswered', labels.unanswered) +
        tab('flagged', labels.flagged);
    });
  }

  function matchesOmrFilter(q) {
    if (S.filter === 'unanswered') return !Number(S.answers[String(q)] || 0);
    if (S.filter === 'flagged') return !!S.flagged[String(q)];
    return true;
  }

  function patchFilteredOmrRow(listEl, q) {
    var rowEl = listEl.querySelector('#pdfx-omr-row-' + q);
    var shouldShow = matchesOmrFilter(q);
    if (!shouldShow) {
      if (rowEl) {
        var parentWrap = rowEl.parentNode;
        rowEl.remove();
        if (parentWrap && parentWrap.children.length === 0) {
          listEl.innerHTML = '<div class="py-10 text-center text-xs text-slate-400">No questions match this filter.</div>';
        }
      }
      return;
    }

    if (rowEl) {
      rowEl.className = omrRowClass(q);
      rowEl.innerHTML = omrRowInnerHtml(q);
      return;
    }

    var container = listEl.querySelector('.pdfx-omr-rows');
    if (!container) {
      listEl.innerHTML = '<div class="space-y-2 pdfx-omr-rows"></div>';
      container = listEl.querySelector('.pdfx-omr-rows');
    }
    if (!container) return;
    var newRow = document.createElement('div');
    newRow.id = 'pdfx-omr-row-' + q;
    newRow.setAttribute('data-q', String(q));
    newRow.setAttribute('onclick', 'pdfxStudent.focusQ(' + q + ')');
    newRow.className = omrRowClass(q);
    newRow.innerHTML = omrRowInnerHtml(q);

    var inserted = false;
    var children = container.children;
    for (var i = 0; i < children.length; i++) {
      var childQ = Number(children[i].getAttribute('data-q') || (children[i].id || '').replace('pdfx-omr-row-', ''));
      if (childQ > q) {
        container.insertBefore(newRow, children[i]);
        inserted = true;
        break;
      }
    }
    if (!inserted) container.appendChild(newRow);
  }

  function patchOmrQuestions(qs) {
    if (!S.exam) return;
    updateOmrSummary();
    renderAnswerBar();
    var uniq = [];
    qs.forEach(function (q) { if (q >= 1 && q <= Number(S.exam.question_count) && uniq.indexOf(q) < 0) uniq.push(q); });
    ['pdfx-omr-list', 'pdfx-mobile-omr-list'].forEach(function (listId) {
      var listEl = $(listId);
      if (!listEl) return;
      if (listId === 'pdfx-mobile-omr-list' && !S.mobileOmrOpen) return;
      uniq.forEach(function (q) {
        if (S.filter !== 'all') {
          patchFilteredOmrRow(listEl, q);
          return;
        }
        var rowEl = listEl.querySelector('#pdfx-omr-row-' + q);
        if (rowEl) {
          rowEl.className = omrRowClass(q);
          rowEl.innerHTML = omrRowInnerHtml(q);
        }
      });
    });
  }

  function answer(q, choice, fromMobileBar) {
    if (S.busy || S.result || !S.attempt) return;
    var oldQ = S.prevQ;
    S.currentQ = q;
    S.prevQ = q;
    S.answers[String(q)] = choice;
    S.dirtyAnswers[String(q)] = choice;
    saveCheckpoint();
    patchOmrQuestions([oldQ, q]);
    scheduleFlush(2500);

    if (fromMobileBar && S.autoNext && q < Number(S.exam.question_count)) {
      setTimeout(function () {
        if (S.attempt && !S.result && S.currentQ === q) {
          goQ(q + 1);
        }
      }, 180);
    }
  }

  function flag(q) {
    if (S.busy || !S.attempt || S.result) return;
    var next = !S.flagged[String(q)];
    if (next) S.flagged[String(q)] = true;
    else delete S.flagged[String(q)];
    S.dirtyFlagged[String(q)] = next;
    saveCheckpoint();
    patchOmrQuestions([q]);
    scheduleFlush(2500);
  }

  function goQ(q) {
    if (S.busy || !S.exam) return;
    var oldQ = S.currentQ;
    S.currentQ = Math.min(Number(S.exam.question_count), Math.max(1, Number(q)));
    S.prevQ = S.currentQ;
    patchOmrQuestions([oldQ, S.currentQ]);
    var row = $('pdfx-omr-row-' + S.currentQ);
    if (row && row.scrollIntoView) row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function setFilter(f) {
    if (S.busy) return;
    S.filter = f;
    renderOmrSheet();
  }

  function toggleMobileOmr(open) {
    if (S.busy && open) return;
    S.mobileOmrOpen = typeof open === 'boolean' ? open : !S.mobileOmrOpen;
    var drawer = $('pdfx-mobile-omr');
    if (!drawer) return;
    if (S.mobileOmrOpen) {
      drawer.classList.remove('hidden');
      renderOmrSheet('pdfx-mobile-omr-list');
    } else {
      drawer.classList.add('hidden');
    }
  }

  function toggleAutoNext() {
    if (S.busy) return;
    S.autoNext = !S.autoNext;
    renderAnswerBar();
  }

  function omrListHtml() {
    if (!S.exam) return '';
    var total = Number(S.exam.question_count);
    var rows = '';
    for (var q = 1; q <= total; q++) {
      var chosen = Number(S.answers[String(q)] || 0);
      var flg = !!S.flagged[String(q)];
      if (S.filter === 'unanswered' && chosen > 0) continue;
      if (S.filter === 'flagged' && !flg) continue;
      rows += '<div id="pdfx-omr-row-' + q + '" data-q="' + q + '" onclick="pdfxStudent.focusQ(' + q + ')" class="' + omrRowClass(q) + '">' +
        omrRowInnerHtml(q) + '</div>';
    }
    if (!rows) {
      return '<div class="py-10 text-center text-xs text-slate-400">No questions match this filter.</div>';
    }
    return '<div class="space-y-2 pdfx-omr-rows">' + rows + '</div>';
  }

  function renderOmrSheet(targetId) {
    if (!S.exam) return;
    updateOmrSummary();
    var listHtml = omrListHtml();
    var deskHost = $(targetId || 'pdfx-omr-list');
    if (deskHost) {
      var ds = deskHost.scrollTop;
      deskHost.innerHTML = listHtml;
      deskHost.scrollTop = ds;
    }
    var mobHost = $('pdfx-mobile-omr-list');
    if (mobHost && S.mobileOmrOpen && targetId !== 'pdfx-mobile-omr-list') {
      var ms = mobHost.scrollTop;
      mobHost.innerHTML = listHtml;
      mobHost.scrollTop = ms;
    }
  }

  function renderAnswerBar() {
    var host = $('pdfx-answerbar');
    if (!host || !S.exam) return;
    var total = Number(S.exam.question_count);
    var q = Number(S.currentQ || 1);
    var chosen = Number(S.answers[String(q)] || 0);
    var flg = !!S.flagged[String(q)];

    var opts = '';
    for (var i = 1; i <= Number(S.exam.option_count); i++) {
      var sel = chosen === i;
      opts += '<button type="button" onclick="pdfxStudent.answer(' + q + ',' + i + ',true)" class="pdfx-bar-opt flex-1 min-w-0 max-w-[60px] h-11 rounded-xl border-2 text-sm font-extrabold transition ' +
        (sel ? 'bg-[#1F3D2B] border-[#1F3D2B] text-[#FBF7EC] shadow-sm' : 'bg-white border-slate-200 text-slate-700 active:scale-95') + '">' + LETTERS[i - 1] + '</button>';
    }

    host.innerHTML =
      '<div class="pdfx-bar-meta flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 mb-2 min-w-0">' +
        '<div class="flex items-center gap-1 sm:gap-1.5 min-w-0">' +
          '<button type="button" onclick="pdfxStudent.goQ(' + (q - 1) + ')" ' + (q <= 1 ? 'disabled' : '') + ' class="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-bold text-slate-700 disabled:opacity-35 shrink-0">‹ Prev</button>' +
          '<button type="button" onclick="pdfxStudent.toggleMobileOmr(true)" class="min-h-[34px] px-2.5 py-1 rounded-lg bg-slate-100 text-xs font-extrabold text-slate-800 whitespace-nowrap">Q ' + q + ' / ' + total + ' ▾</button>' +
          '<button type="button" onclick="pdfxStudent.goQ(' + (q + 1) + ')" ' + (q >= total ? 'disabled' : '') + ' class="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-bold text-slate-700 disabled:opacity-35 shrink-0">Next ›</button>' +
        '</div>' +
        '<div class="flex items-center gap-1 sm:gap-1.5 shrink-0 ml-auto">' +
          '<button type="button" onclick="pdfxStudent.toggleAutoNext()" class="min-h-[34px] px-2 py-1 rounded-lg border text-[11px] font-bold whitespace-nowrap ' + (S.autoNext ? 'bg-emerald-50 border-emerald-300 text-emerald-700' : 'border-slate-200 text-slate-500') + '">Auto →</button>' +
          '<button type="button" onclick="pdfxStudent.flag(' + q + ')" aria-label="Flag question" class="min-h-[34px] min-w-[34px] px-2.5 py-1 rounded-lg border text-xs font-bold ' + (flg ? 'bg-amber-50 border-amber-300 text-amber-800' : 'border-slate-200 text-slate-600') + '">⚑</button>' +
        '</div>' +
      '</div>' +
      '<div class="flex items-center justify-center gap-1.5 sm:gap-2">' + opts + '</div>';
  }

  function syncAllAnswerUI() {
    renderAnswerBar();
    renderOmrSheet();
  }

  function focusQ(q) {
    if (S.busy || !S.exam) return;
    var oldQ = S.currentQ;
    S.currentQ = Math.min(Number(S.exam.question_count), Math.max(1, Number(q)));
    S.prevQ = S.currentQ;
    patchOmrQuestions([oldQ, S.currentQ]);
  }

  function jumpUnanswered() {
    if (S.busy || !S.exam) return;
    var total = Number(S.exam.question_count);
    for (var q = 1; q <= total; q++) {
      if (!S.answers[String(q)]) {
        if (S.filter !== 'all') {
          S.filter = 'all';
          renderOmrSheet();
        }
        goQ(q);
        return;
      }
    }
    toast('All questions are answered! Ready to submit.', 'success');
  }

  function examPage() {
    var answered = Object.keys(S.answers).length, total = Number(S.exam.question_count);
    var loadCopy = getPdfLoadingCopy();
    return '<div id="pdfx-exam-shell" data-attempt-id="' + esc(S.attempt && S.attempt.id ? S.attempt.id : '') + '" class="h-dvh flex flex-col bg-slate-100 overflow-hidden w-full max-w-full">' +
      /* Persistent offline / retry submission banner */
      '<div id="pdfx-offline-banner" class="' + (S.submitFailed ? '' : 'hidden ') + 'shrink-0 bg-amber-50 border-b border-amber-200 px-3 sm:px-4 py-2 text-xs font-bold text-amber-900 flex flex-wrap items-center justify-between gap-2 z-30">' +
        '<span>Network issue detected — all marked answers are safely stored locally.</span>' +
        '<button type="button" onclick="pdfxStudent.retrySubmit()" class="px-3 py-1 rounded-lg bg-[#1F3D2B] text-[#FBF7EC] font-bold shrink-0">Retry Submit</button>' +
      '</div>' +

      /* Top Bar */
      '<header class="shrink-0 bg-white border-b border-slate-200 px-2.5 sm:px-5 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 sm:py-2.5 flex flex-wrap md:flex-nowrap items-center justify-between gap-1.5 sm:gap-2 z-20">' +
        '<div class="flex items-center gap-2 min-w-[140px] flex-1">' +
          '<button type="button" onclick="pdfxStudent.back()" title="Back to exams (progress is saved)" class="min-w-[36px] min-h-[36px] p-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 shrink-0 text-xs font-bold flex items-center justify-center">←</button>' +
          '<div class="min-w-0 flex-1">' +
            '<h1 class="font-extrabold text-slate-900 text-sm sm:text-base truncate">' + esc(S.exam.title) + '</h1>' +
            '<p class="text-[11px] text-slate-500 truncate hidden sm:block">' + esc(S.exam.subject || 'PDF MCQ Exam') + ' · ' + total + ' questions</p>' +
          '</div>' +
        '</div>' +
        /* PDF Toolbar (desktop inline, mobile compact) */
        '<div class="hidden md:flex items-center gap-1.5 bg-slate-100 rounded-xl p-1 border border-slate-200/70 shrink-0">' +
          '<button type="button" onclick="pdfxStudent.changePage(pdfxStudent._page() - 1)" class="px-2.5 py-1 rounded-lg bg-white text-xs font-bold text-slate-700 shadow-sm hover:bg-slate-50">Prev</button>' +
          '<span id="pdfx-pages" class="px-2 text-xs font-bold text-slate-700 tabular-nums">1 / …</span>' +
          '<button type="button" onclick="pdfxStudent.changePage(pdfxStudent._page() + 1)" class="px-2.5 py-1 rounded-lg bg-white text-xs font-bold text-slate-700 shadow-sm hover:bg-slate-50">Next</button>' +
          '<span class="w-px h-4 bg-slate-300 mx-1"></span>' +
          '<button type="button" onclick="pdfxStudent.setZoom(-0.2)" class="px-2 py-1 rounded-lg bg-white text-xs font-bold text-slate-700 shadow-sm">−</button>' +
          '<button type="button" onclick="pdfxStudent.setZoom(\'fit\')" id="pdfx-zoom-label" class="px-2 py-1 rounded-lg text-xs font-bold text-slate-700">Fit</button>' +
          '<button type="button" onclick="pdfxStudent.setZoom(0.2)" class="px-2 py-1 rounded-lg bg-white text-xs font-bold text-slate-700 shadow-sm">+</button>' +
        '</div>' +
        /* Timer + Sync + Submit */
        '<div class="flex items-center gap-1.5 sm:gap-3 shrink-0 ml-auto">' +
          '<span id="pdfx-sync-pill" class="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">Synced</span>' +
          '<div class="text-right px-2 sm:px-2.5 py-1 rounded-xl bg-slate-50 border border-slate-200">' +
            '<div class="text-[9px] uppercase font-bold text-slate-400 leading-none">Time left</div>' +
            '<div id="pdfx-clock" class="text-sm sm:text-xl font-extrabold text-slate-900 tabular-nums leading-tight">--:--</div>' +
          '</div>' +
          '<button type="button" onclick="pdfxStudent.toggleMobileOmr(true)" class="lg:hidden min-h-[38px] px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-extrabold text-slate-700 whitespace-nowrap">OMR <span id="pdfx-mob-omr-count" class="text-[#2F5A40]">' + answered + '/' + total + '</span></button>' +
          '<button type="button" id="pdfx-submit-btn" ' + (S.busy ? 'disabled ' : '') + 'onclick="pdfxStudent.submit(false)" class="rounded-xl min-h-[38px] px-3 sm:px-5 py-2 sm:py-2.5 font-bold text-xs sm:text-sm whitespace-nowrap ' + primary + ' shadow-sm disabled:opacity-60 disabled:cursor-not-allowed">' + (S.busy ? 'Submitting…' : 'Submit') + '</button>' +
        '</div>' +
      '</header>' +

      /* Mobile PDF Sub-toolbar */
      '<div id="pdfx-subtoolbar" class="md:hidden shrink-0 bg-white border-b border-slate-200 px-2.5 sm:px-3 py-1.5 flex flex-wrap items-center justify-between gap-1.5 text-xs">' +
        '<div class="flex items-center gap-1 sm:gap-1.5">' +
          '<button type="button" onclick="pdfxStudent.changePage(pdfxStudent._page() - 1)" class="min-h-[34px] px-2 sm:px-2.5 py-1 rounded-lg border border-slate-200 font-bold text-slate-700 whitespace-nowrap">‹ Page</button>' +
          '<span id="pdfx-pages-mob" class="font-bold text-slate-600 px-1 tabular-nums whitespace-nowrap">PDF</span>' +
          '<button type="button" onclick="pdfxStudent.changePage(pdfxStudent._page() + 1)" class="min-h-[34px] px-2 sm:px-2.5 py-1 rounded-lg border border-slate-200 font-bold text-slate-700 whitespace-nowrap">Page ›</button>' +
        '</div>' +
        '<div class="flex items-center gap-1 ml-auto">' +
          '<button type="button" onclick="pdfxStudent.setZoom(-0.2)" class="min-h-[34px] min-w-[34px] px-2.5 py-1 rounded-lg border border-slate-200 font-bold">−</button>' +
          '<button type="button" onclick="pdfxStudent.setZoom(\'fit\')" id="pdfx-zoom-label-mob" class="min-h-[34px] px-2.5 py-1 rounded-lg bg-slate-100 font-bold text-slate-700 whitespace-nowrap">Fit</button>' +
          '<button type="button" onclick="pdfxStudent.setZoom(0.2)" class="min-h-[34px] min-w-[34px] px-2.5 py-1 rounded-lg border border-slate-200 font-bold">+</button>' +
        '</div>' +
      '</div>' +

      /* Split Workspace: Left = PDF Paper | Right (PC) = OMR Answer Sheet */
      '<div class="flex-1 min-h-0 min-w-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_390px] xl:grid-cols-[minmax(0,1fr)_420px]">' +
        /* PDF Scrollable Canvas Pane */
        '<div id="pdfx-pdf-scroll" class="min-w-0 max-w-full overflow-auto overscroll-contain [-webkit-overflow-scrolling:touch] bg-slate-200/75 p-2 sm:p-5 pb-[calc(148px+env(safe-area-inset-bottom))] lg:pb-8">' +
          '<div id="pdfx-pages-host" class="space-y-4 min-w-0">' +
            '<div id="pdfx-loading-card" class="my-6 sm:my-10 mx-auto w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 text-center space-y-3">' +
              '<div class="w-9 h-9 mx-auto rounded-full border-[3px] border-[#E4EBDD] border-t-[#1F3D2B] animate-spin"></div>' +
              '<div id="pdfx-load-title" class="text-sm font-extrabold text-slate-900">' + esc(loadCopy.title) + '</div>' +
              '<div class="w-full h-2 bg-slate-100 rounded-full overflow-hidden"><div id="pdfx-load-bar" class="h-full bg-[#1F3D2B] transition-all duration-150" style="width:' + loadCopy.barWidth + '%"></div></div>' +
              '<div id="pdfx-load-sub" class="text-xs font-medium text-slate-500">' + esc(loadCopy.sub) + '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        /* Desktop Sticky OMR Panel */
        '<aside class="hidden lg:flex flex-col bg-white border-l border-slate-200 min-h-0">' +
          '<div class="p-4 border-b border-slate-100 space-y-3 shrink-0">' +
            '<div class="flex items-center justify-between">' +
              '<h2 class="font-extrabold text-slate-900 text-sm">Answer Sheet (OMR)</h2>' +
              '<span id="pdfx-answered-count" class="text-xs font-extrabold text-[#1F3D2B] bg-[#E4EBDD] px-2.5 py-1 rounded-full">' + answered + ' / ' + total + '</span>' +
            '</div>' +
            '<div class="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden"><div id="pdfx-omr-progress" class="h-full bg-[#1F3D2B] transition-all" style="width:' + (total ? Math.round((answered / total) * 100) : 0) + '%"></div></div>' +
            '<div id="pdfx-omr-filters" class="flex gap-1.5"></div>' +
          '</div>' +
          '<div id="pdfx-omr-list" class="flex-1 overflow-y-auto p-3"></div>' +
          '<div class="p-3 border-t border-slate-100 bg-slate-50/70 flex items-center gap-2 shrink-0">' +
            '<button type="button" onclick="pdfxStudent.jumpUnanswered()" class="px-3 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700">Next blank</button>' +
            '<button type="button" id="pdfx-submit-side-btn" ' + (S.busy ? 'disabled ' : '') + 'onclick="pdfxStudent.submit(false)" class="flex-1 py-2.5 rounded-xl text-sm font-bold ' + primary + ' shadow-sm disabled:opacity-60 disabled:cursor-not-allowed">' + (S.busy ? 'Submitting…' : 'Submit Exam') + '</button>' +
          '</div>' +
        '</aside>' +
      '</div>' +

      /* Mobile Fixed Bottom Quick Answer Bar */
      '<div id="pdfx-answerbar" class="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-2xl pt-2.5 pb-[calc(10px+env(safe-area-inset-bottom))] pl-[max(12px,env(safe-area-inset-left))] pr-[max(12px,env(safe-area-inset-right))]"></div>' +

      /* Mobile Full OMR Sheet Drawer */
      '<div id="pdfx-mobile-omr" class="hidden lg:hidden fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-xs flex flex-col justify-end">' +
        '<div class="bg-white rounded-t-3xl max-h-[85dvh] w-full flex flex-col shadow-2xl">' +
          '<div class="p-3.5 sm:p-4 border-b border-slate-100 space-y-3 shrink-0">' +
            '<div class="flex items-center justify-between gap-2">' +
              '<h3 class="font-extrabold text-slate-900 text-sm sm:text-base truncate">All Questions — OMR Sheet</h3>' +
              '<button type="button" onclick="pdfxStudent.toggleMobileOmr(false)" class="px-3 py-1.5 rounded-xl bg-slate-100 text-xs font-bold text-slate-700 shrink-0">Close</button>' +
            '</div>' +
            '<div id="pdfx-mobile-omr-filters" class="flex gap-1.5"></div>' +
          '</div>' +
          '<div id="pdfx-mobile-omr-list" class="flex-1 overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch] p-2.5 sm:p-3"></div>' +
          '<div class="px-3 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))] border-t border-slate-100 flex flex-wrap sm:flex-nowrap gap-2 shrink-0 bg-slate-50">' +
            '<button type="button" onclick="pdfxStudent.jumpUnanswered();pdfxStudent.toggleMobileOmr(false)" class="px-3.5 py-2.5 min-h-[44px] rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700">Next blank</button>' +
            '<button type="button" id="pdfx-submit-mobile-btn" ' + (S.busy ? 'disabled ' : '') + 'onclick="pdfxStudent.submit(false)" class="flex-1 py-2.5 min-h-[44px] rounded-xl text-sm font-bold ' + primary + ' disabled:opacity-60 disabled:cursor-not-allowed">' + (S.busy ? 'Submitting…' : 'Submit Exam') + '</button>' +
          '</div>' +
        '</div>' +
      '</div>' +

      /* Submission Lock Overlay (shown immediately during submit / 0-12s auto-submit queue) */
      '<div id="pdfx-submit-lock-overlay" class="' + (S.busy ? '' : 'hidden ') + 'fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">' +
        '<div class="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-sm w-full p-6 text-center space-y-3">' +
          '<div class="w-10 h-10 mx-auto rounded-full border-4 border-[#E4EBDD] border-t-[#1F3D2B] animate-spin"></div>' +
          '<div class="text-base font-extrabold text-slate-900">Submitting answers...</div>' +
          '<p id="pdfx-submit-lock-msg" class="text-xs text-slate-600 leading-relaxed">' + (S.autoSubmitting ? 'Time is up — your answers are safely locked and queued. Please stay on this page.' : 'Saving and grading your answers. Please stay on this page.') + '</p>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function setPdfSubmittingLock(locked, auto) {
    var sb1 = $('pdfx-submit-btn'), sb2 = $('pdfx-submit-side-btn'), sb3 = $('pdfx-submit-mobile-btn');
    if (sb1) { sb1.disabled = !!locked; sb1.textContent = locked ? 'Submitting…' : 'Submit'; }
    if (sb2) { sb2.disabled = !!locked; sb2.textContent = locked ? 'Submitting…' : 'Submit Exam'; }
    if (sb3) { sb3.disabled = !!locked; sb3.textContent = locked ? 'Submitting…' : 'Submit Exam'; }
    if (locked) {
      S.mobileOmrOpen = false;
      var drawer = $('pdfx-mobile-omr');
      if (drawer) drawer.classList.add('hidden');
    }
    var lockEl = $('pdfx-submit-lock-overlay');
    var lockMsg = $('pdfx-submit-lock-msg');
    if (lockEl) lockEl.classList.toggle('hidden', !locked);
    if (lockMsg && locked) {
      lockMsg.textContent = auto
        ? 'Time is up — your answers are safely locked and queued. Please stay on this page.'
        : 'Saving and grading your answers. Please stay on this page.';
    }
  }

  async function performSubmit(auto) {
    if (S.busy || !S.attempt) return;
    if (typeof window.closeCustomModal === 'function') window.closeCustomModal();
    S.busy = true;
    S.autoSubmitting = !!auto;
    S.submitFailed = false;
    clearTimeout(flushTimer);
    setPdfSubmittingLock(true, auto);
    var offBanner = $('pdfx-offline-banner');
    if (offBanner) offBanner.classList.add('hidden');
    saveCheckpoint();

    try {
      // Spread automatic end-of-exam submits across 0-12s while UI stays locked to avoid spiking Nano DB
      if (auto) {
        await sleep(Math.floor(Math.random() * 12000));
      }
      var res = await resilient(function () {
        return sb().rpc('pdfx_submit_exam_safe', {
          p_attempt: S.attempt.id,
          p_auto: !!auto,
          p_answers: Object.keys(S.dirtyAnswers).length ? S.dirtyAnswers : null,
          p_flagged: Object.keys(S.dirtyFlagged).length ? S.dirtyFlagged : null,
          p_tab_delta: S.pendingTabDelta
        });
      }, 3);

      if (res && res.error && /could not find the function|schema cache|pdfx_submit_exam_safe|pdf_exam_attempts|does not exist/i.test(res.error.message || '')) {
        if (hasDirty()) {
          await flushViaLegacy(S.dirtyAnswers, S.dirtyFlagged, S.pendingTabDelta);
        }
        res = await resilient(function () {
          return sb().rpc('pdfx_submit_exam', { p_attempt: S.attempt.id, p_auto: !!auto });
        }, 3);
      }

      if (!res || res.error) throw (res && res.error) || new Error('Submission failed.');

      clearCheckpoint(S.attempt.id);
      cleanupPdfViewer();
      S.dirtyAnswers = {};
      S.dirtyFlagged = {};
      S.pendingTabDelta = 0;
      S.mobileOmrOpen = false;
      S.review = null;
      S.reviewLoading = false;
      S.reviewError = '';
      S.autoSubmitting = false;
      S.result = res.data || {};
      stopTimer();

      var examSnap = S.exam ? Object.assign({}, S.exam) : {};
      var releasedNow = typeof S.result.results_released === 'boolean'
        ? S.result.results_released
        : canShowReviewNow(examSnap);
      S.result.results_released = releasedNow;
      S.result.is_pending = !releasedNow;

      var attemptId = S.result.attempt_id || (S.attempt && S.attempt.id) || '';
      var qCount = Number(examSnap.question_count || 0);
      var marksPerQ = Number(examSnap.marks_per_question || 1);
      var totalMarks = Math.round(qCount * marksPerQ * 100) / 100;
      var optimisticPdfResult = {
        id: attemptId,
        exam_id: S.result.exam_id || examSnap.id || '',
        exam_title: examSnap.title || 'PDF Exam',
        subject: examSnap.subject || 'PDF',
        grade: examSnap.grade || '',
        duration_min: Number(examSnap.duration_min || 60),
        question_count: qCount,
        marks_per_question: marksPerQ,
        total_marks: totalMarks,
        time_taken_sec: Number(S.result.time_taken_sec || 0),
        auto_submitted: !!S.result.auto_submitted,
        submitted_at: S.result.submitted_at || new Date().toISOString(),
        review_mode: S.result.review_mode || examSnap.review_mode || 'immediately',
        answers_released: typeof S.result.answers_released === 'boolean' ? S.result.answers_released : !!examSnap.answers_released,
        ends_at: S.result.ends_at || examSnap.ends_at || null,
        results_released: releasedNow,
        is_pending: !releasedNow,
        score: releasedNow ? S.result.score : null,
        correct_count: releasedNow ? S.result.correct_count : null,
        wrong_count: releasedNow ? S.result.wrong_count : null,
        skipped_count: releasedNow ? S.result.skipped_count : null,
        percentage: releasedNow ? S.result.percentage : null
      };
      if (examSnap.id) {
        S.exams = S.exams.map(function (ex) {
          if (ex.id !== examSnap.id) return ex;
          return Object.assign({}, ex, {
            attempts_used: Number(ex.attempts_used || 0) + 1,
            has_in_progress: false
          });
        });
      }
      if (typeof window.__classproUpsertStudentPdfResult === 'function') {
        window.__classproUpsertStudentPdfResult(optimisticPdfResult);
      }
      if (typeof window.__classproRefreshStudentPdfResults === 'function') {
        window.__classproRefreshStudentPdfResults(true);
      }
      render();
    } catch (e) {
      S.autoSubmitting = false;
      S.submitFailed = true;
      saveCheckpoint();
      setPdfSubmittingLock(false, false);
      if (offBanner) offBanner.classList.remove('hidden');
      toast((e && e.message) ? e.message + ' — Answers saved locally, press Retry Submit.' : 'Network error during submit. Answers saved locally.', 'error');
    } finally {
      S.busy = false;
      setPdfSubmittingLock(false, false);
    }
  }

  function submit(auto) {
    if (S.busy || !S.attempt) return;
    var answered = Object.keys(S.answers).length, total = Number(S.exam.question_count);
    if (!auto && answered < total) {
      toast('Please answer every question before submitting (' + (total - answered) + ' remaining).', 'error');
      jumpUnanswered();
      return;
    }
    if (!auto) {
      if (typeof window.showConfirmDialog === 'function') {
        window.showConfirmDialog({
          title: 'Submit Exam?',
          message: 'Are you sure you want to submit your ' + total + ' answers? You cannot edit them after submitting.',
          confirmText: 'Submit Exam',
          onConfirm: function () { performSubmit(false); }
        });
        return;
      }
      if (!confirm('Are you sure you want to submit this exam?')) return;
    }
    performSubmit(!!auto);
  }

  function canShowReviewNow(exam) {
    if (!exam) return false;
    if (exam.answers_released) return true;
    var mode = String(exam.review_mode || 'immediately').toLowerCase();
    if (mode === 'never') return false;
    if (mode === 'after_close') {
      if (!exam.ends_at) return false;
      return getServerNow() >= new Date(exam.ends_at).getTime();
    }
    return true;
  }

  async function loadReview() {
    if (!S.attempt || !S.exam || S.reviewLoading) return;
    if (!canShowReviewNow(S.exam)) {
      S.review = null;
      render();
      return;
    }
    S.reviewLoading = true;
    S.reviewError = '';
    render();
    try {
      var r = await resilient(function () { return sb().rpc('pdfx_get_review', { p_attempt: S.attempt.id }); }, 2);
      if (r && r.error) throw r.error;
      S.review = (r && r.data) || null;
    } catch (err) {
      S.reviewError = (err && err.message) || 'Could not load answer review.';
      toast(S.reviewError, 'error');
    } finally {
      S.reviewLoading = false;
      render();
    }
  }

  function renderReviewGridHtml(reviewObj) {
    var corr = (reviewObj && reviewObj.correct_answers) || {};
    var ans = (reviewObj && reviewObj.answers) || {};
    var qKeys = Object.keys(corr).sort(function (a, b) { return Number(a) - Number(b); });
    if (!qKeys.length) {
      return '<p class="text-xs text-slate-500">No question-level answer key details returned.</p>';
    }
    return '<div class="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-2">' +
      qKeys.map(function (q) {
        var your = ans[q], correct = corr[q];
        var isRight = Number(your) === Number(correct);
        var isSkipped = !your;
        var cls = isRight
          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
          : (isSkipped ? 'bg-slate-50 text-slate-600 border border-slate-200' : 'bg-rose-50 text-rose-700 border border-rose-200');
        return '<div class="rounded-xl p-2 text-center ' + cls + '"><div class="text-[10px] font-bold">Q' + esc(q) + '</div><b>' + (your ? LETTERS[Number(your) - 1] : '—') + ' / ' + LETTERS[Number(correct) - 1] + '</b></div>';
      }).join('') +
    '</div>';
  }

  async function openResultReview(attemptId, fallbackMeta) {
    if (!attemptId) return;
    if (typeof window.openCustomModal !== 'function') {
      toast('Review viewer is unavailable right now.', 'error');
      return;
    }
    var titleText = (fallbackMeta && fallbackMeta.exam_title) ? fallbackMeta.exam_title : 'PDF Exam Answer Review';
    window.openCustomModal(
      '<div class="bg-white rounded-2xl max-w-2xl w-full max-h-[90dvh] overflow-y-auto p-4 sm:p-6 shadow-2xl space-y-4">' +
        '<div class="flex items-center justify-between gap-3 border-b border-slate-100 pb-3">' +
          '<div class="min-w-0 flex-1"><h3 class="text-base sm:text-lg font-extrabold text-slate-900 break-words">' + esc(titleText) + '</h3><p class="text-xs text-slate-500">Loading detailed answer review…</p></div>' +
          '<button type="button" onclick="closeCustomModal()" class="px-3 py-1.5 rounded-xl bg-slate-100 text-xs font-bold text-slate-700 shrink-0">Close</button>' +
        '</div>' +
        '<div class="py-12 text-center text-sm text-slate-400">Loading answers and scores…</div>' +
      '</div>'
    );
    try {
      var r = await resilient(function () { return sb().rpc('pdfx_get_review', { p_attempt: attemptId }); }, 2);
      if (r && r.error) throw r.error;
      var rev = (r && r.data) || {};
      var m = fallbackMeta || {};
      var examTitle = rev.exam_title || m.exam_title || 'PDF Exam';
      var qCount = Number(rev.question_count || m.question_count || Object.keys(rev.correct_answers || {}).length || 0);
      var marksPerQ = Number(rev.marks_per_question || m.marks_per_question || 1);
      var totalMarks = m.total_marks != null ? Number(m.total_marks) : Math.round(qCount * marksPerQ * 100) / 100;
      var scoreVal = rev.score != null ? rev.score : m.score;
      var pctVal = rev.percentage != null ? rev.percentage : m.percentage;
      var cCount = rev.correct_count != null ? rev.correct_count : (m.correct_count || 0);
      var wCount = rev.wrong_count != null ? rev.wrong_count : (m.wrong_count || 0);
      var sCount = rev.skipped_count != null ? rev.skipped_count : (m.skipped_count || 0);
      var timeSec = rev.time_taken_sec != null ? Number(rev.time_taken_sec) : Number(m.time_taken_sec || 0);
      window.openCustomModal(
        '<div class="bg-white rounded-2xl max-w-3xl w-full max-h-[90dvh] overflow-y-auto p-4 sm:p-6 shadow-2xl space-y-5">' +
          '<div class="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">' +
            '<div class="min-w-0 flex-1">' +
              '<div class="flex flex-wrap items-center gap-2 mb-1"><span class="px-2 py-0.5 rounded-md bg-[#F1E2BE] border border-[#C9953A]/35 text-[#1F3D2B] text-[10px] font-extrabold uppercase">PDF Review</span><span class="text-xs font-semibold text-slate-500">' + esc(rev.subject || m.subject || '') + '</span></div>' +
              '<h3 class="text-base sm:text-lg font-extrabold text-slate-900 break-words">' + esc(examTitle) + '</h3>' +
            '</div>' +
            '<button type="button" onclick="closeCustomModal()" class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 shrink-0">Close</button>' +
          '</div>' +
          '<div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">' +
            '<div class="bg-[#FBF7EC] border border-[#C9953A]/30 rounded-xl p-3"><div class="text-xl font-extrabold text-[#1F3D2B]">' + esc(scoreVal != null ? scoreVal : '—') + (totalMarks ? ' / ' + totalMarks : '') + '</div><div class="text-[11px] font-bold text-slate-500">Score</div></div>' +
            '<div class="bg-emerald-50 border border-emerald-200 rounded-xl p-3"><div class="text-xl font-extrabold text-emerald-700">' + (pctVal != null ? esc(pctVal) + '%' : '—') + '</div><div class="text-[11px] font-bold text-slate-500">Percentage</div></div>' +
            '<div class="bg-slate-50 border border-slate-200 rounded-xl p-3"><div class="text-sm font-extrabold text-slate-900">' + cCount + ' / ' + wCount + ' / ' + sCount + '</div><div class="text-[11px] font-bold text-slate-500">Correct / Wrong / Skip</div></div>' +
            '<div class="bg-slate-50 border border-slate-200 rounded-xl p-3"><div class="text-sm font-extrabold text-slate-900">' + (timeSec ? fmtTime(timeSec) : '—') + '</div><div class="text-[11px] font-bold text-slate-500">Time Taken</div></div>' +
          '</div>' +
          '<div>' +
            '<div class="flex items-center justify-between mb-2"><h4 class="font-extrabold text-slate-900 text-sm">Question-by-Question Answer Key (Yours / Correct)</h4></div>' +
            renderReviewGridHtml(rev) +
          '</div>' +
          '<div class="pt-3 border-t border-slate-100 flex justify-end">' +
            '<button type="button" onclick="closeCustomModal()" class="px-5 py-2.5 rounded-xl text-sm font-bold ' + primary + '">Done</button>' +
          '</div>' +
        '</div>'
      );
    } catch (err) {
      var msg = (err && err.message) || 'Answer review is not available yet.';
      window.openCustomModal(
        '<div class="bg-white rounded-2xl max-w-md w-full max-h-[90dvh] overflow-y-auto p-5 sm:p-6 shadow-2xl space-y-4">' +
          '<h3 class="text-lg font-extrabold text-slate-900 break-words">' + esc(titleText) + '</h3>' +
          '<div class="rounded-xl border border-amber-200 bg-amber-50 text-amber-800 p-3.5 text-sm font-semibold break-words">' + esc(msg) + '</div>' +
          '<div class="flex justify-end"><button type="button" onclick="closeCustomModal()" class="px-4 py-2 rounded-xl text-xs font-bold ' + primary + '">Close</button></div>' +
        '</div>'
      );
    }
  }

  function resultPage() {
    var r = S.result || {};
    var reviewMode = String((S.exam && S.exam.review_mode) || r.review_mode || 'immediately').toLowerCase();
    var reviewAllowed = typeof r.results_released === 'boolean' ? r.results_released : canShowReviewNow(S.exam);
    var unavailableMsg = reviewMode === 'never'
      ? 'Your submission has been recorded. Scores and answer review are hidden until released by your teacher.'
      : (reviewMode === 'after_close' && !reviewAllowed
        ? ('Your submission has been recorded. Scores and answer review will be released after the exam closes' + (S.exam && S.exam.ends_at ? ' (' + esc(new Date(S.exam.ends_at).toLocaleString()) + ')' : '') + ', or once released by your teacher.')
        : 'Results and answer review are currently pending release.');
    var goMyResultsBtn = '<button type="button" onclick="navigate(\'my-results\')" class="rounded-xl px-5 py-3 font-bold text-sm border border-slate-300 bg-white text-slate-800 hover:bg-slate-50">View My Results</button>';
    var backBtn = '<button type="button" onclick="pdfxStudent.back()" class="rounded-xl px-5 py-3 font-bold text-sm ' + primary + '">Back to exams</button>';
    if (!reviewAllowed) {
      return '<div class="max-w-3xl mx-auto space-y-5"><div class="' + card + ' p-7 text-center">' +
        '<div class="inline-flex items-center justify-center w-12 h-12 rounded-full bg-amber-50 border border-amber-200 text-amber-700 text-xl font-extrabold mb-3">⏳</div>' +
        '<div class="mb-2"><span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold uppercase tracking-wide bg-amber-50 text-amber-700 border border-amber-200">Pending Release</span></div>' +
        '<h1 class="text-2xl font-extrabold text-slate-900">Exam submitted</h1>' +
        '<p class="text-sm text-slate-600 mt-2 max-w-lg mx-auto">' + (r.auto_submitted ? 'Time ended and your answers were submitted automatically. ' : '') + unavailableMsg + '</p>' +
        '<p class="text-xs text-slate-400 mt-3">This attempt now appears under <strong>My Results</strong> with Pending status.</p>' +
      '</div><div class="flex flex-wrap items-center gap-3">' + goMyResultsBtn + backBtn + '</div></div>';
    }
    var review;
    if (S.review) {
      review = '<div class="' + card + ' p-5"><h2 class="font-extrabold mb-3">Answer review (Yours / Correct)</h2>' + renderReviewGridHtml(S.review) + '</div>';
    } else {
      review = '<div class="' + card + ' p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">' +
        '<div>' +
          '<h2 class="font-extrabold text-slate-900 text-sm">Detailed Answer Review</h2>' +
          '<p class="text-xs text-slate-500 mt-0.5">Load the question-by-question answer key and compare it with your marked choices.</p>' +
          (S.reviewError ? '<p class="text-xs font-semibold text-rose-600 mt-1">' + esc(S.reviewError) + '</p>' : '') +
        '</div>' +
        '<button type="button" ' + (S.reviewLoading ? 'disabled ' : '') + 'onclick="pdfxStudent.loadReview()" class="rounded-xl px-4 py-2.5 text-xs font-extrabold shrink-0 inline-flex items-center justify-center gap-2 ' + primary + ' disabled:opacity-60 disabled:cursor-not-allowed">' +
          (S.reviewLoading ? 'Loading Answer Review…' : 'View Answer Review') +
        '</button>' +
      '</div>';
    }
    return '<div class="max-w-3xl mx-auto space-y-5"><div class="' + card + ' p-7 text-center"><div class="text-4xl mb-2">✓</div><h1 class="text-2xl font-extrabold text-slate-900">Exam submitted</h1><p class="text-sm text-slate-500 mt-1">' + (r.auto_submitted ? 'Your time ended and the exam was submitted automatically.' : 'Your answers have been submitted successfully.') + '</p><div class="text-4xl font-extrabold text-[#2F5A40] mt-5">' + esc(r.score) + '</div><div class="text-xs text-slate-500">Score</div><div class="grid grid-cols-3 gap-3 mt-6"><div class="bg-emerald-50 rounded-xl p-3"><b class="text-xl text-emerald-700">' + (r.correct_count || 0) + '</b><div class="text-xs text-slate-500">Correct</div></div><div class="bg-rose-50 rounded-xl p-3"><b class="text-xl text-rose-700">' + (r.wrong_count || 0) + '</b><div class="text-xs text-slate-500">Wrong</div></div><div class="bg-slate-100 rounded-xl p-3"><b class="text-xl text-slate-700">' + (r.skipped_count || 0) + '</b><div class="text-xs text-slate-500">Skipped</div></div></div><div class="text-sm font-bold mt-4">' + esc(r.percentage) + '%</div></div>' + review + '<div class="flex flex-wrap items-center gap-3">' + goMyResultsBtn + backBtn + '</div></div>';
  }

  function render() {
    var root = $('app'), st = getState();
    if (!root || !isStudent() || !st) return;
    if (S.attempt && !S.result) {
      var existingShell = $('pdfx-exam-shell');
      if (existingShell && existingShell.getAttribute('data-attempt-id') === String(S.attempt.id)) {
        updateSyncPill();
        updatePageIndicator();
        return;
      }
      root.innerHTML = examPage();
      if (window.lucide) lucide.createIcons();
      syncAllAnswerUI();
      updateSyncPill();
      attachPdfGestures();
      if (S.pdf) buildPdfPages(S.renderSeq);
      return;
    }
    if (st.activeRoute === 'available-exams' && S.result) {
      root.innerHTML = renderAppShell(resultPage());
      if (window.lucide) lucide.createIcons();
      return;
    }
    if (typeof oldRender === 'function') {
      oldRender();
    }
  }

  function back() {
    if (S.busy) return;
    flushQueue();
    stopTimer();
    cleanupPdfViewer();
    S.attempt = null; S.exam = null; S.result = null; S.review = null; S.reviewLoading = false; S.reviewError = ''; S.autoSubmitting = false;
    S.pdf = null; S.pdfUrl = ''; S.mobileOmrOpen = false;
    S.dirtyAnswers = {}; S.dirtyFlagged = {}; S.pendingTabDelta = 0; S.submitFailed = false;
    var st = getState();
    if (st) st.activeRoute = 'available-exams';
    loadExams(false);
  }

  var oldNavigate = window.navigate;
  window.navigate = function (route) {
    var targetRoute = route;
    if (isStudent()) {
      var st = getState();
      if (targetRoute === 'pdf-exams') {
        targetRoute = 'available-exams';
        if (st) st.studentExamTypeFilter = 'PDF';
      }
      if (S.result) {
        S.attempt = null; S.result = null; S.review = null; S.reviewLoading = false; S.reviewError = ''; S.exam = null; S.mobileOmrOpen = false;
      }
      if (targetRoute === 'available-exams' && !S.loading) {
        if (!S.loaded) {
          loadExams(false);
        } else if (Date.now() - S.lastLoadedAt > 30000) {
          loadExams(true);
        }
      }
    }
    return oldNavigate.call(this, targetRoute);
  };
  var oldRender = window.render;
  window.render = function () {
    var st = getState();
    if (isStudent() && st && ((S.attempt && !S.result) || (st.activeRoute === 'available-exams' && S.result))) {
      render();
      return;
    }
    return oldRender.apply(this, arguments);
  };

  /* Keyboard shortcuts during active exam on PC */
  document.addEventListener('keydown', function (ev) {
    if (!S.attempt || S.result || !S.exam || !isStudent() || S.busy) return;
    var tag = ev.target && ev.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') { ev.preventDefault(); goQ(S.currentQ + 1); return; }
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') { ev.preventDefault(); goQ(S.currentQ - 1); return; }
    var upper = ev.key.toUpperCase(), optCount = Number(S.exam.option_count);
    var idx = LETTERS.indexOf(upper);
    if (idx >= 0 && idx < optCount) { answer(S.currentQ, idx + 1, false); return; }
    var num = Number(ev.key);
    if (num >= 1 && num <= optCount) { answer(S.currentQ, num, false); }
  });

  window.addEventListener('resize', function () {
    if (!S.attempt || S.result || !S.pdf || S.zoomMode !== 'fit') return;
    var scroller = $('pdfx-pdf-scroll');
    if (!scroller) return;
    var w = scroller.clientWidth;
    if (w === S.lastScrollerWidth) return;
    S.lastScrollerWidth = w;
    previewZoomCssScale();
    scheduleZoomRerender(250);
  });

  var lastTabToastAt = 0;
  document.addEventListener('visibilitychange', function () {
    if (!S.attempt || S.result) return;
    if (document.hidden) {
      S.pendingTabDelta++;
      saveCheckpoint();
      scheduleFlush(5000);
      var now = Date.now();
      if (now - lastTabToastAt > 15000) {
        lastTabToastAt = now;
        toast('Please stay on the exam page. Tab switch recorded.', 'warning');
      }
    } else if (typeof S.timerTick === 'function') {
      S.timerTick();
    }
  });

  window.addEventListener('online', function () {
    if (S.attempt && !S.result) {
      if (S.submitFailed) performSubmit(true);
      else if (hasDirty()) flushQueue();
    }
  });

  function resetStudentPdfState() {
    stopTimer();
    cleanupPdfViewer();
    S.exams = [];
    S.loading = false;
    S.loaded = false;
    S.lastLoadedAt = 0;
    S.listPromise = null;
    S.attempt = null;
    S.exam = null;
    S.result = null;
    S.review = null;
    S.reviewLoading = false;
    S.reviewError = '';
    S.autoSubmitting = false;
    S.message = '';
    S.dirtyAnswers = {};
    S.dirtyFlagged = {};
    S.pendingTabDelta = 0;
    S.submitFailed = false;
    S.mobileOmrOpen = false;
  }

  window.pdfxStudent = {
    start: start, prefetch: prefetchExamPdf, warm: warmPdfViewer, answer: answer, flag: flag, goQ: goQ, focusQ: focusQ,
    changePage: changePage, setZoom: setZoom, setFilter: setFilter,
    toggleMobileOmr: toggleMobileOmr, toggleAutoNext: toggleAutoNext,
    jumpUnanswered: jumpUnanswered, submit: submit, retrySubmit: function () { performSubmit(false); },
    loadReview: loadReview,
    openResultReview: openResultReview,
    getAttemptMeta: getPdfAttemptMeta,
    isExamExhausted: isExamExhausted,
    canShowReviewNow: canShowReviewNow,
    retryPdf: function () {
      if (pdfLoadInFlight && pdfLoadInFlight.seq === S.renderSeq) return;
      S.pdfError = '';
      S.loadStatus = { phase: 'downloading', pct: 15, loaded: 0, total: Number((S.exam && S.exam.pdf_size) || 0) };
      var host = $('pdfx-pages-host');
      var loadCopy = getPdfLoadingCopy();
      if (host) {
        host.innerHTML = '<div id="pdfx-loading-card" class="my-10 mx-auto max-w-md bg-white rounded-2xl border border-slate-200 shadow-sm p-6 text-center space-y-3">' +
          '<div class="w-9 h-9 mx-auto rounded-full border-[3px] border-[#E4EBDD] border-t-[#1F3D2B] animate-spin"></div>' +
          '<div id="pdfx-load-title" class="text-sm font-extrabold text-slate-900">' + esc(loadCopy.title) + '</div>' +
          '<div class="w-full h-2 bg-slate-100 rounded-full overflow-hidden"><div id="pdfx-load-bar" class="h-full bg-[#1F3D2B] transition-all duration-150" style="width:' + loadCopy.barWidth + '%"></div></div>' +
          '<div id="pdfx-load-sub" class="text-xs font-medium text-slate-500">' + esc(loadCopy.sub) + '</div>' +
        '</div>';
      }
      loadPdf();
    },
    ensureLoaded: function (silent) {
      if (!isStudent()) return Promise.resolve([]);
      if (S.loaded) return Promise.resolve(S.exams.slice());
      return loadExams(silent === 'bootstrap' ? 'bootstrap' : (silent !== false));
    },
    reload: function () {
      if (!isStudent()) return Promise.resolve([]);
      return loadExams(false);
    },
    getData: function () {
      return {
        exams: S.exams.slice(),
        loading: S.loading,
        loaded: S.loaded,
        error: S.message || ''
      };
    },
    reset: resetStudentPdfState,
    back: back,
    _page: function () { return S.page; }
  };
})();
