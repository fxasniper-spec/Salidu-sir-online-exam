/* =====================================================================
   PDF → MCQ AUTO-EXTRACTOR  (+ UTF-8 CSV export / import)
   Standalone add-on for the /portal/ Paper Builder.

   - Reads a typed (text-layer) MCQ question paper PDF in the browser with
     PDF.js (same CDN build the student PDF exam already uses).
   - Parses numbered questions with options (1)-(5), 1)-5), (A)-(E), or (අ)-(ඉ).
   - Detects legacy non-Unicode Sinhala font encodings (e.g. FM / FMAbhaya /
     Wijesekara) and replacement characters (\uFFFD / \uFFFC), showing a clear
     Sinhala + English warning banner advising Unicode PDF or UTF-8 CSV.
   - Shows an editable preview table (question, options 1-5, correct answer, marks).
   - "Download CSV (UTF-8)" writes a BOM-prefixed UTF-8 CSV (Sinhala-safe).
   - "Import Questions to Exam" pushes the rows into the open paper using the
     existing paper.questions shape ({id,text,options,correctIndex,marks,explanation})
     and the existing saveDataAsync() sync. No schema / RPC changes.
   - A question CSV (same columns) can also be loaded back into the table.

   Entry point: window.openPdfMcqImportModal(paperId)
   ===================================================================== */
(function () {
  'use strict';

  var PDFJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  var PDFJS_WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  var PDFJS_CMAP_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/cmaps/';
  var MAX_PDF_BYTES = 20 * 1024 * 1024;
  var MAX_CSV_BYTES = 2 * 1024 * 1024;
  var MAX_QUESTIONS = 300;
  var MAX_OPTIONS = 5;
  var DIGITS = '12345';
  var LETTERS = 'ABCDE';
  var SINHALA_LABELS = ['අ', 'ආ', 'ඇ', 'ඈ', 'ඉ'];

  /* ------------------------------------------------------------------
     Unicode & text normalization helpers
     ------------------------------------------------------------------ */
  function toNfc(s) {
    var str = String(s == null ? '' : s);
    return typeof str.normalize === 'function' ? str.normalize('NFC') : str;
  }

  function normalizeText(s) {
    return toNfc(s)
      .replace(/\u00A0/g, ' ')
      .replace(/[\uFF08]/g, '(').replace(/[\uFF09]/g, ')')
      .replace(/[\u200B\uFEFF]/g, '')          // keep ZWJ/ZWNJ: Sinhala conjuncts need them
      .replace(/[ \t]+/g, ' ')
      .trim();
  }

  /* ------------------------------------------------------------------
     Legacy Sinhala font detection (FM / FMAbhaya / Wijesekara / broken)
     ------------------------------------------------------------------ */
  function countMatches(str, re) {
    var m = str.match(re);
    return m ? m.length : 0;
  }

  function detectLegacySinhala(text) {
    var str = String(text || '');
    var replacementCount = countMatches(str, /[\uFFFD\uFFFC]/g);
    var puaCount = countMatches(str, /[\uE000-\uF8FF]/g);
    var unicodeSinhalaCount = countMatches(str, /[\u0D80-\u0DFF]/g);
    var latinWordChars = countMatches(str, /[A-Za-z]/g);

    // Latin-1 / extended symbols used as Sinhala glyphs in FM / FMAbhaya / DL-Manel
    var fmAccentedCount = countMatches(
      str,
      /[±¾¿¼½¡¢£¤¥¦§¨©ª«¬®¯°²³´µ¶·¸¹º»À-ÖØ-öø-ÿ]/g
    );

    // Distinct FM-Abhaya ASCII & punctuation patterns rarely found in English
    var fmPatternScore = 0;
    fmPatternScore += countMatches(str, /[a-z][A-Z][a-z]/g) * 2; // mixed-case inside word e.g. jHdmdr, ksIamdok
    fmPatternScore += countMatches(str, /\b[A-Za-z.]{1,12};a\b/g) * 2; // hal-tha ';a' e.g. Ndú;h;a
    fmPatternScore += countMatches(str, /[a-zA-Z]{1,8}%[a-zA-Z]/g) * 2; // rakaaraanshaya '%' e.g. m%d, l%s
    fmPatternScore += countMatches(str, /[a-zA-Z],[a-zA-Z]|[a-zA-Z]<[a-zA-Z<]/g) * 2; // ',' = ල, '<' = ළ inside words
    fmPatternScore += countMatches(str, /\bw'fmd'i'|\b(?:jHd|ksI|wdrï|NdK|ld¾|mß|iuÕ|f,i|fmf|fyd|wOH|ixj|iajd|oaú)/g) * 3;
    fmPatternScore += countMatches(str, /\bf[a-zA-Z.,;]{2,}/g); // kombuwa 'f' prefix e.g. f,i, fiajd, fmdÿ
    fmPatternScore += countMatches(str, /\s(?:h|fõ|fha|ls|y|o)'(?:\s|$)/g) * 2; // FM period "'" after particle

    var legacyScore = fmAccentedCount + fmPatternScore;

    // Trigger when replacement/PUA chars appear, or strong FM legacy signature with little/no Unicode Sinhala
    var isLegacy = false;
    var reason = '';

    if (replacementCount > 0) {
      isLegacy = true;
      reason = 'replacement_chars';
    } else if (puaCount > 3 && unicodeSinhalaCount < 10) {
      isLegacy = true;
      reason = 'pua_glyphs';
    } else if (unicodeSinhalaCount < 15 && (legacyScore >= 8 || (fmAccentedCount >= 3 && fmPatternScore >= 4))) {
      isLegacy = true;
      reason = 'fm_legacy_pattern';
    } else if (
      unicodeSinhalaCount > 0 &&
      latinWordChars > 40 &&
      legacyScore > unicodeSinhalaCount * 0.5 &&
      fmPatternScore >= 6
    ) {
      isLegacy = true;
      reason = 'mixed_legacy_encoding';
    }

    return {
      isLegacy: isLegacy,
      hasReplacementChars: replacementCount > 0,
      replacementCount: replacementCount,
      unicodeCount: unicodeSinhalaCount,
      legacyScore: legacyScore,
      reason: reason
    };
  }

  /* ------------------------------------------------------------------
     Pure helpers: text -> questions
     ------------------------------------------------------------------ */
  var PAGE_NOISE_RE = /^[-–—\s]*(?:page\s*)?\d{1,3}(?:\s*(?:of|\/)\s*\d{1,3})?[-–—\s]*$/i;
  function isPageNoise(line) {
    if (!PAGE_NOISE_RE.test(line)) return false;
    // A bare number is only noise when wrapped in dashes or labelled "page"
    return /[-–—]/.test(line) || /page/i.test(line);
  }

  var ANSWER_SECTION_RE = /^\s*(?:answer\s*key|answers\b|marking\s*scheme|පිළිතුරු\s*පත්‍රය|පිළිතුරු\s*:|ලකුණු\s*දීමේ)/i;
  // Supports 1., 01', 1), 1-, 1:, Q1., Question 1:
  var Q_START_RE = /^\s*(?:Q(?:uestion)?\.?\s*)?0*(\d{1,3})\s*(['.\-:]|\))\s*(?=\S)/i;

  function labelIndex(label, style) {
    var raw = toNfc(String(label || '')).trim();
    if (style === 'sinhala') return SINHALA_LABELS.indexOf(raw);
    var up = raw.toUpperCase();
    if (style === 'letters') return LETTERS.indexOf(up);
    return DIGITS.indexOf(up);
  }

  /** Split one question block into stem + options for a given label style.
      Supported styles:
        - 'digits':        (1)–(5)
        - 'digits_rparen': 1)–5)
        - 'letters':       (A)–(E)
        - 'sinhala':       (අ)–(ඉ) (covers (අ)–(ඈ))
      Tries every index-0 marker as a possible start and keeps the longest
      sequential run (ties go to the later start), so "(1) and (2)" inside
      a question stem is ignored. */
  function splitOptions(block, style) {
    var src = toNfc(String(block || ''));
    var re;
    if (style === 'digits_rparen') {
      re = /(^|\s)([1-5])\)\s*/g;
    } else if (style === 'letters') {
      re = /(^|\s)\(\s*([A-Ea-e])\s*\)\s*/g;
    } else if (style === 'sinhala') {
      re = /(^|\s)\(\s*([අආඇඈඉ])\s*\)\s*/g;
    } else {
      // Allow optional non-paren prefix when PDF.js glues text before (5), while keeping run validation strict
      re = /(^|\s|(?<=[A-Za-z.\u0D80-\u0DFF]))\(\s*([1-5])\s*\)\s*/g;
    }

    var marks = [], m;
    while ((m = re.exec(src)) !== null) {
      var prefixLen = m[1] ? m[1].length : 0;
      marks.push({
        idx: labelIndex(m[2], style),
        start: m.index + prefixLen,
        end: re.lastIndex
      });
    }

    var best = [];
    for (var a = 0; a < marks.length; a++) {
      if (marks[a].idx !== 0) continue;
      var run = [marks[a]], expected = 1;
      for (var b = a + 1; b < marks.length && expected < MAX_OPTIONS; b++) {
        if (marks[b].idx === expected) {
          run.push(marks[b]);
          expected++;
        }
      }
      if (run.length >= best.length) best = run;
    }

    if (!best.length) return { stem: src, options: [] };
    var stem = src.slice(0, best[0].start);
    var options = best.map(function (f, i) {
      var to = (i + 1 < best.length) ? best[i + 1].start : src.length;
      return src.slice(f.end, to);
    });
    return { stem: stem, options: options };
  }

  function cleanPiece(s) {
    return toNfc(String(s || ''))
      .replace(/\s*\n\s*/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  function bestOptionSplit(block) {
    var styles = ['digits', 'digits_rparen', 'letters', 'sinhala'];
    var best = { r: { stem: block, options: [] }, style: null };
    for (var i = 0; i < styles.length; i++) {
      var st = styles[i];
      var res = splitOptions(block, st);
      if (res.options.length > best.r.options.length) {
        best = { r: res, style: st === 'digits_rparen' ? 'digits' : st };
      }
    }
    return best;
  }

  function parseBlock(num, block) {
    var pick = bestOptionSplit(block);
    return {
      number: num,
      text: cleanPiece(pick.r.stem),
      options: pick.r.options.map(cleanPiece),
      style: pick.r.options.length ? pick.style : null
    };
  }

  /** Pre-split merged lines where a fill-in blank "(……)" sits right before the next question number */
  function expandMergedQuestionLines(rawText) {
    return toNfc(String(rawText || ''))
      .replace(/(\(\s*(?:\.{2,}|…+|_+)\s*\))\s+(?=0*\d{1,3}\s*['.\-:)])/g, '$1\n');
  }

  /** Main parser: plain text (lines separated by \n) -> question objects. */
  function parseQuestionsFromText(rawText) {
    var expanded = expandMergedQuestionLines(rawText);
    var lines = expanded.split(/\r?\n/).map(normalizeText).filter(function (ln) {
      return ln && !isPageNoise(ln);
    });
    var questions = [], cur = null, lastNum = 0, stopped = false;

    function finish() {
      if (!cur) return;
      var q = parseBlock(cur.num, cur.buf.join('\n'));
      questions.push(q);
      cur = null;
    }

    for (var i = 0; i < lines.length && !stopped; i++) {
      var line = lines[i];
      var m = Q_START_RE.exec(line);
      var accept = false;
      if (m) {
        var n = parseInt(m[1], 10);
        var delim = m[2];
        if (!cur && questions.length === 0) {
          accept = n >= 1 && n <= 5;
        } else if (cur) {
          var bufJoined = cur.buf.join('\n');
          var bestSplit = bestOptionSplit(bufJoined);
          var curOptsCount = bestSplit.r.options.length;
          var hasOpts = curOptsCount >= 2;
          var anyRealQ = questions.some(function (q) { return q.options.length >= 2; });

          // Protect 1)-5) option lines from being mistaken for the next question
          var looksLikeRparenOption =
            delim === ')' &&
            n >= 1 &&
            n <= MAX_OPTIONS &&
            (
              (cur.qDelim && cur.qDelim !== ')') ||
              (n === 1 && !hasOpts) ||
              (curOptsCount >= 1 && n === curOptsCount + 1)
            );

          if (!looksLikeRparenOption) {
            if (n === 1 && !hasOpts && !anyRealQ && lastNum <= 8) {
              // "1." in the instructions block, real paper restarts at 1 -> drop the instruction text
              cur = null; questions = []; lastNum = 0; accept = true;
            } else if (n === lastNum + 1) {
              accept = true;
            } else if (hasOpts && n > lastNum && n <= lastNum + 3) {
              accept = true;            // tolerate a missing number
            }
          }
        } else {
          accept = (n === lastNum + 1);
        }
        if (accept) {
          finish();
          cur = { num: n, qDelim: delim, buf: [line.slice(m[0].length)] };
          lastNum = n;
          continue;
        }
      }
      if (cur) {
        if (ANSWER_SECTION_RE.test(line)) { stopped = true; break; }
        cur.buf.push(line);
      }
    }
    finish();
    return questions.slice(0, MAX_QUESTIONS);
  }

  /* ------------------------------------------------------------------
     PDF.js
     ------------------------------------------------------------------ */
  var pdfjsPromise = null;
  function ensurePdfJs() {
    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      return Promise.resolve(window.pdfjsLib);
    }
    if (pdfjsPromise) return pdfjsPromise;
    pdfjsPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = PDFJS_URL; s.async = true; s.crossOrigin = 'anonymous';
      s.onload = function () {
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
          resolve(window.pdfjsLib);
        } else { pdfjsPromise = null; reject(new Error('PDF.js failed to initialize.')); }
      };
      s.onerror = function () { pdfjsPromise = null; reject(new Error('Could not load the PDF reader library. Check your internet connection.')); };
      document.head.appendChild(s);
    });
    return pdfjsPromise;
  }

  /** Rebuild reading-order lines from PDF.js text items (groups by Y, sorts by X). */
  function itemsToLines(items) {
    var rows = [];
    items.forEach(function (it) {
      if (!it || typeof it.str !== 'string' || !it.transform) return;
      var h = Math.abs(it.transform[3]) || it.height || 10;
      rows.push({ str: toNfc(it.str), x: it.transform[4], y: it.transform[5], w: it.width || 0, h: h });
    });
    rows.sort(function (a, b) { return (b.y - a.y) || (a.x - b.x); });
    var lines = [], line = null;
    rows.forEach(function (r) {
      if (!line || Math.abs(r.y - line.y) > Math.max(2, line.h * 0.5)) {
        line = { y: r.y, h: r.h, parts: [] };
        lines.push(line);
      }
      line.parts.push(r);
    });
    return lines.map(function (ln) {
      ln.parts.sort(function (a, b) { return a.x - b.x; });
      var out = '', prev = null;
      ln.parts.forEach(function (p) {
        if (!p.str) return;
        if (prev) {
          var gap = p.x - (prev.x + prev.w);
          var needSpace = gap > Math.max(1.2, p.h * 0.22);
          if (needSpace && !/\s$/.test(out) && !/^\s/.test(p.str)) out += ' ';
        }
        out += p.str;
        prev = p;
      });
      return toNfc(out);
    });
  }

  async function extractPdfText(file, onProgress) {
    var pdfjs = await ensurePdfJs();
    var buf = await file.arrayBuffer();
    var doc = await pdfjs.getDocument({ data: new Uint8Array(buf), cMapUrl: PDFJS_CMAP_URL, cMapPacked: true }).promise;
    var pages = [];
    for (var p = 1; p <= doc.numPages; p++) {
      if (onProgress) onProgress(p, doc.numPages);
      var page = await doc.getPage(p);
      var tc = await page.getTextContent({ normalizeWhitespace: false });
      pages.push(itemsToLines(tc.items).join('\n'));
      if (page.cleanup) page.cleanup();
    }
    if (doc.destroy) { try { doc.destroy(); } catch (e) { } }
    return toNfc(pages.join('\n'));
  }

  /* ------------------------------------------------------------------
     CSV (UTF-8 with BOM)
     ------------------------------------------------------------------ */
  var CSV_HEADER = ['question', 'option_1', 'option_2', 'option_3', 'option_4', 'option_5', 'correct_answer', 'marks'];

  function csvCell(v) {
    var s = toNfc(String(v == null ? '' : v));
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function buildCsv(rows, style) {
    var out = [CSV_HEADER.join(',')];
    rows.forEach(function (r) {
      var cells = [r.text];
      for (var i = 0; i < MAX_OPTIONS; i++) cells.push(r.options[i] || '');
      var ans = '';
      if (r.correct >= 0 && r.correct < MAX_OPTIONS) {
        ans = (style === 'letters') ? LETTERS[r.correct] : String(r.correct + 1);
      }
      cells.push(ans, r.marks);
      out.push(cells.map(csvCell).join(','));
    });
    return '\uFEFF' + out.join('\r\n') + '\r\n';
  }
  function downloadCsv(filename, csvText) {
    var blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }
  function parseCsvMatrix(text) {
    var t = toNfc(String(text || '')).replace(/^\uFEFF/, '');
    var rows = [], row = [], cell = '', inQ = false;
    for (var i = 0; i < t.length; i++) {
      var c = t[i];
      if (inQ) {
        if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
        else cell += c;
      } else if (c === '"') inQ = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && t[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.some(function (x) { return String(x).trim() !== ''; })) rows.push(row);
        row = [];
      } else cell += c;
    }
    row.push(cell);
    if (row.some(function (x) { return String(x).trim() !== ''; })) rows.push(row);
    return rows;
  }
  function answerToIndex(raw) {
    var s = toNfc(String(raw == null ? '' : raw)).trim().replace(/[()\s.]/g, '');
    if (!s) return -1;
    var siIdx = SINHALA_LABELS.indexOf(s);
    if (siIdx >= 0) return siIdx;
    var up = s.toUpperCase();
    var i = DIGITS.indexOf(up); if (i >= 0 && up.length === 1) return i;
    i = LETTERS.indexOf(up); if (i >= 0 && up.length === 1) return i;
    return -1;
  }
  function csvToRows(text, defaultMarks) {
    var m = parseCsvMatrix(text);
    if (m.length < 2) return [];
    var head = m[0].map(function (h) { return String(h).trim().toLowerCase().replace(/[\s\-]+/g, '_'); });
    function col() {
      for (var a = 0; a < arguments.length; a++) { var k = head.indexOf(arguments[a]); if (k >= 0) return k; }
      return -1;
    }
    var cQ = col('question', 'question_text', 'text', 'prompt');
    var cOpt = [];
    for (var o = 0; o < MAX_OPTIONS; o++) {
      cOpt.push(col('option_' + (o + 1), 'option' + (o + 1), 'option_' + LETTERS[o].toLowerCase(), 'option' + LETTERS[o].toLowerCase(), 'choice_' + (o + 1)));
    }
    var cAns = col('correct_answer', 'correct', 'answer', 'correct_option');
    var cMk = col('marks', 'mark', 'points');
    if (cQ < 0) return [];
    var rows = [];
    for (var r = 1; r < m.length && rows.length < MAX_QUESTIONS; r++) {
      var rec = m[r];
      var opts = cOpt.map(function (ci) { return ci >= 0 ? toNfc(String(rec[ci] || '').trim()) : ''; });
      while (opts.length && !opts[opts.length - 1]) opts.pop();
      var mk = cMk >= 0 ? parseInt(rec[cMk], 10) : NaN;
      rows.push({
        text: toNfc(String(rec[cQ] || '').trim()),
        options: opts,
        correct: cAns >= 0 ? answerToIndex(rec[cAns]) : -1,
        marks: (mk >= 1 && mk <= 100) ? mk : defaultMarks
      });
    }
    return rows;
  }
  function decodeUtf8(buf) {
    var txt = new TextDecoder('utf-8').decode(buf);
    return toNfc(txt.replace(/^\uFEFF/, ''));
  }

  /* ------------------------------------------------------------------
     UI state
     ------------------------------------------------------------------ */
  var S = null;
  function newState(paperId) {
    return {
      paperId: paperId,
      rows: [],
      style: 'digits',
      defaultMarks: 1,
      fileName: '',
      rawText: '',
      busy: false,
      importing: false,
      error: '',
      legacyInfo: null
    };
  }
  function esc(v) {
    if (typeof window.escHtml === 'function') return window.escHtml(v);
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function getAppState() { try { return typeof state !== 'undefined' ? state : null; } catch (e) { return null; } }
  function getPaper() {
    var st = getAppState();
    return st && st.data && st.data.papers ? st.data.papers.find(function (p) { return p.id === S.paperId; }) : null;
  }
  function toast(msg, type) { if (typeof showToast === 'function') showToast(msg, type || 'success'); }
  function $(id) { return document.getElementById(id); }

  function optionLabel(k) {
    if (S && S.style === 'letters') return LETTERS[k];
    if (S && S.style === 'sinhala') return SINHALA_LABELS[k];
    return String(k + 1);
  }

  function rowIssues(r) {
    var filled = r.options.filter(function (o) { return String(o || '').trim(); }).length;
    var issues = [];
    if (!String(r.text || '').trim()) issues.push('Question text is empty');
    if (filled < 2) issues.push('Needs at least 2 options');
    if (r.correct < 0) issues.push('Choose the correct answer');
    else if (!String(r.options[r.correct] || '').trim()) issues.push('Correct answer points to an empty option');
    return issues;
  }

  function rowHtml(r, i) {
    var opts = '';
    for (var k = 0; k < MAX_OPTIONS; k++) {
      opts += '<td class="p-1.5 align-top min-w-[150px]"><textarea data-pmx="opt" data-r="' + i + '" data-k="' + k + '" rows="2" placeholder="(' + optionLabel(k) + ')" class="pmx-ta w-full px-2 py-1.5 rounded-lg border border-slate-200 text-xs outline-none focus:border-[#C9953A]">' + esc(r.options[k] || '') + '</textarea></td>';
    }
    var sel = '<option value="-1">—</option>';
    for (var a = 0; a < MAX_OPTIONS; a++) sel += '<option value="' + a + '"' + (r.correct === a ? ' selected' : '') + '>' + optionLabel(a) + '</option>';
    return '<tr id="pmx-row-' + i + '" class="border-b border-slate-100 align-top">' +
      '<td class="p-1.5 text-xs font-bold text-slate-500 text-center">' + (i + 1) + '</td>' +
      '<td class="p-1.5 min-w-[260px]"><textarea data-pmx="text" data-r="' + i + '" rows="3" class="pmx-ta w-full px-2 py-1.5 rounded-lg border border-slate-200 text-xs outline-none focus:border-[#C9953A]">' + esc(r.text) + '</textarea>' +
        '<div id="pmx-issue-' + i + '" class="text-[11px] font-semibold text-rose-600 mt-0.5"></div></td>' +
      opts +
      '<td class="p-1.5"><select data-pmx="ans" data-r="' + i + '" class="w-16 px-1.5 py-1.5 rounded-lg border border-slate-200 text-xs font-bold bg-white">' + sel + '</select></td>' +
      '<td class="p-1.5"><input data-pmx="marks" data-r="' + i + '" type="number" min="1" max="100" value="' + esc(r.marks) + '" class="w-16 px-2 py-1.5 rounded-lg border border-slate-200 text-xs" /></td>' +
      '<td class="p-1.5"><button type="button" data-pmx="del" data-r="' + i + '" title="Remove row" class="px-2 py-1 rounded-lg text-xs font-bold text-rose-600 hover:bg-rose-50">✕</button></td>' +
      '</tr>';
  }

  function legacyBannerHtml() {
    if (!S.legacyInfo || !S.legacyInfo.isLegacy) return '';
    return (
      '<div id="pmx-legacy-warn" class="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">' +
        '<div class="font-extrabold flex items-center gap-1.5 text-amber-900">' +
          '<span>⚠ Legacy / Non-Unicode Sinhala Font Detected · පැරණි සිංහල අකුරු රටාවක් හඳුනාගෙන ඇත</span>' +
        '</div>' +
        '<p class="mt-1 leading-relaxed">' +
          'This file appears to use a <strong>non-Unicode / legacy Sinhala font</strong> (such as FM / FMAbhaya / Wijesekara' +
          (S.legacyInfo.hasReplacementChars ? ' or broken character mappings' : '') +
          '), so extracted characters cannot be read accurately. Please upload a <strong>Unicode Sinhala PDF</strong>, edit the text manually in the table below, or use the <strong>UTF-8 CSV template</strong>.' +
        '</p>' +
        '<p class="mt-1 leading-relaxed text-amber-900">' +
          'මෙම ගොනුවේ <strong>Unicode නොවන පැරණි සිංහල අකුරු</strong> (FM / FMAbhaya / Wijesekara වැනි) භාවිතා වී ඇති බව පෙනේ. කරුණාකර <strong>Unicode සිංහල PDF</strong> ගොනුවක් උඩුගත කරන්න, නැතහොත් <strong>UTF-8 CSV අච්චුව</strong> භාවිතා කරන්න.' +
        '</p>' +
      '</div>'
    );
  }

  function render() {
    var paper = getPaper();
    var title = paper ? paper.title : '';
    var head = '';
    for (var k = 0; k < MAX_OPTIONS; k++) head += '<th class="p-2 text-left">Option ' + optionLabel(k) + '</th>';
    var table = S.rows.length
      ? '<div class="overflow-auto max-h-[46vh] rounded-xl border border-slate-200"><table class="w-full text-left border-collapse">' +
        '<thead class="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500 sticky top-0 z-10"><tr><th class="p-2">#</th><th class="p-2">Question</th>' + head +
        '<th class="p-2">Correct</th><th class="p-2">Marks</th><th class="p-2"></th></tr></thead><tbody id="pmx-tbody">' +
        S.rows.map(rowHtml).join('') + '</tbody></table></div>'
      : '<div class="rounded-xl border-2 border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">Upload a typed MCQ PDF (or a question CSV) to see the editable question table here.</div>';

    var busy = S.busy ? '<div id="pmx-progress" class="text-xs font-semibold text-[#2F5A40] mt-2">Working…</div>' : '<div id="pmx-progress" class="text-xs font-semibold text-[#2F5A40] mt-2"></div>';
    var html =
      '<div class="bg-white rounded-2xl max-w-6xl w-full p-5 sm:p-6 shadow-2xl border border-slate-100 max-h-[92vh] overflow-y-auto">' +
        '<div class="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">' +
          '<div><h3 class="text-lg font-extrabold text-slate-900">Import MCQ from PDF (Auto-Extract &amp; CSV)</h3>' +
          '<p class="text-xs text-slate-500 mt-0.5">Adding to: <strong>' + esc(title) + '</strong> · Typed PDFs only (Sinhala Unicode &amp; English). Options like (1)–(5), 1)–5), (A)–(E), or (අ)–(ඈ).</p></div>' +
          '<button type="button" data-pmx="close" class="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 text-lg leading-none">✕</button>' +
        '</div>' +
        '<div class="grid grid-cols-1 md:grid-cols-3 gap-3 mt-4">' +
          '<div class="rounded-xl border border-slate-200 p-3 bg-[#FBF7EC]"><div class="text-xs font-bold text-[#1F3D2B] mb-1.5">1. Upload PDF &amp; Auto-Extract Questions</div>' +
            '<input type="file" id="pmx-pdf" accept="application/pdf,.pdf" data-pmx="pdf" class="w-full text-xs" /></div>' +
          '<div class="rounded-xl border border-slate-200 p-3"><div class="text-xs font-bold text-[#1F3D2B] mb-1.5">…or load a question CSV (UTF-8)</div>' +
            '<input type="file" id="pmx-csv" accept=".csv,text/csv" data-pmx="csv" class="w-full text-xs" />' +
            '<button type="button" data-pmx="sample" class="mt-1.5 text-[11px] font-bold text-[#2F5A40] underline">Download sample CSV template</button></div>' +
          '<div class="rounded-xl border border-slate-200 p-3"><div class="text-xs font-bold text-[#1F3D2B] mb-1.5">Defaults &amp; quick answer key</div>' +
            '<div class="flex items-center gap-2"><label class="text-[11px] font-semibold text-slate-600">Marks for all</label>' +
            '<input type="number" id="pmx-defmarks" min="1" max="100" value="' + esc(S.defaultMarks) + '" class="w-16 px-2 py-1 rounded-lg border border-slate-200 text-xs" />' +
            '<button type="button" data-pmx="applymarks" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-bold">Apply</button></div>' +
            '<div class="flex items-center gap-2 mt-1.5"><input type="text" id="pmx-key" placeholder="e.g. 3 1 4 2 5 … or ABCDE…" class="flex-1 px-2 py-1 rounded-lg border border-slate-200 text-xs" />' +
            '<button type="button" data-pmx="applykey" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-bold">Apply</button></div></div>' +
        '</div>' +
        busy +
        legacyBannerHtml() +
        '<div id="pmx-error" class="' + (S.error ? '' : 'hidden ') + 'mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700">' + esc(S.error) + '</div>' +
        '<div class="mt-3 flex flex-wrap items-center justify-between gap-2"><div id="pmx-summary" class="text-xs font-semibold text-slate-600"></div>' +
          '<div class="flex gap-2"><button type="button" data-pmx="addrow" class="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold hover:bg-slate-50">+ Add row</button>' +
          (S.rawText ? '<button type="button" data-pmx="raw" class="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold hover:bg-slate-50">View extracted text</button>' : '') + '</div></div>' +
        '<div class="mt-2">' + table + '</div>' +
        '<div id="pmx-rawbox" class="hidden mt-2"><textarea readonly rows="8" class="pmx-ta w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-mono bg-slate-50">' + esc(S.rawText) + '</textarea></div>' +
        '<div class="pt-4 mt-4 flex flex-wrap justify-end gap-2.5 border-t border-slate-100">' +
          '<button type="button" data-pmx="close" class="px-4 py-2.5 rounded-xl text-sm font-semibold text-slate-600 hover:bg-slate-100">Close</button>' +
          '<button type="button" data-pmx="download" ' + (S.rows.length ? '' : 'disabled ') + 'class="px-4 py-2.5 rounded-xl text-sm font-bold border border-[#2F5A40] text-[#1F3D2B] hover:bg-[#F3EEDC] disabled:opacity-40">Download CSV (UTF-8)</button>' +
          '<button type="button" id="pmx-import-btn" data-pmx="import" ' + (S.rows.length ? '' : 'disabled ') + 'class="px-5 py-2.5 rounded-xl text-sm font-bold bg-[#1F3D2B] hover:bg-[#2F5A40] text-[#FBF7EC] shadow-sm disabled:opacity-40">Import Questions to Exam</button>' +
        '</div>' +
      '</div>';
    if (typeof openCustomModal === 'function') openCustomModal(html);
    refreshStatus();
  }

  function refreshStatus() {
    var bad = 0, noAns = 0;
    S.rows.forEach(function (r, i) {
      var iss = rowIssues(r);
      var box = $('pmx-issue-' + i);
      if (box) box.textContent = iss.length ? '⚠ ' + iss.join(' · ') : '';
      var tr = $('pmx-row-' + i);
      if (tr) tr.style.background = iss.length ? '#FFF7F7' : '';
      if (iss.length) bad++;
      if (r.correct < 0) noAns++;
    });
    var sum = $('pmx-summary');
    if (sum) {
      sum.textContent = S.rows.length
        ? S.rows.length + ' question(s)' + (S.fileName ? ' from ' + S.fileName : '') + ' · ' + (S.rows.length - bad) + ' ready · ' + bad + ' need attention' + (noAns ? ' (' + noAns + ' without a correct answer)' : '')
        : '';
    }
  }
  function setError(msg) {
    S.error = msg || '';
    var box = $('pmx-error');
    if (box) { box.textContent = S.error; box.classList.toggle('hidden', !S.error); }
  }
  function setProgress(msg) { var p = $('pmx-progress'); if (p) p.textContent = msg || ''; }

  /* ------------------------------------------------------------------
     Actions
     ------------------------------------------------------------------ */
  function toRows(parsed) {
    return parsed.map(function (q) {
      return {
        text: toNfc(q.text),
        options: q.options.slice(0, MAX_OPTIONS).map(toNfc),
        correct: -1,
        marks: S.defaultMarks
      };
    });
  }

  function detectDominantStyle(parsed) {
    var counts = { digits: 0, letters: 0, sinhala: 0 };
    parsed.forEach(function (q) {
      if (q.style && counts[q.style] !== undefined) counts[q.style]++;
    });
    if (counts.sinhala > counts.digits && counts.sinhala >= counts.letters) return 'sinhala';
    if (counts.letters > counts.digits) return 'letters';
    return 'digits';
  }

  async function onPdfSelected(input) {
    var file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { setError('Please choose a PDF file.'); return; }
    if (file.size > MAX_PDF_BYTES) { setError('PDF is larger than 20 MB. Please split or compress it.'); return; }
    setError(''); S.busy = true; setProgress('Loading PDF reader…');
    try {
      var text = await extractPdfText(file, function (p, n) { setProgress('Reading page ' + p + ' of ' + n + '…'); });
      var compact = text.replace(/\s+/g, '');
      if (compact.length < 20) {
        S.busy = false; setProgress('');
        setError('No selectable text was found. This looks like a scanned/image PDF — only typed PDFs are supported (OCR is not available).');
        return;
      }
      var legacyInfo = detectLegacySinhala(text);
      var parsed = parseQuestionsFromText(text);
      S.busy = false;
      S.rawText = text;
      S.fileName = file.name;
      S.legacyInfo = legacyInfo;
      if (!parsed.length) {
        S.rows = []; render();
        setError('Text was read, but no numbered questions with (1)–(5) / 1)–5) / (A)–(E) / (අ)–(ඈ) options were recognised. Use "View extracted text" to check the layout, or load a CSV instead.');
        return;
      }
      S.style = detectDominantStyle(parsed);
      S.rows = toRows(parsed);
      render();
      if (legacyInfo.isLegacy) {
        toast('Legacy/non-Unicode Sinhala font detected — upload a Unicode PDF or use the UTF-8 CSV template.', 'info');
      } else {
        toast('Extracted ' + S.rows.length + ' question(s). Review, set correct answers & marks.', 'info');
      }
    } catch (err) {
      S.busy = false; setProgress('');
      setError('Could not read this PDF: ' + (err && err.message ? err.message : err));
    }
  }

  async function onCsvSelected(input) {
    var file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_CSV_BYTES) { setError('CSV is larger than 2 MB.'); return; }
    try {
      var text = decodeUtf8(await file.arrayBuffer());
      var rows = csvToRows(text, S.defaultMarks);
      if (!rows.length) {
        if ((text.match(/\uFFFD/g) || []).length > 3) {
          setError('This CSV does not look like UTF-8 (garbled characters found). In Excel use "Save As → CSV UTF-8".');
          return;
        }
        setError('No question rows found. Make sure the first row has a "question" column (see the sample template).');
        return;
      }
      var legacyInfo = detectLegacySinhala(
        rows.map(function (r) { return r.text + ' ' + r.options.join(' '); }).join('\n')
      );
      setError('');
      S.rows = rows;
      S.fileName = file.name;
      S.rawText = '';
      S.style = 'digits';
      S.legacyInfo = legacyInfo;
      render();
      if (legacyInfo.isLegacy) {
        toast('Legacy/non-Unicode Sinhala text detected in CSV — please review or use a UTF-8 Unicode CSV.', 'info');
      } else {
        toast('Loaded ' + rows.length + ' question(s) from CSV.', 'info');
      }
    } catch (err) {
      setError('Could not read the CSV file.');
    }
  }

  function sampleCsv() {
    var rows = [
      { text: 'ශ්‍රී ලංකාවේ අගනුවර කුමක්ද?', options: ['කොළඹ', 'ශ්‍රී ජයවර්ධනපුර කෝට්ටේ', 'මහනුවර', 'ගාල්ල', 'යාපනය'], correct: 1, marks: 1 },
      { text: 'Which of the following is a prime number?', options: ['4', '6', '7', '9', '12'], correct: 2, marks: 1 }
    ];
    downloadCsv('mcq-questions-sample.csv', buildCsv(rows, 'digits'));
    toast('Sample CSV downloaded.', 'success');
  }

  function download() {
    if (!S.rows.length) return;
    var d = new Date().toISOString().slice(0, 10);
    downloadCsv('mcq-questions-' + d + '.csv', buildCsv(S.rows, S.style));
    toast('CSV downloaded (UTF-8).', 'success');
  }

  function applyKey() {
    var raw = toNfc(String(($('pmx-key') || {}).value || ''));
    var tokens = raw.match(/[1-5A-Ea-eඅආඇඈඉ]/g) || [];
    if (!tokens.length) { toast('Type the answers in order, e.g. 3 1 4 2 5 or ABCDE', 'error'); return; }
    var n = 0;
    S.rows.forEach(function (r, i) {
      if (i >= tokens.length) return;
      var idx = answerToIndex(tokens[i]);
      if (idx >= 0) { r.correct = idx; n++; }
      var sel = document.querySelector('select[data-pmx="ans"][data-r="' + i + '"]');
      if (sel) sel.value = String(r.correct);
    });
    refreshStatus();
    toast('Applied ' + n + ' answer(s).' + (tokens.length !== S.rows.length ? ' (Key has ' + tokens.length + ' entries for ' + S.rows.length + ' questions.)' : ''), tokens.length === S.rows.length ? 'success' : 'info');
  }

  function applyMarks() {
    var v = parseInt(($('pmx-defmarks') || {}).value, 10);
    if (!(v >= 1 && v <= 100)) { toast('Marks must be between 1 and 100.', 'error'); return; }
    S.defaultMarks = v;
    S.rows.forEach(function (r, i) {
      r.marks = v;
      var inp = document.querySelector('input[data-pmx="marks"][data-r="' + i + '"]');
      if (inp) inp.value = v;
    });
  }

  async function doImport() {
    if (S.importing) return;
    var paper = getPaper();
    if (!paper) { setError('The selected exam could not be found. Close this window and reopen the exam.'); return; }
    var problems = [];
    S.rows.forEach(function (r, i) { var iss = rowIssues(r); if (iss.length) problems.push((i + 1)); });
    if (!S.rows.length) return;
    if (problems.length) {
      setError('Fix these rows before importing: ' + problems.slice(0, 20).join(', ') + (problems.length > 20 ? ' …' : '') + '. Set the correct answer, or remove rows you do not need.');
      refreshStatus();
      var first = $('pmx-row-' + (problems[0] - 1));
      if (first && first.scrollIntoView) first.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    setError('');
    S.importing = true;
    var btn = $('pmx-import-btn'); if (btn) { btn.disabled = true; btn.textContent = 'Importing…'; }
    var before = (paper.questions || []).slice();
    var stamp = Date.now().toString(36).toUpperCase();
    var added = S.rows.map(function (r, i) {
      var opts = r.options.map(function (o) { return toNfc(String(o || '').trim()); });
      while (opts.length && !opts[opts.length - 1]) opts.pop();
      return {
        id: 'Q-' + stamp + '-' + (i + 1) + '-' + Math.random().toString(36).slice(2, 6).toUpperCase(),
        text: toNfc(String(r.text).trim()),
        options: opts,
        correctIndex: r.correct,
        marks: Math.min(100, Math.max(1, parseInt(r.marks, 10) || 1)),
        explanation: ''
      };
    });
    paper.questions = before.concat(added);
    try {
      if (typeof window.saveDataAsync === 'function') await window.saveDataAsync();
      else if (typeof saveData === 'function') saveData();
      S.importing = false;
      var count = added.length;
      if (typeof closeCustomModal === 'function') closeCustomModal();
      S = null;
      toast('Imported ' + count + ' question(s) into the exam.', 'success');
      if (typeof window.render === 'function') window.render();
    } catch (err) {
      paper.questions = before;           // roll back local copy if the cloud save failed
      S.importing = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Import Questions to Exam'; }
      setError('Could not save to the database: ' + ((err && err.message) ? err.message : 'unknown error') + '. Nothing was added.');
      toast('Import failed — nothing was added.', 'error');
    }
  }

  /* ------------------------------------------------------------------
     Event delegation (survives modal re-renders)
     ------------------------------------------------------------------ */
  function onInput(e) {
    var t = e.target;
    if (!S || !t || !t.getAttribute) return;
    var kind = t.getAttribute('data-pmx');
    if (!kind) return;
    var r = parseInt(t.getAttribute('data-r'), 10);
    var row = S.rows[r];
    if (!row) return;
    if (kind === 'text') row.text = toNfc(t.value);
    else if (kind === 'opt') { row.options[parseInt(t.getAttribute('data-k'), 10)] = toNfc(t.value); }
    else if (kind === 'marks') { var v = parseInt(t.value, 10); row.marks = (v >= 1 && v <= 100) ? v : row.marks; }
    else if (kind === 'ans') { row.correct = parseInt(t.value, 10); }
    else return;
    refreshStatus();
  }
  function onChange(e) {
    var t = e.target;
    if (!S || !t || !t.getAttribute) return;
    var kind = t.getAttribute('data-pmx');
    if (kind === 'pdf') onPdfSelected(t);
    else if (kind === 'csv') onCsvSelected(t);
    else if (kind === 'ans') onInput(e);
  }
  function onClick(e) {
    if (!S) return;
    var t = e.target && e.target.closest ? e.target.closest('[data-pmx]') : null;
    if (!t) return;
    var kind = t.getAttribute('data-pmx');
    if (kind === 'close') { if (typeof closeCustomModal === 'function') closeCustomModal(); S = null; }
    else if (kind === 'download') download();
    else if (kind === 'import') doImport();
    else if (kind === 'sample') sampleCsv();
    else if (kind === 'applykey') applyKey();
    else if (kind === 'applymarks') applyMarks();
    else if (kind === 'addrow') { S.rows.push({ text: '', options: ['', '', '', '', ''], correct: -1, marks: S.defaultMarks }); render(); }
    else if (kind === 'del') { S.rows.splice(parseInt(t.getAttribute('data-r'), 10), 1); render(); }
    else if (kind === 'raw') { var rb = $('pmx-rawbox'); if (rb) rb.classList.toggle('hidden'); }
  }
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  document.addEventListener('click', onClick);

  window.openPdfMcqImportModal = function (paperId) {
    var st = getAppState();
    if (!st || !st.data || !st.data.papers || !st.data.papers.some(function (p) { return p.id === paperId; })) {
      toast('Open an exam in the Paper Builder first.', 'error');
      return;
    }
    S = newState(paperId);
    render();
  };

  // Exposed for testing and diagnostics
  window.PdfMcqExtractor = {
    parseQuestionsFromText: parseQuestionsFromText,
    splitOptions: splitOptions,
    itemsToLines: itemsToLines,
    buildCsv: buildCsv,
    csvToRows: csvToRows,
    answerToIndex: answerToIndex,
    detectLegacySinhala: detectLegacySinhala
  };
})();
