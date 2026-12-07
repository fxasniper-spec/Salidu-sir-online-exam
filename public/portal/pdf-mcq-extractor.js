/* =====================================================================
   PDF → MCQ AUTO-EXTRACTOR  (+ UTF-8 CSV export / import)
   Standalone add-on for the /portal/ Paper Builder.

   - Reads a typed (text-layer) MCQ question paper PDF in the browser with
     PDF.js (same CDN build the student PDF exam already uses).
   - Parses numbered questions with options (1)-(5), 1)-5), (A)-(E), or (අ)-(ඉ).
   - Detects legacy non-Unicode Sinhala font encodings (e.g. FM / FMAbhaya /
     Wijesekara) and replacement characters (\uFFFD / \uFFFC), automatically
     converting FM/legacy Sinhala to NFC Unicode with a one-click Undo option.
   - Strips repeating page headers/footers (e.g. National Institute of Education
     and grade/subject footers) and preserves Roman numerals (i–iv, I–IV).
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

  var FM_EXTENDED_GLYPH_RE = /[±¾¿£¤¥§¨´ÕáàâäåÜßÈÉÍÓÔêëìîïñóöøùúüýþÿ÷]/g;

  function countInlineLegacyGlyphs(str) {
    if (!str) return 0;
    var count = 0;
    var re = /[±¾¿£¤¥§¨´ÕáàâäåÜßÈÉÍÓÔêëìîïñóöøùúüýþÿ÷]/g;
    var m;
    while ((m = re.exec(str)) !== null) {
      var idx = m.index;
      var prev = idx > 0 ? str[idx - 1] : '';
      var next = idx + 1 < str.length ? str[idx + 1] : '';
      var touchesSinhala = /[\u0D80-\u0DFF]/.test(prev) || /[\u0D80-\u0DFF]/.test(next);
      // Ignore European loanwords like Café/naïve when not touching Unicode Sinhala
      var insideLatinWord = !touchesSinhala && /[A-Za-z]{2}/.test(str.slice(Math.max(0, idx - 2), idx)) && /[A-Za-z]/.test(next);
      var beforeLatinWord = !touchesSinhala && /[A-Za-z]/.test(prev) && /[A-Za-z]{2}/.test(str.slice(idx + 1, idx + 3));
      if (touchesSinhala || (!insideLatinWord && !beforeLatinWord)) {
        count++;
      }
    }
    return count;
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
    var fmExtendedCount = countMatches(str, FM_EXTENDED_GLYPH_RE);
    var inlineExtendedCount = fmExtendedCount > 0 ? countInlineLegacyGlyphs(str) : 0;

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

    var mode = 'none';
    var reason = '';

    if (puaCount > 3 && unicodeSinhalaCount < 10) {
      mode = 'full';
      reason = 'pua_glyphs';
    } else if (unicodeSinhalaCount < 15 && (legacyScore >= 8 || (fmAccentedCount >= 3 && fmPatternScore >= 4) || (inlineExtendedCount >= 2 && fmPatternScore >= 2))) {
      mode = 'full';
      reason = 'fm_legacy_pattern';
    } else if (
      unicodeSinhalaCount > 0 &&
      fmPatternScore >= 6 &&
      ((latinWordChars > 40 && legacyScore > unicodeSinhalaCount * 0.35) || fmPatternScore >= 12)
    ) {
      mode = 'full';
      reason = 'mixed_legacy_encoding';
    } else if (inlineExtendedCount >= 1) {
      mode = 'hybrid';
      reason = 'inline_legacy_glyphs';
    } else if (replacementCount > 0) {
      mode = 'hybrid';
      reason = 'replacement_chars';
    }

    return {
      isLegacy: mode !== 'none',
      mode: mode,
      hasReplacementChars: replacementCount > 0,
      replacementCount: replacementCount,
      unicodeCount: unicodeSinhalaCount,
      legacyScore: legacyScore,
      fmExtendedCount: fmExtendedCount,
      reason: reason
    };
  }

  /* ------------------------------------------------------------------
     Repeating page header / footer stripping
     ------------------------------------------------------------------ */
  function stripInlineHeadersFooters(rawText) {
    var s = toNfc(String(rawText == null ? '' : rawText));
    if (!s) return '';
    // Normalize Symbol-font bullet glyphs and invisible spaces
    s = s.replace(/\uF0B7/g, '•').replace(/\u00A0/g, ' ').replace(/[\u200B\uFEFF\u200E\u200F]/g, '');
    // Standalone or footer-glued "National Institute of Education" (+ optional trailing page number)
    s = s.replace(/^[ \t]*National\s+Institute\s+of\s+Education(?:[ \t]+\d{1,3})?[ \t]*$/gim, '');
    s = s.replace(/\s*National\s+Institute\s+of\s+Education(?:[ \t]+\d{1,3}(?=[ \t]*(?:\r?\n|$)))?(?=[ \t]*(?:\(\s*[1-5A-Ea-e]\s*\)|w'fmd'i'|\d{1,3}(?:\s|$)|$))/gi, '\n');
    // Standalone Department of Examinations / Ministry of Education lines
    s = s.replace(/^[ \t]*(?:Department\s+of\s+Examinations(?:,?\s*Sri\s*Lanka)?|Ministry\s+of\s+Education)(?:[ \t]+\d{1,3})?[ \t]*$/gim, '');
    // FM-Abhaya exam footer e.g. "2 w'fmd'i' ^W'fm'&jHdmdr wOHhkh - 12 fY%aKsh" (inline or standalone)
    s = s.replace(/(?:^|\s)(?:\d{1,3}\s+)?w'fmd'i'\s*\^[^\n)&]+&\s*[^\n]*?(?:fY%aKsh|\d{1,2}\s*fY%aKsh)(?:\s+\d{1,3})?(?=\s|$)/g, '\n');
    // Unicode Sinhala exam footers e.g. "2 අ.පො.ස. (උ.පෙ.) ව්‍යාපාර අධ්‍යයනය - 12 ශ්‍රේණිය"
    s = s.replace(/(?:^|\s)(?:\d{1,3}\s+)?අ\.?\s*පො\.?\s*ස\.?\s*\(\s*(?:උ\.?\s*පෙ\.?|සා\.?\s*පෙ\.?)\s*\)[^\n]*?(?:ශ්‍රේණිය|විභාගය)(?:\s+\d{1,3})?(?=\s|$)/g, '\n');
    s = s.replace(/^[ \t]*(?:ජාතික\s+අධ්‍යාපන\s+ආයතනය|විභාග\s+දෙපාර්තමේන්තුව)(?:[ \t]+\d{1,3})?[ \t]*$/gm, '');
    return s;
  }

  var DIVIDER_LINE_RE = /^[\s\-–—_=*~•·.…│┃─━═╔╗╚╝╠╣╬┼┤├┬┴]{3,}$/;
  var CONTINUATION_LINE_RE = /^[\s(\[]*(?:P\.?\s*T\.?\s*O\.?|Turn\s+over|See\s+next\s+page|Cont(?:inued)?\.?|මතු\s+සම්බන්ධයි|ඊළඟ\s+පිටුව\s+බලන්න)[\s)\].…]*$/i;

  function isDividerOrContinuationNoise(line) {
    var ln = String(line || '').trim();
    if (!ln) return true;
    if (DIVIDER_LINE_RE.test(ln)) return true;
    if (CONTINUATION_LINE_RE.test(ln)) return true;
    return false;
  }

  function normalizeHeaderFooterSig(line) {
    return toNfc(String(line || ''))
      .replace(/\bpage\s*\d+(?:\s*(?:of|\/)\s*\d+)?\b/gi, 'page #')
      .replace(/\d+/g, '#')
      .replace(/^#\s*[-|/:.]?\s*|\s*[-|/:.]?\s*#$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function isProtectedContentLine(line) {
    var ln = String(line || '').trim();
    if (!ln) return true;
    if (/^\s*(?:Q(?:uestion)?\.?\s*)?0*\d{1,3}\s*(\.\)|['.\-:]|\))(?!\d)\s*\S/i.test(ln)) return true;
    if (/^\s*(?:\(\s*(?:[1-5A-Ea-e]|[අආඇඈඉ])\s*\)|(?:[1-5]|[A-Ea-e])\s?\.?\))/.test(ln)) return true;
    return false;
  }

  /** Detect lines that repeat at the top/bottom across >= 2 pages of a PDF (headers, footers, page numbers, dividers) and strip them. */
  function stripRepeatingPageLines(pagesLines) {
    if (!Array.isArray(pagesLines) || pagesLines.length < 2) return pagesLines;
    var sigCounts = {};
    pagesLines.forEach(function (lines) {
      var seenOnPage = {};
      var len = lines.length;
      for (var i = 0; i < len; i++) {
        if (i >= 4 && i < len - 4) continue; // top 4 and bottom 4 lines per page
        var ln = String(lines[i] || '').trim();
        if (!ln || isDividerOrContinuationNoise(ln) || isProtectedContentLine(ln)) continue;
        var sig = normalizeHeaderFooterSig(ln);
        if (sig.length < 4 || seenOnPage[sig]) continue;
        seenOnPage[sig] = true;
        sigCounts[sig] = (sigCounts[sig] || 0) + 1;
      }
    });

    function isRepeatingOrEdgeDecor(ln) {
      var trimmed = String(ln || '').trim();
      if (!trimmed || isDividerOrContinuationNoise(trimmed)) return true;
      var sig = normalizeHeaderFooterSig(trimmed);
      return sigCounts[sig] >= 2;
    }

    var maxPageNum = pagesLines.length + 10;
    var edgeNumPages = 0;
    var pageEdgeMask = pagesLines.map(function (lines) {
      var len = lines.length;
      var matched = {};
      for (var i = 0; i < len; i++) {
        var isTopEdge = i === 0 || (i === 1 && isRepeatingOrEdgeDecor(lines[0]));
        var isBotEdge = i === len - 1 || (i === len - 2 && isRepeatingOrEdgeDecor(lines[len - 1]));
        if (!isTopEdge && !isBotEdge) continue;
        var trimmed = String(lines[i] || '').trim();
        if (/^\d{1,3}$/.test(trimmed)) {
          var v = parseInt(trimmed, 10);
          if (v >= 1 && v <= maxPageNum) matched[i] = true;
        }
      }
      if (Object.keys(matched).length > 0) edgeNumPages++;
      return matched;
    });

    return pagesLines.map(function (lines, pIdx) {
      var len = lines.length;
      var edgeMask = pageEdgeMask[pIdx];
      return lines.filter(function (ln, idx) {
        var trimmed = String(ln || '').trim();
        if (!trimmed || isDividerOrContinuationNoise(trimmed)) return false;
        if (edgeNumPages >= 2 && edgeMask[idx]) return false;
        if (idx >= 4 && idx < len - 4) return true;
        if (isProtectedContentLine(trimmed)) return true;
        var sig = normalizeHeaderFooterSig(trimmed);
        return !(sigCounts[sig] >= 2);
      });
    });
  }

  /* ------------------------------------------------------------------
     Legacy FM / FMAbhaya / Wijesekara -> Unicode Sinhala converter
     - Never alters already-valid Unicode Sinhala characters (\u0D80-\u0DFF).
     - Preserves Roman numerals (i-vi, I-X), column labels (A-E, X, Y),
       English headers/words, numbers, URLs, and option markers.
     ------------------------------------------------------------------ */
  var FM_SINGLE_MAP = {
    'w': '\u0D85', // අ
    'b': '\u0D89', // ඉ
    'B': '\u0D8A', // ඊ
    'W': '\u0D8B', // උ
    'R': '\u0D8D', // ඍ
    't': '\u0D91', // එ
    'T': '\u0D94', // ඔ
    '\u00B4': '\u0D95', // ´ -> ඕ

    'l': '\u0D9A', // ක
    'L': '\u0D9B', // ඛ
    '.': '\u0D9C', // ග
    '>': '\u0D9D', // ඝ
    '\u00D5': '\u0D9F', // Õ -> ඟ

    'p': '\u0DA0', // ච
    'P': '\u0DA1', // ඡ
    'c': '\u0DA2', // ජ
    'C': '\u0DA3', // ඣ
    'z': '\u0DA4', // ඤ
    'Z': '\u0DA5', // ඥ
    '\\': '\u0DA4', // ඤ
    'G': '\u0DA8', // ඨ
    'g': '\u0DA7', // ට
    'v': '\u0DA9', // ඩ
    'V': '\u0DAA', // ඪ
    'K': '\u0DAB', // ණ
    '~': '\u0DAC', // ඬ

    ';': '\u0DAD', // ත
    ':': '\u0DAE', // ථ
    'o': '\u0DAF', // ද
    'O': '\u0DB0', // ධ
    'k': '\u0DB1', // න
    '|': '\u0DB3', // ඳ

    'm': '\u0DB4', // ප
    'M': '\u0DB5', // ඵ
    'n': '\u0DB6', // බ
    'N': '\u0DB7', // භ
    'u': '\u0DB8', // ම
    'U': '\u0DB9', // ඹ

    'h': '\u0DBA', // ය
    'r': '\u0DBB', // ර
    ',': '\u0DBD', // ල
    '<': '\u0DC5', // ළ
    'j': '\u0DC0', // ව
    'Y': '\u0DC1', // ශ
    'I': '\u0DC2', // ෂ
    'i': '\u0DC3', // ස
    'y': '\u0DC4', // හ
    'F': '\u0DC6', // ෆ

    'x': '\u0D82', // ං
    'd': '\u0DCF', // ා
    'e': '\u0DD0', // ැ
    'E': '\u0DD1', // ෑ
    's': '\u0DD2', // ි
    'S': '\u0DD3', // ී
    'q': '\u0DD4', // ු
    '=': '\u0DD4', // ු
    'Q': '\u0DD6', // ූ
    '+': '\u0DD6', // ූ
    'D': '\u0DD8', // ෘ
    'a': '\u0DCA', // ්
    'A': '\u0DCA', // ්
    '!': '\u0DDF', // ෟ

    // Conjunct / joiner marks
    'H': '\u0DCA\u200D\u0DBA', // ්‍ය (yansaya)
    '%': '\u0DCA\u200D\u0DBB', // ්‍ර (rakaaraanshaya)
    '\u00BE': '\u0DBB\u0DCA\u200D', // ¾ -> ර්‍ (repaya)

    // Pre-composed FM-Abhaya consonant + vowel glyphs
    '\u00FA': '\u0DC0\u0DD2', // ú -> වි
    '\u00F9': '\u0DC0\u0DD3', // ù -> වී
    '\u00F5': '\u0DC0\u0DCA', // õ -> ව්
    '\u00F1': '\u0DB8\u0DD2', // ñ -> මි
    '\u00F3': '\u0DB8\u0DD3', // ó -> මී
    '\u00EF': '\u0DB8\u0DCA', // ï -> ම්
    '\u00C8': '\u0DAF\u0DD2', // È -> දි
    '\u00C9': '\u0DA0\u0DCA', // É -> ච්
    '\u00A7': '\u0DAF\u0DD3', // § -> දී
    '\u00FF': '\u0DAF\u0DD4', // ÿ -> දු
    '\u00A5': '\u0DAF\u0DD6', // ¥ -> දූ
    '\u00B1': '\u0DAF\u0DD0', // ± -> දැ
    '\u00F7': '\u0DB3\u0DD4', // ÷ -> ඳු
    '\u00A3': '\u0DB3\u0DD2', // £ -> ඳි
    '\u00A4': '\u0DB3\u0DD3', // ¤ -> ඳී
    '\u00EA': '\u0DB0\u0DD2', // ê -> ධි
    '\u00EB': '\u0DB0\u0DD3', // ë -> ධී
    '\u00DF': '\u0DBB\u0DD2', // ß -> රි
    '\u00CD': '\u0DBB\u0DD3', // Í -> රී
    '\u00EC': '\u0DB6\u0DD2', // ì -> බි
    '\u00EE': '\u0DB6\u0DD3', // î -> බී
    '\u00E1': '\u0DA7\u0DD2', // á -> ටි
    '\u00E0': '\u0DA7\u0DD3', // à -> ටී
    '\u00DC': '\u0DA7\u0DCA', // Ü -> ට්
    '\u00E4': '\u0DA9\u0DD2', // ä -> ඩි
    '\u00E5': '\u0DA9\u0DD3', // å -> ඩී
    '\u00E2': '\u0DA9\u0DCA', // â -> ඩ්
    '\u00D3': '\u0DAE\u0DD2', // Ó -> ථි
    '\u00D4': '\u0DAE\u0DD3', // Ô -> ථී
    '\u00A8': '\u0DBD\u0DD4', // ¨ -> ලු
    '\u00BF': '\u0DC5\u0DD4', // ¿ -> ළු
    '\u00F6': '\u0DB9\u0DD2', // ö -> ඹි
    '\u00F8': '\u0DB9\u0DD3', // ø -> ඹී
    '\u00FC': '\u0DC4\u0DD2', // ü -> හි
    '\u00FD': '\u0DC4\u0DD3', // ý -> හී
    '\u00FE': '\u0DC4\u0DD4', // þ -> හු
    '\uF0B7': '\u2022', // Symbol bullet -> •

    // FM punctuation remaps
    "'": '.',
    '"': ',',
    '^': '(',
    '&': ')',
    '@': '?',
    '$': '/'
  };

  function convertFmPunct(tok) {
    return String(tok || '')
      .replace(/'/g, '.')
      .replace(/"/g, ',')
      .replace(/\$/g, '/')
      .replace(/\^/g, '(')
      .replace(/&/g, ')');
  }

  function mapInlineExtendedLegacyGlyphs(str) {
    return String(str || '')
      // Hybrid Unicode + broken CMap glyph sequences e.g. උÉවාරණ -> උච්චාරණ, උÉජාරණය -> උච්ඡාරණය
      .replace(/([\u0D80-\u0DFF])\u00C9\u0DC0/g, '$1\u0DA0\u0DCA\u0DA0')
      .replace(/([\u0D80-\u0DFF])\u00C9\u0DA2/g, '$1\u0DA0\u0DCA\u0DA1')
      .replace(FM_EXTENDED_GLYPH_RE, function (ch, offset, whole) {
        var prev = offset > 0 ? whole[offset - 1] : '';
        var next = offset + 1 < whole.length ? whole[offset + 1] : '';
        var touchesSinhala = /[\u0D80-\u0DFF]/.test(prev) || /[\u0D80-\u0DFF]/.test(next);
        if (!touchesSinhala) {
          var insideLatinWord = /[A-Za-z]{2}/.test(whole.slice(Math.max(0, offset - 2), offset)) && /[A-Za-z]/.test(next);
          var beforeLatinWord = /[A-Za-z]/.test(prev) && /[A-Za-z]{2}/.test(whole.slice(offset + 1, offset + 3));
          if (insideLatinWord || beforeLatinWord) return ch;
        }
        return FM_SINGLE_MAP[ch] !== undefined ? FM_SINGLE_MAP[ch] : ch;
      });
  }

  function convertLegacySegment(segment) {
    if (!segment) return '';
    // If segment already has Unicode Sinhala and no FM legacy markers, only fix inline extended glyphs
    var segInfo = detectLegacySinhala(segment);
    if (/[\u0D80-\u0DFF]/.test(segment) && segInfo.mode !== 'full') {
      return toNfc(mapInlineExtendedLegacyGlyphs(segment));
    }

    var saved = [];
    function stash(match) {
      var idx = saved.length;
      saved.push(match);
      return '\uE000' + idx + '\uE001';
    }

    var s = String(segment);
    // Preserve URLs and emails
    s = s.replace(/https?:\/\/\S+|www\.\S+/gi, stash);
    // Preserve multi-part numbers like 12.5, 1,000, 10:30
    s = s.replace(/\b\d+(?:[.,:]\d+)+\b/g, stash);
    // Preserve punctuation commas that are standalone, adjacent to Unicode Sinhala, or after digits/closing brackets
    s = s.replace(/([\u0D80-\u0DFF]),/g, function (_, u) { return u + stash(','); });
    s = s.replace(/,([\u0D80-\u0DFF])/g, function (_, u) { return stash(',') + u; });
    s = s.replace(/(^|[\s(\[)\]\u201C\u201D\u2018\u20190-9]),(?=\s|$|[)\]\u201D\u2019])/g, function (_, sp) {
      return sp + stash(',');
    });
    // Preserve question numbers like "1.", "05'", "30." (convert FM ' -> .)
    s = s.replace(/(^|\s)(\d{1,3}['.])(?=\s|$)/gm, function (_, sp, tok) {
      return sp + stash(convertFmPunct(tok));
    });
    // Preserve common English headers/phrases in bilingual exam papers
    s = s.replace(
      /\b(?:National|Institute|of|Education|Department|Examinations|Ministry|University|School|College|Page|Question|Answer|Marking|Scheme|Paper|Part|PDF|MCQ|Grade)\b(?:\s+\b(?:National|Institute|of|Education|Department|Examinations|Ministry|University|School|College|of|and|the|for|in|on|to|PDF|MCQ|Paper|Part|Grade)\b)*/g,
      stash
    );
    // Preserve option markers like (1), (A), (අ), 1), 1.), ^1&, 1'&, 1&, ^A&
    s = s.replace(/[\(^]\s*(?:[1-5A-Ea-e]|[අආඇඈඉ])\s*[\)&]/g, function (tok) {
      return stash(convertFmPunct(tok));
    });
    s = s.replace(/(^|\s)([1-5]\s?['.]?\s?[)&])(?=\s|$)/gm, function (_, sp, tok) {
      return sp + stash(convertFmPunct(tok));
    });
    // Preserve bracketed Roman numerals like (i), (ii), (iii), (iv), (v), (I), (II), ^i&, ^iv&
    s = s.replace(/[\(^]\s*(?:i{1,3}|iv|vi{0,3}|x|I{1,3}|IV|VI{0,3}|IX|X)\s*[\)&]/g, function (tok) {
      return stash(convertFmPunct(tok));
    });
    // Preserve combined matching pairs like Aii, Bi, Ciii, Div
    s = s.replace(/(^|[\s(\[^"'/\-\uE001])([A-E](?:i{1,3}|iv|v|vi))(?=$|[\s)\]"'/\-$\uE000])/g, function (_, sp, tok) {
      return sp + stash(tok);
    });
    // Preserve comma-separated number sequences like "10, 20, 30" (digits + comma+space is never FM ල)
    s = s.replace(/(^|[\s(\[^"'/\-\uE001])(\d+(?:,\s+\d+)+)(?=$|[\s)\]"'/\-…\uE000])/g, function (_, sp, tok) {
      return sp + stash(tok);
    });
    // Preserve Roman numerals BEFORE stashing dot/ellipsis runs so "i…", "ii.…", "iii…" match cleanly
    // NOTE: In FM-Abhaya, ; : . , are Sinhala consonants (ත, ථ, ග, ල), so NEVER treat them as word boundaries before a token!
    // Run comma-separated Roman sequences BEFORE single Roman numerals so the final item (e.g. IV or v) isn't stashed first.
    s = s.replace(
      /(^|[\s(\["'/\-\uE001])((?:i{1,3}|iv|v|vi|I{1,3}|IV|V|VI)(?:\s*["',]\s*(?:i{1,3}|iv|v|vi|I{1,3}|IV|V|VI))+)(?=$|[\s)\]"'/\-…\uE000])/g,
      function (_, sp, tok) {
        return sp + stash(convertFmPunct(tok));
      }
    );
    s = s.replace(
      /(^|[\s(\[^"'/\-…\uE001])((?:I{1,3}|IV|VI{0,3}|IX|X|i{1,3}|iv|vi{0,2}|v)(?:['"$\-]|(?:\.(?=[\s)\]"'/\-…\u00B9\uE000]|$)))?)(?=$|[\s)\]"'/\-…\u00B9\uE000])/g,
      function (_, sp, tok) {
        return sp + stash(convertFmPunct(tok));
      }
    );
    // Preserve comma-separated uppercase letter lists like "A, B, C, D" or "P, Q, R"
    s = s.replace(
      /(^|[\s(\[^"'/\-\uE001])([A-Z](?:\s*,\s+[A-Z])+|[A-Z](?:\s*,\s*[A-Z]){2,})(?=$|[\s)\]"'/\-\uE000])/g,
      function (_, sp, tok) {
        return sp + stash(tok);
      }
    );
    // Preserve standalone English acronyms (3-8 uppercase letters like GDP, ATM, VAT, SWOT, CSR, ICT)
    s = s.replace(/(^|[\s(\[^"'/\-\uE001])([A-Z]{3,8})(?=$|[\s)\]"'/\-.,:\uE000])/g, function (_, sp, tok) {
      return sp + stash(tok);
    });
    // Preserve English letter option sequences like "a, b, c, d", "c, a, d, b", "a" b" c"d", "b"d"
    s = s.replace(
      /(^|[\s(\[^"'/\-\uE001])([a-g](?:\s*"\s*[a-g])+)(?=$|[\s)\]"'/\-\uE000]|yd(?:\s|$))/g,
      function (full, sp, tok, offset) {
        var after = s.slice(offset + full.length);
        return sp + stash(convertFmPunct(tok)) + (/^yd(?:\s|$)/.test(after) ? ' ' : '');
      }
    );
    s = s.replace(
      /(^|[\s(\[^"'/\-\uE001])([a-g](?:\s*,\s+[a-g])+|[a-g](?:\s*,\s*[a-g]){2,})(?=$|[\s)\]"'/\-\uE000])/g,
      function (_, sp, tok) {
        return sp + stash(tok);
      }
    );
    // Preserve lowercase letters glued before FM "yd" (හා) or "h." (ය.) in answer choices e.g. "d" fyd gh.", "b"cydeh."
    s = s.replace(/(^|[\s(\["',\uE001])([a-g])(?=yd(?:[a-g]h['.]?|\s|$))/g, function (full, sp, letter, offset) {
      if (letter === 'c' || letter === 'b' || letter === 'f' || letter === 'g') {
        var before = s.slice(Math.max(0, offset - 40), offset + sp.length).replace(/\uE000(\d+)\uE001/g, function (_, idx) { return saved[Number(idx)] || ''; });
        if (!/[a-g]\s*["',]\s*$/.test(before)) return full;
      }
      return (sp === '"' || sp === ',' ? sp + ' ' : sp) + stash(letter) + ' ';
    });
    s = s.replace(/(^|[\s(\["',]|yd\s+|yd)([a-g])(?=h['.]?(?=$|[\s)\]"'/\-\uE000]))/g, function (full, sp, letter, offset) {
      if (letter === 'b' || letter === 'c' || letter === 'f' || letter === 'g') {
        var before = s.slice(Math.max(0, offset - 50), offset + sp.length).replace(/\uE000(\d+)\uE001/g, function (_, idx) { return saved[Number(idx)] || ''; });
        if (!/(?:[a-g]\s*["',]\s*|yd\s*)$/.test(before)) return full;
      }
      return (sp === 'yd' ? 'yd ' : sp) + stash(letter) + ' ';
    });
    // Preserve standalone column/option letters A-E, X, Y, Z (and X/Y glued before FM ";Sre" = තීරු, even after "yd")
    s = s.replace(/(^|[\s(\[^"'/\-\uE001]|yd)([XY])(?=;Sre)/g, function (_, sp, tok) {
      return (sp === 'yd' ? 'yd ' : sp) + stash(tok);
    });
    s = s.replace(
      /(^|[\s(\[^"'/\-\uE001])([A-EXYZ](?:['"$]|(?:\.(?=[\s)\]"'/\-\uE000]|$)))?)(?=$|[\s)\]"'/\-\uE000])/g,
      function (_, sp, tok) {
        return sp + stash(convertFmPunct(tok));
      }
    );
    // Preserve diagram letter "b" when PDF.js glues it right onto "...fka" (e.g. "igyfka" + "b" -> "සටහනේ b")
    s = s.replace(/(^|\s)([A-Za-z.,;'%]*f[lLpPcCgGvVkKoOmMnNuUhr,jYIyF]a)(b)(?=\s+(?:yd|iy|wCIr)|$)/g, function (_, sp, word, letter) {
      return sp + word + ' ' + stash(letter);
    });
    // Preserve standalone lowercase English list labels & diagram letters a, c, d, e, f, g
    // Never use ; : . , as left-hand boundary because in FM they are Sinhala letters (ත ථ ග ල)!
    s = s.replace(
      /(^|[\s(\["'/\-\uE001])([acdefg](?:[']|(?:\.(?=[\s)\]"'/\-\uE000]|$)))?)(?=$|[\s)\]"'/\-\uE000])/g,
      function (_, sp, tok) {
        return sp + stash(convertFmPunct(tok));
      }
    );
    s = s.replace(
      /(^|[\s(\["'/\-\uE001])(b(?:[']|(?:\.(?=[\s)\]"'/\-\uE000]|$)))?)(?=$|[\s)\]"'/\-\uE000])/g,
      function (full, sp, tok, offset) {
        var radius = tok.length > 1 ? 120 : 280;
        var win = s.slice(Math.max(0, offset - radius), Math.min(s.length, offset + radius));
        var expandedWin = win.replace(/\uE000(\d+)\uE001/g, function (_, idx) { return saved[Number(idx)] || ''; });
        if (/(?:^|[\s(\[])[acdefg]\.(?=\s|$)|(?:^|\s)[acdefg](?=\s|$)|[a-g]\s*,\s*[a-g]|(?:^|\s)b\s+yd\s+[a-g]/.test(expandedWin) || /^\s*wCIr/.test(s.slice(offset + full.length))) {
          return sp + stash(convertFmPunct(tok));
        }
        return full;
      }
    );
    // Preserve fill-in blanks like (………) or (....) AND unbracketed dot/ellipsis/underscore runs
    s = s.replace(/[\(^]\s*(?:\.{2,}|…+|_+|[.…_]{2,})\s*[\)&]/g, function (tok) {
      return stash(convertFmPunct(tok));
    });
    s = s.replace(/[.…_]{2,}|…/g, stash);
    // Preserve explicit currency (e.g. US$100); bare $ in FM is "/" so digits like $2 convert to /2
    s = s.replace(/\b(?:US|Rs\.?|LKR)\s*\$\d[\d,.]*/gi, stash);

    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === '\uE000') {
        var end = s.indexOf('\uE001', i);
        if (end >= 0) {
          out += s.slice(i, end + 1);
          i = end;
          continue;
        }
      }
      // Leave existing Unicode Sinhala untouched
      if (ch >= '\u0D80' && ch <= '\u0DFF') {
        out += ch;
        continue;
      }
      // Kombuwa markers (f / ff) stored temporarily as private markers for reordering
      if (ch === 'f' && s[i + 1] === 'f') { out += '\uE011'; i++; continue; }
      if (ch === 'f') { out += '\uE010'; continue; }
      // Repaya (¾ -> ර්‍) stored temporarily so kombuwa doesn't treat repaya + ර as rakaaraanshaya
      if (ch === '\u00BE') { out += '\uE012'; continue; }

      // Multi-char FM ligatures
      if (ch === 'C' && s[i + 1] === 'I') { out += '\u0D9A\u0DCA\u200D\u0DC2'; i++; continue; } // ක්‍ෂ
      if (ch === 'r' && s[i + 1] === 'e') { out += '\u0DBB\u0DD4'; i++; continue; } // රු
      if (ch === 'r' && s[i + 1] === 'E') { out += '\u0DBB\u0DD6'; i++; continue; } // රූ
      if (ch === 'w' && s[i + 1] === 'd') { out += '\u0D86'; i++; continue; } // ආ
      if (ch === 'w' && s[i + 1] === 'e') { out += '\u0D87'; i++; continue; } // ඇ
      if (ch === 'w' && s[i + 1] === 'E') { out += '\u0D88'; i++; continue; } // ඈ
      if (ch === 't' && s[i + 1] === 'a') { out += '\u0D92'; i++; continue; } // ඒ
      if (ch === 'W' && s[i + 1] === ']') { out += '\u0D8C'; i++; continue; } // ඌ
      if (ch === 'D' && s[i + 1] === 'D') { out += '\u0DF2'; i++; continue; } // ෲ

      out += (FM_SINGLE_MAP[ch] !== undefined ? FM_SINGLE_MAP[ch] : ch);
    }

    // Collapse duplicate virama before conjunct/kombuwa reordering (e.g. pre-hal É/õ + yansaya/rakaaraanshaya)
    out = out.replace(/\u0DCA{2,}/g, '\u0DCA');

    // Fix typing order where vowel signs (e.g. ි/ී) were typed before yansaya/rakaaraanshaya (e.g. ls% -> ක්‍රි)
    out = out.replace(/([\u0D9A-\u0DC6])([\u0DD0-\u0DD4\u0DD6\u0DD8])(\u0DCA\u200D[\u0DBA\u0DBB])/g, '$1$3$2');

    // Reorder double kombuwa (\uE011 -> ෛ) after base consonant cluster
    out = out.replace(
      /\uE011([\u0D9A-\u0DC6](?:\u0DCA\u200D[\u0DBA\u0DBB\u0DC2])*)/g,
      '$1\u0DDB'
    );

    // Reorder single kombuwa (\uE010) with එ -> ඓ, or across consonant cluster + optional ා / ් / ෟ
    out = out.replace(/\uE010\u0D91/g, '\u0D93');
    out = out.replace(
      /\uE010([\u0D9A-\u0DC6](?:\u0DCA\u200D[\u0DBA\u0DBB\u0DC2])*)(\u0DCF)?(\u0DCA)?(\u0DDF)?/g,
      function (_, base, aa, hal, au) {
        if (aa && hal) return base + '\u0DDD'; // ෝ
        if (aa) return base + '\u0DDC';        // ො
        if (au) return base + '\u0DDE';        // ෞ
        if (hal) return base + '\u0DDA';       // ේ
        return base + '\u0DD9';                // ෙ
      }
    );

    // Fallback for any unmatched kombuwa markers & restore repaya (ර්‍)
    out = out.replace(/\uE010/g, '\u0DD9').replace(/\uE011/g, '\u0DDB').replace(/\uE012/g, '\u0DBB\u0DCA\u200D');

    // Vowel cleanup: ඔ + ෟ -> ඖ, collapse accidental duplicate virama
    out = out.replace(/\u0D94\u0DDF/g, '\u0D96');
    out = out.replace(/\u0DCA{2,}/g, '\u0DCA');

    // Restore preserved English/Roman/markers
    out = out.replace(/\uE000(\d+)\uE001/g, function (_, idx) {
      return saved[Number(idx)] || '';
    });

    return toNfc(out);
  }

  function convertLegacySinhalaToUnicode(text) {
    var src = stripInlineHeadersFooters(String(text == null ? '' : text));
    if (!src) return '';
    var info = detectLegacySinhala(src);
    // Never silently alter already-valid Unicode Sinhala or clean English text
    if (!info.isLegacy) {
      return toNfc(src);
    }

    // Hybrid Unicode PDF with stray legacy glyphs (e.g. උÉවාරණ / උÉජාරණය) or replacement chars:
    // convert only stray extended FM glyphs and genuinely FM-encoded clauses without altering commas or English.
    if (info.mode === 'hybrid') {
      var hybrid = mapInlineExtendedLegacyGlyphs(src);
      hybrid = hybrid.replace(/[^\u0D80-\u0DFF\r\n]+/g, function (chunk) {
        return detectLegacySinhala(chunk).mode === 'full' ? convertLegacySegment(chunk) : chunk;
      });
      return toNfc(hybrid);
    }

    // Full FM-legacy text (possibly containing some Unicode Sinhala runs):
    // First preserve hybrid É + ව/ජ and protect punctuation commas touching Unicode Sinhala or whitespace/digits
    var pre = src
      .replace(/([\u0D80-\u0DFF])\u00C9\u0DC0/g, '$1\u0DA0\u0DCA\u0DA0')
      .replace(/([\u0D80-\u0DFF])\u00C9\u0DA2/g, '$1\u0DA0\u0DCA\u0DA1')
      .replace(/([\u0D80-\u0DFF]),/g, '$1\uE002')
      .replace(/,([\u0D80-\u0DFF])/g, '\uE002$1')
      .replace(/(^|[\s(\[)\]\u201C\u201D\u2018\u2019\u0D80-\u0DFF0-9]),(?=\s|$|[)\]\u201D\u2019\u0D80-\u0DFF])/g, '$1\uE002');

    // Split around existing Unicode Sinhala runs so valid Unicode Sinhala is never touched
    var parts = pre.split(/([\u0D80-\u0DFF]+)/);
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      if (/^[\u0D80-\u0DFF]+$/.test(parts[i])) {
        parts[i] = toNfc(parts[i]);
      } else if (!/[A-Za-z±¾¿¼½¡-ÿ'$^&@"]/.test(parts[i])) {
        parts[i] = toNfc(parts[i]);
      } else {
        parts[i] = convertLegacySegment(parts[i]);
      }
    }
    return toNfc(parts.join('').replace(/\uE002/g, ','));
  }

  /* ------------------------------------------------------------------
     Pure helpers: text -> questions
     ------------------------------------------------------------------ */
  var PAGE_NOISE_RE = /^[-–—\s]*(?:page\s*)?\d{1,3}(?:\s*(?:of|\/)\s*\d{1,3})?[-–—\s]*(?:\|\s*page)?$/i;
  function isPageNoise(line) {
    if (isDividerOrContinuationNoise(line)) return true;
    if (!PAGE_NOISE_RE.test(line)) return false;
    // A bare number is only noise when wrapped in dashes or labelled "page"
    return /[-–—|]/.test(line) || /page/i.test(line);
  }

  var ANSWER_SECTION_RE = /^\s*(?:answer\s*key|answers\b|marking\s*scheme|පිළිතුරු\s*පත්‍රය|පිළිතුරු\s*:|ලකුණු\s*දීමේ)/i;
  // Supports 1., 01', 1.), 1), 1-, 1:, Q1., Question 1: (avoids decimals/times/dates like 16.5, 16:30, 16-05)
  var Q_START_RE = /^\s*(?:Q(?:uestion)?\.?\s*)?0*(\d{1,3})\s*(\.\)|['.\-:]|\))(?!\d)\s*(?=\S)/i;

  function labelIndex(label, style) {
    var raw = toNfc(String(label || '')).trim();
    if (style === 'sinhala') return SINHALA_LABELS.indexOf(raw);
    var up = raw.toUpperCase();
    if (style === 'letters' || style === 'letters_rparen') return LETTERS.indexOf(up);
    return DIGITS.indexOf(up);
  }

  function optionMarkerRegex(style) {
    if (style === 'digits_dot_rparen') {
      return /(^|\s|(?<=[A-Za-z.?!:;\u0D80-\u0DFF]))([1-5])\s?\.\s?\)\s*/g;
    }
    if (style === 'digits_rparen') {
      return /(^|\s|(?<=[?!:;\u0D80-\u0DFF]))([1-5])\s?\)\s*/g;
    }
    if (style === 'digits_dot') {
      return /(^|\s|(?<=[?!:;\u0D80-\u0DFF]))([1-5])\s?\.(?!\)|\d|\.)(?:\s+|(?=[A-Za-z\u0D80-\u0DFF("'\u201C\u2018]))/g;
    }
    if (style === 'letters') {
      return /(^|\s)\(\s*([A-Ea-e])\s*\)\s*/g;
    }
    if (style === 'letters_rparen') {
      return /(^|\s)([A-Ea-e])\s?\)\s*/g;
    }
    if (style === 'sinhala') {
      return /(^|\s)\(\s*([අආඇඈඉ])\s*\)\s*/g;
    }
    // 'digits': (1)–(5), allowing glued text before (5)
    return /(^|\s|(?<=[A-Za-z.\u0D80-\u0DFF]))\(\s*([1-5])\s*\)\s*/g;
  }

  function collectOptionMarks(src, style) {
    var re = optionMarkerRegex(style);
    var marks = [], m;
    while ((m = re.exec(src)) !== null) {
      var prefixLen = m[1] ? m[1].length : 0;
      marks.push({
        idx: labelIndex(m[2], style),
        start: m.index + prefixLen,
        end: re.lastIndex,
        atLineStart: m.index === 0 || m[1] === '\n' || (m.index + prefixLen > 0 && src[m.index + prefixLen - 1] === '\n')
      });
    }
    return marks;
  }

  /** De-interleave vertical 2-column option blocks where e.g. options 1-3 are on the left
      and options 4-5 sit on the right on the same horizontal lines. */
  function deinterleaveColumnLinesForStyle(lines, style) {
    var out = [];
    var i = 0;
    while (i < lines.length) {
      var m0 = collectOptionMarks(lines[i], style);
      if (m0.length >= 2 && m0[0].atLineStart && m0[0].idx === 0 && m0[1].idx >= 2 && m0[1].start > m0[0].end) {
        var rightStartIdx = m0[1].idx;
        var leftLines = [], rightLines = [];
        var leftExp = 0, rightExp = rightStartIdx, j = i;
        while (j < lines.length) {
          var jm = collectOptionMarks(lines[j], style);
          if (jm.length >= 2 && jm[0].atLineStart && jm[0].idx === leftExp && jm[1].idx === rightExp && jm[1].start > jm[0].end) {
            leftLines.push(lines[j].slice(0, jm[1].start).trim());
            rightLines.push(lines[j].slice(jm[1].start).trim());
            leftExp++;
            rightExp++;
            j++;
          } else if (jm.length >= 1 && jm[0].atLineStart && jm[0].idx === leftExp && leftExp < rightStartIdx) {
            leftLines.push(lines[j]);
            leftExp++;
            j++;
          } else if (jm.length >= 1 && jm[0].atLineStart && jm[0].idx === rightExp) {
            rightLines.push(lines[j]);
            rightExp++;
            j++;
          } else {
            break;
          }
        }
        if (leftExp >= 2 && rightExp > rightStartIdx) {
          for (var li = 0; li < leftLines.length; li++) out.push(leftLines[li]);
          for (var ri = 0; ri < rightLines.length; ri++) out.push(rightLines[ri]);
          i = j;
          continue;
        }
      }
      out.push(lines[i]);
      i++;
    }
    return out;
  }

  function deinterleaveColumnOptionLines(lines) {
    var cur = lines;
    for (var sIdx = 0; sIdx < ALL_OPTION_STYLES.length; sIdx++) {
      cur = deinterleaveColumnLinesForStyle(cur, ALL_OPTION_STYLES[sIdx]);
    }
    return cur;
  }

  function runSequentialOptionScan(src, style) {
    var marks = collectOptionMarks(src, style);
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

  /** Split one question block into stem + options for a given label style.
      Supported styles:
        - 'digits':            (1)–(5)
        - 'digits_dot_rparen': 1.)–5.)
        - 'digits_rparen':     1)–5)
        - 'digits_dot':        1.–5.
        - 'letters':           (A)–(E)
        - 'letters_rparen':    A)–E)
        - 'sinhala':           (අ)–(ඉ) (covers (අ)–(ඈ))
      Tries every index-0 marker as a possible start and keeps the longest
      sequential run (ties go to the later start), so "(1) and (2)" inside
      a question stem is ignored. If options were interleaved in 2 columns
      (e.g. 1-3 left and 4-5 right), de-interleaves them cleanly first. */
  function splitOptions(block, style) {
    var src = toNfc(String(block || ''));
    var res = runSequentialOptionScan(src, style);
    if (res.options.length < MAX_OPTIONS && src.indexOf('\n') >= 0) {
      var deint = deinterleaveColumnLinesForStyle(src.split(/\r?\n/), style).join('\n');
      if (deint !== src) {
        var res2 = runSequentialOptionScan(deint, style);
        if (res2.options.length > res.options.length) return res2;
      }
    }
    return res;
  }

  var ALL_OPTION_STYLES = ['digits', 'digits_dot_rparen', 'digits_rparen', 'digits_dot', 'sinhala', 'letters', 'letters_rparen'];
  var EXPLICIT_OPTION_STYLES = ['digits', 'digits_dot_rparen', 'digits_rparen', 'sinhala', 'letters', 'letters_rparen'];

  function normalizePublicStyle(rawStyle) {
    if (rawStyle === 'digits_rparen' || rawStyle === 'digits_dot_rparen' || rawStyle === 'digits_dot') return 'digits';
    if (rawStyle === 'letters_rparen') return 'letters';
    return rawStyle || null;
  }

  /** Paper-level structure detection: scans the paper text/lines to identify
      the dominant choice-marker style (e.g. (1)-(5), 1)-5), 1.)-5.), 1.-5., (අ)-(ඉ), (A)-(E))
      and repeated header/footer line signatures before splitting questions/options. */
  function detectPaperStructure(textOrLines) {
    var src = Array.isArray(textOrLines) ? textOrLines.join('\n') : toNfc(String(textOrLines || ''));
    var scores = {};
    var bestRawStyle = null;
    var bestScore = 0;

    for (var sIdx = 0; sIdx < ALL_OPTION_STYLES.length; sIdx++) {
      var st = ALL_OPTION_STYLES[sIdx];
      var marks = collectOptionMarks(src, st);
      var runs3 = 0, runs4 = 0, lineStarts = 0;
      var i = 0;
      while (i < marks.length) {
        if (marks[i].idx !== 0) { i++; continue; }
        var run = [marks[i]], expected = 1, j = i + 1;
        while (j < marks.length && expected < MAX_OPTIONS) {
          if (marks[j].idx === expected) {
            run.push(marks[j]);
            expected++;
            j++;
          } else if (marks[j].idx === 0 && run.length < 3) {
            // Restart from a cleaner later index-0 marker (skips stem references like "(1) and (2)")
            run = [marks[j]];
            expected = 1;
            j++;
          } else {
            j++;
          }
          // Bound single-question span so stray markers across questions don't merge
          if (marks[j - 1].start - run[0].start > 2200) break;
        }
        if (run.length >= 3) {
          runs3++;
          if (run.length >= 4) runs4++;
          for (var r = 0; r < run.length; r++) {
            if (run[r].atLineStart) lineStarts++;
          }
          i = j;
        } else {
          i++;
        }
      }
      var score = runs4 * 10 + (runs3 - runs4) * 3 + Math.min(lineStarts, runs3 * 5) * 0.2;
      scores[st] = { runs3: runs3, runs4: runs4, lineStarts: lineStarts, score: score };
      // Strict '>' ensures explicit styles listed before digits_dot win ties
      if (score > bestScore) {
        bestScore = score;
        bestRawStyle = st;
      }
    }

    return {
      dominantRawStyle: bestScore >= 10 ? bestRawStyle : null,
      dominantStyle: bestScore >= 10 ? normalizePublicStyle(bestRawStyle) : null,
      scores: scores
    };
  }

  function cleanPiece(s) {
    return toNfc(String(s == null ? '' : s))
      .replace(/\u00A0/g, ' ')
      .replace(/[\u200B\uFEFF\u200E\u200F]/g, '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
      .replace(/\s*\[\s*Note\s*:\s*Bold\s+words[^\]]*\]/gi, ' ')
      .replace(/<\/?(?:p|br|div|span|b|strong|i|em|u|font|o:p|sup|sub)\b[^>]*>/gi, ' ')
      .replace(/[\uFF08]/g, '(').replace(/[\uFF09]/g, ')')
      .replace(/\s*\r?\n\s*/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  function cleanOptionPiece(s) {
    return cleanPiece(s)
      .replace(/\s*\(\s*(?:\.{3,}|…{2,}|_{3,})\s*\)(?:\s+\d{1,3})?\s*$/, '')
      .trim();
  }

  function bestOptionSplit(block, preferredRawStyle) {
    var byStyle = {};
    var maxAll = 0;
    for (var i = 0; i < ALL_OPTION_STYLES.length; i++) {
      var st = ALL_OPTION_STYLES[i];
      var res = splitOptions(block, st);
      byStyle[st] = res;
      if (res.options.length > maxAll) maxAll = res.options.length;
    }

    // Bias toward the paper-level dominant option style when detected across the PDF
    if (preferredRawStyle && byStyle[preferredRawStyle]) {
      var prefRes = byStyle[preferredRawStyle];
      if (prefRes.options.length >= 4 || (prefRes.options.length >= 2 && prefRes.options.length === maxAll)) {
        return {
          r: prefRes,
          style: normalizePublicStyle(preferredRawStyle),
          rawStyle: preferredRawStyle
        };
      }
    }

    var bestExplicit = { r: { stem: block, options: [] }, style: null, rawStyle: null };
    for (var j = 0; j < EXPLICIT_OPTION_STYLES.length; j++) {
      var est = EXPLICIT_OPTION_STYLES[j];
      var eres = byStyle[est];
      if (eres.options.length > bestExplicit.r.options.length) {
        bestExplicit = {
          r: eres,
          style: normalizePublicStyle(est),
          rawStyle: est
        };
      }
    }
    var dotRes = byStyle.digits_dot;
    if (bestExplicit.r.options.length >= 4 || bestExplicit.r.options.length >= dotRes.options.length) {
      return bestExplicit;
    }
    if (dotRes.options.length >= 2) {
      return { r: dotRes, style: 'digits', rawStyle: 'digits_dot' };
    }
    return bestExplicit.r.options.length >= dotRes.options.length
      ? bestExplicit
      : { r: dotRes, style: 'digits', rawStyle: 'digits_dot' };
  }

  function parseBlock(num, block, preferredRawStyle) {
    var pick = bestOptionSplit(block, preferredRawStyle);
    var opts = pick.r.options.map(cleanOptionPiece);
    if (opts.length >= 2) {
      var lastIdx = opts.length - 1;
      opts[lastIdx] = opts[lastIdx]
        .replace(/\s*[•*]\s*(?:පහත|ඉහත|මෙම|Read\s+the\s+following|Study\s+the\s+following|Answer\s+questions?).*$/i, '')
        .replace(/\s*(?:(?:\(\s*(?:\.{2,}|…+|_+)\s*\)|[.?!])\s*)?(?:පහත|ඉහත|මෙම)\s+(?:දැක්වෙන|සඳහන්|ඡේදය|සිද්ධිය|වගුව|රූප|සටහන|තොරතුරු)[^.\n]*?(?:ප්‍රශ්නවලට|ප්‍රශ්න\s+සඳහා|ප්‍රශ්න\s+වලට)\s+පිළිතුරු\s+(?:සපයන්න|ලියන්න).*$/i, '')
        .replace(/\s*(?:(?:\(\s*(?:\.{2,}|…+|_+)\s*\)|[.?!])\s*)?(?:Read\s+the\s+following|Study\s+the\s+following|Use\s+the\s+following).*?(?:answer\s+(?:the\s+)?questions?|questions?\s+\d).*$/i, '')
        .replace(/\s*\(\s*(?:\.{3,}|…{2,}|_{3,})\s*\)(?:\s+\d{1,3})?\s*$/, '')
        .trim();
    }
    return {
      number: num,
      text: cleanPiece(pick.r.stem),
      options: opts,
      style: pick.r.options.length ? pick.style : null
    };
  }

  /** Pre-split merged lines where a fill-in blank "(……)", instruction bullet, or next question sits inline */
  function expandMergedQuestionLines(rawText) {
    return stripInlineHeadersFooters(rawText)
      .replace(/(\(\s*(?:\.{2,}|…+|_+)\s*\)|[.?!'"])\s+(?=[•*])/g, '$1\n')
      .replace(/(\(\s*(?:\.{2,}|…+|_+)\s*\))\s+(?=0*\d{1,3}\s*['.\-:)])/g, '$1\n')
      .replace(/((?:පිළිතුරු\s+(?:සපයන්න|ලියන්න)|answer\s+(?:the\s+)?questions?[^.\n]*)[.'](?:[^()\n]{0,40}?))\s+(?=0*\d{1,3}\s*['.\-:]\s*\S)/gi, '$1\n');
  }

  var GROUP_INSTRUCTION_RE = /^\s*(?:[•*]\s*(?:පහත|ඉහත|මෙම|Read\s+the\s+following|Study\s+the\s+following|Answer\s+questions?|Use\s+the\s+following)|(?:පහත|ඉහත|මෙම|Questions?\s+\d+\s*(?:to|-|–)\s*\d+|\d+\s*(?:,|හා|සහ|සිට|–|-)\s*\d+|Read\s+the\s+following|Study\s+the\s+following).*(?:පිළිතුරු\s+(?:සපයන්න|ලියන්න)|answer\s+(?:the\s+)?questions?))/i;

  function stripDocumentRepeatedLines(lines) {
    var counts = {};
    lines.forEach(function (ln) {
      if (isProtectedContentLine(ln)) return;
      var sig = normalizeHeaderFooterSig(ln);
      if (sig.length >= 8) counts[sig] = (counts[sig] || 0) + 1;
    });
    return lines.filter(function (ln) {
      if (isProtectedContentLine(ln)) return true;
      var sig = normalizeHeaderFooterSig(ln);
      return !(sig.length >= 8 && counts[sig] >= 2);
    });
  }

  function isDotOptionLine(lines, idx, cur, n, delim, rawLine, lastNum, preferredRawStyle) {
    if (n < 1 || n > MAX_OPTIONS) return false;
    if (/^\s*Q/i.test(rawLine) || /^\s*0\d/.test(rawLine)) return false;

    var curSplit = bestOptionSplit(cur.buf.join('\n'), preferredRawStyle);
    var curOptsCount = curSplit.r.options.length;
    var hasOpts = curOptsCount >= 2;
    var isExplicitCur = curSplit.rawStyle && curSplit.rawStyle !== 'digits_dot';

    // 1) / 1.) option lines
    if (delim === ')' || delim === '.)') {
      return (
        (cur.qDelim && cur.qDelim !== delim) ||
        (n === 1 && !hasOpts) ||
        (curOptsCount >= 1 && n === curOptsCount + 1)
      );
    }

    // 1. - 5. (or FM 1' - 5') option lines when cur isn't already using explicit (1)/1)/(A)/(අ)
    var isDotDelim = (delim === '.' || delim === "'");
    if (isDotDelim && preferredRawStyle === 'digits_dot' && (curSplit.rawStyle === 'letters' || curSplit.rawStyle === 'letters_rparen')) {
      isExplicitCur = false;
      curOptsCount = splitOptions(cur.buf.join('\n'), 'digits_dot').options.length;
    }
    if (isDotDelim && !isExplicitCur) {
      var maxLook = Math.min(lines.length, idx + 25);
      // Case A: start of 1. .. 4./5. options while cur has no options yet
      if (n === 1 && curOptsCount === 0) {
        var inlineM = splitOptions(lines.slice(idx, Math.min(lines.length, idx + 8)).join('\n'), 'digits_dot');
        if (inlineM.options.length >= 4) return true;
        var expected = 2;
        for (var j = idx + 1; j < maxLook; j++) {
          var ln = lines[j];
          if (/^\s*(?:\(\s*(?:1|A|a|අ)\s*\)|1\s*\.?\))/.test(ln)) break;
          var mm = Q_START_RE.exec(ln);
          if (mm && !/^\s*Q/i.test(ln) && !/^\s*0\d/.test(ln) && (mm[2] === '.' || mm[2] === "'")) {
            var kn = parseInt(mm[1], 10);
            if (kn === 1) break; // another "1." before "2." -> current "1." was Q1, next "1." is Option 1
            if (kn === expected) {
              expected++;
              if (expected > 4) return true; // saw 1., 2., 3., 4. in sequence
            }
          }
        }
        return expected >= (preferredRawStyle === 'digits_dot' ? 3 : 4);
      }

      // Case B: continuing 2., 3., 4., 5. inside cur
      if (curOptsCount >= 1 && n === curOptsCount + 1) {
        if (n <= 4) return true;
        // n === 5 when lastNum === 4: distinguish Option 5 of Q4 vs Question 5
        if (lastNum === 4) {
          var sawSecond5 = false;
          var sawSubOptions = false;
          for (var k = idx + 1; k < Math.min(lines.length, idx + 15); k++) {
            var l2 = lines[k];
            if (/^\s*(?:\(\s*(?:1|A|a|අ)\s*\)|1\s*\.?\))/.test(l2)) { sawSubOptions = true; break; }
            var m2 = Q_START_RE.exec(l2);
            if (m2 && !/^\s*Q/i.test(l2) && !/^\s*0\d/.test(l2) && (m2[2] === '.' || m2[2] === "'")) {
              var k2 = parseInt(m2[1], 10);
              if (k2 === 5) { sawSecond5 = true; break; }
              if (k2 === 1) { sawSubOptions = true; break; }
              if (k2 >= 6) break;
            }
          }
          if (sawSecond5) return true;
          if (!sawSubOptions) return true;
          return false;
        }
        return true;
      }
    }

    return false;
  }

  /** Main parser: plain text (lines separated by \n) -> question objects. */
  function parseQuestionsFromText(rawText) {
    var expanded = expandMergedQuestionLines(rawText);
    var lines = expanded.split(/\r?\n/).map(normalizeText).filter(function (ln) {
      return ln && !isPageNoise(ln);
    });
    lines = stripDocumentRepeatedLines(lines);
    lines = deinterleaveColumnOptionLines(lines);
    var paperStructure = detectPaperStructure(lines);
    var preferredRawStyle = paperStructure.dominantRawStyle;
    var questions = [], cur = null, lastNum = 0, stopped = false;

    function finish() {
      if (!cur) return;
      var q = parseBlock(cur.num, cur.buf.join('\n'), preferredRawStyle);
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
          var bestSplit = bestOptionSplit(bufJoined, preferredRawStyle);
          var curOptsCount = bestSplit.r.options.length;
          var hasOpts = curOptsCount >= 2;
          var anyRealQ = questions.some(function (q) { return q.options.length >= 2; });

          var looksLikeOption = isDotOptionLine(lines, i, cur, n, delim, line, lastNum, preferredRawStyle);

          if (!looksLikeOption) {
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
          accept = (n === lastNum + 1) || (n > lastNum && n <= lastNum + 3);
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
        // Do not attach a shared passage/instruction block for upcoming questions onto the last option
        if (GROUP_INSTRUCTION_RE.test(line) && bestOptionSplit(cur.buf.join('\n'), preferredRawStyle).r.options.length >= 2) {
          finish();
          continue;
        }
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

  function matchLineChoiceMarker(text) {
    var s = String(text || '').trim();
    if (!s) return null;
    var m;
    if ((m = /^\(\s*([1-5])\s*\)/.exec(s)) || (m = /^\^\s*([1-5])\s*&/.exec(s))) {
      return { family: 'digits', idx: DIGITS.indexOf(m[1]) };
    }
    if ((m = /^([1-5])\s?\.\s?\)/.exec(s)) || (m = /^([1-5])\s?'\s?&/.exec(s))) {
      return { family: 'digits_dot_rparen', idx: DIGITS.indexOf(m[1]) };
    }
    if ((m = /^([1-5])\s?\)/.exec(s)) || (m = /^([1-5])\s?&/.exec(s))) {
      return { family: 'digits_rparen', idx: DIGITS.indexOf(m[1]) };
    }
    if ((m = /^([1-5])\s?\.(?!\)|\d|\.)(?:\s|$|[A-Za-z\u0D80-\u0DFF("'\u201C\u2018])/.exec(s)) ||
        (m = /^([1-5])\s?'(?!&|\d|\.)(?:\s|$|[A-Za-z\u0D80-\u0DFF("'\u201C\u2018])/.exec(s))) {
      return { family: 'digits_dot', idx: DIGITS.indexOf(m[1]) };
    }
    if ((m = /^\(\s*([A-Ea-e])\s*\)/.exec(s)) || (m = /^\^\s*([A-Ea-e])\s*&/.exec(s))) {
      return { family: 'letters', idx: LETTERS.indexOf(m[1].toUpperCase()) };
    }
    if ((m = /^([A-Ea-e])\s?\)\s/.exec(s)) || (m = /^([A-Ea-e])\s?&\s/.exec(s))) {
      return { family: 'letters_rparen', idx: LETTERS.indexOf(m[1].toUpperCase()) };
    }
    if ((m = /^\(\s*([අආඇඈඉ])\s*\)/.exec(s))) {
      return { family: 'sinhala', idx: SINHALA_LABELS.indexOf(m[1]) };
    }
    return null;
  }

  function joinLineParts(parts) {
    var out = '', prev = null;
    parts.forEach(function (p) {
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
  }

  function splitLinePartsByColumns(parts, lineH) {
    if (!parts.length) return [];
    var groups = [];
    var cur = [];
    var prevVisible = null;
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p.str) continue;
      if (/^\s+$/.test(p.str)) {
        if (cur.length) cur.push(p);
        continue;
      }
      if (prevVisible) {
        var gap = p.x - (prevVisible.x + prevVisible.w);
        var wideGutter = gap > Math.max(18, lineH * 2.2);
        var markerBreak = false;
        if (!wideGutter && gap > Math.max(9, lineH * 0.95)) {
          var peek = p.str;
          var pkPrev = p;
          for (var k = i + 1; k < parts.length && peek.length < 14; k++) {
            var np = parts[k];
            if (!np.str) continue;
            var pkGap = np.x - (pkPrev.x + pkPrev.w);
            if (pkGap > Math.max(4, lineH * 0.45)) peek += ' ';
            peek += np.str;
            pkPrev = np;
          }
          if (matchLineChoiceMarker(peek)) markerBreak = true;
        }
        if (wideGutter || markerBreak) {
          groups.push(cur);
          cur = [p];
          prevVisible = p;
          continue;
        }
      }
      cur.push(p);
      prevVisible = p;
    }
    if (cur.length) groups.push(cur);

    return groups.map(function (grp) {
      var vis = grp.filter(function (g) { return g.str && !/^\s+$/.test(g.str); });
      var first = vis[0] || grp[0];
      var last = vis[vis.length - 1] || grp[grp.length - 1];
      return {
        x0: first.x,
        x1: last.x + (last.w || 0),
        text: joinLineParts(grp).trim()
      };
    }).filter(function (s) { return !!s.text; });
  }

  /** Rebuild reading-order lines from PDF.js text items (groups by Y, sorts by X,
      and splits side-by-side 2-column MCQ options so left-column choices precede right-column choices). */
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

    var linesData = lines.map(function (ln) {
      ln.parts.sort(function (a, b) { return a.x - b.x; });
      return {
        y: ln.y,
        h: ln.h,
        segs: splitLinePartsByColumns(ln.parts, ln.h),
        fullText: joinLineParts(ln.parts)
      };
    });

    var out = [];
    var idx = 0;
    while (idx < linesData.length) {
      var row = linesData[idx];
      if (row.segs.length === 2) {
        var leftMark = matchLineChoiceMarker(row.segs[0].text);
        var rightMark = matchLineChoiceMarker(row.segs[1].text);

        // Case 1: Vertical 2-column options (e.g. 1-3 left, 4-5 right)
        if (leftMark && rightMark && leftMark.family === rightMark.family && rightMark.idx - leftMark.idx >= 2) {
          var fam = leftMark.family;
          var rightStartIdx = rightMark.idx;
          var rightX = row.segs[1].x0;
          var splitX = (row.segs[0].x1 + row.segs[1].x0) / 2;
          var leftLines = [row.segs[0].text];
          var rightLines = [row.segs[1].text];
          var leftLastIdx = leftMark.idx;
          var rightLastIdx = rightMark.idx;
          var j = idx + 1;

          while (j < linesData.length) {
            var nr = linesData[j];
            if (!nr.segs.length || isPageNoise(nr.fullText)) break;
            if (nr.segs.length === 2) {
              var lm = matchLineChoiceMarker(nr.segs[0].text);
              var rm = matchLineChoiceMarker(nr.segs[1].text);
              var leftOk = !lm || (lm.family === fam && lm.idx === leftLastIdx + 1 && lm.idx < rightStartIdx);
              var rightOk = !rm || (rm.family === fam && rm.idx === rightLastIdx + 1);
              if (nr.segs[1].x0 >= rightX - 28 && leftOk && rightOk) {
                leftLines.push(nr.segs[0].text);
                rightLines.push(nr.segs[1].text);
                if (lm) leftLastIdx = lm.idx;
                if (rm) rightLastIdx = rm.idx;
                j++;
                continue;
              }
              break;
            }
            if (nr.segs.length === 1) {
              var seg = nr.segs[0];
              var sm = matchLineChoiceMarker(seg.text);
              // Single line belonging to right column (e.g., wrapped continuation of option 4 or 5)
              if (seg.x0 >= Math.max(splitX, rightX - 28) && (!sm || (sm.family === fam && sm.idx === rightLastIdx + 1))) {
                rightLines.push(seg.text);
                if (sm) rightLastIdx = sm.idx;
                j++;
                continue;
              }
              // Left column option marker (< rightStartIdx, advancing sequentially)
              if (sm && sm.family === fam && sm.idx === leftLastIdx + 1 && sm.idx < rightStartIdx) {
                leftLines.push(seg.text);
                leftLastIdx = sm.idx;
                j++;
                continue;
              }
              // Unmarked wrapped continuation of a left-column option
              if (!sm && !Q_START_RE.test(seg.text) && seg.x0 < splitX && seg.x1 <= rightX + 12) {
                leftLines.push(seg.text);
                j++;
                continue;
              }
              break;
            }
            break;
          }

          for (var li = 0; li < leftLines.length; li++) out.push(leftLines[li]);
          for (var ri = 0; ri < rightLines.length; ri++) out.push(rightLines[ri]);
          idx = j;
          continue;
        }

        // Case 2: Horizontal sequential options on the same row (e.g. (1) ... (2) ...)
        if (leftMark && rightMark && leftMark.family === rightMark.family && rightMark.idx === leftMark.idx + 1) {
          out.push(row.segs[0].text);
          out.push(row.segs[1].text);
          idx++;
          continue;
        }
      } else if (row.segs.length > 2) {
        var allSeq = true;
        var prevM = null;
        for (var si = 0; si < row.segs.length; si++) {
          var cm = matchLineChoiceMarker(row.segs[si].text);
          if (!cm || (prevM && (cm.family !== prevM.family || cm.idx !== prevM.idx + 1))) {
            allSeq = false;
            break;
          }
          prevM = cm;
        }
        if (allSeq) {
          for (var sk = 0; sk < row.segs.length; sk++) out.push(row.segs[sk].text);
          idx++;
          continue;
        }
      }

      out.push(row.fullText);
      idx++;
    }

    return out;
  }

  async function extractPdfText(file, onProgress) {
    var pdfjs = await ensurePdfJs();
    var buf = await file.arrayBuffer();
    var doc = await pdfjs.getDocument({ data: new Uint8Array(buf), cMapUrl: PDFJS_CMAP_URL, cMapPacked: true }).promise;
    var pagesLines = [];
    for (var p = 1; p <= doc.numPages; p++) {
      if (onProgress) onProgress(p, doc.numPages);
      var page = await doc.getPage(p);
      var tc = await page.getTextContent({ normalizeWhitespace: false });
      pagesLines.push(itemsToLines(tc.items));
      if (page.cleanup) page.cleanup();
    }
    if (doc.destroy) { try { doc.destroy(); } catch (e) { } }
    var cleanedPages = stripRepeatingPageLines(pagesLines).map(function (lnArr) {
      return lnArr.join('\n');
    });
    return stripInlineHeadersFooters(cleanedPages.join('\n'));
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
      var cells = [cleanPiece(r.text)];
      for (var i = 0; i < MAX_OPTIONS; i++) cells.push(cleanPiece(r.options[i] || ''));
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
      } else if (c === '"' && !cell.trim()) { cell = ''; inQ = true; }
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
      var opts = cOpt.map(function (ci) { return ci >= 0 ? cleanPiece(rec[ci] || '') : ''; });
      while (opts.length && !opts[opts.length - 1]) opts.pop();
      var mk = cMk >= 0 ? parseInt(rec[cMk], 10) : NaN;
      rows.push({
        text: cleanPiece(rec[cQ] || ''),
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
      legacyInfo: null,
      legacyConverted: false,
      preConvertBackup: null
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
    if (r.correct >= 0 && !String(r.options[r.correct] || '').trim()) {
      issues.push('Selected answer points to an empty option');
    }
    return issues;
  }

  function rowHtml(r, i) {
    var opts = '';
    for (var k = 0; k < MAX_OPTIONS; k++) {
      opts += '<div class="flex items-start gap-2">' +
        '<span class="w-6 h-7 rounded-lg bg-slate-100 text-slate-700 font-bold text-xs flex items-center justify-center shrink-0 mt-1">' + optionLabel(k) + '</span>' +
        '<textarea data-pmx="opt" data-r="' + i + '" data-k="' + k + '" rows="2" placeholder="Option (' + optionLabel(k) + ')" class="pmx-ta flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-sm leading-relaxed outline-none focus:border-[#C9953A] resize-y">' + esc(r.options[k] || '') + '</textarea>' +
      '</div>';
    }
    var sel = '<option value="-1">Add later</option>';
    for (var a = 0; a < MAX_OPTIONS; a++) sel += '<option value="' + a + '"' + (r.correct === a ? ' selected' : '') + '>' + optionLabel(a) + '</option>';
    return '<div id="pmx-row-' + i + '" class="rounded-xl border border-slate-200 bg-white p-3.5 sm:p-4 space-y-2.5 shadow-sm">' +
      '<div class="flex flex-wrap items-center justify-between gap-2">' +
        '<div class="flex items-center gap-2">' +
          '<span class="inline-flex items-center px-2.5 py-0.5 rounded-lg bg-[#1F3D2B] text-[#FBF7EC] text-xs font-extrabold">Q' + (i + 1) + '</span>' +
          '<span id="pmx-issue-' + i + '" class="text-xs font-semibold text-rose-600"></span>' +
        '</div>' +
        '<div class="flex flex-wrap items-center gap-2">' +
          '<label class="text-[11px] font-semibold text-slate-500 flex items-center gap-1">Answer (optional):' +
            '<select data-pmx="ans" data-r="' + i + '" class="px-2 py-1 rounded-lg border border-slate-200 text-xs font-semibold bg-white outline-none focus:border-[#C9953A]">' + sel + '</select>' +
          '</label>' +
          '<label class="text-[11px] font-semibold text-slate-500 flex items-center gap-1">Marks:' +
            '<input data-pmx="marks" data-r="' + i + '" type="number" min="1" max="100" value="' + esc(r.marks) + '" class="w-16 px-2 py-1 rounded-lg border border-slate-200 text-xs outline-none focus:border-[#C9953A]" />' +
          '</label>' +
          '<button type="button" data-pmx="del" data-r="' + i + '" title="Remove question" class="px-2 py-1 rounded-lg text-xs font-bold text-rose-600 hover:bg-rose-50">✕ Remove</button>' +
        '</div>' +
      '</div>' +
      '<div>' +
        '<textarea data-pmx="text" data-r="' + i + '" rows="3" placeholder="Question prompt…" class="pmx-ta w-full px-3 py-2 rounded-xl border border-slate-200 text-sm leading-relaxed outline-none focus:border-[#C9953A] resize-y">' + esc(r.text) + '</textarea>' +
      '</div>' +
      '<div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">' + opts + '</div>' +
    '</div>';
  }

  function legacyBannerHtml() {
    if (!S.legacyInfo || !S.legacyInfo.isLegacy) return '';
    var hasRowsOrText = S.rows.length > 0 || !!S.rawText;
    var actionBtn = '';
    if (S.legacyConverted && S.preConvertBackup) {
      actionBtn = '<span class="inline-flex items-center px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-900 text-[11px] font-bold">✓ Legacy → Unicode Applied (NFC)</span>' +
        '<button type="button" data-pmx="undolegacy" class="px-3 py-1.5 rounded-lg border border-amber-400 bg-white hover:bg-amber-50 text-amber-900 text-xs font-bold">Undo (Use Original Text)</button>';
    } else if (hasRowsOrText && !S.legacyConverted) {
      actionBtn = '<button type="button" data-pmx="convertlegacy" class="px-3 py-1.5 rounded-lg bg-[#1F3D2B] hover:bg-[#2F5A40] text-[#FBF7EC] text-xs font-bold shadow-sm">Convert Legacy Sinhala → Unicode (FM Assist)</button>';
    }

    var titleText = S.legacyConverted
      ? '⚠ Legacy Sinhala Font Detected &amp; Converted to Unicode · පැරණි සිංහල අකුරු Unicode බවට පරිවර්තනය කර ඇත'
      : '⚠ Legacy / Non-Unicode Sinhala Font Detected · පැරණි සිංහල අකුරු රටාවක් හඳුනාගෙන ඇත';

    var enDesc = S.legacyConverted
      ? 'This file used a legacy non-Unicode Sinhala font (<strong>FM / FMAbhaya / Wijesekara</strong>). Text has been converted to <strong>Sinhala Unicode (NFC)</strong> while preserving Roman numerals (i–iv, I–IV). Please review and edit any details in the table below, or click <strong>Undo</strong> to view the original text.'
      : 'This file uses a legacy non-Unicode Sinhala font (such as <strong>FM / FMAbhaya / Wijesekara</strong>' +
        (S.legacyInfo.hasReplacementChars ? ' or broken font mappings' : '') +
        '). Click <strong>Convert Legacy Sinhala → Unicode</strong> below, edit manually in the table, or use the <strong>UTF-8 CSV</strong> template.';

    var siDesc = S.legacyConverted
      ? 'මෙම ගොනුවේ පැරණි (FM / FMAbhaya) සිංහල අකුරු <strong>Unicode</strong> බවට ස්වයංක්‍රීයව පරිවර්තනය කර ඇත. කරුණාකර පහත වගුවේ පෙළ පරීක්ෂා කර අවශ්‍ය නම් සංස්කරණය කරන්න, නැතහොත් <strong>Undo</strong> ක්ලික් කරන්න.'
      : 'මෙම ගොනුවේ පැරණි (FM / FMAbhaya) සිංහල අකුරු හඳුනාගෙන ඇත. පහත බොත්තමෙන් Unicode බවට පරිවර්තනය කරන්න, නැතහොත් <strong>UTF-8 CSV</strong> අච්චුව භාවිතා කරන්න.';

    return (
      '<div id="pmx-legacy-warn" class="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">' +
        '<div class="font-extrabold flex items-center gap-1.5 text-amber-900"><span>' + titleText + '</span></div>' +
        '<p class="mt-1 leading-relaxed">' + enDesc + '</p>' +
        '<p class="mt-1 leading-relaxed text-amber-900">' + siDesc + '</p>' +
        (actionBtn ? '<div class="mt-2.5 flex flex-wrap items-center gap-2">' + actionBtn + '</div>' : '') +
      '</div>'
    );
  }

  function render() {
    var paper = getPaper();
    var title = paper ? paper.title : '';
    var list = S.rows.length
      ? '<div id="pmx-tbody" class="max-h-[50vh] overflow-y-auto space-y-3 pr-1">' +
        S.rows.map(rowHtml).join('') + '</div>'
      : '<div class="rounded-xl border-2 border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">Upload a typed MCQ PDF (or a question CSV) to preview and edit extracted questions here.</div>';

    var busy = S.busy ? '<div id="pmx-progress" class="text-xs font-semibold text-[#2F5A40] mt-2">Working…</div>' : '<div id="pmx-progress" class="text-xs font-semibold text-[#2F5A40] mt-2"></div>';
    var html =
      '<div class="bg-white rounded-2xl max-w-6xl w-full p-5 sm:p-6 shadow-2xl border border-slate-100 max-h-[92vh] overflow-y-auto">' +
        '<div class="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">' +
          '<div><h3 class="text-lg font-extrabold text-slate-900">Import MCQ from PDF (Auto-Extract &amp; CSV)</h3>' +
          '<p class="text-xs text-slate-500 mt-0.5">Adding to: <strong>' + esc(title) + '</strong> · Typed PDFs only (Sinhala Unicode &amp; English). Options like (1)–(5), 1)–5), 1.)–5.), 1.–5., (A)–(E), A)–E), or (අ)–(ඈ). Correct answers are optional here and can be added after importing.</p></div>' +
          '<button type="button" data-pmx="close" class="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 text-lg leading-none">✕</button>' +
        '</div>' +
        '<div class="grid grid-cols-1 md:grid-cols-3 gap-3 mt-4">' +
          '<div class="rounded-xl border border-slate-200 p-3 bg-[#FBF7EC]"><div class="text-xs font-bold text-[#1F3D2B] mb-1.5">1. Upload PDF &amp; Auto-Extract Questions</div>' +
            '<input type="file" id="pmx-pdf" accept="application/pdf,.pdf" data-pmx="pdf" class="w-full text-xs" /></div>' +
          '<div class="rounded-xl border border-slate-200 p-3"><div class="text-xs font-bold text-[#1F3D2B] mb-1.5">…or load a question CSV (UTF-8)</div>' +
            '<input type="file" id="pmx-csv" accept=".csv,text/csv" data-pmx="csv" class="w-full text-xs" />' +
            '<button type="button" data-pmx="sample" class="mt-1.5 text-[11px] font-bold text-[#2F5A40] underline">Download sample CSV template</button>' +
            '<p class="mt-1.5 text-[11px] text-slate-600 leading-snug">Use <code class="px-1 py-0.5 rounded bg-slate-100 font-mono text-[10px]">**word**</code> inside a CSV cell to show bold text (e.g., <code class="px-1 py-0.5 rounded bg-slate-100 font-mono text-[10px]">**මහාධිකරණයේදී**</code>).</p></div>' +
          '<div class="rounded-xl border border-slate-200 p-3"><div class="text-xs font-bold text-[#1F3D2B] mb-1.5">Defaults &amp; optional answer key</div>' +
            '<div class="flex items-center gap-2"><label class="text-[11px] font-semibold text-slate-600">Marks for all</label>' +
            '<input type="number" id="pmx-defmarks" min="1" max="100" value="' + esc(S.defaultMarks) + '" class="w-16 px-2 py-1 rounded-lg border border-slate-200 text-xs" />' +
            '<button type="button" data-pmx="applymarks" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-bold">Apply</button></div>' +
            '<div class="flex items-center gap-2 mt-1.5"><input type="text" id="pmx-key" placeholder="Optional: 3 1 4 2 5… or ABCDE…" class="flex-1 px-2 py-1 rounded-lg border border-slate-200 text-xs" />' +
            '<button type="button" data-pmx="applykey" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-bold">Apply</button></div></div>' +
        '</div>' +
        busy +
        legacyBannerHtml() +
        '<div id="pmx-error" class="' + (S.error ? '' : 'hidden ') + 'mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700">' + esc(S.error) + '</div>' +
        '<div class="mt-3 flex flex-wrap items-center justify-between gap-2"><div id="pmx-summary" class="text-xs font-semibold text-slate-600"></div>' +
          '<div class="flex gap-2"><button type="button" data-pmx="addrow" class="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold hover:bg-slate-50">+ Add row</button>' +
          (S.rawText ? '<button type="button" data-pmx="raw" class="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold hover:bg-slate-50">View extracted text</button>' : '') + '</div></div>' +
        '<div class="mt-2">' + list + '</div>' +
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
      if (tr) {
        tr.style.background = iss.length ? '#FFF7F7' : '';
        tr.style.borderColor = iss.length ? '#FECDD3' : '';
      }
      if (iss.length) bad++;
      if (r.correct < 0) noAns++;
    });
    var sum = $('pmx-summary');
    if (sum) {
      if (!S.rows.length) {
        sum.textContent = '';
      } else if (bad > 0) {
        sum.textContent = S.rows.length + ' question(s)' + (S.fileName ? ' from ' + S.fileName : '') + ' · ' + (S.rows.length - bad) + ' ready · ' + bad + ' need text or options';
      } else {
        sum.textContent = S.rows.length + ' question(s)' + (S.fileName ? ' from ' + S.fileName : '') + ' · All ready to import' + (noAns ? ' · Answers optional (add now or after importing)' : ' · All answers set');
      }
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

  function snapshotForLegacyUndo() {
    return {
      rawText: S.rawText,
      style: S.style,
      rows: S.rows.map(function (r) {
        return { text: r.text, options: r.options.slice(), correct: r.correct, marks: r.marks };
      })
    };
  }

  function convertCurrentStateToUnicode(silentToast) {
    if (!S || S.legacyConverted) return;
    S.preConvertBackup = snapshotForLegacyUndo();

    if (S.rawText) {
      var convertedRaw = convertLegacySinhalaToUnicode(S.rawText);
      S.rawText = convertedRaw;
      var reparsed = parseQuestionsFromText(convertedRaw);
      var oldRealCount = S.rows.filter(function (r) {
        return r.options.filter(function (o) { return String(o || '').trim(); }).length >= 2;
      }).length;
      var newRealCount = reparsed.filter(function (q) { return q.options.length >= 2; }).length;
      if (reparsed.length > 0 && (newRealCount > oldRealCount || (newRealCount === oldRealCount && reparsed.length >= S.rows.length))) {
        var prevRows = S.rows;
        S.style = detectDominantStyle(reparsed);
        S.rows = reparsed.map(function (q, idx) {
          var prev = prevRows[idx];
          return {
            text: toNfc(q.text),
            options: q.options.slice(0, MAX_OPTIONS).map(toNfc),
            correct: prev ? prev.correct : -1,
            marks: prev ? prev.marks : S.defaultMarks
          };
        });
      } else {
        S.rows.forEach(function (r) {
          r.text = cleanPiece(convertLegacySinhalaToUnicode(cleanPiece(r.text)));
          r.options = r.options.map(function (opt) { return cleanOptionPiece(convertLegacySinhalaToUnicode(cleanOptionPiece(opt))); });
        });
      }
    } else {
      S.rows.forEach(function (r) {
        r.text = cleanPiece(convertLegacySinhalaToUnicode(cleanPiece(r.text)));
        r.options = r.options.map(function (opt) { return cleanOptionPiece(convertLegacySinhalaToUnicode(cleanOptionPiece(opt))); });
      });
    }

    S.legacyConverted = true;
    S.error = '';
    if (!silentToast) {
      render();
      toast('Converted legacy Sinhala text to Unicode (NFC). Please review & edit in the table.', 'info');
    }
  }

  function undoLegacyConversion() {
    if (!S || !S.preConvertBackup) return;
    S.rawText = S.preConvertBackup.rawText;
    S.style = S.preConvertBackup.style;
    S.rows = S.preConvertBackup.rows;
    S.preConvertBackup = null;
    S.legacyConverted = false;
    render();
    toast('Restored original extracted text.', 'info');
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
      S.legacyConverted = false;
      S.preConvertBackup = null;
      S.style = detectDominantStyle(parsed);
      S.rows = toRows(parsed);

      if (legacyInfo.isLegacy) {
        convertCurrentStateToUnicode(true);
      }

      if (!S.rows.length) {
        render();
        setError('Text was read, but no numbered questions with (1)–(5) / 1)–5) / 1.)–5.) / 1.–5. / (A)–(E) / (අ)–(ඈ) options were recognised. Use "View extracted text" to check the layout, or load a CSV instead.');
        return;
      }
      render();
      if (legacyInfo.isLegacy) {
        toast('Converted ' + S.rows.length + ' legacy Sinhala question(s) to Unicode. Review and click Import — answers can be added after.', 'info');
      } else {
        toast('Extracted ' + S.rows.length + ' question(s). Review and click Import — answers can be added after.', 'info');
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
      S.legacyConverted = false;
      S.preConvertBackup = null;
      if (legacyInfo.isLegacy) {
        convertCurrentStateToUnicode(true);
      }
      render();
      if (legacyInfo.isLegacy) {
        toast('Loaded & converted ' + S.rows.length + ' legacy Sinhala row(s) to Unicode. Review or click Undo.', 'info');
      } else {
        toast('Loaded ' + rows.length + ' question(s) from CSV.', 'info');
      }
    } catch (err) {
      setError('Could not read the CSV file.');
    }
  }

  function sampleCsv() {
    var rows = [
      { text: '**ශ්‍රී ලංකාවේ** අගනුවර කුමක්ද?', options: ['කොළඹ', '**ශ්‍රී ජයවර්ධනපුර කෝට්ටේ**', 'මහනුවර', 'ගාල්ල', 'යාපනය'], correct: 1, marks: 1 },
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
      setError('Fix these questions before importing: ' + problems.slice(0, 20).join(', ') + (problems.length > 20 ? ' …' : '') + '. Ensure question text and at least 2 options are filled, or remove unneeded rows.');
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
      var opts = r.options.map(function (o) { return cleanOptionPiece(o); });
      while (opts.length && !opts[opts.length - 1]) opts.pop();
      var ci = (r.correct >= 0 && r.correct < opts.length) ? r.correct : null;
      return {
        id: 'Q-' + stamp + '-' + (i + 1) + '-' + Math.random().toString(36).slice(2, 6).toUpperCase(),
        text: cleanPiece(r.text),
        options: opts,
        correctIndex: ci,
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
      var missingAns = added.filter(function (q) { return q.correctIndex == null; }).length;
      S = null;
      if (typeof closeCustomModal === 'function') closeCustomModal();
      toast('Imported ' + count + ' question(s).' + (missingAns ? ' You can add answers anytime using "Set Answer Key".' : ''), 'success');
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
    if (kind === 'close') { S = null; if (typeof closeCustomModal === 'function') closeCustomModal(); }
    else if (kind === 'download') download();
    else if (kind === 'import') doImport();
    else if (kind === 'sample') sampleCsv();
    else if (kind === 'applykey') applyKey();
    else if (kind === 'applymarks') applyMarks();
    else if (kind === 'addrow') { S.rows.push({ text: '', options: ['', '', '', '', ''], correct: -1, marks: S.defaultMarks }); render(); }
    else if (kind === 'del') { S.rows.splice(parseInt(t.getAttribute('data-r'), 10), 1); render(); }
    else if (kind === 'raw') { var rb = $('pmx-rawbox'); if (rb) rb.classList.toggle('hidden'); }
    else if (kind === 'convertlegacy') convertCurrentStateToUnicode(false);
    else if (kind === 'undolegacy') undoLegacyConversion();
  }
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  document.addEventListener('click', onClick);

  window.__pmxCleanup = function () {
    if (S && !S.importing) S = null;
  };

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
    bestOptionSplit: bestOptionSplit,
    detectPaperStructure: detectPaperStructure,
    itemsToLines: itemsToLines,
    buildCsv: buildCsv,
    csvToRows: csvToRows,
    answerToIndex: answerToIndex,
    detectLegacySinhala: detectLegacySinhala,
    convertLegacySinhalaToUnicode: convertLegacySinhalaToUnicode,
    stripInlineHeadersFooters: stripInlineHeadersFooters,
    stripRepeatingPageLines: stripRepeatingPageLines,
    cleanPiece: cleanPiece,
    cleanOptionPiece: cleanOptionPiece
  };
})();
