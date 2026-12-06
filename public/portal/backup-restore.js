/* =====================================================================
   ACADEMIAEXAM - FULL BACKUP & RESTORE  (admin portal add-on - Optimized)
   Replaces document.body MutationObserver with scoped 'classpro-rendered'
   event listener so exam timer ticks and OMR interactions trigger zero overhead.
   ===================================================================== */
(function () {
  'use strict';

  var FORMAT = 1, APP = 'AcademiaExam', PAGE = 1000, CHUNK = 300, LS_KEY = 'academia_last_backup';

  /* ---------- English / Sinhala labels ---------- */
  var D = {
    title: ['Backup & Restore', 'Backup සහ Restore'],
    intro: ['Download everything (students, logins, papers, marks, history, settings) as ONE file. Keep it safe: it contains student data and login passwords (encrypted).',
            'සියල්ල (සිසුන්, login, ප්‍රශ්න පත්‍ර, ලකුණු, history, settings) එකම ෆයිල් එකක් ලෙස බාගන්න. එය ආරක්ෂිතව තබාගන්න: එහි සිසුන්ගේ දත්ත සහ (කේතනය කළ) මුරපද ඇත.'],
    btn_full: ['Download Full Backup', 'සම්පූර්ණ Backup බාගන්න'],
    btn_schema: ['Download Schema Only (for a new site)', 'Schema පමණක් බාගන්න (අලුත් site එකකට)'],
    btn_restore: ['Restore from Backup file', 'Backup ෆයිල් එකෙන් Restore කරන්න'],
    last: ['Last backup on this device: ', 'මෙම උපාංගයේ අන්තිම backup: '],
    never: ['none yet', 'තවම නැත'],
    working: ['Working…', 'සිදුවෙමින් පවතී…'],
    close: ['Close', 'වසන්න'],
    reload: ['Sign out & reload', 'Sign out වී නැවත පූරණය කරන්න'],
    done_backup: ['Backup downloaded. Store the file somewhere safe (not only on this phone/PC).', 'Backup බාගත විය. ෆයිල් එක ආරක්ෂිත තැනක තබාගන්න (මෙම උපාංගයේ පමණක් නොවේ).'],
    done_schema: ['Schema file downloaded.', 'Schema ෆයිල් එක බාගත විය.'],
    bad_file: ['This is not a valid AcademiaExam backup file.', 'මෙය වලංගු AcademiaExam backup ෆයිල් එකක් නොවේ.'],
    count_bad: ['The backup file is incomplete or damaged (row counts do not match). Restore stopped.', 'Backup ෆයිල් එක අසම්පූර්ණයි හෝ හානිවී ඇත (පේළි ගණන් නොගැලපේ). Restore නවත්වන ලදී.'],
    sum_bad: ['The file checksum does not match. The file may have been changed. Continue anyway?', 'ෆයිල් checksum නොගැලපේ. ෆයිල් එක වෙනස්වී තිබිය හැක. කෙසේ වෙතත් ඉදිරියට යන්නද?'],
    confirm: ['RESTORE will REPLACE the data in THIS site with the backup from {date}.\n\nStudents: {n}\n\nType RESTORE to continue.',
              'RESTORE මගින් මෙම site එකේ දත්ත {date} backup එකෙන් ප්‍රතිස්ථාපනය වේ.\n\nසිසුන්: {n}\n\nඉදිරියට යාමට RESTORE ටයිප් කරන්න.'],
    cancelled: ['Restore cancelled. Nothing was changed.', 'Restore අවලංගු කළා. කිසිවක් වෙනස් නොවීය.'],
    ok_restore: ['Restore finished. Sign out and sign in again with your normal account.', 'Restore අවසන්. Sign out වී ඔබේ සාමාන්‍ය account එකෙන් නැවත login වන්න.'],
    setup: ['Backup functions are not installed. Run backup-restore.sql in Supabase → SQL Editor first.', 'Backup functions ස්ථාපනය කර නැත. මුලින් Supabase → SQL Editor හි backup-restore.sql ධාවනය කරන්න.']
  };

  function st() { return window.__classproGetState ? window.__classproGetState() : null; }
  function L(k) { var v = D[k], s = st(); return v ? v[s && s.lang === 'si' ? 1 : 0] : k; }
  function sb() { return window.__classproSb; }
  function esc(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function $(id) { return document.getElementById(id); }

  async function rpc(name, args) {
    var r = await sb().rpc(name, args || {});
    if (r.error) {
      if (/could not find the function|does not exist|schema cache/i.test(r.error.message || '')) throw new Error(L('setup'));
      throw new Error(r.error.message);
    }
    return r.data;
  }

  async function sha256(text) {
    if (!window.crypto || !crypto.subtle) return '';
    var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  function stamp() {
    var d = new Date(), p = function (n) { return ('0' + n).slice(-2); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  function saveFile(text, name, type) {
    var blob = new Blob([text], { type: type });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }

  /* ---------- progress window ---------- */
  var ui = {
    open: function (title) {
      var o = $('bk-overlay'); if (o) o.remove();
      o = document.createElement('div');
      o.id = 'bk-overlay';
      o.setAttribute('style', 'position:fixed;inset:0;z-index:99999;background:rgba(15,23,42,.65);display:flex;align-items:center;justify-content:center;padding:16px;');
      o.innerHTML =
        '<div style="background:#fff;border-radius:16px;max-width:460px;width:100%;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 20px 50px rgba(0,0,0,.35)">' +
        '<div style="padding:16px 18px;border-bottom:1px solid #e2e8f0;font-weight:800;color:#0f172a">' + esc(title) + '</div>' +
        '<div style="padding:14px 18px"><div style="height:8px;background:#e2e8f0;border-radius:8px;overflow:hidden"><div id="bk-bar" style="height:100%;width:0;background:#FFC907;transition:width .2s"></div></div></div>' +
        '<div id="bk-log" style="padding:0 18px 14px;overflow:auto;font-size:13px;line-height:1.5;color:#334155;flex:1"></div>' +
        '<div id="bk-actions" style="padding:12px 18px;border-top:1px solid #e2e8f0;display:flex;gap:8px;justify-content:flex-end"></div></div>';
      document.body.appendChild(o);
    },
    line: function (txt, kind) {
      var l = $('bk-log'); if (!l) return;
      var c = kind === 'err' ? '#b91c1c' : kind === 'ok' ? '#15803d' : kind === 'warn' ? '#b45309' : '#334155';
      var d = document.createElement('div'); d.style.color = c; d.style.padding = '2px 0'; d.textContent = txt;
      l.appendChild(d); l.scrollTop = l.scrollHeight;
    },
    bar: function (done, total) { var b = $('bk-bar'); if (b) b.style.width = Math.min(100, Math.round(100 * done / Math.max(total, 1))) + '%'; },
    buttons: function (list) {
      var a = $('bk-actions'); if (!a) return; a.innerHTML = '';
      list.forEach(function (x) {
        var b = document.createElement('button');
        b.textContent = x.label;
        b.setAttribute('style', 'padding:8px 14px;border-radius:10px;font-weight:700;font-size:13px;border:0;cursor:pointer;' + (x.primary ? 'background:#FFC907;color:#0B1F3F' : 'background:#e2e8f0;color:#0f172a'));
        b.onclick = x.fn; a.appendChild(b);
      });
    },
    close: function () { var o = $('bk-overlay'); if (o) o.remove(); }
  };

  /* ---------- DOWNLOAD FULL BACKUP ---------- */
  async function downloadFull() {
    ui.open(L('btn_full'));
    ui.buttons([]);
    try {
      ui.line('Reading table list…');
      var order = await rpc('admin_backup_tables');
      var counts = await rpc('admin_table_counts');
      var data = {}, total = order.length + 3, done = 0;
      for (var i = 0; i < order.length; i++) {
        var t = order[i], rows = [], off = 0;
        for (;;) {
          var page = await rpc('admin_backup_rows', { p_table: t, p_offset: off, p_limit: PAGE });
          rows = rows.concat(page);
          if (page.length < PAGE) break;
          off += PAGE;
        }
        data[t] = rows;
        ui.line(t + ': ' + rows.length + ' rows');
        ui.bar(++done, total);
      }
      ui.line('Login accounts…');
      var auth = await rpc('admin_backup_auth'); ui.bar(++done, total);
      ui.line('Schema…');
      var schema = await rpc('admin_schema_sql'); ui.bar(++done, total);

      order.forEach(function (t) {
        if (Number(counts[t]) !== data[t].length) ui.line('Warning: ' + t + ' changed while reading (' + counts[t] + ' vs ' + data[t].length + ').', 'warn');
      });
      var finalCounts = {}; order.forEach(function (t) { finalCounts[t] = data[t].length; });

      var checksum = await sha256(JSON.stringify({ auth: auth, data: data }));
      var out = {
        meta: { app: APP, format: FORMAT, created_at: new Date().toISOString(), table_order: order, counts: finalCounts, users: auth.users.length },
        checksum: checksum, schema_sql: schema, auth: auth, data: data
      };
      saveFile(JSON.stringify(out), APP + '-backup-' + stamp() + '.json', 'application/json');
      try { localStorage.setItem(LS_KEY, new Date().toISOString()); } catch (e) { /* ignore */ }
      ui.bar(total, total);
      ui.line(L('done_backup'), 'ok');
      refreshLast();
    } catch (err) {
      ui.line(err.message || String(err), 'err');
    }
    ui.buttons([{ label: L('close'), primary: true, fn: ui.close }]);
  }

  /* ---------- DOWNLOAD SCHEMA ONLY ---------- */
  async function downloadSchema() {
    ui.open(L('btn_schema'));
    ui.buttons([]);
    try {
      ui.line(L('working'));
      var sql = await rpc('admin_schema_sql');
      saveFile(sql, APP + '-schema-' + stamp() + '.sql', 'text/plain');
      ui.bar(1, 1);
      ui.line(L('done_schema'), 'ok');
    } catch (err) {
      ui.line(err.message || String(err), 'err');
    }
    ui.buttons([{ label: L('close'), primary: true, fn: ui.close }]);
  }

  /* ---------- RESTORE ---------- */
  function pickRestoreFile() {
    var inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json,application/json';
    inp.onchange = function () { if (inp.files && inp.files[0]) restore(inp.files[0]); };
    inp.click();
  }

  async function restore(file) {
    ui.open(L('btn_restore'));
    ui.buttons([]);
    var fail = function (msg) { ui.line(msg, 'err'); ui.buttons([{ label: L('close'), primary: true, fn: ui.close }]); };
    var o;
    try { o = JSON.parse(await file.text()); } catch (e) { return fail(L('bad_file')); }
    if (!o || !o.meta || o.meta.app !== APP || !o.data || !o.auth || !Array.isArray(o.meta.table_order)) return fail(L('bad_file'));
    var order = o.meta.table_order;

    for (var i = 0; i < order.length; i++) {
      var t = order[i];
      if (!Array.isArray(o.data[t]) || o.data[t].length !== Number(o.meta.counts[t])) return fail(L('count_bad') + ' (' + t + ')');
    }
    if (o.checksum) {
      var sum = await sha256(JSON.stringify({ auth: o.auth, data: o.data }));
      if (sum && sum !== o.checksum && !window.confirm(L('sum_bad'))) { ui.close(); return; }
    }

    var nStudents = o.data.students ? o.data.students.length : 0;
    var msg = L('confirm').replace('{date}', new Date(o.meta.created_at).toLocaleString()).replace('{n}', nStudents);
    var typed = window.prompt(msg, '');
    if (!typed || typed.trim() !== 'RESTORE') { ui.line(L('cancelled'), 'warn'); ui.buttons([{ label: L('close'), primary: true, fn: ui.close }]); return; }

    try {
      var users = o.auth.users || [], idents = o.auth.identities || [];
      var steps = 2 + Math.ceil(users.length / 200) + Math.ceil(idents.length / 200), done = 0;
      order.forEach(function (t) { steps += Math.max(1, Math.ceil(o.data[t].length / CHUNK)); });

      ui.line('Checking this database…');
      await rpc('admin_restore_prepare', { p_tables: order }); ui.bar(++done, steps);

      ui.line('Login accounts (' + users.length + ')…');
      var skipped = [], j;
      for (j = 0; j < users.length; j += 200) {
        var r1 = await rpc('admin_restore_auth', { p_users: users.slice(j, j + 200), p_identities: [] });
        skipped = skipped.concat(r1.skipped_emails || []); ui.bar(++done, steps);
      }
      for (j = 0; j < idents.length; j += 200) {
        await rpc('admin_restore_auth', { p_users: [], p_identities: idents.slice(j, j + 200) }); ui.bar(++done, steps);
      }
      if (skipped.length) ui.line('Skipped (e-mail already used by another account): ' + skipped.join(', '), 'warn');

      for (i = 0; i < order.length; i++) {
        var tb = order[i], rows = o.data[tb], inserted = 0;
        if (!rows.length) { ui.line(tb + ': 0 rows'); ui.bar(++done, steps); continue; }
        for (j = 0; j < rows.length; j += CHUNK) {
          inserted += Number(await rpc('admin_restore_rows', { p_table: tb, p_rows: rows.slice(j, j + CHUNK) }));
          ui.bar(++done, steps);
        }
        ui.line(tb + ': ' + inserted + ' / ' + rows.length + ' rows');
      }

      ui.line('Verifying…');
      var now = await rpc('admin_table_counts'), bad = [];
      order.forEach(function (t) {
        var want = Number(o.meta.counts[t]), have = Number(now[t]);
        if (t === 'admins' ? have < want : have !== want) bad.push(t + ' (' + have + '/' + want + ')');
      });
      ui.bar(steps, steps);
      if (bad.length) ui.line('Some tables do not match: ' + bad.join(', '), 'err');
      else ui.line(L('ok_restore'), 'ok');
      ui.buttons([
        { label: L('close'), fn: ui.close },
        { label: L('reload'), primary: true, fn: async function () { try { await sb().auth.signOut(); } catch (e) { /* ignore */ } location.reload(); } }
      ]);
    } catch (err) {
      ui.line(err.message || String(err), 'err');
      ui.buttons([{ label: L('close'), primary: true, fn: ui.close }]);
    }
  }

  /* ---------- the card inside Admin -> Settings ---------- */
  function lastText() {
    var v = null; try { v = localStorage.getItem(LS_KEY); } catch (e) { /* ignore */ }
    return L('last') + (v ? new Date(v).toLocaleString() : L('never'));
  }
  function refreshLast() { var e = $('bk-last'); if (e) e.textContent = lastText(); }

  function cardHtml() {
    var b = 'w-full text-left px-4 py-3 rounded-xl text-sm font-bold transition ';
    return '<div id="bk-card" class="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">' +
      '<h2 class="text-lg font-extrabold text-slate-900">' + esc(L('title')) + '</h2>' +
      '<p class="text-sm text-slate-500">' + esc(L('intro')) + '</p>' +
      '<p id="bk-last" class="text-xs text-slate-400">' + esc(lastText()) + '</p>' +
      '<button id="bk-b1" class="' + b + 'bg-[#FFC907] text-[#0B1F3F] hover:bg-[#E5B000]">⬇ ' + esc(L('btn_full')) + '</button>' +
      '<button id="bk-b2" class="' + b + 'bg-slate-100 text-slate-800 hover:bg-slate-200">⬇ ' + esc(L('btn_schema')) + '</button>' +
      '<button id="bk-b3" class="' + b + 'bg-slate-100 text-slate-800 hover:bg-slate-200">⬆ ' + esc(L('btn_restore')) + '</button>' +
      '</div>';
  }

  var pending = false;
  function inject() {
    pending = false;
    var s = st();
    if (!s || !s.currentUser || s.currentUser.role !== 'admin' || s.activeRoute !== 'settings') return;
    var host = document.getElementById('admin-settings-host') || document.querySelector('.max-w-5xl.space-y-6, .max-w-2xl.space-y-6');
    if (!host || host.querySelector('#bk-card')) return;
    host.insertAdjacentHTML('beforeend', cardHtml());
    $('bk-b1').onclick = downloadFull;
    $('bk-b2').onclick = downloadSchema;
    $('bk-b3').onclick = pickRestoreFile;
  }
  function schedule() {
    var s = st();
    if (s && s.activeRoute !== 'settings') return;
    if (!pending) { pending = true; requestAnimationFrame(inject); }
  }

  window.addEventListener('classpro-rendered', schedule);
  schedule();

  window.AcademiaBackup = { downloadFull: downloadFull, downloadSchema: downloadSchema, restore: restore };
})();
