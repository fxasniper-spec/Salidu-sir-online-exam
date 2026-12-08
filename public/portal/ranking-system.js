/* =====================================================================
   SALIDU MADUKRISHAN — COMPLETE RANKING SYSTEM
   Supports:
   1. Single-exam rankings for BOTH MCQ (papers/results) & PDF (pdf_exams/pdf_attempts)
   2. Combined Ranking Groups across multiple sittings & mixed exam types
   3. Unique student deduplication (best / first / latest attempt)
   4. Combination modes: best_sitting, sum, average, weighted
   5. Competition ranking (1,2,2,4) + optional faster-time tie-breaker
   6. Filters: Institute, Batch, District, Date Range, All Students, Search
   7. Admin controls: Open/Closed publish toggle, Top N, Hide/Show Marks & Institute
   8. Student view: Published rankings + "Your rank: X / Y" highlight + own row
   9. Clean A4 Print / Save-PDF Sheet + PNG & CSV export
   ===================================================================== */
(function () {
  'use strict';

  var PAGE_SIZE = 20;
  var GROUP_SELECT_COLS = 'id,title,description,exam_year_id,attempt_rule,combine_mode,tie_breaker_time,is_published,published_at,top_limit,show_marks,show_institute,created_at';

  var R = {
    tab: 'groups', // 'groups' | 'single' | 'demo'
    groups: [],
    selectedGroupId: null,
    selectedGroupDetail: null, // { group, exams, rows, my_entry, total_participants, filters }
    loadingGroups: false,
    loadingBoard: false,
    setupMissing: false,
    errorMsg: '',

    // Multi-group combined view (admin)
    checkedGroupIds: [],
    multiActive: false,
    multiAttemptRule: 'best',
    multiCombineMode: 'sum',
    multiTieBreaker: true,
    multiData: null,

    // In-memory egress caches
    boardCache: {},
    studentDirCache: null, // { byId: Map, byAuthId: Map }

    // Single exam selector state
    pdfExams: [],
    singleKey: '', // 'MCQ:<id>' or 'PDF:<id>'
    singleAttemptRule: 'best',
    singleTieBreaker: true,
    singleData: null,

    // Shared filter & pagination state
    filters: {
      institutes: [], // multi-select array
      batches: [],    // multi-select array
      district: '',
      dateFrom: '',
      dateTo: '',
      search: ''
    },
    page: 1,

    // Modal state for Create/Edit Ranking Group
    modalOpen: false,
    modalGroup: null,
    modalSelectedExams: [] // [{ exam_type, exam_id, title, session_label, weight }]
  };

  function sb() { return window.__classproSb; }
  function getState() {
    return window.__classproGetState ? window.__classproGetState() : (typeof state !== 'undefined' ? state : null);
  }
  function isAdmin() {
    var st = getState();
    return !!(st && st.currentUser && st.currentUser.role === 'admin');
  }
  function isStudent() {
    var st = getState();
    return !!(st && st.currentUser && st.currentUser.role === 'student');
  }
  function isSi() {
    var st = getState();
    return !!(st && st.lang === 'si');
  }
  function resilient(fn, retries) {
    if (typeof window.__classproResilientCall === 'function') {
      return window.__classproResilientCall(fn, retries || 2);
    }
    return fn();
  }
  function toast(msg, type) {
    if (typeof window.showToast === 'function') window.showToast(msg, type || 'info');
  }
  function cleanText(v) {
    if (window.rankingExport && typeof window.rankingExport.cleanText === 'function') {
      return window.rankingExport.cleanText(v);
    }
    var s = String(v == null ? '' : v);
    return s
      .replace(/\$\$([^$\n]{1,80})\$\$/g, '$1')
      .replace(/\$([^$\n]{0,40}[\d#%][^$\n]{0,40})\$/g, '$1');
  }
  function fmtNum(n) {
    var num = Number(n);
    if (!isFinite(num)) return '';
    return String(Math.round(num * 100) / 100);
  }
  function fmtPct(n) {
    if (n == null || n === '') return '—';
    var num = Number(n);
    if (!isFinite(num)) return '—';
    return num.toFixed(1).replace(/\.0$/, '') + '%';
  }
  function esc(v) {
    return cleanText(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function $(id) { return document.getElementById(id); }

  function fmtTime(sec) {
    var s = Number(sec || 0);
    if (!s || s <= 0) return '—';
    var m = Math.floor(s / 60);
    var r = s % 60;
    return m + 'm ' + String(r).padStart(2, '0') + 's';
  }
  function fmtDateShort(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString('en-GB', { year: 'numeric', month: 'short', day: '2-digit' });
  }
  function isMissingSchemaError(err) {
    if (!err) return false;
    var code = String(err.code || '');
    if (code === '42P01' || code === '42703' || code === 'PGRST200' || code === 'PGRST204') return true;
    var msg = String(err.message || err || '');
    return /does not exist|schema cache|could not find a relationship|relation.*ranking_groups|could not find the function.*ranking/i.test(msg);
  }

  /* -------------------------------------------------------------------
     CLIENT-SIDE RANKING ENGINE (Fallback, Multi-Group, Multi-Filter + Tie-Breaking)
     ------------------------------------------------------------------- */
  function hasCohortFilter() {
    var f = R.filters;
    return !!((f.institutes && f.institutes.length) || (f.batches && f.batches.length) || f.district);
  }

  function clearBoardCache(prefix) {
    if (!prefix) {
      R.boardCache = {};
      return;
    }
    Object.keys(R.boardCache).forEach(function (k) {
      if (k.indexOf(prefix) === 0) delete R.boardCache[k];
    });
  }

  function recomputeRanksInPlace(rows, tieBreakerTime) {
    var list = (rows || []).map(function (r) {
      return Object.assign({}, r, { original_rank: r.original_rank != null ? r.original_rank : r.rank });
    });
    if (!list.length) return list;

    var hasNumericMarks = list.some(function (r) { return r.percentage != null || r.score != null; });
    if (hasNumericMarks) {
      list.sort(function (a, b) {
        var pa = Math.round(Number(a.percentage || 0) * 100);
        var pb = Math.round(Number(b.percentage || 0) * 100);
        if (pb !== pa) return pb - pa;
        var sa = Math.round(Number(a.score || 0) * 100);
        var sb = Math.round(Number(b.score || 0) * 100);
        if (sb !== sa) return sb - sa;
        if (tieBreakerTime !== false) {
          var ta = Number(a.time_taken_sec || 0) || 9999999;
          var tb = Number(b.time_taken_sec || 0) || 9999999;
          if (ta !== tb) return ta - tb;
        }
        return String(a.student_name || '').localeCompare(String(b.student_name || ''));
      });
      var prevKey = null;
      var curRank = 0;
      list.forEach(function (row, idx) {
        var pctK = (Math.round(Number(row.percentage || 0) * 100) / 100).toFixed(2);
        var scK = (Math.round(Number(row.score || 0) * 100) / 100).toFixed(2);
        var tK = tieBreakerTime !== false ? (Number(row.time_taken_sec || 0) || 9999999) : 0;
        var rkKey = pctK + '|' + scK + '|' + tK;
        if (rkKey !== prevKey) {
          curRank = idx + 1;
          prevKey = rkKey;
        }
        row.rank = curRank;
      });
    } else {
      // Marks hidden (e.g., student view with show_marks=false): preserve server rank ordering & competition tie groups
      list.sort(function (a, b) {
        var ra = Number(a.original_rank || a.rank || 999999);
        var rb = Number(b.original_rank || b.rank || 999999);
        if (ra !== rb) return ra - rb;
        return String(a.student_name || '').localeCompare(String(b.student_name || ''));
      });
      var prevOrig = null;
      var curOrigRank = 0;
      list.forEach(function (row, idx) {
        var origRk = Number(row.original_rank || row.rank || 0);
        if (origRk <= 0 || origRk !== prevOrig) {
          curOrigRank = idx + 1;
          prevOrig = origRk;
        }
        row.rank = curOrigRank;
      });
    }
    return list;
  }

  function filterAndRankRows(rows, tieBreakerTime) {
    var f = R.filters;
    var instList = Array.isArray(f.institutes) ? f.institutes : (f.institute ? [f.institute] : []);
    var batchList = Array.isArray(f.batches) ? f.batches : (f.batch ? [f.batch] : []);
    var instSet = instList.length ? new Set(instList.map(function (x) { return String(x).trim().toLowerCase(); })) : null;
    var batchSet = batchList.length ? new Set(batchList.map(function (x) { return String(x).trim().toLowerCase(); })) : null;
    var distLow = f.district ? String(f.district).trim().toLowerCase() : '';

    var filtered = (rows || []).filter(function (r) {
      if (instSet && !instSet.has(String(r.institute || '').trim().toLowerCase())) return false;
      if (batchSet && !batchSet.has(String(r.batch || '').trim().toLowerCase())) return false;
      if (distLow && String(r.district || '').trim().toLowerCase() !== distLow) return false;
      return true;
    });

    if (!hasCohortFilter()) {
      return filtered;
    }
    return recomputeRanksInPlace(filtered, tieBreakerTime);
  }

  function computeClientRanking(attempts, opts) {
    var attemptRule = (opts && opts.attemptRule) || 'best';
    var combineMode = (opts && opts.combineMode) || 'best_sitting';
    var tieBreakerTime = opts && opts.tieBreakerTime !== false;
    var f = (opts && opts.filters) || {};

    var instArr = Array.isArray(f.institutes) ? f.institutes : (f.institute ? [f.institute] : []);
    var batchArr = Array.isArray(f.batches) ? f.batches : (f.batch ? [f.batch] : []);
    var instSet = instArr.length ? new Set(instArr.map(function (x) { return String(x).trim().toLowerCase(); })) : null;
    var batchSet = batchArr.length ? new Set(batchArr.map(function (x) { return String(x).trim().toLowerCase(); })) : null;

    var filtered = (attempts || []).filter(function (a) {
      if (instSet && !instSet.has(String(a.institute || '').trim().toLowerCase())) return false;
      if (batchSet && !batchSet.has(String(a.batch || '').trim().toLowerCase())) return false;
      if (f.district && String(a.district || '').trim().toLowerCase() !== String(f.district).trim().toLowerCase()) return false;
      if (f.dateFrom && a.submitted_at && new Date(a.submitted_at) < new Date(f.dateFrom)) return false;
      if (f.dateTo && a.submitted_at && new Date(a.submitted_at) > new Date(f.dateTo + 'T23:59:59')) return false;
      return true;
    });

    function pickAttempt(arr) {
      return arr.slice().sort(function (x, y) {
        if (attemptRule === 'first') return new Date(x.submitted_at || 0) - new Date(y.submitted_at || 0);
        if (attemptRule === 'latest') return new Date(y.submitted_at || 0) - new Date(x.submitted_at || 0);
        // best
        if (Number(y.percentage) !== Number(x.percentage)) return Number(y.percentage) - Number(x.percentage);
        if (Number(y.score) !== Number(x.score)) return Number(y.score) - Number(x.score);
        var tx = Number(x.time_taken_sec || 0) || 9999999;
        var ty = Number(y.time_taken_sec || 0) || 9999999;
        return tx - ty;
      })[0];
    }

    // Group by unique student (ID or normalized phone fallback) -> examKey -> picked attempt
    var byStudent = new Map();
    filtered.forEach(function (a) {
      var sid = String(a.student_id || '').trim() || ('PH:' + String(a.phone || '').replace(/\s+/g, ''));
      if (!byStudent.has(sid)) byStudent.set(sid, { meta: a, byExam: new Map() });
      var bucket = byStudent.get(sid);
      var ekey = (a.exam_type || 'MCQ') + ':' + (a.exam_id || 'single');
      if (!bucket.byExam.has(ekey)) bucket.byExam.set(ekey, []);
      bucket.byExam.get(ekey).push(a);
    });

    var totalGroupWeight = (opts && opts.totalWeight) || 0;
    var totalExamCount = (opts && opts.examCount) || 1;
    var groupMaxMarks = (opts && opts.groupMaxMarks) || 0;

    var aggregated = [];
    byStudent.forEach(function (bucket, sid) {
      var pickedList = [];
      bucket.byExam.forEach(function (arr) { pickedList.push(pickAttempt(arr)); });
      if (!pickedList.length) return;

      var bestOne = pickAttempt(pickedList);
      var finalScore = 0, finalMax = 0, finalPct = 0, totalTime = 0, lastSub = '';

      if (combineMode === 'best_sitting') {
        finalScore = Number(bestOne.score || 0);
        finalMax = Number(bestOne.total_marks || 100);
        finalPct = Number(bestOne.percentage || 0);
        totalTime = Number(bestOne.time_taken_sec || 0);
        lastSub = bestOne.submitted_at || '';
      } else if (combineMode === 'sum') {
        pickedList.forEach(function (p) {
          finalScore += Number(p.score || 0);
          finalMax += Number(p.total_marks || 0);
          totalTime += Number(p.time_taken_sec || 0);
          if (p.submitted_at && (!lastSub || p.submitted_at > lastSub)) lastSub = p.submitted_at;
        });
        var denom = Math.max(groupMaxMarks, finalMax, 1);
        finalMax = denom;
        finalPct = (finalScore / denom) * 100;
      } else if (combineMode === 'average') {
        var sumPct = 0;
        pickedList.forEach(function (p) {
          finalScore += Number(p.score || 0);
          finalMax += Number(p.total_marks || 0);
          sumPct += Number(p.percentage || 0);
          totalTime += Number(p.time_taken_sec || 0);
          if (p.submitted_at && (!lastSub || p.submitted_at > lastSub)) lastSub = p.submitted_at;
        });
        finalMax = Math.max(groupMaxMarks, finalMax, 1);
        finalPct = sumPct / Math.max(totalExamCount, pickedList.length, 1);
      } else if (combineMode === 'weighted') {
        var wSum = 0, wDen = totalGroupWeight || 0;
        pickedList.forEach(function (p) {
          var w = Number(p.weight || 100);
          wSum += Number(p.percentage || 0) * w;
          if (!totalGroupWeight) wDen += w;
          totalTime += Number(p.time_taken_sec || 0);
          if (p.submitted_at && (!lastSub || p.submitted_at > lastSub)) lastSub = p.submitted_at;
        });
        finalPct = wDen > 0 ? (wSum / wDen) : 0;
        finalScore = finalPct;
        finalMax = 100;
      }

      aggregated.push({
        student_id: sid,
        student_name: bucket.meta.student_name || 'Student',
        institute: bucket.meta.institute || 'Unassigned',
        batch: bucket.meta.batch || '',
        district: bucket.meta.district || '',
        whatsapp: bucket.meta.whatsapp || '',
        phone: bucket.meta.phone || '',
        score: Math.round(finalScore * 100) / 100,
        total_marks: Math.round(finalMax * 100) / 100,
        percentage: Math.round(finalPct * 100) / 100,
        time_taken_sec: totalTime,
        exams_completed: pickedList.length,
        last_submitted_at: lastSub || (pickedList[0] && pickedList[0].submitted_at) || ''
      });
    });

    aggregated = recomputeRanksInPlace(aggregated, tieBreakerTime);

    var instSetAll = new Set(), batchSetAll = new Set(), distSetAll = new Set();
    (attempts || []).forEach(function (a) {
      if (a.institute) instSetAll.add(a.institute);
      if (a.batch) batchSetAll.add(a.batch);
      if (a.district) distSetAll.add(a.district);
    });

    return {
      total_participants: aggregated.length,
      rows: aggregated,
      filters: {
        institutes: Array.from(instSetAll).sort(),
        batches: Array.from(batchSetAll).sort(),
        districts: Array.from(distSetAll).sort()
      }
    };
  }

  /* -------------------------------------------------------------------
     30-STUDENT / 3-INSTITUTE SAMPLE DATASET (Offline Test Sandbox)
     Includes rank-2 tie (1, 2, 2, 4) + long Sinhala & institute names
     ------------------------------------------------------------------- */
  function buildSampleDemoDataset() {
    var names = [
      'කවිඳු පෙරේරා',
      'නෙත්මි සිල්වා',
      'හේරත් මුදියන්සේලාගේ තාරුක ජයසිංහ වික්‍රමසිංහ',
      'සඳුනි රත්නායක',
      'දිල්ශාන් ෂෙහාන්ද්‍ර',
      'Kavindu Jayawardena',
      'Nethmi Wickramasinghe',
      'Tharindu Rajapaksa',
      'Sithumi Fernando',
      'Ravindu Perera',
      'මලිති විජේසිංහ',
      'අශාන් බණ්ඩාර',
      'හිරුණි ගුණවර්ධන',
      'Dinithi Karunaratne',
      'Pasindu Bandara',
      'Oshadi Herath',
      'Shehan Gamage',
      'Amaya Samarasinghe',
      'චමෝද් සේනානායක',
      'ඉසුරි දිසානායක',
      'Pasindu Wijeratne',
      'Malsha De Silva',
      'Janith Liyanage',
      'Harini Abeysekera',
      'Chamath Ranasinghe',
      'ලහිරු කුමාර',
      'සුපුන් හේරත්',
      'Dinesh Madushanka',
      'Nipun Wickrama',
      'Shashikala Rajapaksa'
    ];
    var institutes = [
      { name: 'ගුරුමණ්ඩල', district: 'Colombo' },
      { name: 'Znergy', district: 'Kandy' },
      { name: 'මාර්ගගත පන්ති', district: 'Gampaha' }
    ];
    // Intentional tie at 95 (ranks: 1, 2, 2, 4)
    var scores = [98, 95, 95, 92, 90, 89, 88, 86, 85, 84, 83, 82, 81, 80, 79, 78, 76, 75, 74, 72, 71, 70, 68, 66, 65, 63, 61, 59, 56, 54];
    var attempts = names.map(function (name, i) {
      var inst = institutes[i % 3];
      var sc = scores[i];
      // Equal time for the two tied #2 students so both rank #2 even with time tie-breaker active
      var tSec = (i === 1 || i === 2) ? 1680 : (1620 + (i * 27));
      return {
        student_id: 'STU-' + (2001 + i),
        student_name: name,
        institute: inst.name,
        district: inst.district,
        batch: '2028 A/L',
        exam_type: 'MCQ',
        exam_id: 'demo-unit-1',
        score: sc,
        total_marks: 100,
        percentage: sc,
        time_taken_sec: tSec,
        submitted_at: new Date(Date.now() - (i * 3600000)).toISOString()
      };
    });
    // Extra lower sitting for STU-2001 to verify deduplication ("best" keeps 98/100)
    attempts.push({
      student_id: 'STU-2001',
      student_name: names[0],
      institute: institutes[0].name,
      district: institutes[0].district,
      batch: '2028 A/L',
      exam_type: 'MCQ',
      exam_id: 'demo-unit-1',
      score: 74,
      total_marks: 100,
      percentage: 74,
      time_taken_sec: 2400,
      submitted_at: new Date(Date.now() - 86400000).toISOString()
    });
    return attempts;
  }

  /* -------------------------------------------------------------------
     DATA LOADING (SUPABASE)
     ------------------------------------------------------------------- */
  async function loadPdfExamsCatalog() {
    if (!isAdmin()) return;
    try {
      var res = await resilient(function () {
        return sb().from('pdf_exams').select('id,title,subject,grade,question_count,marks_per_question,is_published,created_at').order('created_at', { ascending: false });
      }, 2);
      if (!res.error) R.pdfExams = res.data || [];
    } catch (_) {}
  }

  async function ensureStudentDir(forceRefresh) {
    if (!forceRefresh && R.studentDirCache) return R.studentDirCache;
    var byId = new Map();
    var byAuthId = new Map();
    var st = getState();
    var existingUsers = (st && st.data && st.data.users) || [];
    if (existingUsers.length && !forceRefresh) {
      existingUsers.forEach(function (u) {
        var rec = {
          id: u.id,
          auth_id: u.authId || u.auth_id || null,
          name: u.name || u.id,
          batch: u.batch || '',
          institute: u.institute || 'Unassigned',
          district: u.district || '',
          whatsapp: u.whatsapp || u.phone || '',
          phone: u.phone || ''
        };
        if (rec.id) byId.set(String(rec.id), rec);
        if (rec.auth_id) byAuthId.set(String(rec.auth_id), rec);
      });
    } else if (isAdmin()) {
      var res = await resilient(function () {
        return sb().from('students').select('id,auth_id,name,batch,institute,district,whatsapp,phone');
      }, 2);
      if (res.error && /institute|district|column.*does not exist|schema cache/i.test(res.error.message || '')) {
        res = await resilient(function () {
          return sb().from('students').select('id,auth_id,name,batch,whatsapp,phone');
        }, 2);
      }
      if (!res.error && Array.isArray(res.data)) {
        res.data.forEach(function (s) {
          var rec = {
            id: s.id,
            auth_id: s.auth_id || null,
            name: s.name || s.id,
            batch: s.batch || '',
            institute: s.institute || 'Unassigned',
            district: s.district || '',
            whatsapp: s.whatsapp || s.phone || '',
            phone: s.phone || ''
          };
          if (rec.id) byId.set(String(rec.id), rec);
          if (rec.auth_id) byAuthId.set(String(rec.auth_id), rec);
        });
      }
    }
    R.studentDirCache = { byId: byId, byAuthId: byAuthId };
    return R.studentDirCache;
  }

  async function loadGroups(keepSelection, forceRefresh) {
    if (!isAdmin()) return;
    R.loadingGroups = true;
    R.errorMsg = '';
    R.setupMissing = false;
    if (forceRefresh) clearBoardCache();
    renderHost();
    try {
      var q = sb()
        .from('ranking_groups')
        .select(GROUP_SELECT_COLS + ', ranking_group_exams(id,exam_type,exam_id,session_label,weight,position)')
        .order('created_at', { ascending: false });

      var res = await resilient(function () { return q; }, 2);
      if (res.error) {
        if (isMissingSchemaError(res.error)) {
          R.setupMissing = true;
          R.groups = [];
        } else {
          R.errorMsg = res.error.message || 'Could not load ranking groups.';
        }
        return;
      }
      R.groups = res.data || [];
      // Keep checkedGroupIds valid across reloads
      var validSet = new Set(R.groups.map(function (g) { return g.id; }));
      R.checkedGroupIds = (R.checkedGroupIds || []).filter(function (id) { return validSet.has(id); });
      if (R.checkedGroupIds.length < 2) R.multiActive = false;

      if (R.multiActive) {
        await loadMultiGroupLeaderboard(forceRefresh);
      } else if (R.groups.length > 0) {
        var stillExists = keepSelection && R.groups.some(function (g) { return g.id === R.selectedGroupId; });
        if (!stillExists) R.selectedGroupId = R.groups[0].id;
        await loadGroupLeaderboard(R.selectedGroupId, forceRefresh);
      } else {
        R.selectedGroupId = null;
        R.selectedGroupDetail = null;
      }
    } catch (err) {
      if (isMissingSchemaError(err)) R.setupMissing = true;
      else R.errorMsg = (err && err.message) || String(err);
    } finally {
      R.loadingGroups = false;
      renderHost();
    }
  }

  async function loadGroupLeaderboard(groupId, forceRefresh) {
    if (!isAdmin() || !groupId) return;
    R.multiActive = false;
    R.selectedGroupId = groupId;
    var cacheKey = 'G:' + groupId + '|' + (R.filters.dateFrom || '') + '|' + (R.filters.dateTo || '');
    if (!forceRefresh && R.boardCache[cacheKey]) {
      R.selectedGroupDetail = R.boardCache[cacheKey];
      R.page = 1;
      R.loadingBoard = false;
      renderHost();
      return;
    }

    R.loadingBoard = true;
    renderHost();
    try {
      var res = await resilient(function () {
        return sb().rpc('get_ranking_group_leaderboard', {
          p_group_id: groupId,
          p_institute: null,
          p_batch: null,
          p_district: null,
          p_date_from: R.filters.dateFrom ? new Date(R.filters.dateFrom).toISOString() : null,
          p_date_to: R.filters.dateTo ? new Date(R.filters.dateTo + 'T23:59:59').toISOString() : null
        });
      }, 2);
      if (res.error) {
        if (isMissingSchemaError(res.error)) R.setupMissing = true;
        else toast(res.error.message || 'Could not load leaderboard.', 'error');
        return;
      }
      R.selectedGroupDetail = res.data || null;
      if (res.data) R.boardCache[cacheKey] = res.data;
      R.page = 1;
    } catch (err) {
      toast((err && err.message) || String(err), 'error');
    } finally {
      R.loadingBoard = false;
      renderHost();
    }
  }

  async function loadMultiGroupLeaderboard(forceRefresh) {
    if (!isAdmin()) return;
    var selectedGroups = R.groups.filter(function (g) { return R.checkedGroupIds.indexOf(g.id) !== -1; });
    if (selectedGroups.length < 2) {
      toast('Select at least 2 ranking groups to combine.', 'info');
      return;
    }
    R.multiActive = true;
    var sortedIds = selectedGroups.map(function (g) { return g.id; }).sort().join(',');
    var cacheKey = 'M:' + sortedIds + '|' + R.multiAttemptRule + '|' + R.multiCombineMode + '|' + (R.multiTieBreaker ? 1 : 0) + '|' + (R.filters.dateFrom || '') + '|' + (R.filters.dateTo || '');
    if (!forceRefresh && R.boardCache[cacheKey]) {
      R.multiData = R.boardCache[cacheKey];
      R.page = 1;
      R.loadingBoard = false;
      renderHost();
      return;
    }

    R.loadingBoard = true;
    renderHost();
    try {
      // Gather unique (exam_type, exam_id) across selected groups
      var examMap = new Map();
      selectedGroups.forEach(function (g) {
        (g.ranking_group_exams || []).forEach(function (ge) {
          var k = ge.exam_type + ':' + ge.exam_id;
          if (!examMap.has(k)) {
            examMap.set(k, {
              exam_type: ge.exam_type,
              exam_id: String(ge.exam_id),
              weight: Number(ge.weight || 100)
            });
          }
        });
      });

      var items = Array.from(examMap.values());
      var mcqIds = items.filter(function (x) { return x.exam_type === 'MCQ'; }).map(function (x) { return x.exam_id; });
      var pdfIds = items.filter(function (x) { return x.exam_type === 'PDF'; }).map(function (x) { return x.exam_id; });

      var st = getState();
      var papers = (st && st.data && st.data.papers) || [];
      var paperById = new Map(papers.map(function (p) { return [String(p.id), p]; }));
      var pdfById = new Map((R.pdfExams || []).map(function (e) { return [String(e.id), e]; }));
      var dir = await ensureStudentDir(forceRefresh);

      var groupMaxMarks = 0;
      var totalWeight = 0;
      items.forEach(function (it) {
        totalWeight += Number(it.weight || 100);
        if (it.exam_type === 'MCQ') {
          var p = paperById.get(it.exam_id);
          groupMaxMarks += p ? Number(p.totalMarks || p.totalQuestions || 0) : 0;
        } else {
          var px = pdfById.get(it.exam_id);
          groupMaxMarks += px ? Math.max(Number(px.question_count || 0) * Number(px.marks_per_question || 1), 1) : 0;
        }
      });

      var attempts = [];

      if (mcqIds.length) {
        var mq = sb()
          .from('results')
          .select('id,student_id,student_name,paper_id,score,total_marks,percentage,time_taken_sec,submitted_at')
          .in('paper_id', mcqIds);
        if (R.filters.dateFrom) mq = mq.gte('submitted_at', new Date(R.filters.dateFrom).toISOString());
        if (R.filters.dateTo) mq = mq.lte('submitted_at', new Date(R.filters.dateTo + 'T23:59:59').toISOString());
        var mRes = await resilient(function () { return mq; }, 2);
        if (mRes.error) throw mRes.error;
        (mRes.data || []).forEach(function (r) {
          var u = dir.byId.get(String(r.student_id || '')) || {};
          var exMeta = examMap.get('MCQ:' + r.paper_id);
          attempts.push({
            student_id: r.student_id,
            student_name: u.name || r.student_name || r.student_id,
            institute: u.institute || 'Unassigned',
            batch: u.batch || '',
            district: u.district || '',
            whatsapp: u.whatsapp || u.phone || '',
            phone: u.phone || '',
            exam_type: 'MCQ',
            exam_id: String(r.paper_id),
            weight: exMeta ? exMeta.weight : 100,
            score: Number(r.score || 0),
            total_marks: Number(r.total_marks || 100),
            percentage: Number(r.percentage || 0),
            time_taken_sec: Number(r.time_taken_sec || 0),
            submitted_at: r.submitted_at
          });
        });
      }

      if (pdfIds.length) {
        var pq = sb()
          .from('pdf_attempts')
          .select('id,exam_id,student_id,score,percentage,time_taken_sec,submitted_at')
          .in('exam_id', pdfIds)
          .not('submitted_at', 'is', null);
        if (R.filters.dateFrom) pq = pq.gte('submitted_at', new Date(R.filters.dateFrom).toISOString());
        if (R.filters.dateTo) pq = pq.lte('submitted_at', new Date(R.filters.dateTo + 'T23:59:59').toISOString());
        var pRes = await resilient(function () { return pq; }, 2);
        if (pRes.error) throw pRes.error;
        (pRes.data || []).forEach(function (pa) {
          var u = dir.byAuthId.get(String(pa.student_id || '')) || dir.byId.get(String(pa.student_id || '')) || {};
          var px = pdfById.get(String(pa.exam_id));
          var maxM = px ? Math.max(Number(px.question_count || 0) * Number(px.marks_per_question || 1), 1) : 100;
          var sc = Number(pa.score || 0);
          var pct = pa.percentage != null ? Number(pa.percentage) : (maxM > 0 ? Math.round((sc / maxM) * 10000) / 100 : 0);
          var exMeta = examMap.get('PDF:' + pa.exam_id);
          attempts.push({
            student_id: u.id || pa.student_id,
            student_name: u.name || 'Student',
            institute: u.institute || 'Unassigned',
            batch: u.batch || '',
            district: u.district || '',
            whatsapp: u.whatsapp || u.phone || '',
            phone: u.phone || '',
            exam_type: 'PDF',
            exam_id: String(pa.exam_id),
            weight: exMeta ? exMeta.weight : 100,
            score: sc,
            total_marks: maxM,
            percentage: pct,
            time_taken_sec: Number(pa.time_taken_sec || 0),
            submitted_at: pa.submitted_at
          });
        });
      }

      var computed = computeClientRanking(attempts, {
        attemptRule: R.multiAttemptRule,
        combineMode: R.multiCombineMode,
        tieBreakerTime: R.multiTieBreaker,
        totalWeight: totalWeight,
        examCount: Math.max(items.length, 1),
        groupMaxMarks: groupMaxMarks,
        filters: { dateFrom: R.filters.dateFrom, dateTo: R.filters.dateTo }
      });
      computed.groupTitles = selectedGroups.map(function (g) { return g.title; });
      computed.examCount = items.length;
      R.multiData = computed;
      R.boardCache[cacheKey] = computed;
      R.page = 1;
    } catch (err) {
      toast((err && err.message) || String(err), 'error');
    } finally {
      R.loadingBoard = false;
      renderHost();
    }
  }

  async function loadSingleExamLeaderboard(forceRefresh) {
    if (!R.singleKey) {
      var st = getState();
      var firstMcq = st && st.data && st.data.papers && st.data.papers[0];
      if (firstMcq) R.singleKey = 'MCQ:' + firstMcq.id;
      else if (R.pdfExams[0]) R.singleKey = 'PDF:' + R.pdfExams[0].id;
      else { R.singleData = null; renderHost(); return; }
    }
    var parts = R.singleKey.split(':');
    var examType = parts[0];
    var examId = parts.slice(1).join(':');

    var cacheKey = 'S:' + R.singleKey + '|' + R.singleAttemptRule + '|' + (R.singleTieBreaker ? 1 : 0) + '|' + (R.filters.dateFrom || '') + '|' + (R.filters.dateTo || '');
    if (!forceRefresh && R.boardCache[cacheKey]) {
      R.singleData = R.boardCache[cacheKey];
      R.page = 1;
      R.loadingBoard = false;
      renderHost();
      return;
    }

    R.loadingBoard = true;
    renderHost();
    try {
      var res = await resilient(function () {
        return sb().rpc('admin_get_exam_ranking', {
          p_exam_type: examType,
          p_exam_id: examId,
          p_attempt_rule: R.singleAttemptRule,
          p_tie_breaker_time: R.singleTieBreaker,
          p_institute: null,
          p_batch: null,
          p_district: null,
          p_date_from: R.filters.dateFrom ? new Date(R.filters.dateFrom).toISOString() : null,
          p_date_to: R.filters.dateTo ? new Date(R.filters.dateTo + 'T23:59:59').toISOString() : null
        });
      }, 2);

      if (res.error) {
        // Fallback for MCQ if SQL not yet executed
        if (isMissingSchemaError(res.error) && examType === 'MCQ') {
          var st2 = getState();
          var paper = (st2.data.papers || []).find(function (p) { return p.id === examId; });
          var usersById = new Map((st2.data.users || []).map(function (u) { return [u.id, u]; }));
          var raw = (st2.data.results || [])
            .filter(function (x) { return x.paperId === examId; })
            .map(function (x) {
              var u = usersById.get(x.studentId) || {};
              return {
                student_id: x.studentId,
                student_name: x.studentName || u.name || x.studentId,
                institute: u.institute || 'Unassigned',
                batch: u.batch || '',
                district: u.district || '',
                whatsapp: u.whatsapp || u.phone || '',
                phone: u.phone || '',
                exam_type: 'MCQ',
                exam_id: examId,
                score: x.score,
                total_marks: x.totalMarks,
                percentage: x.percentage,
                time_taken_sec: x.timeTakenSec || 0,
                submitted_at: x.submittedAt
              };
            });
          var computed = computeClientRanking(raw, {
            attemptRule: R.singleAttemptRule,
            combineMode: 'best_sitting',
            tieBreakerTime: R.singleTieBreaker,
            filters: { dateFrom: R.filters.dateFrom, dateTo: R.filters.dateTo }
          });
          computed.exam_title = paper ? paper.title : 'MCQ Exam';
          R.singleData = computed;
          R.boardCache[cacheKey] = computed;
        } else {
          toast(res.error.message || 'Could not compute exam ranking.', 'error');
        }
        return;
      }
      R.singleData = res.data;
      if (res.data) R.boardCache[cacheKey] = res.data;
      R.page = 1;
    } catch (err) {
      toast((err && err.message) || String(err), 'error');
    } finally {
      R.loadingBoard = false;
      renderHost();
    }
  }

  /* -------------------------------------------------------------------
     ADMIN ACTIONS (CREATE / EDIT / PUBLISH / DELETE / EXPORT)
     ------------------------------------------------------------------- */
  function allExamCatalog() {
    var st = getState();
    var out = [];
    ((st && st.data && st.data.papers) || []).forEach(function (p) {
      out.push({ exam_type: 'MCQ', exam_id: String(p.id), title: p.title, meta: 'MCQ · ' + (p.subject || 'Subject') });
    });
    (R.pdfExams || []).forEach(function (e) {
      out.push({ exam_type: 'PDF', exam_id: String(e.id), title: e.title, meta: 'PDF MCQ · ' + e.question_count + ' Qs' });
    });
    return out;
  }

  function openGroupModal(groupId) {
    var existing = groupId ? R.groups.find(function (g) { return g.id === groupId; }) : null;
    R.modalGroup = existing ? Object.assign({}, existing) : {
      id: null,
      title: '',
      description: '',
      exam_year_id: '',
      attempt_rule: 'best',
      combine_mode: 'best_sitting',
      tie_breaker_time: true,
      is_published: false,
      top_limit: null,
      show_marks: true,
      show_institute: true
    };
    var catalog = allExamCatalog();
    var titleByKey = new Map(catalog.map(function (c) { return [c.exam_type + ':' + c.exam_id, c.title]; }));
    R.modalSelectedExams = existing && Array.isArray(existing.ranking_group_exams)
      ? existing.ranking_group_exams.map(function (x) {
          return {
            exam_type: x.exam_type,
            exam_id: x.exam_id,
            title: titleByKey.get(x.exam_type + ':' + x.exam_id) || x.exam_id,
            session_label: x.session_label || '',
            weight: Number(x.weight || 100)
          };
        })
      : [];
    R.modalOpen = true;
    renderModal();
  }

  function closeGroupModal() {
    R.modalOpen = false;
    if (typeof window.closeCustomModal === 'function') window.closeCustomModal();
  }

  function toggleExamInModal(examType, examId, checked) {
    var idx = R.modalSelectedExams.findIndex(function (x) {
      return x.exam_type === examType && x.exam_id === examId;
    });
    if (checked && idx < 0) {
      var cat = allExamCatalog().find(function (c) { return c.exam_type === examType && c.exam_id === examId; });
      R.modalSelectedExams.push({
        exam_type: examType,
        exam_id: examId,
        title: cat ? cat.title : examId,
        session_label: '',
        weight: 100
      });
    } else if (!checked && idx >= 0) {
      R.modalSelectedExams.splice(idx, 1);
    }
    var listHost = $('rk-selected-exams-list');
    if (listHost) listHost.innerHTML = selectedExamsRowsHtml();
  }

  function selectedExamsRowsHtml() {
    if (!R.modalSelectedExams.length) {
      return '<div class="text-xs text-slate-400 py-3 text-center">Select one or more MCQ / PDF exams above to include in this ranking group.</div>';
    }
    var modeEl = $('rk-combine-mode');
    var isWeighted = modeEl ? modeEl.value === 'weighted' : (R.modalGroup && R.modalGroup.combine_mode === 'weighted');
    return R.modalSelectedExams.map(function (ex, i) {
      return (
        '<div class="flex flex-wrap sm:flex-nowrap items-center gap-2 bg-slate-50 rounded-xl p-2.5 border border-slate-200">' +
          '<span class="px-2 py-0.5 rounded-md text-[10px] font-extrabold ' + (ex.exam_type === 'PDF' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900') + '">' + esc(ex.exam_type) + '</span>' +
          '<div class="flex-1 min-w-[140px] text-xs font-bold text-slate-800 truncate">' + esc(ex.title) + '</div>' +
          '<input type="text" placeholder="Sitting label (e.g. Colombo)" value="' + esc(ex.session_label || '') + '" ' +
            'oninput="rankingPortal.updateModalExam(' + i + ',\'session_label\',this.value)" ' +
            'class="w-full sm:w-40 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs outline-none focus:border-[#1F3D2B]" />' +
          '<div class="flex items-center gap-1 ' + (isWeighted ? '' : 'opacity-60') + '">' +
            '<span class="text-[10px] font-bold text-slate-500">Wt%</span>' +
            '<input type="number" min="1" max="1000" step="1" value="' + esc(ex.weight || 100) + '" ' +
              'oninput="rankingPortal.updateModalExam(' + i + ',\'weight\',this.value)" ' +
              'class="w-16 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-center outline-none focus:border-[#1F3D2B]" />' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }

  function renderModal() {
    var g = R.modalGroup;
    if (!g || typeof window.openCustomModal !== 'function') return;
    var st = getState();
    var examYears = (st && st.data && st.data.examYears) || [];
    var catalog = allExamCatalog();
    var selectedSet = new Set(R.modalSelectedExams.map(function (x) { return x.exam_type + ':' + x.exam_id; }));
    var inputCls = 'w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:border-[#1F3D2B]';
    var labelCls = 'block text-[11px] font-bold uppercase text-slate-600 mb-1';

    var catalogHtml = catalog.length
      ? catalog.map(function (c) {
          var key = c.exam_type + ':' + c.exam_id;
          var chk = selectedSet.has(key);
          return (
            '<label class="flex items-center gap-2.5 p-2 rounded-xl hover:bg-slate-50 cursor-pointer border border-transparent hover:border-slate-200">' +
              '<input type="checkbox" ' + (chk ? 'checked' : '') + ' data-etype="' + esc(c.exam_type) + '" data-eid="' + esc(c.exam_id) + '" ' +
                'onchange="rankingPortal.toggleExam(this.dataset.etype, this.dataset.eid, this.checked)" class="w-4 h-4 accent-[#2F5A40] rounded" />' +
              '<span class="px-2 py-0.5 rounded text-[10px] font-extrabold ' + (c.exam_type === 'PDF' ? 'bg-emerald-50 text-emerald-700' : 'bg-[#F3EEDC] text-[#1F3D2B]') + '">' + esc(c.exam_type) + '</span>' +
              '<span class="text-xs font-bold text-slate-800 flex-1 truncate">' + esc(c.title) + '</span>' +
              '<span class="text-[11px] text-slate-400 hidden sm:inline">' + esc(c.meta) + '</span>' +
            '</label>'
          );
        }).join('')
      : '<div class="text-xs text-slate-400 p-4 text-center">No MCQ or PDF exams created yet.</div>';

    window.openCustomModal(
      '<div class="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-2xl border border-slate-100 max-h-[92vh] overflow-y-auto">' +
        '<div class="flex items-center justify-between pb-3 border-b border-slate-100">' +
          '<h3 class="text-lg font-extrabold text-slate-900">' + (g.id ? 'Edit Ranking Group' : 'Create Ranking Group') + '</h3>' +
          '<button type="button" onclick="rankingPortal.closeModal()" class="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100"><i data-lucide="x" class="w-5 h-5"></i></button>' +
        '</div>' +
        '<form onsubmit="rankingPortal.saveGroup(event)" class="space-y-4 mt-4">' +
          '<div class="grid grid-cols-1 sm:grid-cols-3 gap-3">' +
            '<div class="sm:col-span-2"><label class="' + labelCls + '">Ranking Group Title *</label>' +
              '<input type="text" id="rk-title" required value="' + esc(g.title || '') + '" placeholder="e.g. 2028 A/L – Unit 1 Paper" class="' + inputCls + '" /></div>' +
            '<div><label class="' + labelCls + '">Exam Year</label>' +
              '<select id="rk-year" class="' + inputCls + ' bg-white">' +
                '<option value="">All Years</option>' +
                examYears.map(function (y) {
                  return '<option value="' + esc(y.id) + '" ' + (g.exam_year_id === y.id ? 'selected' : '') + '>' + esc(y.year + ' A/L') + '</option>';
                }).join('') +
              '</select></div>' +
          '</div>' +

          '<div><label class="' + labelCls + '">Description / Note (optional)</label>' +
            '<input type="text" id="rk-desc" value="' + esc(g.description || '') + '" placeholder="සියලුම මධ්‍යස්ථාන සහ මාර්ගගත පන්ති ඒකාබද්ධ ශ්‍රේණිගත කිරීම" class="' + inputCls + '" /></div>' +

          '<div class="grid grid-cols-1 sm:grid-cols-3 gap-3">' +
            '<div><label class="' + labelCls + '">If Student Attempts Twice</label>' +
              '<select id="rk-attempt-rule" class="' + inputCls + ' bg-white">' +
                '<option value="best" ' + (g.attempt_rule === 'best' ? 'selected' : '') + '>Use Best Mark</option>' +
                '<option value="first" ' + (g.attempt_rule === 'first' ? 'selected' : '') + '>Use First Attempt</option>' +
                '<option value="latest" ' + (g.attempt_rule === 'latest' ? 'selected' : '') + '>Use Latest Attempt</option>' +
              '</select></div>' +
            '<div><label class="' + labelCls + '">How to Combine Exams</label>' +
              '<select id="rk-combine-mode" onchange="rankingPortal.refreshModalExams()" class="' + inputCls + ' bg-white">' +
                '<option value="best_sitting" ' + (g.combine_mode === 'best_sitting' ? 'selected' : '') + '>Same Exam Across Sittings</option>' +
                '<option value="sum" ' + (g.combine_mode === 'sum' ? 'selected' : '') + '>Sum of Marks</option>' +
                '<option value="average" ' + (g.combine_mode === 'average' ? 'selected' : '') + '>Average %</option>' +
                '<option value="weighted" ' + (g.combine_mode === 'weighted' ? 'selected' : '') + '>Weighted % (Custom Weights)</option>' +
              '</select></div>' +
            '<div><label class="' + labelCls + '">Student View Top Limit</label>' +
              '<select id="rk-top-limit" class="' + inputCls + ' bg-white">' +
                '<option value="" ' + (!g.top_limit ? 'selected' : '') + '>Show All Students</option>' +
                '<option value="10" ' + (Number(g.top_limit) === 10 ? 'selected' : '') + '>Top 10 Only</option>' +
                '<option value="20" ' + (Number(g.top_limit) === 20 ? 'selected' : '') + '>Top 20 Only</option>' +
                '<option value="50" ' + (Number(g.top_limit) === 50 ? 'selected' : '') + '>Top 50 Only</option>' +
              '</select></div>' +
          '</div>' +

          '<div><label class="' + labelCls + '">Attach MCQ & PDF Exams (Mixed Allowed)</label>' +
            '<div class="max-h-44 overflow-y-auto rounded-xl border border-slate-200 p-2 space-y-1 bg-white">' + catalogHtml + '</div>' +
            '<div id="rk-selected-exams-list" class="mt-2 space-y-2">' + selectedExamsRowsHtml() + '</div>' +
          '</div>' +

          '<div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">' +
            '<label class="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer">' +
              '<input type="checkbox" id="rk-tie-time" ' + (g.tie_breaker_time !== false ? 'checked' : '') + ' class="accent-[#2F5A40]" /> Faster time breaks ties' +
            '</label>' +
            '<label class="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer">' +
              '<input type="checkbox" id="rk-show-marks" ' + (g.show_marks !== false ? 'checked' : '') + ' class="accent-[#2F5A40]" /> Show marks & %' +
            '</label>' +
            '<label class="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer">' +
              '<input type="checkbox" id="rk-show-inst" ' + (g.show_institute !== false ? 'checked' : '') + ' class="accent-[#2F5A40]" /> Show institute' +
            '</label>' +
            '<label class="flex items-center gap-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800 cursor-pointer">' +
              '<input type="checkbox" id="rk-published" ' + (g.is_published ? 'checked' : '') + ' class="accent-[#2F5A40]" /> Ranking Open (Publish)' +
            '</label>' +
          '</div>' +

          '<div class="pt-4 flex justify-end gap-2.5 border-t border-slate-100">' +
            '<button type="button" onclick="rankingPortal.closeModal()" class="px-4 py-2.5 rounded-xl text-sm font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>' +
            '<button type="submit" id="rk-save-btn" class="px-5 py-2.5 rounded-xl text-sm font-bold bg-[#1F3D2B] hover:bg-[#2F5A40] text-[#FBF7EC] shadow-sm">Save Ranking Group</button>' +
          '</div>' +
        '</form>' +
      '</div>'
    );
    if (window.lucide) window.lucide.createIcons();
  }

  async function saveGroup(e) {
    e.preventDefault();
    if (!isAdmin()) return;
    var title = ($('rk-title') && $('rk-title').value || '').trim();
    if (!title) { toast('Please enter a ranking group title.', 'error'); return; }
    if (!R.modalSelectedExams.length) { toast('Attach at least one MCQ or PDF exam.', 'error'); return; }

    var topRaw = $('rk-top-limit') ? $('rk-top-limit').value : '';
    var payload = {
      title: title,
      description: ($('rk-desc') && $('rk-desc').value || '').trim() || null,
      exam_year_id: ($('rk-year') && $('rk-year').value) || null,
      attempt_rule: $('rk-attempt-rule') ? $('rk-attempt-rule').value : 'best',
      combine_mode: $('rk-combine-mode') ? $('rk-combine-mode').value : 'best_sitting',
      tie_breaker_time: $('rk-tie-time') ? $('rk-tie-time').checked : true,
      show_marks: $('rk-show-marks') ? $('rk-show-marks').checked : true,
      show_institute: $('rk-show-inst') ? $('rk-show-inst').checked : true,
      is_published: $('rk-published') ? $('rk-published').checked : false,
      top_limit: topRaw ? Number(topRaw) : null
    };

    var btn = $('rk-save-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    try {
      var groupId = R.modalGroup && R.modalGroup.id;
      if (groupId) {
        var upd = await sb().from('ranking_groups').update(payload).eq('id', groupId).select(GROUP_SELECT_COLS).single();
        if (upd.error) throw upd.error;
        var delLinks = await sb().from('ranking_group_exams').delete().eq('group_id', groupId);
        if (delLinks.error) throw delLinks.error;
      } else {
        var ins = await sb().from('ranking_groups').insert(payload).select(GROUP_SELECT_COLS).single();
        if (ins.error) throw ins.error;
        groupId = ins.data.id;
      }

      var links = R.modalSelectedExams.map(function (ex, idx) {
        return {
          group_id: groupId,
          exam_type: ex.exam_type,
          exam_id: ex.exam_id,
          session_label: (ex.session_label || '').trim() || null,
          weight: Math.max(1, Number(ex.weight || 100)),
          position: idx
        };
      });
      var insLinks = await sb().from('ranking_group_exams').insert(links);
      if (insLinks.error) throw insLinks.error;

      closeGroupModal();
      clearBoardCache();
      R.selectedGroupId = groupId;
      toast('Ranking group saved.', 'success');
      await loadGroups(true, true);
    } catch (err) {
      toast((err && err.message) || String(err), 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Save Ranking Group'; }
    }
  }

  async function patchGroupFlag(groupId, patch) {
    if (!isAdmin()) return;
    try {
      var res = await sb().from('ranking_groups').update(patch).eq('id', groupId).select(GROUP_SELECT_COLS).single();
      if (res.error) throw res.error;
      clearBoardCache('G:' + groupId + '|');
      R.groups = R.groups.map(function (g) { return g.id === groupId ? Object.assign({}, g, res.data) : g; });
      if (R.selectedGroupDetail && R.selectedGroupDetail.group && R.selectedGroupDetail.group.id === groupId) {
        R.selectedGroupDetail.group = Object.assign({}, R.selectedGroupDetail.group, res.data);
      }
      toast('Ranking settings updated.', 'success');
      renderHost();
    } catch (err) {
      toast((err && err.message) || String(err), 'error');
    }
  }

  function deleteGroup(groupId, title) {
    if (!isAdmin()) return;
    var doDelete = async function () {
      try {
        var res = await sb().from('ranking_groups').delete().eq('id', groupId);
        if (res.error) throw res.error;
        clearBoardCache();
        R.checkedGroupIds = (R.checkedGroupIds || []).filter(function (id) { return id !== groupId; });
        if (R.checkedGroupIds.length < 2) R.multiActive = false;
        toast('Ranking group deleted.', 'info');
        if (R.selectedGroupId === groupId) R.selectedGroupId = null;
        await loadGroups(false, true);
      } catch (err) {
        toast((err && err.message) || String(err), 'error');
      }
    };
    if (typeof window.showConfirmDialog === 'function') {
      window.showConfirmDialog({
        title: 'Delete Ranking Group?',
        message: 'Delete "' + (title || 'this ranking group') + '"? Student exam results themselves will NOT be deleted.',
        confirmText: 'Delete',
        danger: true,
        onConfirm: doDelete
      });
    } else if (window.confirm('Delete ranking group?')) {
      doDelete();
    }
  }

  /* -------------------------------------------------------------------
     CURRENT VIEW DATA + FILTERING + EXPORT PAYLOAD
     ------------------------------------------------------------------- */
  function getActiveBoardSnapshot() {
    var cohortActive = hasCohortFilter();

    if (R.tab === 'demo') {
      var demoRes = computeClientRanking(buildSampleDemoDataset(), {
        attemptRule: 'best',
        combineMode: 'best_sitting',
        tieBreakerTime: true,
        filters: { dateFrom: R.filters.dateFrom, dateTo: R.filters.dateTo }
      });
      var demoRows = filterAndRankRows(demoRes.rows, true);
      return {
        title: '2028 A/L – Unit 1 Paper (Sample Preview)',
        subtitle: 'Demo preview with 30 students across 3 institutes',
        rows: demoRows,
        totalParticipants: cohortActive ? demoRows.length : demoRes.total_participants,
        filters: demoRes.filters,
        showMarks: true,
        showInstitute: true,
        myEntry: null,
        group: null,
        isMulti: false
      };
    }

    if (R.tab === 'single' && isAdmin()) {
      var sd = R.singleData || { exam_title: 'Single Exam Ranking', rows: [], total_participants: 0, filters: {} };
      var singleRows = filterAndRankRows(sd.rows || [], R.singleTieBreaker);
      return {
        title: sd.exam_title || 'Single Exam Ranking',
        subtitle: R.singleKey ? R.singleKey.split(':')[0] + ' Exam Live Leaderboard' : '',
        rows: singleRows,
        totalParticipants: cohortActive ? singleRows.length : (sd.total_participants || singleRows.length),
        filters: sd.filters || { institutes: [], batches: [], districts: [] },
        showMarks: true,
        showInstitute: true,
        myEntry: null,
        group: null,
        isMulti: false
      };
    }

    if (R.tab === 'groups' && R.multiActive && isAdmin()) {
      var md = R.multiData || { rows: [], total_participants: 0, filters: { institutes: [], batches: [], districts: [] }, groupTitles: [], examCount: 0 };
      var multiRows = filterAndRankRows(md.rows || [], R.multiTieBreaker);
      var titles = md.groupTitles || [];
      var combinedTitle = titles.length === 2
        ? ('Combined: ' + titles.join(' + '))
        : ('Combined Ranking (' + titles.length + ' Groups)');
      return {
        title: combinedTitle,
        subtitle: titles.join(' · ') + (md.examCount ? (' (' + md.examCount + ' unique exams)') : ''),
        rows: multiRows,
        totalParticipants: cohortActive ? multiRows.length : (md.total_participants || multiRows.length),
        filters: md.filters || { institutes: [], batches: [], districts: [] },
        showMarks: true,
        showInstitute: true,
        myEntry: null,
        group: null,
        isMulti: true
      };
    }

    var det = R.selectedGroupDetail;
    var grp = det && det.group;
    var admin = isAdmin();
    var tieOn = grp ? grp.tie_breaker_time !== false : true;
    var grpRows = filterAndRankRows((det && det.rows) || [], tieOn);
    var myEntry = det ? det.my_entry : null;
    if (myEntry && cohortActive) {
      var myMatch = grpRows.find(function (r) {
        return r.is_me || (myEntry.student_id && r.student_id === myEntry.student_id);
      });
      if (myMatch) {
        myEntry = Object.assign({}, myEntry, { rank: myMatch.rank });
      }
    }
    return {
      title: grp ? grp.title : 'Ranking Leaderboard',
      subtitle: grp && grp.description ? grp.description : '',
      rows: grpRows,
      totalParticipants: cohortActive ? grpRows.length : ((det && det.total_participants) || grpRows.length),
      filters: (det && det.filters) || { institutes: [], batches: [], districts: [] },
      showMarks: admin ? true : (grp ? grp.show_marks !== false : true),
      showInstitute: admin ? true : (grp ? grp.show_institute !== false : true),
      previewFlags: grp ? { show_marks: grp.show_marks !== false, show_institute: grp.show_institute !== false } : null,
      myEntry: myEntry,
      group: grp || null,
      isMulti: false
    };
  }

  function applySearchFilter(rows) {
    var q = String(R.filters.search || '').trim().toLowerCase();
    if (!q) return rows || [];
    return (rows || []).filter(function (r) {
      return String(r.student_name || '').toLowerCase().indexOf(q) !== -1 ||
        String(r.student_id || '').toLowerCase().indexOf(q) !== -1 ||
        String(r.institute || '').toLowerCase().indexOf(q) !== -1;
    });
  }

  function buildFilterLabel() {
    var parts = [];
    if (R.filters.institutes && R.filters.institutes.length) parts.push(R.filters.institutes.join(' + '));
    if (R.filters.batches && R.filters.batches.length) parts.push(R.filters.batches.join(' + '));
    if (R.filters.district) parts.push(R.filters.district);
    if (R.filters.dateFrom || R.filters.dateTo) {
      parts.push((R.filters.dateFrom || 'Start') + ' to ' + (R.filters.dateTo || 'Now'));
    }
    if (R.filters.search && R.filters.search.trim()) {
      parts.push('Search: "' + R.filters.search.trim() + '"');
    }
    return parts.join(' · ');
  }

  function exportCurrent(kind) {
    if (kind === 'pdf') {
      printSheet();
      return;
    }
    if (!window.rankingExport) {
      toast('Export module is still loading. Try again in a moment.', 'error');
      return;
    }
    var snap = getActiveBoardSnapshot();
    var rows = applySearchFilter(snap.rows);
    if (!rows.length) {
      toast('No ranking rows to export with the current filters.', 'error');
      return;
    }
    // For admin exporting a Ranking Group, honor the group's show_marks / show_institute switches in the exported sheet too
    var showMarks = snap.group ? snap.group.show_marks !== false : snap.showMarks;
    var showInstitute = snap.group ? snap.group.show_institute !== false : snap.showInstitute;
    var hasSearch = !!(R.filters.search && R.filters.search.trim());
    var totalCount = hasSearch ? rows.length : (snap.totalParticipants || rows.length);
    var payload = {
      title: snap.title,
      dateLabel: fmtDateShort(new Date()),
      totalStudents: totalCount,
      filterLabel: buildFilterLabel(),
      showMarks: showMarks,
      showInstitute: showInstitute,
      rows: rows
    };
    if (kind === 'csv' && typeof window.rankingExport.exportCsv === 'function') window.rankingExport.exportCsv(payload);
    else window.rankingExport.exportPng(payload);
  }

  /* -------------------------------------------------------------------
     HTML RENDERING
     ------------------------------------------------------------------- */
  function computeScreenInstituteMeta(allRows) {
    var cfg = window.RANKING_TEMPLATE_CONFIG || {};
    if (window.rankingExport && typeof window.rankingExport.buildInstituteMeta === 'function') {
      return window.rankingExport.buildInstituteMeta(allRows, cfg);
    }
    var palette = cfg.institutePalette || [
      { bg: '#E4EBDD', text: '#1F3D2B', border: '#C7D6BC' },
      { bg: '#F1E2BE', text: '#7C5314', border: '#DFC58A' },
      { bg: '#F3EEDC', text: '#2F5A40', border: '#D7D1B8' },
      { bg: '#E0F2FE', text: '#075985', border: '#BAE6FD' },
      { bg: '#FCE7F3', text: '#9D174D', border: '#FBCFE8' },
      { bg: '#F3E8FF', text: '#6B21A8', border: '#E9D5FF' }
    ];
    var instColorMap = {};
    var uniqueInsts = [];
    var byInst = {};
    (allRows || []).forEach(function (r) {
      var inst = cleanText(r.institute || '').trim();
      if (inst && inst !== 'Unassigned') {
        if (!Object.prototype.hasOwnProperty.call(instColorMap, inst)) {
          instColorMap[inst] = palette[uniqueInsts.length % palette.length];
          uniqueInsts.push(inst);
        }
        if (!byInst[inst]) byInst[inst] = [];
        byInst[inst].push(r);
      }
    });
    var instRankByRowKey = {};
    Object.keys(byInst).forEach(function (inst) {
      var list = byInst[inst].slice().sort(function (a, b) {
        if (Number(a.rank || 0) && Number(b.rank || 0) && Number(a.rank) !== Number(b.rank)) {
          return Number(a.rank) - Number(b.rank);
        }
        if (Number(b.percentage || 0) !== Number(a.percentage || 0)) return Number(b.percentage || 0) - Number(a.percentage || 0);
        if (Number(b.score || 0) !== Number(a.score || 0)) return Number(b.score || 0) - Number(a.score || 0);
        return (Number(a.time_taken_sec || 0) || 9999999) - (Number(b.time_taken_sec || 0) || 9999999);
      });
      var prevTieKey = null;
      var curInstRank = 0;
      list.forEach(function (item, idx) {
        var overallRk = Number(item.rank || 0);
        var tieKey = overallRk > 0
          ? ('R:' + overallRk)
          : ('S:' + Number(item.percentage || 0).toFixed(2) + '|' + Number(item.score || 0).toFixed(2));
        if (tieKey !== prevTieKey) {
          curInstRank = idx + 1;
          prevTieKey = tieKey;
        }
        var k = (item.student_id || '') + '|' + (item.student_name || '');
        instRankByRowKey[k] = curInstRank;
      });
    });
    return { instColorMap: instColorMap, uniqueInsts: uniqueInsts, instRankByRowKey: instRankByRowKey };
  }

  function podiumHtml(rows, showMarks, showInstitute) {
    var top3 = (rows || []).filter(function (r) { return Number(r.rank) >= 1 && Number(r.rank) <= 3; }).slice(0, 3);
    if (!top3.length) return '';
    var ordered = top3.length >= 3 ? [top3[1], top3[0], top3[2]] : top3;
    return (
      '<div class="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">' +
      ordered.map(function (row, colIdx) {
        var rk = Number(row.rank);
        var isCenter = ordered.length >= 3 ? colIdx === 1 : rk === 1;
        var ring = rk === 1 ? 'border-[#C9953A] bg-gradient-to-b from-[#F3EEDC] to-white shadow-md'
          : rk === 2 ? 'border-slate-300 bg-gradient-to-b from-slate-100 to-white'
          : 'border-[#D4A54A] bg-gradient-to-b from-[#FBF4E1] to-white';
        var pill = rk === 1 ? 'bg-[#1F3D2B] text-[#FBF7EC]' : rk === 2 ? 'bg-slate-200 text-slate-800' : 'bg-[#F1E2BE] text-[#1F3D2B]';
        var label = rk === 1 ? '1st Place · Gold' : rk === 2 ? '2nd Place · Silver' : '3rd Place · Bronze';
        var scoreTxt = row.score != null
          ? fmtNum(row.score) + (row.total_marks ? ' / ' + fmtNum(row.total_marks) : '')
          : '—';
        return (
          '<div class="rounded-2xl border-2 ' + ring + ' p-5 text-center transition ' + (isCenter ? 'md:-translate-y-1.5' : '') + '">' +
            '<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold ' + pill + '">' +
              '#' + rk + ' · ' + label +
            '</span>' +
            '<h3 class="mt-3 text-base font-extrabold text-[#1F3D2B] break-words leading-snug">' + esc(row.student_name) + '</h3>' +
            (showInstitute ? '<p class="text-xs font-semibold text-[#6B7568] mt-1 break-words leading-snug">' + esc(row.institute || 'Unassigned') + '</p>' : '') +
            (showMarks
              ? '<div class="mt-3 inline-flex items-baseline gap-2 px-3.5 py-1.5 rounded-xl bg-[#E4EBDD]/75 border border-[#C7D6BC]">' +
                  '<span class="text-lg font-extrabold text-[#2F5A40]">' + esc(fmtPct(row.percentage)) + '</span>' +
                  '<span class="text-xs font-bold text-slate-600">(' + esc(scoreTxt) + ')</span>' +
                '</div>'
              : '') +
          '</div>'
        );
      }).join('') +
      '</div>'
    );
  }

  function filtersBarHtml(facets, filteredCount) {
    var f = R.filters;
    var insts = (facets && facets.institutes) || [];
    var batches = (facets && facets.batches) || [];
    var dists = (facets && facets.districts) || [];
    var selCls = 'px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 outline-none focus:border-[#1F3D2B]';
    var selectedInstSet = new Set((f.institutes || []).map(function (x) { return String(x).toLowerCase(); }));
    var selectedBatchSet = new Set((f.batches || []).map(function (x) { return String(x).toLowerCase(); }));
    var anyActive = hasCohortFilter() || !!(f.dateFrom || f.dateTo || (f.search && f.search.trim()));

    var multiInstHtml = insts.length
      ? '<div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">' +
          '<span class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mr-1">Institutes (Multi):</span>' +
          '<button type="button" onclick="rankingPortal.clearInstitutes()" class="px-2.5 py-1 rounded-lg text-xs font-bold border transition ' +
            (!selectedInstSet.size ? 'bg-[#1F3D2B] text-[#FBF7EC] border-[#1F3D2B]' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50') + '">All</button>' +
          insts.map(function (x) {
            var on = selectedInstSet.has(String(x).toLowerCase());
            return '<button type="button" data-inst="' + esc(x) + '" onclick="rankingPortal.toggleInstitute(this.dataset.inst)" class="px-2.5 py-1 rounded-lg text-xs font-bold border transition ' +
              (on ? 'bg-[#2F5A40] text-white border-[#2F5A40] shadow-xs' : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100') + '">' +
              (on ? '✓ ' : '') + esc(x) + '</button>';
          }).join('') +
        '</div>'
      : '';

    var multiBatchHtml = batches.length
      ? '<div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">' +
          '<span class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mr-1">Batches (Multi):</span>' +
          '<button type="button" onclick="rankingPortal.clearBatches()" class="px-2.5 py-1 rounded-lg text-xs font-bold border transition ' +
            (!selectedBatchSet.size ? 'bg-[#1F3D2B] text-[#FBF7EC] border-[#1F3D2B]' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50') + '">All</button>' +
          batches.map(function (x) {
            var on = selectedBatchSet.has(String(x).toLowerCase());
            return '<button type="button" data-batch="' + esc(x) + '" onclick="rankingPortal.toggleBatch(this.dataset.batch)" class="px-2.5 py-1 rounded-lg text-xs font-bold border transition ' +
              (on ? 'bg-[#2F5A40] text-[#FBF7EC] border-[#2F5A40] shadow-xs' : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100') + '">' +
              (on ? '✓ ' : '') + esc(x) + '</button>';
          }).join('') +
        '</div>'
      : '';

    return (
      '<div class="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-sm space-y-2.5 no-print">' +
        '<div class="flex flex-wrap items-center gap-2">' +
          '<div class="relative flex-1 min-w-[190px]">' +
            '<i data-lucide="search" class="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"></i>' +
            '<input type="text" id="rk-search-inp" value="' + esc(f.search) + '" oninput="rankingPortal.setSearch(this.value)" ' +
              'placeholder="Search by student name or ID…" class="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs sm:text-sm outline-none focus:border-[#1F3D2B]" />' +
          '</div>' +
          '<select onchange="rankingPortal.setFilter(\'district\', this.value)" class="' + selCls + '">' +
            '<option value="">All Districts</option>' +
            dists.map(function (x) { return '<option value="' + esc(x) + '" ' + (f.district === x ? 'selected' : '') + '>' + esc(x) + '</option>'; }).join('') +
          '</select>' +
          '<input type="date" value="' + esc(f.dateFrom) + '" onchange="rankingPortal.setFilter(\'dateFrom\', this.value)" title="From date" class="' + selCls + '" />' +
          '<input type="date" value="' + esc(f.dateTo) + '" onchange="rankingPortal.setFilter(\'dateTo\', this.value)" title="To date" class="' + selCls + '" />' +
          '<button type="button" onclick="rankingPortal.resetFilters()" class="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700">All Students</button>' +
        '</div>' +
        multiInstHtml +
        multiBatchHtml +
        '<div id="rk-filter-summary" class="' + ((anyActive && filteredCount != null) ? '' : 'hidden ') + 'pt-1 text-[11px] font-semibold text-[#2F5A40] flex flex-wrap items-center justify-between gap-2">' +
          ((anyActive && filteredCount != null)
            ? '<span>Showing ' + esc(filteredCount) + ' filtered student' + (filteredCount === 1 ? '' : 's') + (hasCohortFilter() ? ' · Ranks recalculated dynamically' : '') + '</span>' +
              (buildFilterLabel() ? '<span class="text-slate-500">' + esc(buildFilterLabel()) + '</span>' : '')
            : '') +
        '</div>' +
      '</div>'
    );
  }

  function leaderboardTableHtml(rows, showMarks, showInstitute, examTitle, totalParticipants, instMetaOpt) {
    var filtered = applySearchFilter(rows);
    var total = filtered.length;
    var pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (R.page > pages) R.page = pages;
    var start = (R.page - 1) * PAGE_SIZE;
    var slice = filtered.slice(start, start + PAGE_SIZE);
    var showWhatsAppCol = isAdmin() && window.classproWhatsApp && typeof window.classproWhatsApp.buildResultAnchorHtml === 'function';
    var instMeta = instMetaOpt || computeScreenInstituteMeta(filtered);

    if (!total) {
      return '<div class="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-400">No students match the selected filters yet.</div>';
    }

    return (
      '<div class="bg-white rounded-2xl border border-[#D8E2D0] shadow-sm overflow-hidden">' +
        '<div class="overflow-x-auto">' +
          '<table class="w-full text-left border-collapse min-w-[600px] sm:min-w-[680px]">' +
            '<thead>' +
              '<tr class="bg-[#1F3D2B] text-[11px] font-extrabold uppercase tracking-wider text-[#FBF7EC] border-b-2 border-[#C9953A]">' +
                '<th class="py-2.5 px-2.5 sm:py-3 sm:px-4 w-14 sm:w-16 text-center">Rank</th>' +
                '<th class="py-2.5 px-2.5 sm:py-3 sm:px-4 min-w-[175px] sm:min-w-[210px]">Student Name</th>' +
                (showInstitute ? '<th class="py-2.5 px-2.5 sm:py-3 sm:px-4 min-w-[130px] sm:min-w-[145px]">Institute</th>' : '') +
                (showInstitute ? '<th class="py-2.5 px-2 sm:py-3 sm:px-3 w-20 sm:w-24 text-center">Inst. Rank</th>' : '') +
                (showMarks ? '<th class="py-2.5 px-2.5 sm:py-3 sm:px-4 w-24 sm:w-28 text-right">Marks</th>' : '') +
                (showMarks ? '<th class="py-2.5 px-2.5 sm:py-3 sm:px-4 w-16 sm:w-20 text-right">%</th>' : '') +
                '<th class="py-2.5 px-2.5 sm:py-3 sm:px-4 w-24 text-right hidden sm:table-cell">Time</th>' +
                (showWhatsAppCol ? '<th class="py-2.5 px-2.5 sm:py-3 sm:px-4 w-20 text-right no-print">Share</th>' : '') +
              '</tr>' +
            '</thead>' +
            '<tbody class="divide-y divide-[#E4EBDD] text-xs sm:text-sm">' +
            slice.map(function (r, idx) {
              var rk = Number(r.rank);
              var isTop3 = rk > 0 && rk <= 3;
              var isTop10 = rk > 0 && rk <= 10;
              var badge = rk === 1 ? 'bg-[#1F3D2B] text-[#FBF7EC] ring-2 ring-[#C9953A]'
                : rk === 2 ? 'bg-slate-200 text-slate-800 ring-2 ring-slate-300'
                : rk === 3 ? 'bg-[#F1E2BE] text-[#1F3D2B] ring-2 ring-[#C9953A]'
                : isTop10 ? 'bg-[#1F3D2B] text-[#FBF7EC] ring-1 ring-[#C9953A]'
                : 'bg-[#F3EEDC] text-[#1F3D2B] border border-[#DFC58A]';
              var rowBg = r.is_me
                ? 'bg-[#E4EBDD]/70 ring-1 ring-inset ring-[#5B7355]'
                : isTop3
                  ? 'bg-[#FBF5E4]/85 hover:bg-[#FBF5E4]'
                  : (idx % 2 === 1 ? 'bg-[#FFFDF7] hover:bg-[#FBF7EC]' : 'bg-white hover:bg-[#FBF7EC]');
              var instName = cleanText(r.institute || 'Unassigned').trim() || 'Unassigned';
              var chipSt = (instMeta.instColorMap && instMeta.instColorMap[instName]) || { bg: '#F1F5F9', text: '#475569', border: '#CBD5E1' };
              var rowKey = (r.student_id || '') + '|' + (r.student_name || '');
              var instRk = instMeta.instRankByRowKey && instMeta.instRankByRowKey[rowKey];
              var scoreStr = r.score != null
                ? fmtNum(r.score) + (r.total_marks ? ' / ' + fmtNum(r.total_marks) : '')
                : '—';
              return (
                '<tr class="' + rowBg + ' transition">' +
                  '<td class="py-2.5 px-2.5 sm:py-3 sm:px-4 text-center align-middle">' +
                    '<span class="inline-flex items-center justify-center w-7 h-7 sm:w-8 sm:h-8 rounded-full font-extrabold text-[11px] sm:text-xs ' + badge + '">' + rk + '</span>' +
                  '</td>' +
                  '<td class="py-2.5 px-2.5 sm:py-3 sm:px-4 align-middle">' +
                    '<div class="font-bold text-[#1F3D2B] flex items-center gap-1.5 sm:gap-2 leading-relaxed">' +
                      '<span class="break-words">' + esc(r.student_name) + '</span>' +
                      (r.is_me ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#2F5A40] text-white shrink-0">YOU</span>' : '') +
                    '</div>' +
                    '<div class="text-[10.5px] sm:text-[11px] text-slate-500 font-mono mt-0.5">' +
                      esc(r.student_id || '') + (r.batch ? ' · ' + esc(r.batch) : '') + (r.district ? ' · ' + esc(r.district) : '') +
                    '</div>' +
                  '</td>' +
                  (showInstitute
                    ? '<td class="py-2.5 px-2.5 sm:py-3 sm:px-4 align-middle">' +
                        '<span class="inline-block max-w-[180px] sm:max-w-none break-words px-2 sm:px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-bold leading-snug" style="background:' + chipSt.bg + ';color:' + chipSt.text + ';border:1px solid ' + chipSt.border + ';">' +
                          esc(instName) +
                        '</span>' +
                      '</td>'
                    : '') +
                  (showInstitute
                    ? '<td class="py-2.5 px-2 sm:py-3 sm:px-3 text-center align-middle">' +
                        (instRk
                          ? '<span class="inline-block px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-[#FBF7EC] text-[#1F3D2B] border border-[#DFC58A]">#' + instRk + '</span>'
                          : '<span class="text-xs text-slate-400">—</span>') +
                      '</td>'
                    : '') +
                  (showMarks ? '<td class="py-2.5 px-2.5 sm:py-3 sm:px-4 text-right font-extrabold text-[#2F5A40] tabular-nums align-middle whitespace-nowrap">' + esc(scoreStr) + '</td>' : '') +
                  (showMarks ? '<td class="py-2.5 px-2.5 sm:py-3 sm:px-4 text-right font-extrabold text-[#1F3D2B] tabular-nums align-middle whitespace-nowrap">' + esc(fmtPct(r.percentage)) + '</td>' : '') +
                  '<td class="py-3 px-4 text-right text-xs font-medium text-slate-500 hidden sm:table-cell tabular-nums align-middle whitespace-nowrap">' + fmtTime(r.time_taken_sec) + '</td>' +
                  (showWhatsAppCol
                    ? '<td class="py-3 px-4 text-right align-middle no-print">' +
                        window.classproWhatsApp.buildResultAnchorHtml({
                          studentId: r.student_id,
                          studentName: r.student_name,
                          phone: r.whatsapp || r.phone || '',
                          examTitle: cleanText(examTitle || 'Exam Ranking'),
                          score: r.score,
                          totalMarks: r.total_marks,
                          percentage: r.percentage,
                          rank: rk,
                          totalParticipants: totalParticipants || total
                        }) +
                      '</td>'
                    : '') +
                '</tr>'
              );
            }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>' +
        (pages > 1
          ? '<div class="px-4 py-3 bg-[#FBF7EC] border-t border-[#E4EBDD] flex items-center justify-between text-xs font-semibold text-[#1F3D2B] no-print">' +
              '<span>Showing ' + (start + 1) + '–' + Math.min(start + PAGE_SIZE, total) + ' of ' + total + '</span>' +
              '<div class="flex items-center gap-1.5">' +
                '<button type="button" ' + (R.page <= 1 ? 'disabled' : '') + ' onclick="rankingPortal.setPage(' + (R.page - 1) + ')" class="px-3 py-1.5 rounded-lg border border-[#D8E2D0] bg-white disabled:opacity-40">Prev</button>' +
                '<span class="px-2 font-bold">Page ' + R.page + ' / ' + pages + '</span>' +
                '<button type="button" ' + (R.page >= pages ? 'disabled' : '') + ' onclick="rankingPortal.setPage(' + (R.page + 1) + ')" class="px-3 py-1.5 rounded-lg border border-[#D8E2D0] bg-white disabled:opacity-40">Next</button>' +
              '</div>' +
            '</div>'
          : '') +
      '</div>'
    );
  }

  function renderResultSheetHtml(snap, visibleRows) {
    var cfg = window.RANKING_TEMPLATE_CONFIG || {};
    var siteCfg = window.SITE_CONFIG || {};
    var subject = cfg.subjectHeading || siteCfg.subject || 'උසස් පෙළ සිංහල';
    var teacher = cfg.teacherName || siteCfg.teacherName || 'සලිදු මදුක්‍රිශාන්';
    var phone = cfg.whatsappNumber || siteCfg.phoneIntl || '+94 71 954 8350';
    var filterLabel = buildFilterLabel();
    var todayLabel = fmtDateShort(new Date());
    var instMeta = computeScreenInstituteMeta(visibleRows);
    var showMarks = snap.group ? snap.group.show_marks !== false : snap.showMarks !== false;
    var showInstitute = snap.group ? snap.group.show_institute !== false : snap.showInstitute !== false;
    var total = visibleRows.length;
    var pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    var curPage = Math.min(R.page, pages);

    var headerHtml =
      '<div class="rounded-2xl bg-[#FBF7EC] border border-[#D8E2D0] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">' +
        '<div class="min-w-0">' +
          '<div class="text-xs font-extrabold text-[#2F5A40] tracking-wide">' + esc(subject) + ' · <span class="text-[#1F3D2B]">' + esc(teacher) + '</span></div>' +
          '<div class="text-lg font-extrabold text-[#1F3D2B] leading-snug mt-0.5 break-words">' + esc(snap.title) + '</div>' +
          (filterLabel ? '<div class="text-xs font-semibold text-[#2F5A40] mt-1">' + esc(filterLabel) + '</div>' : '') +
        '</div>' +
        '<div class="flex flex-wrap items-center gap-2 shrink-0">' +
          '<span class="px-3 py-1 rounded-full bg-white border border-[#D8E2D0] text-xs font-bold text-[#1F3D2B]">Date: ' + esc(todayLabel) + '</span>' +
          '<span class="px-3 py-1 rounded-full bg-[#1F3D2B] text-[#FBF7EC] text-xs font-extrabold">' + esc(total) + ' Students</span>' +
        '</div>' +
      '</div>';

    var legendHtml = showInstitute && instMeta.uniqueInsts && instMeta.uniqueInsts.length
      ? '<div class="flex flex-wrap items-center gap-2 px-1">' +
          '<span class="text-[11px] font-extrabold uppercase tracking-wider text-[#1F3D2B]">Institutes:</span>' +
          instMeta.uniqueInsts.map(function (inst) {
            var st = instMeta.instColorMap[inst];
            return '<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold" style="background:' + st.bg + ';border:1px solid ' + st.border + ';color:' + st.text + ';">' +
              '<span class="w-1.5 h-1.5 rounded-full" style="background:' + st.text + ';"></span>' + esc(inst) + '</span>';
          }).join('') +
        '</div>'
      : '';

    var footerHtml =
      '<div class="rounded-2xl bg-[#FBF7EC] border border-[#D8E2D0] px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs font-semibold text-[#1F3D2B]">' +
        '<div class="flex items-center gap-2">' +
          '<span class="font-extrabold text-[#2F5A40]">WhatsApp:</span>' +
          '<span class="font-extrabold">' + esc(phone) + '</span>' +
        '</div>' +
        '<div class="flex items-center gap-3">' +
          '<span class="text-[#6B7568]">Generated on ' + esc(todayLabel) + '</span>' +
          '<span class="px-2.5 py-0.5 rounded-full bg-[#1F3D2B] text-[#FBF7EC] font-extrabold">Page ' + curPage + ' of ' + pages + '</span>' +
        '</div>' +
      '</div>';

    return (
      headerHtml +
      podiumHtml(visibleRows, showMarks, showInstitute) +
      leaderboardTableHtml(visibleRows, showMarks, showInstitute, snap.title, snap.totalParticipants, instMeta) +
      legendHtml +
      footerHtml
    );
  }

  /* -------------------------------------------------------------------
     DEDICATED PRINT SHEET (FULL LIST, CLEAN A4 MARGINS, ZERO URL CHROME)
     ------------------------------------------------------------------- */
  var printListenersBound = false;
  var savedPrintDocTitle = null;

  function buildSafePrintTitle(examTitle) {
    var raw = cleanText(examTitle || '').trim();
    var safe = raw
      .replace(/[\\/:*?"<>|]/g, ' ')
      .replace(/[\x00-\x1F\x7F]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!safe) return 'Exam Ranking';
    if (/ranking/i.test(safe)) return safe.slice(0, 120);
    return (safe + ' - Ranking').slice(0, 120);
  }

  function applyPrintDocTitle(snap) {
    if (savedPrintDocTitle === null) {
      savedPrintDocTitle = document.title;
    }
    var titleText = snap && snap.title ? snap.title : '';
    document.title = buildSafePrintTitle(titleText);
  }

  function restorePrintState() {
    if (document.body) document.body.classList.remove('rk-print-active');
    if (savedPrintDocTitle !== null) {
      document.title = savedPrintDocTitle;
      savedPrintDocTitle = null;
    }
  }

  function ensurePrintSheetInfra() {
    if (!document.head || !document.body) return null;
    if (!document.getElementById('rk-print-style')) {
      var style = document.createElement('style');
      style.id = 'rk-print-style';
      style.textContent =
        '#rk-print-sheet { display: none; }\n' +
        '@media print {\n' +
        '  @page { size: A4 portrait; margin: 0; }\n' +
        '  html, body {\n' +
        '    margin: 0 !important;\n' +
        '    padding: 0 !important;\n' +
        '    background: #ffffff !important;\n' +
        '    height: auto !important;\n' +
        '    -webkit-print-color-adjust: exact !important;\n' +
        '    print-color-adjust: exact !important;\n' +
        '  }\n' +
        '  body.rk-print-active > *:not(#rk-print-sheet) { display: none !important; }\n' +
        '  body.rk-print-active #rk-print-sheet { display: block !important; width: 100% !important; background: #ffffff !important; }\n' +
        '  #rk-print-sheet .rk-print-frame { width: 100%; border-collapse: collapse; table-layout: fixed; }\n' +
        '  #rk-print-sheet .rk-print-frame > thead { display: table-header-group; }\n' +
        '  #rk-print-sheet .rk-print-frame > tfoot { display: table-footer-group; }\n' +
        '  #rk-print-sheet .rk-print-table { width: 100%; border-collapse: separate; border-spacing: 0; table-layout: fixed; }\n' +
        '  #rk-print-sheet .rk-print-table > thead { display: table-header-group; }\n' +
        '  #rk-print-sheet .rk-print-tr,\n' +
        '  #rk-print-sheet .rk-print-podium-table,\n' +
        '  #rk-print-sheet .rk-print-podium-table tr,\n' +
        '  #rk-print-sheet .rk-print-header,\n' +
        '  #rk-print-sheet .rk-print-legend,\n' +
        '  #rk-print-sheet .rk-print-footer {\n' +
        '    break-inside: avoid !important;\n' +
        '    page-break-inside: avoid !important;\n' +
        '  }\n' +
        '  #rk-print-sheet .rk-print-footer {\n' +
        '    position: static !important;\n' +
        '    margin-top: 10px;\n' +
        '  }\n' +
        '}\n' +
        '@media print and (max-width: 560px) {\n' +
        '  #rk-print-sheet .rk-print-frame-cell { padding: 0 4mm 4mm 4mm !important; }\n' +
        '  #rk-print-sheet .rk-print-header { padding: 8px 10px !important; }\n' +
        '  #rk-print-sheet .rk-print-podium-table td { padding: 6px 5px !important; }\n' +
        '  #rk-print-sheet .rk-print-table th,\n' +
        '  #rk-print-sheet .rk-print-table td { padding: 5px 4px !important; font-size: 9px !important; }\n' +
        '  #rk-print-sheet .rk-print-footer { padding: 6px 8px !important; font-size: 8.5px !important; }\n' +
        '}';
      document.head.appendChild(style);
    }

    var sheet = document.getElementById('rk-print-sheet');
    if (!sheet) {
      sheet = document.createElement('div');
      sheet.id = 'rk-print-sheet';
      document.body.appendChild(sheet);
    }

    if (!printListenersBound) {
      printListenersBound = true;
      window.addEventListener('beforeprint', function () {
        var st = getState();
        if (st && st.currentUser && isAdmin() && st.activeRoute === 'rankings') {
          var snap = getActiveBoardSnapshot();
          var visibleRows = applySearchFilter(snap.rows);
          syncPrintSheet(snap, visibleRows);
          document.body.classList.add('rk-print-active');
          applyPrintDocTitle(snap);
        }
      });
      window.addEventListener('afterprint', function () {
        restorePrintState();
      });
    }
    return sheet;
  }

  function clearPrintSheet() {
    restorePrintState();
    var style = document.getElementById('rk-print-style');
    if (style && style.parentNode) style.parentNode.removeChild(style);
    var sheet = document.getElementById('rk-print-sheet');
    if (sheet) sheet.innerHTML = '';
  }

  function buildPrintSheetHtml(snap, visibleRows) {
    var rows = visibleRows || [];
    var cfg = window.RANKING_TEMPLATE_CONFIG || {};
    var siteCfg = window.SITE_CONFIG || {};
    var subject = cfg.subjectHeading || siteCfg.subject || 'උසස් පෙළ සිංහල';
    var teacher = cfg.teacherName || siteCfg.teacherName || 'සලිදු මදුක්‍රිශාන්';
    var phone = cfg.whatsappNumber || siteCfg.phoneIntl || '+94 71 954 8350';
    var filterLabel = buildFilterLabel();
    var todayLabel = fmtDateShort(new Date());
    var instMeta = computeScreenInstituteMeta(rows);
    var showMarks = snap.group ? snap.group.show_marks !== false : snap.showMarks !== false;
    var showInstitute = snap.group ? snap.group.show_institute !== false : snap.showInstitute !== false;
    var fontSi = "'Noto Sans Sinhala','Plus Jakarta Sans',sans-serif";
    var fontUi = "'Plus Jakarta Sans','Noto Sans Sinhala',sans-serif";
    var fontMono = "'JetBrains Mono',monospace";

    if (!rows.length) return '';

    var headerHtml =
      '<div class="rk-print-header" style="background:#FBF7EC;border:1.5px solid #D8E2D0;border-bottom:2.5px solid #C9953A;border-radius:12px;padding:10px 14px;margin-bottom:10px;">' +
        '<table style="width:100%;border-collapse:collapse;table-layout:fixed;"><tr>' +
          '<td style="vertical-align:middle;text-align:left;padding-right:10px;">' +
            '<div style="font-family:' + fontSi + ';font-size:10.5px;font-weight:800;color:#2F5A40;letter-spacing:0.02em;line-height:1.3;">' +
              esc(subject) + ' · <span style="color:#1F3D2B;">' + esc(teacher) + '</span>' +
            '</div>' +
            '<div style="font-family:' + fontSi + ';font-size:15.5px;font-weight:800;color:#1F3D2B;line-height:1.34;margin-top:2px;word-break:normal;overflow-wrap:break-word;">' +
              esc(snap.title) +
            '</div>' +
            (filterLabel
              ? '<div style="font-family:' + fontSi + ';font-size:10.5px;font-weight:700;color:#2F5A40;line-height:1.35;margin-top:3px;word-break:normal;overflow-wrap:break-word;">' + esc(filterLabel) + '</div>'
              : '') +
          '</td>' +
          '<td style="width:136px;vertical-align:middle;text-align:right;white-space:nowrap;">' +
            '<span style="display:inline-block;padding:3px 9px;border-radius:999px;background:#FFFFFF;border:1px solid #D8E2D0;font-family:' + fontUi + ';font-size:9.8px;font-weight:700;color:#1F3D2B;margin-bottom:4px;">Date: ' + esc(todayLabel) + '</span><br/>' +
            '<span style="display:inline-block;padding:3px 10px;border-radius:999px;background:#1F3D2B;font-family:' + fontUi + ';font-size:9.8px;font-weight:800;color:#FBF7EC;">' + esc(rows.length) + ' Students</span>' +
          '</td>' +
        '</tr></table>' +
      '</div>';

    var top3 = rows.filter(function (r) { return Number(r.rank) >= 1 && Number(r.rank) <= 3; }).slice(0, 3);
    var podiumBlock = '';
    if (top3.length) {
      var ordered = top3.length >= 3 ? [top3[1], top3[0], top3[2]] : top3;
      podiumBlock =
        '<table class="rk-print-podium-table" style="width:100%;border-collapse:separate;border-spacing:6px 0;table-layout:fixed;margin:0 0 10px 0;">' +
          '<tr>' +
          ordered.map(function (row) {
            var rk = Number(row.rank);
            var bg = rk === 1 ? '#FBF5E4' : rk === 2 ? '#F8FAFC' : '#FFFBF0';
            var borderCol = rk === 1 ? '#C9953A' : rk === 2 ? '#CBD5E1' : '#D4A54A';
            var pillBg = rk === 1 ? '#1F3D2B' : rk === 2 ? '#E2E8F0' : '#F1E2BE';
            var pillTxt = rk === 1 ? '#FBF7EC' : rk === 2 ? '#1E293B' : '#1F3D2B';
            var label = rk === 1 ? '1st · Gold' : rk === 2 ? '2nd · Silver' : '3rd · Bronze';
            var scoreTxt = row.score != null
              ? fmtNum(row.score) + (row.total_marks ? ' / ' + fmtNum(row.total_marks) : '')
              : '—';
            return (
              '<td style="vertical-align:stretch;background:' + bg + ';border:1.5px solid ' + borderCol + ';border-radius:12px;padding:8px 7px;text-align:center;">' +
                '<span style="display:inline-block;padding:2px 7px;border-radius:999px;background:' + pillBg + ';color:' + pillTxt + ';font-family:' + fontUi + ';font-size:9.2px;font-weight:800;">#' + rk + ' · ' + label + '</span>' +
                '<div style="margin-top:5px;font-family:' + fontSi + ';font-size:11.2px;font-weight:800;color:#1F3D2B;line-height:1.4;word-break:normal;overflow-wrap:anywhere;">' + esc(row.student_name || 'Student') + '</div>' +
                (showInstitute
                  ? '<div style="margin-top:2px;font-family:' + fontSi + ';font-size:9.2px;font-weight:600;color:#6B7568;line-height:1.32;word-break:normal;overflow-wrap:anywhere;">' + esc(row.institute || 'Unassigned') + '</div>'
                  : '') +
                (showMarks
                  ? '<div style="margin-top:5px;display:inline-block;padding:2px 7px;border-radius:8px;background:#E4EBDD;border:1px solid #C7D6BC;font-family:' + fontUi + ';font-size:10.5px;font-weight:800;color:#1F3D2B;">' +
                      '<span style="color:#2F5A40;">' + esc(fmtPct(row.percentage)) + '</span> ' +
                      '<span style="font-size:9.2px;color:#475569;font-weight:700;">(' + esc(scoreTxt) + ')</span>' +
                    '</div>'
                  : '') +
              '</td>'
            );
          }).join('') +
          '</tr>' +
        '</table>';
    }

    var thCss = 'padding:7px 7px;font-family:' + fontUi + ';font-size:9.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.04em;color:#FBF7EC;background:#1F3D2B;border-bottom:2px solid #C9953A;vertical-align:middle;box-sizing:border-box;';
    var wRank = showInstitute && showMarks ? '8%' : (showInstitute || showMarks ? '10%' : '14%');
    var wName = showInstitute && showMarks ? '35%' : (showInstitute ? '46%' : (showMarks ? '58%' : '86%'));
    var wInst = showMarks ? '24%' : '30%';
    var wInstRk = showMarks ? '10%' : '14%';
    var wMarks = showInstitute ? '14%' : '20%';
    var wPct = showInstitute ? '9%' : '12%';

    var colgroup =
      '<colgroup>' +
        '<col style="width:' + wRank + ';" />' +
        '<col style="width:' + wName + ';" />' +
        (showInstitute ? '<col style="width:' + wInst + ';" />' : '') +
        (showInstitute ? '<col style="width:' + wInstRk + ';" />' : '') +
        (showMarks ? '<col style="width:' + wMarks + ';" />' : '') +
        (showMarks ? '<col style="width:' + wPct + ';" />' : '') +
      '</colgroup>';

    var rowsHtml = rows.map(function (r, idx) {
      var rk = Number(r.rank);
      var isTop3 = rk > 0 && rk <= 3;
      var isTop10 = rk > 0 && rk <= 10;
      var bg = isTop3 ? '#FBF5E4' : (idx % 2 === 1 ? '#FFFDF7' : '#FFFFFF');
      var borderBot = idx === rows.length - 1 ? 'border-bottom:1.5px solid #D8E2D0;' : 'border-bottom:1px solid #E4EBDD;';
      var tdCss = 'padding:6.5px 7px;vertical-align:middle;box-sizing:border-box;background:' + bg + ';' + borderBot;
      var circleBg = isTop10 ? '#1F3D2B' : '#F3EEDC';
      var circleTxt = isTop10 ? '#FBF7EC' : '#1F3D2B';
      var circleBorder = isTop10 ? '2px solid #C9953A' : '1px solid #DFC58A';
      var instName = cleanText(r.institute || 'Unassigned').trim() || 'Unassigned';
      var chipSt = (instMeta.instColorMap && instMeta.instColorMap[instName]) || { bg: '#F1F5F9', text: '#475569', border: '#CBD5E1' };
      var rowKey = (r.student_id || '') + '|' + (r.student_name || '');
      var instRk = instMeta.instRankByRowKey && instMeta.instRankByRowKey[rowKey];
      var scoreStr = r.score != null
        ? fmtNum(r.score) + (r.total_marks ? ' / ' + fmtNum(r.total_marks) : '')
        : '—';
      var subMeta = [r.student_id || '', r.batch || '', r.district || ''].filter(Boolean).join(' · ');

      return (
        '<tr class="rk-print-tr">' +
          '<td style="' + tdCss + 'border-left:1.5px solid #D8E2D0;text-align:center;">' +
            '<span style="display:inline-block;width:23px;height:23px;line-height:19px;text-align:center;border-radius:999px;background:' + circleBg + ';color:' + circleTxt + ';border:' + circleBorder + ';font-family:' + fontUi + ';font-size:9.8px;font-weight:800;box-sizing:border-box;">' + rk + '</span>' +
          '</td>' +
          '<td style="' + tdCss + 'text-align:left;">' +
            '<div style="font-family:' + fontSi + ';font-size:11px;font-weight:700;color:#1F3D2B;line-height:1.46;word-break:normal;overflow-wrap:anywhere;">' + esc(r.student_name || 'Student') + '</div>' +
            (subMeta ? '<div style="font-family:' + fontMono + ';font-size:8.8px;font-weight:600;color:#64748B;line-height:1.32;margin-top:1.5px;word-break:normal;overflow-wrap:anywhere;">' + esc(subMeta) + '</div>' : '') +
          '</td>' +
          (showInstitute
            ? '<td style="' + tdCss + 'text-align:left;">' +
                '<span style="display:inline-block;max-width:100%;box-sizing:border-box;padding:2.5px 6px;border-radius:7px;background:' + chipSt.bg + ';color:' + chipSt.text + ';border:1px solid ' + chipSt.border + ';font-family:' + fontSi + ';font-size:9.4px;font-weight:700;line-height:1.35;word-break:normal;overflow-wrap:anywhere;">' + esc(instName) + '</span>' +
              '</td>'
            : '') +
          (showInstitute
            ? '<td style="' + tdCss + 'text-align:center;">' +
                (instRk
                  ? '<span style="display:inline-block;padding:2px 6px;border-radius:999px;background:#FBF7EC;border:1px solid #DFC58A;font-family:' + fontUi + ';font-size:9.6px;font-weight:800;color:#1F3D2B;white-space:nowrap;">#' + instRk + '</span>'
                  : '<span style="color:#94A3B8;font-size:10px;">—</span>') +
              '</td>'
            : '') +
          (showMarks
            ? '<td style="' + tdCss + 'text-align:right;font-family:' + fontUi + ';font-size:10.6px;font-weight:800;color:#2F5A40;white-space:nowrap;">' + esc(scoreStr) + '</td>'
            : '') +
          (showMarks
            ? '<td style="' + tdCss + 'border-right:1.5px solid #D8E2D0;text-align:right;font-family:' + fontUi + ';font-size:10.6px;font-weight:800;color:#1F3D2B;white-space:nowrap;">' + esc(fmtPct(r.percentage)) + '</td>'
            : '') +
        '</tr>'
      );
    }).join('');

    var legendHtml = showInstitute && instMeta.uniqueInsts && instMeta.uniqueInsts.length
      ? '<div class="rk-print-legend" style="margin-top:9px;display:flex;flex-wrap:wrap;align-items:center;gap:5px;">' +
          '<span style="font-family:' + fontUi + ';font-size:9.5px;font-weight:800;text-transform:uppercase;color:#1F3D2B;margin-right:3px;">Institutes:</span>' +
          instMeta.uniqueInsts.map(function (inst) {
            var st = instMeta.instColorMap[inst];
            return '<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;background:' + st.bg + ';border:1px solid ' + st.border + ';color:' + st.text + ';font-family:' + fontSi + ';font-size:9.5px;font-weight:700;">' +
              '<span style="width:5px;height:5px;border-radius:999px;background:' + st.text + ';"></span>' + esc(inst) + '</span>';
          }).join('') +
        '</div>'
      : '';

    var sheetFooterHtml =
      '<div class="rk-print-footer" style="margin-top:10px;background:#FBF7EC;border:1px solid #D8E2D0;border-top:1.5px solid #C9953A;border-radius:10px;padding:6px 12px;font-family:' + fontUi + ';font-size:9.5px;font-weight:700;color:#1F3D2B;">' +
        '<table style="width:100%;border-collapse:collapse;"><tr>' +
          '<td style="text-align:left;"><span style="color:#2F5A40;font-weight:800;">WhatsApp:</span> ' + esc(phone) + '</td>' +
          '<td style="text-align:right;color:#6B7568;">Generated on ' + esc(todayLabel) + ' &nbsp;·&nbsp; <span style="color:#1F3D2B;font-weight:800;">Total: ' + esc(rows.length) + ' Students</span></td>' +
        '</tr></table>' +
      '</div>';

    return (
      '<table class="rk-print-frame">' +
        '<thead><tr><td style="height:8mm;padding:0;border:none;"></td></tr></thead>' +
        '<tfoot><tr><td style="height:8mm;padding:0;border:none;"></td></tr></tfoot>' +
        '<tbody><tr><td class="rk-print-frame-cell" style="padding:0 9mm 2mm 9mm;border:none;vertical-align:top;">' +
          headerHtml +
          podiumBlock +
          '<table class="rk-print-table">' +
            colgroup +
            '<thead><tr>' +
              '<th style="' + thCss + 'border-top-left-radius:10px;text-align:center;">Rank</th>' +
              '<th style="' + thCss + 'text-align:left;">Student Name</th>' +
              (showInstitute ? '<th style="' + thCss + 'text-align:left;">Institute</th>' : '') +
              (showInstitute ? '<th style="' + thCss + 'text-align:center;">Inst. Rank</th>' : '') +
              (showMarks ? '<th style="' + thCss + 'text-align:right;">Marks</th>' : '') +
              (showMarks ? '<th style="' + thCss + 'border-top-right-radius:10px;text-align:right;">%</th>' : '') +
            '</tr></thead>' +
            '<tbody>' + rowsHtml + '</tbody>' +
          '</table>' +
          legendHtml +
          sheetFooterHtml +
        '</td></tr></tbody>' +
      '</table>'
    );
  }

  function syncPrintSheet(snap, visibleRows) {
    var st = getState();
    if (!st || !st.currentUser || !isAdmin() || st.activeRoute !== 'rankings') return;
    var sheet = ensurePrintSheetInfra();
    if (!sheet) return;
    sheet.innerHTML = buildPrintSheetHtml(snap, visibleRows);
  }

  function syncCurrentPrintSheet() {
    var snap = getActiveBoardSnapshot();
    var visibleRows = applySearchFilter(snap.rows);
    syncPrintSheet(snap, visibleRows);
  }

  function printSheet() {
    if (!isAdmin()) return;
    var snap = getActiveBoardSnapshot();
    var visibleRows = applySearchFilter(snap.rows);
    if (!visibleRows.length) {
      toast('No ranking rows to print or save as PDF with the current filters.', 'error');
      return;
    }
    syncPrintSheet(snap, visibleRows);
    document.body.classList.add('rk-print-active');
    applyPrintDocTitle(snap);
    setTimeout(function () {
      try {
        window.print();
      } finally {
        setTimeout(function () {
          restorePrintState();
        }, 1200);
      }
    }, 30);
  }

  function renderSetupBanner() {
    return (
      '<div class="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-950 space-y-2">' +
        '<div class="font-extrabold text-sm">Ranking Database Tables Not Installed Yet</div>' +
        '<p class="text-xs leading-relaxed">Run <code class="px-1.5 py-0.5 rounded bg-white border border-amber-200 font-mono">public/portal/sql/consolidated-portal-fix.sql</code> (or <code class="px-1.5 py-0.5 rounded bg-white border border-amber-200 font-mono">public/portal/sql/ranking-system.sql</code>) in Supabase Dashboard → SQL Editor to unlock Ranking Groups, Student Institute filtering, and Published Student Rankings. Meanwhile, you can use <strong>Single Exam Rankings</strong> (for MCQ) or the <strong>30-Student Sample Preview</strong>.</p>' +
        '<div class="flex flex-wrap gap-2 pt-1">' +
          '<button type="button" onclick="rankingPortal.reload()" class="px-3.5 py-2 rounded-xl bg-[#1F3D2B] text-[#FBF7EC] text-xs font-bold">Retry Connection</button>' +
          '<button type="button" onclick="rankingPortal.setTab(\'demo\')" class="px-3.5 py-2 rounded-xl bg-white border border-amber-300 text-xs font-bold">Open 30-Student Sample Preview</button>' +
        '</div>' +
      '</div>'
    );
  }

  function renderErrorBanner(msg) {
    return (
      '<div class="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-rose-900 space-y-2">' +
        '<div class="font-extrabold text-sm">Could Not Load Rankings</div>' +
        '<p class="text-xs leading-relaxed">' + esc(msg) + '</p>' +
        '<div class="flex flex-wrap gap-2 pt-1">' +
          '<button type="button" onclick="rankingPortal.reload()" class="px-3.5 py-2 rounded-xl bg-[#1F3D2B] text-[#FBF7EC] text-xs font-bold">Retry Connection</button>' +
        '</div>' +
      '</div>'
    );
  }

  function renderAdminPage() {
    var snap = getActiveBoardSnapshot();
    var catalog = allExamCatalog();
    var visibleRows = applySearchFilter(snap.rows);

    var tabBtn = function (id, label) {
      var on = R.tab === id;
      return '<button type="button" onclick="rankingPortal.setTab(\'' + id + '\')" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition ' +
        (on ? 'bg-[#1F3D2B] text-[#FBF7EC] shadow-sm' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50') + '">' + label + '</button>';
    };

    var topBar =
      '<div class="flex flex-col lg:flex-row lg:items-center justify-between gap-4">' +
        '<div>' +
          '<h1 class="text-2xl font-extrabold text-slate-900">' + (isSi() ? 'විභාග ශ්‍රේණිගත කිරීම් (Rankings)' : 'Exam Rankings & Leaderboards') + '</h1>' +
          '<p class="text-sm text-slate-500 mt-0.5">Combine multiple MCQ & PDF sittings, filter across multiple institutes/batches, and print/save PDF, PNG, or CSV.</p>' +
        '</div>' +
        '<div class="flex flex-wrap items-center gap-2 no-print">' +
          '<button type="button" onclick="rankingPortal.refreshBoard()" title="Refresh latest results" class="px-3 py-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-bold inline-flex items-center gap-1.5">' +
            '<i data-lucide="refresh-cw" class="w-4 h-4"></i> Refresh' +
          '</button>' +
          '<button type="button" onclick="rankingPortal.printSheet()" title="Print clean A4 ranking sheet" class="px-3 py-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-bold inline-flex items-center gap-1.5">' +
            '<i data-lucide="printer" class="w-4 h-4"></i> Print' +
          '</button>' +
          '<button type="button" onclick="rankingPortal.printSheet()" title="Open Print / Save as PDF A4 layout" class="px-4 py-2.5 rounded-xl bg-[#2F5A40] hover:bg-[#1F3D2B] text-white text-xs sm:text-sm font-bold shadow-sm inline-flex items-center gap-2">' +
            '<i data-lucide="file-down" class="w-4 h-4"></i> PDF' +
          '</button>' +
          '<button type="button" onclick="rankingPortal.exportPng()" class="px-4 py-2.5 rounded-xl bg-[#1F3D2B] hover:bg-[#2F5A40] text-[#FBF7EC] text-xs sm:text-sm font-bold shadow-sm inline-flex items-center gap-2">' +
            '<i data-lucide="image-down" class="w-4 h-4"></i> PNG' +
          '</button>' +
          '<button type="button" onclick="rankingPortal.exportCsv()" class="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold shadow-sm inline-flex items-center gap-2">' +
            '<i data-lucide="table" class="w-4 h-4"></i> CSV' +
          '</button>' +
        '</div>' +
      '</div>' +
      '<div class="flex flex-wrap items-center justify-between gap-3 no-print">' +
        '<div class="flex flex-wrap gap-2">' +
          tabBtn('groups', 'Ranking Groups (Combined Sittings)') +
          tabBtn('single', 'Single Exam (MCQ & PDF)') +
          tabBtn('demo', '30-Student Sample Preview') +
        '</div>' +
        (R.tab === 'groups' && !R.setupMissing
          ? '<button type="button" onclick="rankingPortal.openGroupModal()" class="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2">' +
              '<i data-lucide="plus" class="w-4 h-4"></i> New Ranking Group' +
            '</button>'
          : '') +
      '</div>';

    var body = '';
    if (R.setupMissing && R.tab === 'groups') {
      body = renderSetupBanner();
    } else if (R.errorMsg && R.tab === 'groups') {
      body = renderErrorBanner(R.errorMsg);
    } else if (R.tab === 'groups') {
      var multiBar = '';
      if (R.groups.length >= 2) {
        if (R.checkedGroupIds.length >= 2) {
          multiBar =
            '<div class="mb-2.5 p-3 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2">' +
              '<div class="text-xs font-extrabold text-emerald-900">' + R.checkedGroupIds.length + ' groups selected</div>' +
              '<div class="flex items-center gap-1.5">' +
                '<button type="button" onclick="rankingPortal.activateMultiGroup()" class="px-3 py-1.5 rounded-xl bg-[#2F5A40] hover:bg-[#1F3D2B] text-white text-xs font-bold shadow-xs">' +
                  (R.multiActive ? 'Recompute' : 'Combine (' + R.checkedGroupIds.length + ')') +
                '</button>' +
                '<button type="button" onclick="rankingPortal.clearCheckedGroups()" class="px-2 py-1.5 rounded-lg text-[11px] font-bold text-slate-600 hover:bg-white">Clear</button>' +
              '</div>' +
            '</div>';
        } else {
          multiBar = '<div class="mb-2 px-1 text-[11px] font-semibold text-slate-400">Tick 2 or more groups below to compute a combined leaderboard.</div>';
        }
      }

      var groupSidebar = R.loadingGroups
        ? '<div class="bg-white rounded-2xl border border-slate-200 p-6 text-center text-xs text-slate-400">Loading ranking groups…</div>'
        : R.groups.length === 0
          ? '<div class="bg-white rounded-2xl border border-slate-200 p-6 text-center space-y-3">' +
              '<p class="text-sm font-bold text-slate-700">No Ranking Groups Yet</p>' +
              '<p class="text-xs text-slate-500">Create a group (e.g. "2028 A/L – Unit 1 Paper") to combine multiple sittings or mix MCQ & PDF exams.</p>' +
              '<button type="button" onclick="rankingPortal.openGroupModal()" class="px-4 py-2 rounded-xl bg-[#1F3D2B] text-[#FBF7EC] text-xs font-bold">+ Create First Group</button>' +
            '</div>'
          : multiBar + '<div class="space-y-2.5">' + R.groups.map(function (g) {
              var active = !R.multiActive && g.id === R.selectedGroupId;
              var isChecked = R.checkedGroupIds.indexOf(g.id) !== -1;
              var exCount = (g.ranking_group_exams || []).length;
              return (
                '<div onclick="rankingPortal.selectGroup(\'' + esc(g.id) + '\')" class="cursor-pointer rounded-2xl border p-4 transition ' +
                  (active ? 'bg-[#FBF7EC] border-[#1F3D2B] shadow-sm ring-1 ring-[#1F3D2B]'
                    : (R.multiActive && isChecked ? 'bg-emerald-50/70 border-emerald-400 shadow-sm' : 'bg-white border-slate-200 hover:border-slate-300')) + '">' +
                  '<div class="flex items-start justify-between gap-2">' +
                    '<div class="flex items-start gap-2 min-w-0">' +
                      '<input type="checkbox" ' + (isChecked ? 'checked' : '') + ' onclick="event.stopPropagation(); rankingPortal.toggleCheckGroup(\'' + esc(g.id) + '\')" title="Select to combine multiple groups" class="mt-0.5 w-4 h-4 accent-[#2F5A40] rounded shrink-0 cursor-pointer" />' +
                      '<div class="font-extrabold text-sm text-slate-900 leading-snug break-words">' + esc(g.title) + '</div>' +
                    '</div>' +
                    '<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold shrink-0 ' + (g.is_published ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-500') + '">' +
                      (g.is_published ? 'OPEN' : 'CLOSED') +
                    '</span>' +
                  '</div>' +
                  '<div class="mt-2 flex items-center justify-between text-[11px] text-slate-500 pl-6">' +
                    '<span>' + exCount + ' exam' + (exCount === 1 ? '' : 's') + ' · ' + esc(g.combine_mode.replace('_', ' ')) + '</span>' +
                    '<div class="flex items-center gap-1" onclick="event.stopPropagation()">' +
                      '<button type="button" onclick="rankingPortal.openGroupModal(\'' + esc(g.id) + '\')" title="Edit" class="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600"><i data-lucide="edit-3" class="w-3.5 h-3.5"></i></button>' +
                      '<button type="button" onclick="rankingPortal.deleteGroup(\'' + esc(g.id) + '\', \'' + esc(g.title) + '\')" title="Delete" class="p-1.5 rounded-lg hover:bg-rose-50 text-rose-600"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>' +
                    '</div>' +
                  '</div>' +
                '</div>'
              );
            }).join('') + '</div>';

      var selectedGrp = snap.group;
      var controlsBar = '';
      if (snap.isMulti) {
        controlsBar =
          '<div class="bg-white rounded-2xl border border-emerald-200 p-4 shadow-sm space-y-3">' +
            '<div class="flex flex-wrap items-start justify-between gap-3">' +
              '<div>' +
                '<div class="inline-flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-wider text-[#2F5A40]">Multi-Group Combined Ranking</div>' +
                '<div class="font-extrabold text-base text-slate-900 mt-0.5">' + esc(snap.title) + '</div>' +
                '<div class="text-xs text-slate-500 mt-0.5">' + esc(snap.subtitle) + ' · ' + snap.totalParticipants + ' unique student(s)</div>' +
              '</div>' +
              '<button type="button" onclick="rankingPortal.exitMultiGroup()" class="px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700">Exit Combined View</button>' +
            '</div>' +
            '<div class="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">' +
              '<select onchange="rankingPortal.setMultiOption(\'mode\', this.value)" class="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700">' +
                '<option value="sum" ' + (R.multiCombineMode === 'sum' ? 'selected' : '') + '>Combine: Sum of Marks</option>' +
                '<option value="average" ' + (R.multiCombineMode === 'average' ? 'selected' : '') + '>Combine: Average %</option>' +
                '<option value="weighted" ' + (R.multiCombineMode === 'weighted' ? 'selected' : '') + '>Combine: Weighted %</option>' +
                '<option value="best_sitting" ' + (R.multiCombineMode === 'best_sitting' ? 'selected' : '') + '>Combine: Best Sitting</option>' +
              '</select>' +
              '<select onchange="rankingPortal.setMultiOption(\'rule\', this.value)" class="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700">' +
                '<option value="best" ' + (R.multiAttemptRule === 'best' ? 'selected' : '') + '>Attempt: Best Mark</option>' +
                '<option value="first" ' + (R.multiAttemptRule === 'first' ? 'selected' : '') + '>Attempt: First Attempt</option>' +
                '<option value="latest" ' + (R.multiAttemptRule === 'latest' ? 'selected' : '') + '>Attempt: Latest Attempt</option>' +
              '</select>' +
              '<label class="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer">' +
                '<input type="checkbox" ' + (R.multiTieBreaker ? 'checked' : '') + ' onchange="rankingPortal.setMultiOption(\'tie\', this.checked)" class="accent-[#2F5A40]" /> Faster time breaks ties' +
              '</label>' +
            '</div>' +
          '</div>';
      } else if (selectedGrp) {
        controlsBar =
          '<div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">' +
            '<div>' +
              '<div class="font-extrabold text-base text-slate-900">' + esc(selectedGrp.title) + '</div>' +
              '<div class="text-xs text-slate-500">' + snap.totalParticipants + ' unique student(s) · Attempt: ' + esc(selectedGrp.attempt_rule) + ' · Mode: ' + esc(selectedGrp.combine_mode.replace('_', ' ')) + '</div>' +
            '</div>' +
            '<div class="flex flex-wrap items-center gap-2">' +
              '<button type="button" onclick="rankingPortal.togglePublish(\'' + esc(selectedGrp.id) + '\', ' + (!selectedGrp.is_published) + ')" class="px-3 py-1.5 rounded-xl text-xs font-bold border ' +
                (selectedGrp.is_published ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-slate-100 border-slate-200 text-slate-700') + '">' +
                (selectedGrp.is_published ? 'Ranking Open (Click to Close)' : 'Ranking Closed (Publish)') +
              '</button>' +
              '<button type="button" onclick="rankingPortal.toggleFlag(\'' + esc(selectedGrp.id) + '\', \'show_marks\', ' + (!selectedGrp.show_marks) + ')" class="px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 bg-white text-slate-700">' +
                (selectedGrp.show_marks ? 'Marks: Visible' : 'Marks: Hidden') +
              '</button>' +
              '<button type="button" onclick="rankingPortal.toggleFlag(\'' + esc(selectedGrp.id) + '\', \'show_institute\', ' + (!selectedGrp.show_institute) + ')" class="px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 bg-white text-slate-700">' +
                (selectedGrp.show_institute ? 'Institute: Visible' : 'Institute: Hidden') +
              '</button>' +
              '<select onchange="rankingPortal.setTopLimit(\'' + esc(selectedGrp.id) + '\', this.value)" class="px-2.5 py-1.5 rounded-xl text-xs font-bold border border-slate-200 bg-white text-slate-700">' +
                '<option value="" ' + (!selectedGrp.top_limit ? 'selected' : '') + '>Student View: All</option>' +
                '<option value="10" ' + (Number(selectedGrp.top_limit) === 10 ? 'selected' : '') + '>Student View: Top 10</option>' +
                '<option value="20" ' + (Number(selectedGrp.top_limit) === 20 ? 'selected' : '') + '>Student View: Top 20</option>' +
                '<option value="50" ' + (Number(selectedGrp.top_limit) === 50 ? 'selected' : '') + '>Student View: Top 50</option>' +
              '</select>' +
            '</div>' +
          '</div>';
      }

      var showBoard = snap.isMulti || !!selectedGrp;
      body =
        '<div class="grid grid-cols-1 lg:grid-cols-[290px_minmax(0,1fr)] gap-5 items-start">' +
          '<div class="no-print">' + groupSidebar + '</div>' +
          '<div class="space-y-4">' +
            '<div class="no-print">' + controlsBar + '</div>' +
            (showBoard ? filtersBarHtml(snap.filters, visibleRows.length) : '') +
            (R.loadingBoard
              ? '<div class="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-400">Calculating rankings…</div>'
              : showBoard
                ? '<div id="rk-results-host" class="space-y-4">' + renderResultSheetHtml(snap, visibleRows) + '</div>'
                : '') +
          '</div>' +
        '</div>';
    } else if (R.tab === 'single') {
      var selectorBar =
        '<div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm flex flex-wrap items-center gap-3 no-print">' +
          '<div class="flex-1 min-w-[220px]">' +
            '<label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Select MCQ or PDF Exam</label>' +
            '<select onchange="rankingPortal.selectSingleExam(this.value)" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-800 outline-none focus:border-[#1F3D2B]">' +
              (catalog.length ? catalog.map(function (c) {
                var k = c.exam_type + ':' + c.exam_id;
                return '<option value="' + esc(k) + '" ' + (R.singleKey === k ? 'selected' : '') + '>[' + esc(c.exam_type) + '] ' + esc(c.title) + '</option>';
              }).join('') : '<option value="">No exams available</option>') +
            '</select>' +
          '</div>' +
          '<div>' +
            '<label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Attempt Rule</label>' +
            '<select onchange="rankingPortal.setSingleOption(\'rule\', this.value)" class="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700">' +
              '<option value="best" ' + (R.singleAttemptRule === 'best' ? 'selected' : '') + '>Best Mark</option>' +
              '<option value="first" ' + (R.singleAttemptRule === 'first' ? 'selected' : '') + '>First Attempt</option>' +
              '<option value="latest" ' + (R.singleAttemptRule === 'latest' ? 'selected' : '') + '>Latest Attempt</option>' +
            '</select>' +
          '</div>' +
          '<label class="flex items-center gap-2 mt-4 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer">' +
            '<input type="checkbox" ' + (R.singleTieBreaker ? 'checked' : '') + ' onchange="rankingPortal.setSingleOption(\'tie\', this.checked)" class="accent-[#2F5A40]" /> Faster time breaks ties' +
          '</label>' +
        '</div>';

      body =
        '<div class="space-y-4">' +
          selectorBar +
          filtersBarHtml(snap.filters, visibleRows.length) +
          (R.loadingBoard
            ? '<div class="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-400">Calculating ranking…</div>'
            : '<div id="rk-results-host" class="space-y-4">' + renderResultSheetHtml(snap, visibleRows) + '</div>') +
        '</div>';
    } else {
      body =
        '<div class="space-y-4">' +
          '<div class="rounded-2xl bg-[#FBF7EC] border border-[#E4EBDD] p-4 flex flex-wrap items-center justify-between gap-3 no-print">' +
            '<div class="text-xs sm:text-sm font-semibold text-[#1F3D2B]"><strong>Sample Sandbox (30 Students · 3 Institutes):</strong> Test Sinhala/English rendering, tie handling (#2 = #2 -> #4), multi-filters, and A4 Print / Save PDF, PNG, or CSV output.</div>' +
            '<span class="px-3 py-1 rounded-full bg-white text-xs font-extrabold text-[#2F5A40]">' + snap.totalParticipants + ' Participants</span>' +
          '</div>' +
          filtersBarHtml(snap.filters, visibleRows.length) +
          '<div id="rk-results-host" class="space-y-4">' +
            renderResultSheetHtml(snap, visibleRows) +
          '</div>' +
        '</div>';
    }

    return '<div class="space-y-5">' + topBar + body + '</div>';
  }

  var searchTimer = null;

  function renderSearchResultsOnly() {
    var st = getState();
    if (!st || !st.currentUser || !isAdmin() || st.activeRoute !== 'rankings') return;
    var host = $('rk-results-host');
    if (!host) {
      renderHost();
      return;
    }
    var snap = getActiveBoardSnapshot();
    var visibleRows = applySearchFilter(snap.rows);
    host.innerHTML = renderResultSheetHtml(snap, visibleRows);
    syncPrintSheet(snap, visibleRows);

    var summaryEl = $('rk-filter-summary');
    if (summaryEl) {
      var f = R.filters;
      var anyActive = hasCohortFilter() || !!(f.dateFrom || f.dateTo || (f.search && f.search.trim()));
      if (anyActive) {
        var label = buildFilterLabel();
        summaryEl.classList.remove('hidden');
        summaryEl.innerHTML =
          '<span>Showing ' + esc(visibleRows.length) + ' filtered student' + (visibleRows.length === 1 ? '' : 's') +
          (hasCohortFilter() ? ' · Ranks recalculated dynamically' : '') + '</span>' +
          (label ? '<span class="text-slate-500">' + esc(label) + '</span>' : '');
      } else {
        summaryEl.classList.add('hidden');
        summaryEl.innerHTML = '';
      }
    }
  }

  function renderHost() {
    clearTimeout(searchTimer);
    searchTimer = null;
    var st = getState();
    var root = $('app');
    if (!root || !st || !st.currentUser || !isAdmin() || st.activeRoute !== 'rankings') return;
    var html = renderAdminPage();
    if (typeof window.renderAppShell === 'function') {
      root.innerHTML = window.renderAppShell(html);
      if (window.lucide) window.lucide.createIcons();
      syncCurrentPrintSheet();
      window.dispatchEvent(new CustomEvent('classpro-rendered', { detail: { route: st.activeRoute } }));
    }
  }

  /* -------------------------------------------------------------------
     NON-INVASIVE ROUTER / NAVIGATION HOOKS (ADMIN ONLY)
     ------------------------------------------------------------------- */
  var oldGetNav = window.getNavItems;
  window.getNavItems = function () {
    var items = oldGetNav ? oldGetNav() : [];
    if (!isAdmin()) return items;
    var label = isSi() ? 'ශ්‍රේණිගත කිරීම්' : 'Rankings';
    if (!items.some(function (x) { return x.id === 'rankings'; })) {
      var targetIdx = items.findIndex(function (x) { return x.id === 'analytics'; });
      var item = { id: 'rankings', label: label, icon: 'trophy' };
      if (targetIdx >= 0) items.splice(targetIdx + 1, 0, item);
      else items.push(item);
    }
    return items;
  };

  var oldNavigate = window.navigate;
  window.navigate = function (route) {
    if (route === 'rankings') {
      var st = getState();
      if (!st || !st.currentUser) return oldNavigate ? oldNavigate.apply(this, arguments) : undefined;
      if (!isAdmin()) {
        clearPrintSheet();
        return oldNavigate ? oldNavigate.call(this, 'dashboard') : undefined;
      }
      st.activeRoute = 'rankings';
      st.editingPaperId = null;
      st.viewingResultId = null;
      st.mobileSidebarOpen = false;
      st.profileMenuOpen = false;
      loadPdfExamsCatalog();
      loadGroups(true, false);
      return;
    }
    clearPrintSheet();
    return oldNavigate ? oldNavigate.apply(this, arguments) : undefined;
  };

  var oldRender = window.render;
  window.render = function () {
    var st = getState();
    if (st && st.currentUser && st.activeRoute === 'rankings') {
      if (!isAdmin()) {
        clearPrintSheet();
        st.activeRoute = 'dashboard';
        return oldRender ? oldRender.apply(this, arguments) : undefined;
      }
      renderHost();
      return;
    }
    clearPrintSheet();
    return oldRender ? oldRender.apply(this, arguments) : undefined;
  };

  function reloadActiveBoard(force) {
    if (!isAdmin()) return;
    if (R.tab === 'groups') {
      if (R.multiActive) loadMultiGroupLeaderboard(force);
      else if (R.selectedGroupId) loadGroupLeaderboard(R.selectedGroupId, force);
      else renderHost();
    } else if (R.tab === 'single') {
      loadSingleExamLeaderboard(force);
    } else {
      renderHost();
    }
  }

  window.rankingPortal = {
    setTab: function (tab) {
      if (!isAdmin()) return;
      R.tab = tab;
      R.page = 1;
      if (tab === 'single') loadSingleExamLeaderboard(false);
      else if (tab === 'groups') loadGroups(true, false);
      else renderHost();
    },
    reload: function () {
      if (!isAdmin()) return;
      clearBoardCache();
      R.studentDirCache = null;
      loadPdfExamsCatalog();
      loadGroups(true, true);
    },
    refreshBoard: function () {
      if (!isAdmin()) return;
      clearBoardCache();
      R.studentDirCache = null;
      loadPdfExamsCatalog();
      reloadActiveBoard(true);
    },
    selectGroup: function (gid) { if (isAdmin()) loadGroupLeaderboard(gid, false); },
    toggleCheckGroup: function (gid) {
      if (!isAdmin()) return;
      var idx = R.checkedGroupIds.indexOf(gid);
      if (idx >= 0) R.checkedGroupIds.splice(idx, 1);
      else R.checkedGroupIds.push(gid);
      if (R.checkedGroupIds.length < 2) R.multiActive = false;
      renderHost();
    },
    clearCheckedGroups: function () {
      if (!isAdmin()) return;
      R.checkedGroupIds = [];
      R.multiActive = false;
      renderHost();
    },
    activateMultiGroup: function () { if (isAdmin()) loadMultiGroupLeaderboard(false); },
    exitMultiGroup: function () {
      if (!isAdmin()) return;
      R.multiActive = false;
      R.page = 1;
      if (R.selectedGroupId) loadGroupLeaderboard(R.selectedGroupId, false);
      else renderHost();
    },
    setMultiOption: function (kind, val) {
      if (!isAdmin()) return;
      if (kind === 'mode') R.multiCombineMode = val;
      else if (kind === 'rule') R.multiAttemptRule = val;
      else R.multiTieBreaker = !!val;
      loadMultiGroupLeaderboard(false);
    },
    openGroupModal: function () { if (isAdmin()) openGroupModal.apply(null, arguments); },
    closeModal: function () { if (isAdmin()) closeGroupModal(); },
    toggleExam: function () { if (isAdmin()) toggleExamInModal.apply(null, arguments); },
    updateModalExam: function (idx, field, val) {
      if (!isAdmin()) return;
      if (R.modalSelectedExams[idx]) R.modalSelectedExams[idx][field] = val;
    },
    refreshModalExams: function () {
      if (!isAdmin()) return;
      var host = $('rk-selected-exams-list');
      if (host) host.innerHTML = selectedExamsRowsHtml();
    },
    saveGroup: function () { if (isAdmin()) saveGroup.apply(null, arguments); },
    togglePublish: function (gid, next) { if (isAdmin()) patchGroupFlag(gid, { is_published: !!next }); },
    toggleFlag: function (gid, key, next) { if (isAdmin()) { var p = {}; p[key] = !!next; patchGroupFlag(gid, p); } },
    setTopLimit: function (gid, val) { if (isAdmin()) patchGroupFlag(gid, { top_limit: val ? Number(val) : null }); },
    deleteGroup: function () { if (isAdmin()) deleteGroup.apply(null, arguments); },
    selectSingleExam: function (k) { if (isAdmin()) { R.singleKey = k; loadSingleExamLeaderboard(false); } },
    setSingleOption: function (kind, val) {
      if (!isAdmin()) return;
      if (kind === 'rule') R.singleAttemptRule = val;
      else R.singleTieBreaker = !!val;
      loadSingleExamLeaderboard(false);
    },
    toggleInstitute: function (inst) {
      if (!isAdmin()) return;
      var arr = R.filters.institutes || [];
      var idx = arr.findIndex(function (x) { return String(x).toLowerCase() === String(inst).toLowerCase(); });
      if (idx >= 0) arr.splice(idx, 1);
      else arr.push(inst);
      R.filters.institutes = arr;
      R.page = 1;
      renderHost();
    },
    clearInstitutes: function () {
      if (!isAdmin()) return;
      R.filters.institutes = [];
      R.page = 1;
      renderHost();
    },
    toggleBatch: function (batch) {
      if (!isAdmin()) return;
      var arr = R.filters.batches || [];
      var idx = arr.findIndex(function (x) { return String(x).toLowerCase() === String(batch).toLowerCase(); });
      if (idx >= 0) arr.splice(idx, 1);
      else arr.push(batch);
      R.filters.batches = arr;
      R.page = 1;
      renderHost();
    },
    clearBatches: function () {
      if (!isAdmin()) return;
      R.filters.batches = [];
      R.page = 1;
      renderHost();
    },
    setFilter: function (key, val) {
      if (!isAdmin()) return;
      R.filters[key] = val;
      R.page = 1;
      if (key === 'dateFrom' || key === 'dateTo') {
        reloadActiveBoard(false);
      } else {
        renderHost();
      }
    },
    resetFilters: function () {
      if (!isAdmin()) return;
      clearTimeout(searchTimer);
      searchTimer = null;
      var dateChanged = !!(R.filters.dateFrom || R.filters.dateTo);
      R.filters = { institutes: [], batches: [], district: '', dateFrom: '', dateTo: '', search: '' };
      R.page = 1;
      if (dateChanged) reloadActiveBoard(false);
      else renderHost();
    },
    setSearch: function (val) {
      if (!isAdmin()) return;
      R.filters.search = val;
      R.page = 1;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        searchTimer = null;
        renderSearchResultsOnly();
      }, 120);
    },
    setPage: function (p) {
      if (!isAdmin()) return;
      clearTimeout(searchTimer);
      searchTimer = null;
      R.page = Math.max(1, p);
      renderSearchResultsOnly();
    },
    printSheet: printSheet,
    exportPdf: function () { if (isAdmin()) printSheet(); },
    exportPng: function () { if (isAdmin()) exportCurrent('png'); },
    exportCsv: function () { if (isAdmin()) exportCurrent('csv'); }
  };
})();
