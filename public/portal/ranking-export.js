/* =====================================================================
   SALIDU MADUKRISHAN — RANKING PDF & PNG EXPORTER
   - Hero-matched A4 Portrait PDF + Single Long 1080px WhatsApp PNG
   - Optional transparent cutout teacher portrait standing over
     configurable monogram watermark
   - Stepped 3-column podium with tie-safe badges, avatars, crown/medals
   - Balanced multi-page pagination, pastel institute chips + legend,
     institute rank column, progress bars, and last-page QR code
   ===================================================================== */
(function () {
  'use strict';

  var siteCfg = window.SITE_CONFIG || {};
  var themeCfg = siteCfg.theme || {};

  /**
   * REUSABLE DESIGN TEMPLATE CONFIG
   * Inherits brand defaults from window.SITE_CONFIG (public/assets/js/site-config.js).
   */
  window.RANKING_TEMPLATE_CONFIG = {
    subjectHeading: siteCfg.subject || 'උසස් පෙළ සිංහල',
    teacherName: siteCfg.teacherName || 'සලිදු මදුක්‍රිශාන්',
    teacherQualification: siteCfg.tagline || 'පරපුරක් එතෙර කළ විශ්වාසය',
    teacherPhotoUrl: siteCfg.heroCutoutPhoto || '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.15.39_AM_bcab8cde.jpeg',
    fallbackPhotoUrl: siteCfg.portalPhoto || '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.15.26_AM_620c924f.jpeg',
    logoUrl: '', // Optional small emblem URL
    monogramLeft: siteCfg.monogramLeft || 'ස',
    monogramRight: siteCfg.monogramRight != null ? siteCfg.monogramRight : '',
    websiteUrl: siteCfg.websiteUrl || '',
    resultsUrl: '',
    whatsappNumber: siteCfg.phoneIntl || '+94 71 954 8350',
    congratsText: 'සියලුම සිසුන්ට උණුසුම් සුබපැතුම්!',
    colors: {
      creamBg: themeCfg.cream || '#FBF7EC',
      creamSoft: themeCfg.paper || '#FFFDF7',
      creamBorder: themeCfg.green100 || '#E4EBDD',
      yellow: themeCfg.gold || '#C9953A',
      yellowDeep: '#B5842E',
      green: themeCfg.green700 || '#2F5A40',
      greenSoft: themeCfg.green100 || '#E4EBDD',
      navy: themeCfg.green900 || '#1F3D2B',
      muted: themeCfg.muted || '#6B7568',
      cardBg: '#FFFFFF'
    },
    institutePalette: [
      { bg: '#E4EBDD', text: '#1F3D2B', border: '#C7D6BC' },
      { bg: '#F1E2BE', text: '#7C5314', border: '#DFC58A' },
      { bg: '#F3EEDC', text: '#2F5A40', border: '#D7D1B8' },
      { bg: '#E0F2FE', text: '#075985', border: '#BAE6FD' },
      { bg: '#FCE7F3', text: '#9D174D', border: '#FBCFE8' },
      { bg: '#F3E8FF', text: '#6B21A8', border: '#E9D5FF' }
    ],
    rowsFirstPageWithPodium: 14, // Max table rows on page 1 (auto-balanced across pages)
    rowsPerPage: 19,             // Target rows per continuation page (18–20)
    pngWidth: 1080,              // Single long WhatsApp-ready PNG width
    showPodium: true,
    showInstitute: true,
    showStudentId: true,
    showInstituteRank: true,
    showProgressBar: true,
    showInstituteLegend: true,
    showQrCode: true,
    showCongratsLine: true
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function safeSlug(title) {
    return String(title || 'ranking')
      .toLowerCase()
      .replace(/[^\w\u0D80-\u0DFF\-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'ranking';
  }

  function fmtDate(d) {
    try {
      return (d ? new Date(d) : new Date()).toLocaleDateString('en-GB', {
        year: 'numeric',
        month: 'short',
        day: '2-digit'
      });
    } catch (_) {
      return new Date().toISOString().slice(0, 10);
    }
  }

  function fmtDuration(sec) {
    var s = Number(sec || 0);
    if (!s || s <= 0) return '—';
    var m = Math.floor(s / 60);
    var r = s % 60;
    return m + 'm ' + String(r).padStart(2, '0') + 's';
  }

  // Extracts the first visible Sinhala/English grapheme cluster cleanly
  function getInitialGrapheme(name) {
    var s = String(name || 'S').trim();
    if (!s) return 'S';
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      try {
        var seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
        var first = seg.segment(s)[Symbol.iterator]().next();
        if (first && first.value && first.value.segment) {
          return first.value.segment.toUpperCase();
        }
      } catch (_) {}
    }
    var m = s.match(/^([\u0D80-\u0DFF][\u0DCA\u0DCF-\u0DDF\u0DF2\u0DF3\u200D\u0D80-\u0DFF]{0,2}|[A-Za-z0-9])/);
    return (m ? m[1] : s.charAt(0)).toUpperCase();
  }

  function diamondPatternDataUri() {
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="38" height="38" viewBox="0 0 38 38">' +
      '<path d="M19 0 L38 19 L19 38 L0 19 Z" fill="none" stroke="#D5DFCB" stroke-width="0.8" stroke-opacity="0.36"/>' +
      '</svg>';
    return 'url("data:image/svg+xml;utf8,' + encodeURIComponent(svg) + '")';
  }

  /* ---------- White Studio Background Cutout + Tight Portrait Crop ---------- */
  function loadTeacherCutoutDataUrl(url) {
    return new Promise(function (resolve) {
      if (!url) return resolve('');
      var img = new Image();
      if (/^https?:/i.test(url) && url.indexOf(window.location.origin) !== 0) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = function () {
        try {
          var natW = img.naturalWidth || img.width;
          var natH = img.naturalHeight || img.height;
          var scale = Math.min(1, 760 / Math.max(natW, natH));
          var w = Math.max(1, Math.round(natW * scale));
          var h = Math.max(1, Math.round(natH * scale));

          var c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          var ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);

          var imgData = ctx.getImageData(0, 0, w, h);
          var d = imgData.data;
          var total = w * h;
          var bg = new Uint8Array(total);
          var queue = new Int32Array(total);
          var head = 0, tail = 0;

          function isBgPixel(idx) {
            var p = idx * 4;
            var r = d[p], g = d[p + 1], b = d[p + 2];
            var max = r > g ? (r > b ? r : b) : (g > b ? g : b);
            var min = r < g ? (r < b ? r : b) : (g < b ? g : b);
            return min >= 224 && (max - min) <= 26;
          }

          function push(idx) {
            if (idx < 0 || idx >= total || bg[idx]) return;
            if (isBgPixel(idx)) {
              bg[idx] = 1;
              queue[tail++] = idx;
            }
          }

          for (var x = 0; x < w; x++) {
            push(x);
            push((h - 1) * w + x);
          }
          for (var y = 0; y < h; y++) {
            push(y * w);
            push(y * w + (w - 1));
          }

          while (head < tail) {
            var cur = queue[head++];
            var cx = cur % w;
            var cy = (cur - cx) / w;
            if (cx > 0) push(cur - 1);
            if (cx < w - 1) push(cur + 1);
            if (cy > 0) push(cur - w);
            if (cy < h - 1) push(cur + w);
          }

          // Clear flooded background & anti-alias border fringe
          var minX = w, minY = h, maxX = 0, maxY = 0;
          for (var i = 0; i < total; i++) {
            if (bg[i]) {
              d[i * 4 + 3] = 0;
            } else {
              var px = i % w;
              var py = (i - px) / w;
              var nearBg =
                (px > 0 && bg[i - 1]) || (px < w - 1 && bg[i + 1]) ||
                (py > 0 && bg[i - w]) || (py < h - 1 && bg[i + w]);
              if (nearBg) {
                var p = i * 4;
                var lum = (d[p] + d[p + 1] + d[p + 2]) / 3;
                if (lum > 200) {
                  d[p + 3] = Math.max(0, Math.min(255, Math.round((242 - lum) * 5.2)));
                }
              }
              if (d[i * 4 + 3] > 24) {
                if (px < minX) minX = px;
                if (px > maxX) maxX = px;
                if (py < minY) minY = py;
                if (py > maxY) maxY = py;
              }
            }
          }
          ctx.putImageData(imgData, 0, 0);

          if (maxX > minX && maxY > minY) {
            var padX = 6, padTop = 6;
            var sx = Math.max(0, minX - padX);
            var sy = Math.max(0, minY - padTop);
            var sw = Math.min(w - sx, (maxX - minX + 1) + padX * 2);
            var sh = Math.min(h - sy, (maxY - minY + 1) + padTop);
            var out = document.createElement('canvas');
            out.width = sw;
            out.height = sh;
            out.getContext('2d').drawImage(c, sx, sy, sw, sh, 0, 0, sw, sh);
            resolve(out.toDataURL('image/png'));
          } else {
            resolve(c.toDataURL('image/png'));
          }
        } catch (_) {
          resolve(url);
        }
      };
      img.onerror = function () { resolve(''); };
      img.src = url;
    });
  }

  async function resolveTeacherImage(cfg) {
    var dataUrl = await loadTeacherCutoutDataUrl(cfg.teacherPhotoUrl);
    if (!dataUrl && cfg.fallbackPhotoUrl) {
      dataUrl = await loadTeacherCutoutDataUrl(cfg.fallbackPhotoUrl);
    }
    return dataUrl;
  }

  async function ensureLibsLoaded() {
    async function loadScript(src) {
      await new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = src;
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      });
    }
    if (!window.html2canvas) {
      await loadScript('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js');
    }
    if (!window.jspdf || !window.jspdf.jsPDF) {
      await loadScript('https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js');
    }
    if (!window.qrcode) {
      try {
        await loadScript('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js');
      } catch (_) {}
    }
  }

  function buildQrSvgHtml(url, size, fgColor) {
    var sz = size || 54;
    try {
      if (typeof window.qrcode === 'function') {
        var qr = window.qrcode(0, 'M');
        qr.addData(String(url || window.location.href));
        qr.make();
        var count = qr.getModuleCount();
        var cells = '';
        for (var r = 0; r < count; r++) {
          for (var c = 0; c < count; c++) {
            if (qr.isDark(r, c)) {
              cells += '<rect x="' + c + '" y="' + r + '" width="1" height="1" fill="' + (fgColor || '#1F3D2B') + '"/>';
            }
          }
        }
        return (
          '<svg xmlns="http://www.w3.org/2000/svg" width="' + sz + '" height="' + sz + '" viewBox="0 0 ' + count + ' ' + count + '" shape-rendering="crispEdges" style="display:block;">' +
            '<rect width="' + count + '" height="' + count + '" fill="#FFFFFF"/>' +
            cells +
          '</svg>'
        );
      }
    } catch (_) {}
    return '';
  }

  /* ---------- SVG Icons (Crisp in html2canvas) ---------- */
  function svgCalendar(col) {
    return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="' + col + '" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;flex-shrink:0;"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';
  }
  function svgUsers(col) {
    return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="' + col + '" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;flex-shrink:0;"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
  }
  function svgCrown(col) {
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="' + col + '" style="display:inline-block;flex-shrink:0;"><path d="M3 18h18v2H3v-2zm0-2l-1-9 5.5 4L12 4l4.5 7L22 7l-1 9H3z"/></svg>';
  }
  function svgMedal(col) {
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="' + col + '" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;flex-shrink:0;"><circle cx="12" cy="14" r="6" fill="' + col + '" fill-opacity="0.22"/><path d="M9 3h6l-1.5 6h-3L9 3z"/></svg>';
  }
  function svgWhatsApp() {
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="#2F5A40" style="display:inline-block;flex-shrink:0;vertical-align:middle;"><path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2zm5.76 14.12c-.24.68-1.39 1.29-1.93 1.37-.5.07-1.13.1-1.83-.12-.42-.13-.96-.31-1.65-.61-2.91-1.25-4.81-4.18-4.96-4.38-.15-.2-1.19-1.58-1.19-3.02 0-1.44.75-2.15 1.02-2.44.27-.29.58-.36.78-.36.19 0 .39 0 .56.01.18.01.42-.07.66.5.24.59.83 2.02.9 2.17.07.15.12.32.02.52-.1.2-.15.32-.29.49-.15.17-.31.38-.44.51-.15.15-.3.31-.13.61.17.29.77 1.27 1.66 2.06 1.14 1.01 2.1 1.33 2.4 1.48.29.15.46.12.63-.07.17-.2.73-.85.92-1.14.19-.29.39-.24.66-.15.27.1 1.71.81 2 .95.29.15.49.22.56.34.07.12.07.7-.17 1.38z"/></svg>';
  }

  /* ---------- Consistent Pastel Institute Colors + Institute Ranks ---------- */
  function buildInstituteMeta(allRows, cfg) {
    var palette = cfg.institutePalette || [];
    var instColorMap = {};
    var uniqueInsts = [];
    var byInst = {};

    (allRows || []).forEach(function (r) {
      var inst = String(r.institute || '').trim();
      if (inst && inst !== 'Unassigned') {
        if (!Object.prototype.hasOwnProperty.call(instColorMap, inst)) {
          instColorMap[inst] = palette[uniqueInsts.length % palette.length] || { bg: '#F1F5F9', text: '#334155', border: '#CBD5E1' };
          uniqueInsts.push(inst);
        }
        if (!byInst[inst]) byInst[inst] = [];
        byInst[inst].push(r);
      }
    });

    // Compute per-institute competition rank (1,2,2,4) keyed by student_id + name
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

    return {
      instColorMap: instColorMap,
      uniqueInsts: uniqueInsts,
      instRankByRowKey: instRankByRowKey
    };
  }

  /* ---------- Header (Hero-Style) ---------- */
  function buildHeroHeaderHtml(meta, teacherImgUrl, cfg, isPng) {
    var c = cfg.colors;
    var h = isPng ? 250 : 216;
    var subjSize = isPng ? 44 : 38;
    var nameSize = isPng ? 24 : 21;
    var pillSize = isPng ? 15 : 13.5;
    var photoH = isPng ? 256 : 220;
    var letterBSize = isPng ? 215 : 185;
    var letterSSize = isPng ? 210 : 180;

    return (
      '<div style="position:relative;min-height:' + h + 'px;display:flex;justify-content:space-between;align-items:flex-end;gap:16px;' +
      'padding-bottom:14px;margin-bottom:12px;border-bottom:2px solid rgba(47,90,64,0.18);z-index:2;">' +
        '<div style="flex:1;min-width:0;max-width:' + (isPng ? '64%' : '62%') + ';padding-top:4px;position:relative;z-index:3;">' +
          '<div style="display:flex;align-items:center;gap:10px;margin-bottom:11px;">' +
            (cfg.logoUrl ? '<img src="' + esc(cfg.logoUrl) + '" alt="" style="height:36px;width:36px;object-fit:contain;border-radius:8px;" />' : '') +
            '<div style="font-family:\'Noto Sans Sinhala\',Montserrat,sans-serif;font-weight:800;font-size:' + subjSize + 'px;line-height:1.08;color:' + c.green + ';letter-spacing:-0.02em;">' +
              esc(cfg.subjectHeading) +
            '</div>' +
          '</div>' +
          '<div style="margin-bottom:12px;">' +
            '<span style="display:inline-block;background:' + c.navy + ';color:#FBF7EC;padding:8px 18px;border-radius:999px;' +
            'font-family:\'Noto Sans Sinhala\',Montserrat,sans-serif;font-weight:800;font-size:' + pillSize + 'px;line-height:1.25;' +
            'box-shadow:0 6px 16px rgba(31,61,43,0.18);">' +
              esc(meta.title) +
            '</span>' +
          '</div>' +
          '<div style="font-family:\'Noto Sans Sinhala\',Montserrat,sans-serif;font-weight:800;font-size:' + nameSize + 'px;color:' + c.navy + ';letter-spacing:0.01em;line-height:1.2;">' +
            esc(cfg.teacherName) +
          '</div>' +
          '<div style="font-family:\'Noto Sans Sinhala\',\'Plus Jakarta Sans\',sans-serif;font-weight:600;font-size:' + (isPng ? '13.5px' : '12px') + ';color:' + c.green + ';margin-top:2px;margin-bottom:11px;">' +
            esc(cfg.teacherQualification) +
          '</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">' +
            '<span style="background:#FFFFFF;border:1px solid ' + c.creamBorder + ';border-radius:999px;padding:5px 12px;font-size:11px;font-weight:700;color:' + c.navy + ';display:inline-flex;align-items:center;gap:6px;box-shadow:0 2px 6px rgba(31,61,43,0.06);">' +
              svgCalendar(c.green) + '<span>Date: ' + esc(meta.dateLabel) + '</span>' +
            '</span>' +
            '<span style="background:#FFFFFF;border:1px solid ' + c.creamBorder + ';border-radius:999px;padding:5px 12px;font-size:11px;font-weight:700;color:' + c.navy + ';display:inline-flex;align-items:center;gap:6px;box-shadow:0 2px 6px rgba(31,61,43,0.06);">' +
              svgUsers(c.green) + '<span>Total Students: <strong style="color:' + c.green + ';">' + esc(meta.totalStudents) + '</strong></span>' +
            '</span>' +
            (meta.filterLabel
              ? '<span style="background:' + c.greenSoft + ';border:1px solid #C7D6BC;border-radius:999px;padding:5px 12px;font-size:11px;font-weight:700;color:' + c.navy + ';">' + esc(meta.filterLabel) + '</span>'
              : '') +
          '</div>' +
        '</div>' +

        /* Right Hero Visual: Configurable monogram letter + Bottom-anchored Teacher Cutout */
        '<div style="width:' + (isPng ? '310px' : '256px') + ';height:' + h + 'px;flex-shrink:0;position:relative;overflow:visible;">' +
          '<div style="position:absolute;left:-4px;top:6px;font-family:\'Noto Serif Sinhala\',\'Noto Sans Sinhala\',sans-serif;font-weight:800;font-size:' + letterBSize + 'px;line-height:0.86;color:' + c.yellow + ';opacity:0.28;z-index:1;user-select:none;">' + esc(cfg.monogramLeft || 'ස') + '</div>' +
          (cfg.monogramRight
            ? '<div style="position:absolute;right:0px;top:24px;font-family:\'Noto Serif Sinhala\',\'Noto Sans Sinhala\',sans-serif;font-weight:800;font-size:' + letterSSize + 'px;line-height:0.86;color:' + c.green + ';opacity:0.22;z-index:1;user-select:none;">' + esc(cfg.monogramRight) + '</div>'
            : '') +
          (teacherImgUrl
            ? '<img src="' + esc(teacherImgUrl) + '" alt="' + esc(cfg.teacherName || 'සලිදු මදුක්‍රිශාන්') + '" style="position:absolute;bottom:-14px;right:' + (isPng ? '22px' : '16px') + ';height:' + photoH + 'px;width:auto;max-width:' + (isPng ? '250px' : '215px') + ';object-fit:contain;z-index:2;filter:drop-shadow(0 10px 16px rgba(31,61,43,0.22));" />'
            : '') +
        '</div>' +
      '</div>'
    );
  }

  /* ---------- Real Stepped Podium (Tie-Safe, Non-Clipping) ---------- */
  function buildPodiumCardsHtml(top3, opts, cfg, isPng) {
    if (!top3 || !top3.length || cfg.showPodium === false) return '';
    var c = cfg.colors;

    // 3-column podium order: 2nd (left), 1st (center), 3rd (right)
    var ordered = top3.length >= 3 ? [top3[1], top3[0], top3[2]] : top3.slice();

    return (
      '<div style="display:flex;gap:' + (isPng ? '16px' : '12px') + ';align-items:flex-end;margin:10px 0 12px 0;position:relative;z-index:2;">' +
      ordered.map(function (row, colIdx) {
        var r = Number(row.rank || 1);
        var isCenter = ordered.length >= 3 ? colIdx === 1 : r === 1;

        var grad, borderCol, badgeBg, badgeText, avatarBg, avatarText, iconHtml;
        if (r === 1) {
          grad = 'linear-gradient(180deg, #F3EEDC 0%, #FFFFFF 68%)';
          borderCol = '#C9953A';
          badgeBg = '#1F3D2B';
          badgeText = '#FBF7EC';
          avatarBg = '#C9953A';
          avatarText = '#FFFFFF';
          iconHtml = svgCrown('#C9953A');
        } else if (r === 2) {
          grad = 'linear-gradient(180deg, #E8EEF5 0%, #FFFFFF 68%)';
          borderCol = '#CBD5E1';
          badgeBg = '#E2E8F0';
          badgeText = '#1E293B';
          avatarBg = '#CBD5E1';
          avatarText = '#0F172A';
          iconHtml = svgMedal('#475569');
        } else {
          grad = 'linear-gradient(180deg, #FFE4C7 0%, #FFFFFF 68%)';
          borderCol = '#F59E0B';
          badgeBg = '#FDE68A';
          badgeText = '#78350F';
          avatarBg = '#FBBF24';
          avatarText = '#451A03';
          iconHtml = svgMedal('#B45309');
        }

        // Stepped heights across the 3 podium slots (left medium, center tallest, right slightly shorter)
        var minH = ordered.length >= 3
          ? (colIdx === 1 ? (isPng ? 206 : 186) : colIdx === 0 ? (isPng ? 188 : 170) : (isPng ? 178 : 162))
          : (r === 1 ? 182 : 166);

        var name = String(row.student_name || 'Student');
        var inst = String(row.institute || '—');
        var nameSize = name.length > 34 ? (isPng ? '12.5px' : '11.5px') : name.length > 22 ? (isPng ? '13.5px' : '12.5px') : (isFirstSize(isCenter, isPng));
        var instSize = inst.length > 32 ? '10px' : '10.8px';
        var pctText = row.percentage != null ? Number(row.percentage).toFixed(1).replace(/\.0$/, '') + '%' : '—';
        var scoreText = row.score != null
          ? Number(row.score) + (row.total_marks ? ' / ' + Number(row.total_marks) : '')
          : '';
        var initial = getInitialGrapheme(name);

        return (
          '<div style="flex:1;min-width:0;min-height:' + minH + 'px;background:' + grad + ';border:2px solid ' + borderCol + ';' +
          'border-radius:18px;box-shadow:0 10px 24px rgba(11,31,75,0.09), inset 0 0 0 2px rgba(255,255,255,0.75);' +
          'padding:' + (isCenter ? '13px 12px 13px' : '11px 10px 12px') + ';display:flex;flex-direction:column;justify-content:space-between;align-items:center;text-align:center;">' +
            '<div style="width:100%;display:flex;flex-direction:column;align-items:center;">' +
              '<div style="display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:4px 12px;border-radius:999px;background:' + badgeBg + ';color:' + badgeText + ';font-family:Montserrat,sans-serif;font-weight:800;font-size:10.5px;letter-spacing:0.04em;line-height:1.1;">' +
                iconHtml + '<span>#' + r + '</span>' +
              '</div>' +
              '<div style="margin-top:8px;width:38px;height:38px;border-radius:999px;background:' + avatarBg + ';color:' + avatarText + ';border:2px solid #FFFFFF;box-shadow:0 4px 10px rgba(11,31,75,0.10);' +
              'display:inline-flex;align-items:center;justify-content:center;font-family:\'Noto Sans Sinhala\',Montserrat,sans-serif;font-weight:800;font-size:15px;line-height:1;">' +
                esc(initial) +
              '</div>' +
              '<div style="margin-top:7px;font-family:\'Noto Sans Sinhala\',\'Plus Jakarta Sans\',sans-serif;font-weight:700;font-size:' + nameSize + ';color:' + c.navy + ';line-height:1.32;word-break:break-word;overflow-wrap:anywhere;">' +
                esc(name) +
              '</div>' +
              (opts.showInstitute && cfg.showInstitute !== false
                ? '<div style="margin-top:4px;font-family:\'Noto Sans Sinhala\',\'Plus Jakarta Sans\',sans-serif;font-size:' + instSize + ';font-weight:600;color:' + c.muted + ';line-height:1.28;word-break:break-word;overflow-wrap:anywhere;">' +
                    esc(inst) +
                  '</div>'
                : '') +
            '</div>' +
            (opts.showMarks
              ? '<div style="margin-top:8px;padding-top:6px;border-top:1px solid rgba(11,31,75,0.08);width:100%;display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;">' +
                  (scoreText ? '<span style="font-family:Montserrat,sans-serif;font-weight:900;font-size:' + (isCenter ? '15px' : '13.5px') + ';color:' + c.green + ';">' + esc(scoreText) + '</span>' : '') +
                  '<span style="background:' + c.greenSoft + ';border:1px solid #B4E3CD;color:' + c.green + ';padding:2px 9px;border-radius:999px;font-family:Montserrat,sans-serif;font-weight:800;font-size:11px;">' + esc(pctText) + '</span>' +
                '</div>'
              : '') +
          '</div>'
        );
      }).join('') +
      '</div>'
    );
  }

  function isFirstSize(isCenter, isPng) {
    if (isPng) return isCenter ? '15.5px' : '14px';
    return isCenter ? '14px' : '12.8px';
  }

  /* ---------- Table with Perfectly Centered Rank, Pastel Chips, Inst Rank & Progress Bar ---------- */
  function buildTableHtml(rows, opts, cfg, instMeta, isPng) {
    var c = cfg.colors;
    if (!rows || !rows.length) return '';

    var showInst = opts.showInstitute && cfg.showInstitute !== false;
    var showMarks = opts.showMarks !== false;
    var showInstRank = showInst && cfg.showInstituteRank !== false;
    var showId = cfg.showStudentId !== false;
    var showBar = showMarks && cfg.showProgressBar !== false;

    var padCell = isPng ? '9px 12px' : '6px 9px';
    var thStyle = 'padding:' + (isPng ? '11px 12px' : '8px 9px') + ';font-family:Montserrat,sans-serif;font-size:' + (isPng ? '11px' : '9.8px') + ';font-weight:800;text-transform:uppercase;letter-spacing:0.06em;color:#FFFFFF;background:' + c.navy + ';text-align:left;';

    return (
      '<div style="background:' + c.cardBg + ';border-radius:14px;overflow:hidden;border:1.5px solid ' + c.creamBorder + ';box-shadow:0 8px 22px rgba(11,31,75,0.06);position:relative;z-index:2;">' +
      '<table style="width:100%;border-collapse:collapse;table-layout:fixed;">' +
        '<thead><tr>' +
          '<th style="' + thStyle + 'width:' + (isPng ? '70px' : '56px') + ';text-align:center;">Rank</th>' +
          '<th style="' + thStyle + '">Student Name</th>' +
          (showInst ? '<th style="' + thStyle + 'width:' + (isPng ? '255px' : '188px') + ';">Institute</th>' : '') +
          (showInstRank ? '<th style="' + thStyle + 'width:' + (isPng ? '86px' : '64px') + ';text-align:center;">Inst. Rank</th>' : '') +
          (showMarks ? '<th style="' + thStyle + 'width:' + (isPng ? '138px' : '106px') + ';text-align:right;">Marks</th>' : '') +
          (showMarks ? '<th style="' + thStyle + 'width:' + (isPng ? '78px' : '58px') + ';text-align:right;">%</th>' : '') +
        '</tr></thead>' +
        '<tbody>' +
        rows.map(function (row, idx) {
          var bg = idx % 2 === 0 ? '#FFFFFF' : c.creamSoft;
          var isLast = idx === rows.length - 1;
          var rk = Number(row.rank || 0);
          var isTop10 = rk > 0 && rk <= 10;
          var circleSz = isTop10 ? (isPng ? 32 : 28) : (isPng ? 29 : 25);
          var ringCss = isTop10 ? ('border:2px solid ' + c.yellow + ';') : ('border:1px solid ' + c.yellow + ';');
          var circleBg = isTop10 ? c.navy : '#F3EEDC';
          var circleTxt = isTop10 ? '#FBF7EC' : c.navy;

          var instName = String(row.institute || 'Unassigned').trim();
          var chipStyle = (instMeta.instColorMap && instMeta.instColorMap[instName]) || { bg: '#F1F5F9', text: '#475569', border: '#CBD5E1' };
          var rowKey = (row.student_id || '') + '|' + (row.student_name || '');
          var instRk = instMeta.instRankByRowKey && instMeta.instRankByRowKey[rowKey];

          var pctNum = row.percentage != null ? Math.max(0, Math.min(100, Number(row.percentage))) : 0;
          var scoreStr = row.score != null
            ? Number(row.score) + (row.total_marks ? ' / ' + Number(row.total_marks) : '')
            : '—';
          var pctStr = row.percentage != null ? Number(row.percentage).toFixed(1).replace(/\.0$/, '') + '%' : '—';

          return (
            '<tr style="background:' + bg + ';' + (isLast ? '' : 'border-bottom:1px solid #E4EBDD;') + '">' +
              '<td style="padding:' + padCell + ';text-align:center;vertical-align:middle;">' +
                '<div style="width:' + circleSz + 'px;height:' + circleSz + 'px;margin:0 auto;border-radius:999px;background:' + circleBg + ';' + ringCss +
                'display:flex;align-items:center;justify-content:center;box-sizing:border-box;">' +
                  '<span style="font-family:Montserrat,sans-serif;font-weight:800;font-size:' + (isTop10 ? '11.5px' : '10.8px') + ';line-height:1;color:' + circleTxt + ';display:block;margin:0;padding:0;">' + rk + '</span>' +
                '</div>' +
              '</td>' +
              '<td style="padding:' + padCell + ';vertical-align:middle;">' +
                '<div style="font-family:\'Noto Sans Sinhala\',\'Plus Jakarta Sans\',sans-serif;font-weight:700;font-size:' + (isPng ? '13.5px' : '11.8px') + ';color:' + c.navy + ';line-height:1.28;word-break:break-word;overflow-wrap:anywhere;">' +
                  esc(row.student_name || 'Student') +
                '</div>' +
                (showId && row.student_id
                  ? '<div style="margin-top:1px;font-family:\'JetBrains Mono\',monospace;font-size:9.5px;font-weight:600;color:#64748B;">' +
                      esc(row.student_id) + (row.batch ? ' · ' + esc(row.batch) : '') +
                    '</div>'
                  : '') +
              '</td>' +
              (showInst
                ? '<td style="padding:' + padCell + ';vertical-align:middle;">' +
                    '<span style="display:inline-block;background:' + chipStyle.bg + ';color:' + chipStyle.text + ';border:1px solid ' + chipStyle.border + ';' +
                    'border-radius:8px;padding:3px 8px;font-family:\'Noto Sans Sinhala\',\'Plus Jakarta Sans\',sans-serif;font-size:' + (isPng ? '11px' : '9.8px') + ';font-weight:700;line-height:1.25;word-break:break-word;overflow-wrap:anywhere;">' +
                      esc(instName) +
                    '</span>' +
                  '</td>'
                : '') +
              (showInstRank
                ? '<td style="padding:' + padCell + ';vertical-align:middle;text-align:center;">' +
                    (instRk
                      ? '<span style="display:inline-block;padding:2px 7px;border-radius:999px;background:#F8FAFC;border:1px solid #E2E8F0;font-family:Montserrat,sans-serif;font-weight:800;font-size:10px;color:' + c.navy + ';">#' + instRk + '</span>'
                      : '<span style="color:#94A3B8;font-size:10px;">—</span>') +
                  '</td>'
                : '') +
              (showMarks
                ? '<td style="padding:' + padCell + ';vertical-align:middle;text-align:right;">' +
                    '<div style="font-family:Montserrat,sans-serif;font-weight:800;font-size:' + (isPng ? '13px' : '11.5px') + ';color:' + c.green + ';white-space:nowrap;">' + esc(scoreStr) + '</div>' +
                    (showBar
                      ? '<div style="margin-top:3px;width:100%;height:4px;border-radius:999px;background:#E5E7EB;overflow:hidden;margin-left:auto;">' +
                          '<div style="width:' + pctNum + '%;height:100%;border-radius:999px;background:' + c.green + ';"></div>' +
                        '</div>'
                      : '') +
                  '</td>'
                : '') +
              (showMarks
                ? '<td style="padding:' + padCell + ';vertical-align:middle;text-align:right;font-family:Montserrat,sans-serif;font-weight:800;font-size:' + (isPng ? '13px' : '11.5px') + ';color:' + c.navy + ';white-space:nowrap;">' + esc(pctStr) + '</td>'
                : '') +
            '</tr>'
          );
        }).join('') +
        '</tbody>' +
      '</table>' +
      '</div>'
    );
  }

  function buildLegendHtml(instMeta, opts, cfg) {
    if (!opts.showInstitute || cfg.showInstitute === false || cfg.showInstituteLegend === false) return '';
    if (!instMeta.uniqueInsts || !instMeta.uniqueInsts.length) return '';
    return (
      '<div style="margin-top:8px;display:flex;flex-wrap:wrap;align-items:center;gap:6px;position:relative;z-index:2;">' +
        '<span style="font-family:Montserrat,sans-serif;font-weight:800;font-size:9.5px;text-transform:uppercase;color:' + cfg.colors.navy + ';margin-right:2px;">Institutes:</span>' +
        instMeta.uniqueInsts.map(function (inst) {
          var st = instMeta.instColorMap[inst];
          return (
            '<span style="display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;background:' + st.bg + ';border:1px solid ' + st.border + ';color:' + st.text + ';font-size:9.5px;font-weight:700;">' +
              '<span style="width:6px;height:6px;border-radius:999px;background:' + st.text + ';"></span>' +
              esc(inst) +
            '</span>'
          );
        }).join('') +
      '</div>'
    );
  }

  function buildFooterHtml(pageIdx, totalPages, meta, cfg, isLast, isPng) {
    var c = cfg.colors;
    var qrSvg = isLast && cfg.showQrCode !== false ? buildQrSvgHtml(meta.qrUrl || cfg.resultsUrl, isPng ? 64 : 52, c.navy) : '';

    var congratsBlock = isLast && cfg.showCongratsLine !== false
      ? '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px;">' +
          '<div style="font-family:Montserrat,\'Noto Sans Sinhala\',sans-serif;font-weight:800;font-size:' + (isPng ? '15px' : '13px') + ';color:' + c.green + ';">' +
            esc(cfg.congratsText) +
          '</div>' +
          (qrSvg
            ? '<div style="display:flex;align-items:center;gap:8px;background:#FFFFFF;border:1.5px solid ' + c.creamBorder + ';border-radius:12px;padding:5px 8px;box-shadow:0 4px 12px rgba(11,31,75,0.06);">' +
                '<div style="text-align:right;font-size:9.5px;font-weight:700;color:' + c.navy + ';line-height:1.25;">Scan to view<br/><span style="color:' + c.green + ';">Online Results</span></div>' +
                qrSvg +
              '</div>'
            : '') +
        '</div>'
      : '';

    var bar =
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;' +
      'padding-top:8px;border-top:1.5px solid ' + c.creamBorder + ';font-size:' + (isPng ? '11.5px' : '10.2px') + ';font-weight:600;color:' + c.navy + ';">' +
        '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
          (cfg.websiteUrl
            ? '<span style="color:' + c.green + ';font-weight:800;">' + esc(cfg.websiteUrl) + '</span><span style="color:#CBD5E1;">|</span>'
            : '') +
          '<span style="display:inline-flex;align-items:center;gap:5px;">' + svgWhatsApp() + ' <strong>' + esc(cfg.whatsappNumber) + '</strong></span>' +
        '</div>' +
        '<div style="display:inline-flex;align-items:center;gap:10px;">' +
          '<span style="color:' + c.muted + ';">Generated on ' + esc(meta.generatedOn) + '</span>' +
          (!isPng
            ? '<span style="background:' + c.navy + ';color:#FBF7EC;padding:3px 10px;border-radius:999px;font-family:Montserrat,sans-serif;font-weight:800;font-size:10px;">Page ' + (pageIdx + 1) + ' of ' + totalPages + '</span>'
            : '') +
        '</div>' +
      '</div>';

    if (isPng) {
      return '<div style="margin-top:16px;position:relative;z-index:2;">' + congratsBlock + bar + '</div>';
    }
    return '<div style="position:absolute;left:32px;right:32px;bottom:16px;z-index:2;">' + congratsBlock + bar + '</div>';
  }

  /* ---------- Balanced Auto-Pagination ---------- */
  function paginateRows(rows, cfg) {
    var list = Array.isArray(rows) ? rows : [];
    var podium = cfg.showPodium === false
      ? []
      : list.filter(function (r) { return Number(r.rank) >= 1 && Number(r.rank) <= 3; }).slice(0, 3);
    var podiumIds = new Set(podium.map(function (r) { return r.student_id || (r.rank + ':' + r.student_name); }));
    var rest = list.filter(function (r) { return !podiumIds.has(r.student_id || (r.rank + ':' + r.student_name)); });

    var maxFirst = podium.length > 0 ? (cfg.rowsFirstPageWithPodium || 14) : (cfg.rowsPerPage || 19);
    var maxLater = cfg.rowsPerPage || 19;

    if (rest.length <= maxFirst) {
      return [{ podium: podium, tableRows: rest }];
    }

    var extraPages = Math.ceil((rest.length - maxFirst) / maxLater);
    var pages = [];

    if (extraPages === 1) {
      // Balance Page 1 and Page 2 so Page 2 isn't sparse (e.g., 30 total -> 15 on P1, 15 on P2)
      var totalStudents = podium.length + rest.length;
      var targetFirstTotal = Math.ceil(totalStudents / 2);
      var firstTableCount = Math.max(1, Math.min(maxFirst, targetFirstTotal - podium.length));
      // Ensure page 2 doesn't exceed maxLater
      if (rest.length - firstTableCount > maxLater) {
        firstTableCount = rest.length - maxLater;
      }
      pages.push({ podium: podium, tableRows: rest.slice(0, firstTableCount) });
      pages.push({ podium: [], tableRows: rest.slice(firstTableCount) });
      return pages;
    }

    // 3+ pages: keep Page 1 near full capacity, then evenly distribute remaining across extraPages
    var firstCount = Math.min(maxFirst, rest.length);
    pages.push({ podium: podium, tableRows: rest.slice(0, firstCount) });
    var remaining = rest.length - firstCount;
    var perExtra = Math.ceil(remaining / extraPages);
    var offset = firstCount;
    for (var p = 0; p < extraPages; p++) {
      var chunk = rest.slice(offset, offset + perExtra);
      if (chunk.length) pages.push({ podium: [], tableRows: chunk });
      offset += perExtra;
    }
    return pages;
  }

  /* ---------- Build A4 Page Node ---------- */
  function buildA4PageNode(pageData, pageIdx, totalPages, meta, teacherImgUrl, instMeta, cfg) {
    var c = cfg.colors;
    var isFirst = pageIdx === 0;
    var isLast = pageIdx === totalPages - 1;
    var pageEl = document.createElement('div');
    var bottomReserve = isLast && (cfg.showQrCode !== false || cfg.showCongratsLine !== false) ? 108 : 60;

    pageEl.style.cssText =
      'width:794px;height:1123px;box-sizing:border-box;position:relative;overflow:hidden;' +
      'background-color:' + c.creamBg + ';background-image:' + diamondPatternDataUri() + ';' +
      'font-family:\'Noto Sans Sinhala\',\'Plus Jakarta Sans\',sans-serif;color:' + c.navy + ';' +
      'padding:22px 32px ' + bottomReserve + 'px 32px;display:flex;flex-direction:column;';

    var bgWatermark = !isFirst
      ? '<div style="position:absolute;right:24px;bottom:56px;pointer-events:none;user-select:none;z-index:0;line-height:0.85;opacity:0.10;">' +
          '<span style="font-family:\'Noto Serif Sinhala\',\'Noto Sans Sinhala\',sans-serif;font-weight:800;font-size:250px;color:' + c.yellow + ';">' + esc(cfg.monogramLeft || 'ස') + '</span>' +
          (cfg.monogramRight
            ? '<span style="font-family:\'Noto Serif Sinhala\',\'Noto Sans Sinhala\',sans-serif;font-weight:800;font-size:240px;color:' + c.green + ';margin-left:-14px;">' + esc(cfg.monogramRight) + '</span>'
            : '') +
        '</div>'
      : '';

    var headerHtml = isFirst
      ? buildHeroHeaderHtml(meta, teacherImgUrl, cfg, false)
      : '<div style="position:relative;z-index:2;display:flex;justify-content:space-between;align-items:center;padding-bottom:9px;margin-bottom:10px;border-bottom:2px solid ' + c.yellow + ';">' +
          '<div>' +
            '<div style="font-family:\'Noto Sans Sinhala\',Montserrat,sans-serif;font-weight:800;font-size:17px;color:' + c.green + ';">' +
              esc(cfg.subjectHeading) + ' <span style="color:' + c.navy + ';">· ' + esc(cfg.teacherName) + '</span>' +
            '</div>' +
            '<div style="font-family:\'Noto Sans Sinhala\',sans-serif;font-weight:700;font-size:11.5px;color:' + c.navy + ';margin-top:2px;">' +
              esc(meta.title) + (meta.filterLabel ? ' — ' + esc(meta.filterLabel) : '') +
            '</div>' +
          '</div>' +
          '<span style="background:' + c.navy + ';color:#FBF7EC;padding:4px 12px;border-radius:999px;font-family:Montserrat,sans-serif;font-weight:800;font-size:10.5px;">' +
            esc(meta.totalStudents) + ' Students' +
          '</span>' +
        '</div>';

    var podiumHtml = isFirst ? buildPodiumCardsHtml(pageData.podium, meta, cfg, false) : '';
    var tableHtml = buildTableHtml(pageData.tableRows, meta, cfg, instMeta, false);
    var legendHtml = isFirst ? buildLegendHtml(instMeta, meta, cfg) : '';
    var footerHtml = buildFooterHtml(pageIdx, totalPages, meta, cfg, isLast, false);

    pageEl.innerHTML = bgWatermark + headerHtml + podiumHtml + '<div style="flex:1;position:relative;z-index:2;">' + tableHtml + legendHtml + '</div>' + footerHtml;
    return pageEl;
  }

  /* ---------- Build Single Long 1080px PNG Node ---------- */
  function buildLongPngNode(allRows, meta, teacherImgUrl, instMeta, cfg) {
    var c = cfg.colors;
    var w = cfg.pngWidth || 1080;
    var podium = cfg.showPodium === false
      ? []
      : allRows.filter(function (r) { return Number(r.rank) >= 1 && Number(r.rank) <= 3; }).slice(0, 3);
    var podiumIds = new Set(podium.map(function (r) { return r.student_id || (r.rank + ':' + r.student_name); }));
    var rest = allRows.filter(function (r) { return !podiumIds.has(r.student_id || (r.rank + ':' + r.student_name)); });

    var node = document.createElement('div');
    node.style.cssText =
      'width:' + w + 'px;box-sizing:border-box;position:relative;overflow:hidden;' +
      'background-color:' + c.creamBg + ';background-image:' + diamondPatternDataUri() + ';' +
      'font-family:\'Noto Sans Sinhala\',\'Plus Jakarta Sans\',sans-serif;color:' + c.navy + ';' +
      'padding:30px 42px 28px 42px;display:flex;flex-direction:column;';

    var headerHtml = buildHeroHeaderHtml(meta, teacherImgUrl, cfg, true);
    var podiumHtml = buildPodiumCardsHtml(podium, meta, cfg, true);
    var tableHtml = buildTableHtml(rest, meta, cfg, instMeta, true);
    var legendHtml = buildLegendHtml(instMeta, meta, cfg);
    var footerHtml = buildFooterHtml(0, 1, meta, cfg, true, true);

    node.innerHTML = headerHtml + podiumHtml + tableHtml + legendHtml + footerHtml;
    return node;
  }

  function prepareMeta(payload, cfg) {
    return {
      title: payload.title || 'Exam Ranking',
      dateLabel: payload.dateLabel || fmtDate(new Date()),
      totalStudents: payload.totalStudents != null ? payload.totalStudents : (payload.rows ? payload.rows.length : 0),
      filterLabel: payload.filterLabel || '',
      showMarks: payload.showMarks !== false,
      showInstitute: payload.showInstitute !== false,
      qrUrl: payload.resultsUrl || cfg.resultsUrl || window.location.href,
      generatedOn: fmtDate(new Date())
    };
  }

  async function waitImages(node) {
    var imgs = node.querySelectorAll('img');
    await Promise.all(Array.prototype.map.call(imgs, function (im) {
      if (im.complete) return Promise.resolve();
      return new Promise(function (res) { im.onload = res; im.onerror = res; });
    }));
  }

  async function renderA4Canvases(payload) {
    var cfg = window.RANKING_TEMPLATE_CONFIG;
    await ensureLibsLoaded();
    if (document.fonts && document.fonts.ready) {
      try { await document.fonts.ready; } catch (_) {}
    }

    var teacherImgUrl = await resolveTeacherImage(cfg);
    var meta = prepareMeta(payload, cfg);
    var rows = Array.isArray(payload.rows) ? payload.rows : [];
    var instMeta = buildInstituteMeta(rows, cfg);
    var pages = paginateRows(rows, cfg);

    var host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;z-index:-1;pointer-events:none;';
    document.body.appendChild(host);

    var canvases = [];
    try {
      for (var i = 0; i < pages.length; i++) {
        var node = buildA4PageNode(pages[i], i, pages.length, meta, teacherImgUrl, instMeta, cfg);
        host.appendChild(node);
        await waitImages(node);
        var canvas = await window.html2canvas(node, {
          scale: 2.2,
          useCORS: true,
          backgroundColor: cfg.colors.creamBg,
          logging: false
        });
        canvases.push(canvas);
        host.removeChild(node);
      }
    } finally {
      if (host.parentNode) host.parentNode.removeChild(host);
    }
    return canvases;
  }

  async function exportRankingPdf(payload) {
    var toast = typeof window.showToast === 'function' ? window.showToast : function () {};
    toast('Generating high-resolution A4 Ranking PDF…', 'info');
    try {
      var canvases = await renderA4Canvases(payload);
      var jsPDF = window.jspdf && window.jspdf.jsPDF;
      if (!jsPDF) throw new Error('jsPDF library failed to load.');

      var pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      canvases.forEach(function (canvas, idx) {
        if (idx > 0) pdf.addPage('a4', 'portrait');
        var imgData = canvas.toDataURL('image/jpeg', 0.96);
        pdf.addImage(imgData, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
      });
      pdf.save(safeSlug(payload.title || 'ranking') + '-ranking.pdf');
      toast('Ranking PDF downloaded (' + canvases.length + ' page' + (canvases.length > 1 ? 's' : '') + ').', 'success');
    } catch (err) {
      console.error('Ranking PDF error:', err);
      toast('Could not generate PDF: ' + ((err && err.message) || err), 'error');
    }
  }

  async function exportRankingPng(payload) {
    var toast = typeof window.showToast === 'function' ? window.showToast : function () {};
    var cfg = window.RANKING_TEMPLATE_CONFIG;
    toast('Generating 1080px WhatsApp-ready Ranking Image…', 'info');
    try {
      await ensureLibsLoaded();
      if (document.fonts && document.fonts.ready) {
        try { await document.fonts.ready; } catch (_) {}
      }
      var teacherImgUrl = await resolveTeacherImage(cfg);
      var meta = prepareMeta(payload, cfg);
      var rows = Array.isArray(payload.rows) ? payload.rows : [];
      var instMeta = buildInstituteMeta(rows, cfg);
      var pngW = cfg.pngWidth || 1080;

      var host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-10000px;top:0;width:' + pngW + 'px;z-index:-1;pointer-events:none;';
      document.body.appendChild(host);

      var canvas;
      try {
        var node = buildLongPngNode(rows, meta, teacherImgUrl, instMeta, cfg);
        host.appendChild(node);
        await waitImages(node);
        canvas = await window.html2canvas(node, {
          scale: 1,
          width: pngW,
          useCORS: true,
          backgroundColor: cfg.colors.creamBg,
          logging: false
        });
      } finally {
        if (host.parentNode) host.parentNode.removeChild(host);
      }

      var a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = safeSlug(payload.title || 'ranking') + '-ranking-1080px.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast('Downloaded single 1080px PNG image ready for WhatsApp.', 'success');
    } catch (err) {
      console.error('Ranking PNG error:', err);
      toast('Could not generate PNG: ' + ((err && err.message) || err), 'error');
    }
  }

  function formatSriLankaPhone(raw) {
    if (window.classproWhatsApp && typeof window.classproWhatsApp.formatSriLankaPhone === 'function') {
      return window.classproWhatsApp.formatSriLankaPhone(raw);
    }
    var digits = String(raw == null ? '' : raw).replace(/[^\d]/g, '');
    if (!digits) return '';
    if (digits.indexOf('0094') === 0) digits = digits.slice(2);
    if (digits.indexOf('940') === 0 && digits.length >= 12) digits = '94' + digits.slice(3);
    else if (digits.charAt(0) === '0' && digits.length >= 10) digits = '94' + digits.slice(1);
    else if (digits.charAt(0) === '7' && digits.length === 9) digits = '94' + digits;
    return digits.length >= 9 ? digits : '';
  }

  function buildWhatsAppResultUrl(opts) {
    if (window.classproWhatsApp && typeof window.classproWhatsApp.buildResultUrl === 'function') {
      return window.classproWhatsApp.buildResultUrl(opts);
    }
    var o = opts || {};
    var wa = formatSriLankaPhone(o.phone || '');
    var pct = Number(o.percentage || 0);
    var grade = pct >= 75 ? 'A' : pct >= 65 ? 'B' : pct >= 55 ? 'C' : pct >= 35 ? 'S' : 'W';
    var msg =
      'ආයුබෝවන් ' + (o.studentName || 'Student') + '! 📊\n' +
      'Exam: ' + (o.examTitle || 'Exam') + '\n' +
      'Marks: ' + (o.score != null ? o.score : '—') + (o.totalMarks ? ' / ' + o.totalMarks : '') + ' (' + pct + '%)\n' +
      'Grade: ' + grade + (o.rank ? ('\nClass Rank: #' + o.rank) : '');
    return 'https://wa.me/' + wa + '?text=' + encodeURIComponent(msg);
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function exportRankingCsv(payload) {
    var toast = typeof window.showToast === 'function' ? window.showToast : function () {};
    var cfg = window.RANKING_TEMPLATE_CONFIG;
    try {
      var rows = Array.isArray(payload.rows) ? payload.rows : [];
      if (!rows.length) {
        toast('No ranking rows to export.', 'error');
        return;
      }
      var showInst = payload.showInstitute !== false && cfg.showInstitute !== false;
      var showMarks = payload.showMarks !== false;
      var instMeta = buildInstituteMeta(rows, cfg);

      var headers = ['Rank', 'Student Name', 'Student ID', 'Batch'];
      if (showInst) headers.push('Institute', 'Inst. Rank');
      if (showMarks) headers.push('Marks', 'Total Marks', 'Percentage (%)');
      headers.push('Time');

      var lines = [];
      lines.push(headers.map(csvCell).join(','));
      rows.forEach(function (r) {
        var rowKey = (r.student_id || '') + '|' + (r.student_name || '');
        var instRk = instMeta.instRankByRowKey && instMeta.instRankByRowKey[rowKey];
        var cols = [
          r.rank != null ? r.rank : '',
          r.student_name || 'Student',
          r.student_id || '',
          r.batch || ''
        ];
        if (showInst) {
          cols.push(r.institute || 'Unassigned', instRk ? ('#' + instRk) : '');
        }
        if (showMarks) {
          cols.push(
            r.score != null ? r.score : '',
            r.total_marks != null ? r.total_marks : '',
            r.percentage != null ? Number(r.percentage).toFixed(1).replace(/\.0$/, '') : ''
          );
        }
        cols.push(fmtDuration(r.time_taken_sec));
        lines.push(cols.map(csvCell).join(','));
      });

      var csvContent = '\ufeff' + lines.join('\r\n');
      var blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = safeSlug(payload.title || 'ranking') + '-ranking.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      toast('Downloaded Ranking CSV (' + rows.length + ' students).', 'success');
    } catch (err) {
      console.error('Ranking CSV error:', err);
      toast('Could not generate CSV: ' + ((err && err.message) || err), 'error');
    }
  }

  window.rankingExport = {
    exportPdf: exportRankingPdf,
    exportPng: exportRankingPng,
    exportCsv: exportRankingCsv,
    fmtDuration: fmtDuration,
    formatSriLankaPhone: formatSriLankaPhone,
    buildWhatsAppResultUrl: buildWhatsAppResultUrl,
    _paginateRows: paginateRows
  };
})();
