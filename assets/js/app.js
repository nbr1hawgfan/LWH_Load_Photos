/* LWH Load Photos v1.0.0 — read-only viewer for dock appointment photos (ArcBest / CFMOTO + LWH team).
   Back end: Supabase Edge Function "load-photos" (LWH Companion). Photos are taken in the Dock Appointments app. */
(() => {
  'use strict';
  const VERSION = '1.0.0';
  const FN = 'https://tjivcqxnkftujceumdtx.supabase.co/functions/v1/load-photos';
  const KINDS = { seal: 'Seal', open: 'Trailer open', load: 'Product / load', damage: 'Damage', paperwork: 'BOL / paperwork', other: 'Other' };
  const KIND_ORDER = ['seal', 'open', 'load', 'damage', 'paperwork', 'other'];
  const kindName = (k, dir) => (k === 'load' ? (dir === 'OUT' ? 'Loaded trailer' : 'Product / unloading') : KINDS[k] || k);

  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => [...(el || document).querySelectorAll(s)];
  const esc = (x) => String(x == null ? '' : x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LS = { get: (k) => { try { return localStorage.getItem('lp_' + k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem('lp_' + k, v); } catch (e) {} }, del: (k) => { try { localStorage.removeItem('lp_' + k); } catch (e) {} } };
  const SS = { get: (k) => { try { return JSON.parse(sessionStorage.getItem('lp_' + k)); } catch (e) { return null; } }, set: (k, v) => { try { sessionStorage.setItem('lp_' + k, JSON.stringify(v)); } catch (e) {} } };

  const S = { token: LS.get('token'), me: null, f: null, res: null, loadCache: {} };
  window.lwhUsageUser = () => (S.me ? S.me.name + ' (' + S.me.company + ')' : null);

  // ---------- dates (Central time) ----------
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const fmtD = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const fmtT = (t) => { if (!t) return ''; let [h, m] = t.split(':').map(Number); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + ':' + String(m).padStart(2, '0') + ' ' + ap; };
  const fmtStamp = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  const hhmm = (iso) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit' }).replace(':', '');
  const RANGES = [['today', 'Today', 0], ['7', 'Last 7 days', 6], ['30', 'Last 30 days', 29], ['90', 'Last 90 days', 89], ['all', 'All (13 months)', 395]];

  // ---------- ui bits ----------
  function toast(msg, err) {
    const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
    $('#toasts').appendChild(t); setTimeout(() => t.remove(), err ? 6000 : 3500);
  }
  function busy(on, label) {
    let b = $('#busy');
    if (!on) { if (b) b.remove(); return; }
    if (!b) { b = document.createElement('div'); b.id = 'busy'; b.className = 'busy'; document.body.appendChild(b); }
    b.innerHTML = '<div class="box"><div class="spin"></div><div>' + esc(label || 'Working…') + '</div></div>';
  }
  function modal(title, body, foot) {
    const host = $('#modalHost');
    host.innerHTML = '<div class="modal-bg"><div class="modal" role="dialog" aria-modal="true"><div class="modal-head"><h3>' + esc(title) + '</h3><button class="modal-x" type="button" aria-label="Close">×</button></div>' +
      '<div class="modal-body">' + body + '</div>' + (foot ? '<div class="modal-foot">' + foot + '</div>' : '') + '</div></div>';
    const close = () => { host.innerHTML = ''; };
    $('.modal-x', host).onclick = close;
    $('.modal-bg', host).addEventListener('mousedown', (e) => { if (e.target.classList.contains('modal-bg')) close(); });
    return { el: $('.modal', host), close };
  }
  const app = () => $('#app');

  async function api(action, body) {
    let r;
    try { r = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ action, token: S.token }, body || {})) }); }
    catch (e) { throw new Error('No connection. Check your signal and try again.'); }
    const j = await r.json().catch(() => ({ ok: false, message: 'Server error ' + r.status }));
    if (j.error === 'signed_out') { signOut(true); throw new Error('signed_out'); }
    if (j.error === 'must_change') { go('#/password'); throw new Error('must_change'); }
    return j;
  }
  const quiet = (e) => { if (e && e.message !== 'signed_out' && e.message !== 'must_change') toast(e.message, true); };

  // ---------- header / nav ----------
  function chrome() {
    $('#brandRight').innerHTML = S.me ? '<div class="who-pill"><b>' + esc(S.me.name) + '</b>' + esc(S.me.company) + '</div>' : '';
    const h = location.hash || '#/';
    const tabs = S.me ? [['#/', 'Search photos']].concat(S.me.kind === 'team' ? [['#/activity', 'Activity']] : [])
      .concat(S.me.kind === 'team' && S.me.role === 'admin' ? [['#/users', 'Customer logins']] : []) : [];
    $('#nav').innerHTML = tabs.map((t) => '<button type="button" data-h="' + t[0] + '" class="' + ((h === t[0] || (t[0] === '#/' && h.startsWith('#/load'))) ? 'active' : '') + '">' + t[1] + '</button>').join('') +
      (S.me ? '<span class="spacer"></span>' + (S.me.kind === 'customer' ? '<button type="button" data-h="#/password" class="logout">Password</button>' : '') + '<button type="button" id="outBtn" class="logout">Sign out</button>' : '');
    $$('#nav [data-h]').forEach((b) => b.onclick = () => go(b.dataset.h));
    const o = $('#outBtn'); if (o) o.onclick = () => { api('logout').catch(() => {}); signOut(); };
  }
  function signOut(expired) {
    S.token = null; S.me = null; S.res = null; S.loadCache = {}; LS.del('token');
    if (expired) toast('Please sign in again.', true);
    go('#/login');
  }
  const go = (h) => { if (location.hash === h) route(); else location.hash = h; };

  // ---------- routing ----------
  async function route() {
    const h = location.hash || '#/';
    if (!S.token) { if (h !== '#/login') { SS.set('after', h); } return vLogin(); }
    if (!S.me) {
      try { const r = await api('me'); if (!r.ok) throw new Error(r.message); S.me = r.me; }
      catch (e) { if (e.message !== 'signed_out') app().innerHTML = '<div class="empty">' + esc(e.message) + '<br><br><button class="btn btn-black" onclick="location.reload()">Try again</button></div>'; return; }
    }
    if (S.me.must_change && h !== '#/password') return go('#/password');
    chrome();
    window.scrollTo(0, 0);
    if (h === '#/login') return go('#/');
    if (h === '#/password') return vPassword();
    if (h.startsWith('#/load/')) return vLoad(Number(h.split('/')[2]));
    if (h === '#/users' && S.me.role === 'admin' && S.me.kind === 'team') return vUsers();
    if (h === '#/activity' && S.me.kind === 'team') return vActivity();
    return vSearch();
  }
  window.addEventListener('hashchange', route);

  // ---------- sign in ----------
  function vLogin() {
    chrome();
    const team = LS.get('mode') === 'team';
    app().innerHTML = '<div class="login-card"><div class="card-body"><h1>Load photos</h1><div class="hint" style="margin:0">Dock photos of every inbound and outbound load at Logistics Warehouse — seal, trailer, product and any damage.</div>' +
      '<div class="seg"><button type="button" data-m="c" class="' + (team ? '' : 'on') + '">Customer</button><button type="button" data-m="t" class="' + (team ? 'on' : '') + '">LWH team</button></div>' +
      '<form id="lf"><div id="lErr"></div>' +
      '<div class="field"><label id="l1">' + (team ? 'Name' : 'Email') + '</label><input class="input" id="u" autocomplete="username" ' + (team ? 'autocapitalize="words"' : 'type="email" inputmode="email" autocapitalize="off"') + ' value="' + esc(LS.get(team ? 'lastName' : 'lastEmail') || '') + '"></div>' +
      '<div class="field"><label id="l2">' + (team ? 'PIN (same as the dock app)' : 'Password') + '</label><input class="input" id="p" type="password" autocomplete="current-password"' + (team ? ' inputmode="numeric"' : '') + '></div>' +
      '<button class="btn btn-red btn-block" type="submit">Sign in</button></form>' +
      '<div class="hint" style="margin-top:14px;text-align:center">Need a login or forgot your password? Call the LWH dock at <a href="tel:+14796510823">479-651-0823</a>.</div></div></div>';
    $$('.seg button').forEach((b) => b.onclick = () => { LS.set('mode', b.dataset.m === 't' ? 'team' : 'customer'); vLogin(); });
    if (!$('#u').value) $('#u').focus(); else $('#p').focus();
    $('#lf').onsubmit = async (e) => {
      e.preventDefault();
      const u = $('#u').value.trim(), p = $('#p').value;
      if (!u || !p) return;
      busy(true, 'Signing in…');
      try {
        const r = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(team ? { action: 'team_login', name: u, pin: p } : { action: 'login', email: u, password: p }) }).then((x) => x.json());
        if (!r.ok) { $('#lErr').innerHTML = '<div class="err-box">' + esc(r.message || 'Could not sign in.') + '</div>'; return; }
        LS.set(team ? 'lastName' : 'lastEmail', u);
        S.token = r.token; LS.set('token', r.token);
        S.me = { kind: r.kind, name: r.name, company: r.company, role: r.role, must_change: r.must_change };
        if (window.lwhTrack) window.lwhTrack('sign_in');
        const after = SS.get('after'); SS.set('after', null);
        go(r.must_change ? '#/password' : (after && after !== '#/login' ? after : '#/'));
      } catch (err) { $('#lErr').innerHTML = '<div class="err-box">No connection. Check your signal and try again.</div>'; }
      finally { busy(false); }
    };
  }

  function vPassword() {
    if (S.me.kind !== 'customer') return go('#/');
    app().innerHTML = '<div class="login-card"><div class="card-body"><h1>' + (S.me.must_change ? 'Set your password' : 'Change password') + '</h1>' +
      (S.me.must_change ? '<div class="hint" style="margin:0 0 14px">You signed in with a starting password. Pick your own to continue.</div>' : '') +
      '<form id="pf"><div id="pErr"></div><div class="field"><label>Current password</label><input class="input" id="o" type="password" autocomplete="current-password"></div>' +
      '<div class="field"><label>New password (8+ characters)</label><input class="input" id="n1" type="password" autocomplete="new-password"></div>' +
      '<div class="field"><label>New password again</label><input class="input" id="n2" type="password" autocomplete="new-password"></div>' +
      '<button class="btn btn-red btn-block" type="submit">Save password</button></form></div></div>';
    $('#pf').onsubmit = async (e) => {
      e.preventDefault();
      const err = (m) => { $('#pErr').innerHTML = '<div class="err-box">' + esc(m) + '</div>'; };
      if ($('#n1').value !== $('#n2').value) return err('The new passwords don\'t match.');
      if ($('#n1').value.length < 8) return err('New password needs at least 8 characters.');
      busy(true, 'Saving…');
      try { const r = await api('change_pw', { old: $('#o').value, new: $('#n1').value }); if (!r.ok) return err(r.message); S.me.must_change = false; toast('Password saved.'); go('#/'); }
      catch (x) { quiet(x); } finally { busy(false); }
    };
  }

  // ---------- search ----------
  function defaultFilters() { return { range: '30', from: addDays(today(), -29), to: today(), dir: '', q: '', damage: false }; }
  function vSearch() {
    S.f = S.f || SS.get('f') || defaultFilters();
    const f = S.f;
    app().innerHTML = '<form class="filters" id="ff"><div class="f-row">' +
      '<div class="field q"><label>Search</label><input class="input" id="fq" type="search" placeholder="PO / BOL, conf #, trailer #, seal #, carrier, model…" value="' + esc(f.q) + '"></div>' +
      '<div class="field"><label>From</label><input class="input" id="ffrom" type="date" value="' + esc(f.from) + '"></div>' +
      '<div class="field"><label>To</label><input class="input" id="fto" type="date" value="' + esc(f.to) + '"></div>' +
      '<div class="field"><label>Direction</label><select class="input" id="fdir"><option value="">Inbound + outbound</option><option value="IN"' + (f.dir === 'IN' ? ' selected' : '') + '>Inbound</option><option value="OUT"' + (f.dir === 'OUT' ? ' selected' : '') + '>Outbound</option></select></div></div>' +
      '<div class="chips">' + RANGES.map((r) => '<button type="button" class="chip' + (f.range === r[0] ? ' on' : '') + '" data-r="' + r[0] + '">' + r[1] + '</button>').join('') +
      '<button type="button" class="chip dmg' + (f.damage ? ' on' : '') + '" id="fdmg">⚠ Damage only</button>' +
      '<button type="submit" class="btn btn-black btn-sm" style="margin-left:auto">Search</button></div></form><div id="res"></div>';
    const read = () => Object.assign(S.f, { q: $('#fq').value.trim(), from: $('#ffrom').value, to: $('#fto').value, dir: $('#fdir').value });
    $('#ff').onsubmit = (e) => { e.preventDefault(); read(); run(); };
    $$('[data-r]').forEach((b) => b.onclick = () => { const r = RANGES.find((x) => x[0] === b.dataset.r); read(); Object.assign(S.f, { range: r[0], from: addDays(today(), -r[2]), to: today() }); vSearch(); });
    $('#ffrom').onchange = $('#fto').onchange = () => { S.f.range = ''; $$('[data-r]').forEach((x) => x.classList.remove('on')); };
    $('#fdmg').onclick = () => { S.f.damage = !S.f.damage; $('#fdmg').classList.toggle('on', S.f.damage); read(); run(); };
    $('#fdir').onchange = () => { read(); run(); };
    if (S.res && S.res.key === JSON.stringify(S.f)) drawResults(); else run();
  }
  async function run(more) {
    const f = S.f; SS.set('f', f);
    const key = JSON.stringify(f);
    if (!more) $('#res').innerHTML = '<div class="empty"><div class="spin dark"></div></div>';
    try {
      const r = await api('search', { filters: Object.assign({}, f, { limit: 60, offset: more ? S.res.items.length : 0 }) });
      if (!r.ok) { $('#res').innerHTML = '<div class="note bad">' + esc(r.message) + '</div>'; return; }
      S.res = more ? Object.assign(S.res, { items: S.res.items.concat(r.items) }) : { key, total: r.total, items: r.items };
      drawResults();
    } catch (e) { quiet(e); }
  }
  function drawResults() {
    const R = S.res, el = $('#res');
    if (!el) return;
    if (!R.items.length) { el.innerHTML = '<div class="card"><div class="empty"><div class="e">📷</div>No loads with photos match. Try a wider date range or a different search.</div></div>'; return; }
    el.innerHTML = '<div class="res-head"><div class="n">' + R.total + ' load' + (R.total === 1 ? '' : 's') + (R.items.length < R.total ? ' · showing ' + R.items.length : '') + '</div>' +
      '<button type="button" class="btn btn-ghost btn-sm" id="zipAll">⬇ Download photos for these ' + Math.min(R.items.length, 50) + ' loads (zip)</button></div>' +
      '<div class="loads">' + R.items.map(card).join('') + '</div>' +
      (R.items.length < R.total ? '<div class="more"><button type="button" class="btn btn-ghost" id="moreBtn">Show more</button></div>' : '');
    $$('.ld').forEach((b) => b.onclick = () => go('#/load/' + b.dataset.id));
    const m = $('#moreBtn'); if (m) m.onclick = () => { m.disabled = true; run(true); };
    $('#zipAll').onclick = () => zipMany(R.items.slice(0, 50));
  }
  function card(a) {
    const th = a.thumbs || [];
    return '<button type="button" class="ld ' + a.direction + (a.damage ? ' dmg' : '') + '" data-id="' + a.id + '"><div class="top">' +
      '<div class="l1"><span class="when">' + esc(fmtD(a.local_date)) + ' · ' + fmtT(a.local_time) + '</span><span class="dir ' + a.direction + '">' + (a.direction === 'IN' ? 'INBOUND' : 'OUTBOUND') + '</span></div>' +
      '<div class="po">PO/BOL ' + esc(a.ref_no) + '</div>' +
      '<div class="meta">' + esc(a.carrier) + (a.trailer_no ? ' · Trailer ' + esc(a.trailer_no) : '') + (a.seal_no ? ' · Seal ' + esc(a.seal_no) : '') + '</div>' +
      (a.ship && a.ship.length ? '<div class="meta">' + esc(a.ship.map((s) => s.model + ' × ' + s.qty).join(', ')) + '</div>' : '') + '</div>' +
      '<div class="thumbs">' + [0, 1, 2, 3].map((i) => th[i] ? '<img src="' + esc(th[i]) + '" alt="" loading="lazy">' : '<span></span>').join('') + '</div>' +
      '<div class="foot"><span class="badge">📷 ' + a.photos + '</span>' + (a.damage ? '<span class="badge dmg">DAMAGE</span>' : '') + '<span style="margin-left:auto">Conf # ' + esc(a.conf_no) + '</span></div></button>';
  }

  // ---------- one load ----------
  async function getLoad(id, fresh) {
    const c = S.loadCache[id];
    if (c && !fresh && Date.now() - c.at < 90 * 60 * 1000) return c.r;   // signed links last 2 hours
    const r = await api('load', { id });
    if (r.ok) S.loadCache[id] = { at: Date.now(), r };
    return r;
  }
  async function vLoad(id) {
    app().innerHTML = '<div class="empty"><div class="spin dark"></div></div>';
    let r;
    try { r = await getLoad(id); } catch (e) { return quiet(e); }
    if (!r.ok) { app().innerHTML = '<button class="back" id="bk">← Back to search</button><div class="card"><div class="empty">' + esc(r.message) + '</div></div>'; $('#bk').onclick = () => go('#/'); return; }
    const a = r.load, P = r.photos, dmg = P.filter((p) => p.kind === 'damage');
    const fact = (k, v) => '<div><span>' + esc(k) + '</span><b>' + (v ? esc(v) : '—') + '</b></div>';
    const groups = KIND_ORDER.map((k) => [k, P.filter((p) => p.kind === k)]).filter((g) => g[1].length);
    app().innerHTML = '<button class="back" id="bk">← Back to search</button>' +
      '<div class="load-head"><div><div><span class="dir ' + a.direction + '">' + (a.direction === 'IN' ? 'INBOUND' : 'OUTBOUND') + '</span></div><h1>PO/BOL ' + esc(a.ref_no) + '</h1>' +
      '<div class="sub">' + esc(fmtD(a.local_date)) + ' · ' + fmtT(a.local_time) + ' · Conf # ' + esc(a.conf_no) + ' · ' + P.length + ' photo' + (P.length === 1 ? '' : 's') + '</div></div>' +
      '<div class="btn-row"><button class="btn btn-red btn-sm" id="zipBtn" type="button">⬇ Download all (zip)</button><button class="btn btn-ghost btn-sm" id="prBtn" type="button">Print / save PDF</button><button class="btn btn-ghost btn-sm" id="lnBtn" type="button">Copy link</button></div></div>' +
      (dmg.length ? '<div class="dmg-flag">⚠ Damage noted — ' + dmg.length + ' damage photo' + (dmg.length === 1 ? '' : 's') + (dmg.some((p) => p.note) ? ': ' + esc(dmg.map((p) => p.note).filter(Boolean).join('; ')) : '') + '</div>' : '') +
      '<div class="facts">' + fact('Carrier', a.carrier + (a.scac ? ' (' + a.scac + ')' : '')) + fact('Trailer', [a.trailer_type, a.trailer_no ? '#' + a.trailer_no : ''].filter(Boolean).join(' ')) +
      fact('Seal #', a.seal_no) + fact('Dock door', a.door) + fact('Checked in', fmtStamp(a.arrived_at)) + fact('Done', fmtStamp(a.done_at)) +
      fact('Shipment', (a.ship || []).map((s) => s.model + ' × ' + s.qty).join(', ')) + fact('Origin', [...new Set((a.ship || []).map((s) => s.origin).filter(Boolean))].join(', ')) + '</div>' +
      groups.map((g) => '<div class="grp"><h3>' + esc(kindName(g[0], a.direction)) + ' (' + g[1].length + ')</h3><div class="pgrid">' + g[1].map((p) =>
        '<figure class="pf' + (p.kind === 'damage' ? ' dmg' : '') + '" data-p="' + p.id + '">' + (p.thumb ? '<img src="' + esc(p.thumb) + '" alt="' + esc(kindName(p.kind, a.direction)) + '" loading="lazy">' : '<div class="arch">Archived — ask LWH for this photo</div>') +
        '<figcaption>' + esc(fmtStamp(p.taken_at)) + (p.note ? '<br><i>' + esc(p.note) + '</i>' : '') + '</figcaption></figure>').join('') + '</div></div>').join('');
    $('#bk').onclick = () => (history.length > 1 ? history.back() : go('#/'));
    const ordered = groups.flatMap((g) => g[1]);
    $$('.pf').forEach((f) => f.onclick = () => lightbox(a, ordered, ordered.findIndex((p) => p.id === +f.dataset.p)));
    $('#zipBtn').onclick = () => zipOne(a, P);
    $('#prBtn').onclick = () => printLoad(a, ordered);
    $('#lnBtn').onclick = async () => {
      const url = location.origin + location.pathname + '#/load/' + a.id;
      try { await navigator.clipboard.writeText(url); toast('Link copied. Anyone opening it has to sign in.'); } catch (e) { prompt('Copy this link:', url); }
    };
  }

  function lightbox(a, list, i) {
    const lb = $('#lightbox');
    const show = () => {
      const p = list[i];
      lb.innerHTML = '<div class="bar"><span>' + esc(kindName(p.kind, a.direction)) + ' · ' + (i + 1) + ' of ' + list.length + '</span><span class="btn-row">' +
        (p.url ? '<a class="btn btn-ghost" id="lbDl" href="' + esc(p.url) + '" target="_blank" rel="noopener">Open full size</a>' : '') + '<button class="btn btn-ghost" id="lbX" type="button">Close ✕</button></span></div>' +
        '<div class="stage">' + (i > 0 ? '<button class="nav-b prev" type="button" aria-label="Previous">‹</button>' : '') + '<img src="' + esc(p.url || p.thumb || '') + '" alt="">' +
        (i < list.length - 1 ? '<button class="nav-b next" type="button" aria-label="Next">›</button>' : '') + '</div>' +
        '<div class="cap">' + esc(fmtStamp(p.taken_at)) + (p.note ? ' · ' + esc(p.note) : '') + '</div>';
      $('#lbX', lb).onclick = close;
      const pv = $('.prev', lb), nx = $('.next', lb);
      if (pv) pv.onclick = () => { i--; show(); };
      if (nx) nx.onclick = () => { i++; show(); };
      const dl = $('#lbDl', lb); if (dl) dl.onclick = () => logAct('photo', a.id, { photo: p.id });
    };
    const key = (e) => { if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft' && i > 0) { i--; show(); } else if (e.key === 'ArrowRight' && i < list.length - 1) { i++; show(); } };
    let sx = null;
    lb.ontouchstart = (e) => { sx = e.touches[0].clientX; };
    lb.ontouchend = (e) => { if (sx == null) return; const dx = e.changedTouches[0].clientX - sx; sx = null; if (dx > 60 && i > 0) { i--; show(); } else if (dx < -60 && i < list.length - 1) { i++; show(); } };
    function close() { lb.hidden = true; lb.innerHTML = ''; document.removeEventListener('keydown', key); document.body.style.overflow = ''; }
    document.addEventListener('keydown', key);
    document.body.style.overflow = 'hidden';
    lb.hidden = false; show();
  }

  // ---------- downloads ----------
  const logAct = (what, appt_id, detail) => api('log', { what, appt_id, detail }).catch(() => {});
  const safe = (s) => String(s || '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  const loadName = (a) => safe(a.local_date + '_' + a.direction + '_PO-' + a.ref_no + (a.trailer_no ? '_TRL-' + a.trailer_no : '') + '_' + a.conf_no);
  function saveBlob(blob, name) {
    const u = URL.createObjectURL(blob), x = document.createElement('a');
    x.href = u; x.download = name; document.body.appendChild(x); x.click(); x.remove();
    setTimeout(() => URL.revokeObjectURL(u), 30000);
  }
  async function addLoadToZip(folder, a, photos, tick) {
    const n = {}; let missing = 0;
    for (const p of photos) {
      if (!p.url) { missing++; tick(); continue; }
      n[p.kind] = (n[p.kind] || 0) + 1;
      const name = String(KIND_ORDER.indexOf(p.kind) + 1) + '-' + p.kind + '_' + String(n[p.kind]).padStart(2, '0') + '_' + hhmm(p.taken_at) + '.jpg';
      const res = await fetch(p.url);
      if (!res.ok) throw new Error('A photo could not be downloaded. Try again.');
      folder.file(name, await res.blob());
      tick();
    }
    folder.file('_load-info.txt', [
      'Logistics Warehouse · dock photo record', '',
      (a.direction === 'IN' ? 'Inbound' : 'Outbound') + ' · ' + fmtD(a.local_date) + ' ' + fmtT(a.local_time),
      'PO/BOL: ' + a.ref_no, 'Conf #: ' + a.conf_no, 'Carrier: ' + a.carrier + (a.scac ? ' (' + a.scac + ')' : ''),
      'Trailer: ' + [a.trailer_type, a.trailer_no].filter(Boolean).join(' #'), 'Seal #: ' + (a.seal_no || '—'), 'Door: ' + (a.door || '—'),
      'Checked in: ' + (fmtStamp(a.arrived_at) || '—'), 'Done: ' + (fmtStamp(a.done_at) || '—'),
      (a.ship || []).length ? 'Shipment: ' + a.ship.map((s) => s.model + ' x ' + s.qty).join(', ') : '', '',
      'Photos:', ...photos.map((p) => '- ' + kindName(p.kind, a.direction) + ' · ' + fmtStamp(p.taken_at) + (p.note ? ' · ' + p.note : '') + (p.url ? '' : ' (archived — ask LWH)')),
    ].filter((x) => x !== null).join('\r\n'));
    return missing;
  }
  async function zipOne(a, photos) {
    if (!window.JSZip) return toast('Still loading — try again in a second.', true);
    let done = 0; const tick = () => busy(true, 'Downloading ' + (++done) + ' of ' + photos.length + '…');
    busy(true, 'Downloading…');
    try {
      const fresh = await getLoad(a.id);   // re-signs if the links are getting old
      const z = new JSZip(), name = loadName(a);
      const missing = await addLoadToZip(z.folder(name), a, (fresh.photos || photos), tick);
      busy(true, 'Making zip…');
      saveBlob(await z.generateAsync({ type: 'blob' }), name + '.zip');
      logAct('zip', a.id, { photos: photos.length });
      if (missing) toast(missing + ' archived photo(s) not included — ask LWH for those.', true);
    } catch (e) { quiet(e); } finally { busy(false); }
  }
  async function zipMany(items) {
    if (!window.JSZip) return toast('Still loading — try again in a second.', true);
    const total = items.reduce((s, x) => s + (x.photos || 0), 0);
    if (!confirm('Download ' + total + ' photos from ' + items.length + ' loads as one zip?\n\nOne folder per load. This can take a minute on a slow connection.')) return;
    let done = 0, missing = 0; const tick = () => busy(true, 'Downloading ' + (++done) + ' of ' + total + ' photos…');
    busy(true, 'Getting loads…');
    try {
      const z = new JSZip();
      for (const it of items) {
        const r = await getLoad(it.id);
        if (!r.ok) continue;
        missing += await addLoadToZip(z.folder(loadName(r.load)), r.load, r.photos, tick);
      }
      busy(true, 'Making zip…');
      const f = S.f || {};
      saveBlob(await z.generateAsync({ type: 'blob' }), safe('LWH-load-photos_' + f.from + '_to_' + f.to) + '.zip');
      logAct('zip_many', null, { loads: items.length, photos: total, from: f.from, to: f.to, q: f.q || '' });
      if (missing) toast(missing + ' archived photo(s) not included — ask LWH for those.', true);
    } catch (e) { quiet(e); } finally { busy(false); }
  }

  function printLoad(a, photos) {
    const w = window.open('', '_blank');
    if (!w) return toast('Allow pop-ups for this site to print.', true);
    const kv = (k, v) => '<div><span>' + esc(k) + '</span>' + esc(v || '—') + '</div>';
    const dmg = photos.filter((p) => p.kind === 'damage');
    w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Photo record ' + esc(a.conf_no) + ' · PO ' + esc(a.ref_no) + '</title><style>' +
      '@page{size:letter portrait;margin:0.4in}*{box-sizing:border-box}body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      'header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:4px solid #3CAF96;padding-bottom:6px;margin-bottom:10px}' +
      '.t1{font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#0D2E4A;font-weight:bold}.t2{font-size:22px;font-weight:bold;color:#0D2E4A}.r{text-align:right;font-size:11px;color:#444}' +
      '.kv{display:grid;grid-template-columns:repeat(3,1fr);gap:6px 14px;font-size:12px;margin-bottom:12px}.kv span{display:block;color:#666;font-size:10px;text-transform:uppercase;letter-spacing:.4px}' +
      '.dmg-flag{background:#fde7ea;color:#9E0E26;border:1px solid #9E0E26;padding:6px 10px;font-weight:bold;font-size:12px;margin-bottom:10px}' +
      '.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}figure{margin:0;break-inside:avoid;page-break-inside:avoid;border:1px solid #ccc;padding:6px}figure.dmg{border:2px solid #9E0E26}' +
      'img{width:100%;height:3.3in;object-fit:contain;background:#f2f2f2;display:block}figcaption{font-size:11px;margin-top:4px}' +
      'footer{margin-top:12px;font-size:10px;color:#555;border-top:1px solid #ccc;padding-top:6px}' +
      '.bar{position:sticky;top:0;background:#0D2E4A;color:#fff;padding:10px;text-align:center;font-size:13px}.bar button{font-size:15px;padding:8px 18px;margin:0 6px;cursor:pointer}' +
      '@media print{.bar{display:none}}@media screen{body{background:#ddd}.pg{background:#fff;width:8.5in;max-width:100%;margin:14px auto;padding:0.4in;box-shadow:0 2px 8px rgba(0,0,0,.2)}}' +
      '</style></head><body><div class="bar"><button onclick="window.print()">Print / Save as PDF</button><button onclick="window.close()">Close</button><div style="margin-top:4px">To save a PDF, choose "Save as PDF" as the printer.</div></div><div class="pg">' +
      '<header><div><div class="t1">Logistics Warehouse · Dock photo record</div><div class="t2">' + (a.direction === 'IN' ? 'Inbound' : 'Outbound') + ' · PO/BOL ' + esc(a.ref_no) + '</div></div>' +
      '<div class="r">Conf # <b>' + esc(a.conf_no) + '</b><br>' + photos.length + ' photos<br>Printed ' + esc(fmtStamp(new Date().toISOString())) + '</div></header>' +
      '<div class="kv">' + kv('Appointment', fmtD(a.local_date) + ' ' + fmtT(a.local_time)) + kv('Carrier', a.carrier + (a.scac ? ' (' + a.scac + ')' : '')) + kv('PO / BOL', a.ref_no) +
      kv('Trailer', [a.trailer_type, a.trailer_no ? '#' + a.trailer_no : ''].filter(Boolean).join(' ')) + kv('Seal #', a.seal_no) + kv('Door', a.door) +
      kv('Checked in', fmtStamp(a.arrived_at)) + kv('Done', fmtStamp(a.done_at)) + kv('Shipment', (a.ship || []).map((s) => s.model + ' × ' + s.qty).join(', ')) + '</div>' +
      (dmg.length ? '<div class="dmg-flag">DAMAGE NOTED — ' + dmg.length + ' damage photo(s), outlined in red below.</div>' : '') +
      '<div class="grid">' + photos.map((p) => '<figure class="' + (p.kind === 'damage' ? 'dmg' : '') + '">' + (p.url || p.thumb ? '<img src="' + esc(p.url || p.thumb) + '" alt="">' : '<div style="height:1in">Archived</div>') +
        '<figcaption><b>' + esc(kindName(p.kind, a.direction)) + '</b> · ' + esc(fmtStamp(p.taken_at)) + (p.note ? '<br>' + esc(p.note) : '') + '</figcaption></figure>').join('') + '</div>' +
      '<footer>Logistics Warehouse, Inc. · 8501 State Hwy 45, Fort Smith, AR · Dock 479-651-0823 · Photos taken by LWH dock staff at check-in / unloading.</footer></div></body></html>');
    w.document.close();
    logAct('print', a.id, { photos: photos.length });
  }

  // ---------- LWH team: activity + customer logins ----------
  const ACT = { login: 'Signed in', search: 'Searched', load: 'Opened load', zip: 'Downloaded zip', zip_many: 'Downloaded multi-load zip', print: 'Printed / PDF', photo: 'Opened full photo' };
  async function vActivity() {
    app().innerHTML = '<div class="card"><div class="card-head"><h2>Who looked at what</h2><span class="hint" style="margin:0">Last 300 actions · customers and LWH team</span></div><div class="card-body flush tscroll" id="act"><div class="empty"><div class="spin dark"></div></div></div></div>';
    try {
      const r = await api('activity'); if (!r.ok) throw new Error(r.message);
      const showCust = LS.get('actCust') !== '0';
      const rows = (r.items || []).filter((x) => !showCust || x.kind === 'customer');
      $('#act').innerHTML = '<div style="padding:10px 14px"><label><input type="checkbox" id="onlyC"' + (showCust ? ' checked' : '') + '> Customers only</label></div>' +
        (rows.length ? '<table class="t"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Load</th></tr></thead><tbody>' + rows.map((x) =>
          '<tr><td>' + esc(fmtStamp(x.at)) + '</td><td>' + esc(x.who) + '<br><span class="hint">' + esc(x.company) + '</span></td><td>' + esc(ACT[x.action] || x.action) +
          (x.action === 'search' && x.detail ? '<br><span class="hint">' + esc([x.detail.q, x.detail.from + ' → ' + x.detail.to, x.detail.damage ? 'damage only' : '', x.detail.found + ' found'].filter(Boolean).join(' · ')) + '</span>' : '') +
          (x.action === 'zip_many' && x.detail ? '<br><span class="hint">' + esc(x.detail.loads + ' loads · ' + x.detail.photos + ' photos') + '</span>' : '') + '</td>' +
          '<td>' + (x.conf_no ? 'PO ' + esc(x.ref_no) + '<br><span class="hint">' + esc(x.conf_no) + '</span>' : '') + '</td></tr>').join('') + '</tbody></table>' : '<div class="empty">Nothing yet.</div>');
      $('#onlyC').onchange = (e) => { LS.set('actCust', e.target.checked ? '1' : '0'); vActivity(); };
    } catch (e) { quiet(e); }
  }

  async function vUsers() {
    app().innerHTML = '<div class="card"><div class="card-head"><h2>Customer logins</h2><button class="btn btn-red btn-sm" id="addU" type="button">+ Add login</button></div>' +
      '<div class="card-body"><div class="hint" style="margin:0 0 12px">ArcBest and CFMOTO people who can search and download load photos. Give each person their own login so you can turn one off when they leave. ' +
      'They sign in at this page with their email and the starting password you set, then pick their own. LWH team members sign in with their dock app name + PIN (no setup needed).</div>' +
      '<div class="tscroll" id="ul"><div class="empty"><div class="spin dark"></div></div></div></div></div>';
    $('#addU').onclick = () => userModal({ company: 'ArcBest', active: true });
    try {
      const r = await api('users'); if (!r.ok) throw new Error(r.message);
      S.users = r.users || [];
      $('#ul').innerHTML = S.users.length ? '<table class="t"><thead><tr><th>Name</th><th>Email</th><th>Company</th><th>Last sign-in</th><th></th></tr></thead><tbody>' + S.users.map((u) =>
        '<tr class="' + (u.active ? '' : 'off') + '"><td>' + esc(u.name) + (u.active ? '' : ' (off)') + '</td><td>' + esc(u.email) + '</td><td>' + esc(u.company) + '</td><td>' +
        (u.last_login ? esc(fmtStamp(u.last_login)) : '<span class="hint">Never</span>') + (u.must_change && u.active ? '<br><span class="hint">Starting password not changed yet</span>' : '') + '</td>' +
        '<td><button class="btn btn-ghost btn-sm" type="button" data-u="' + u.id + '">Edit</button></td></tr>').join('') + '</tbody></table>'
        : '<div class="empty">No customer logins yet. Tap <b>+ Add login</b>.</div>';
      $$('[data-u]').forEach((b) => b.onclick = () => userModal(S.users.find((u) => u.id === +b.dataset.u)));
    } catch (e) { quiet(e); }
  }
  function genPw() {
    const w = ['Dock', 'Trailer', 'Seal', 'Pallet', 'Freight', 'Ramp', 'Forklift', 'Cargo'], n = new Uint32Array(2); crypto.getRandomValues(n);
    return w[n[0] % w.length] + '-' + (1000 + (n[1] % 9000)) + '-' + w[(n[0] >>> 8) % w.length].toLowerCase();
  }
  function userModal(u) {
    const isNew = !u.id;
    const m = modal(isNew ? 'Add customer login' : 'Edit ' + u.name,
      '<div class="row-2"><div class="field"><label>Name</label><input class="input" id="un" value="' + esc(u.name || '') + '"></div>' +
      '<div class="field"><label>Company</label><select class="input" id="uc">' + ['ArcBest', 'CFMOTO'].concat(u.company && !['ArcBest', 'CFMOTO'].includes(u.company) ? [u.company] : []).map((c) => '<option' + (c === u.company ? ' selected' : '') + '>' + esc(c) + '</option>').join('') + '</select></div></div>' +
      '<div class="field"><label>Email (their sign-in)</label><input class="input" id="ue" type="email" value="' + esc(u.email || '') + '" autocapitalize="off"></div>' +
      '<div class="field"><label>' + (isNew ? 'Starting password' : 'Reset password (leave blank to keep theirs)') + '</label><div style="display:flex;gap:8px"><input class="input" id="up" value="' + (isNew ? genPw() : '') + '" autocomplete="off"><button type="button" class="btn btn-ghost btn-sm" id="ug">New</button></div>' +
      '<div class="hint">They\'ll be asked to pick their own password the first time they sign in.</div></div>' +
      (isNew ? '' : '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="ua"' + (u.active ? ' checked' : '') + '> Login is on (uncheck to turn off — signs them out right away)</label>'),
      '<button class="btn btn-ghost" type="button" id="uX">Cancel</button><button class="btn btn-red" type="button" id="uS">Save</button>');
    $('#ug', m.el).onclick = () => { $('#up', m.el).value = genPw(); };
    $('#uX', m.el).onclick = m.close;
    $('#uS', m.el).onclick = async () => {
      const pw = $('#up', m.el).value.trim();
      const body = { id: u.id || null, name: $('#un', m.el).value.trim(), email: $('#ue', m.el).value.trim(), company: $('#uc', m.el).value, password: pw };
      if (!isNew) body.active = $('#ua', m.el).checked;
      busy(true, 'Saving…');
      try {
        const r = await api('user_save', { user: body });
        if (!r.ok) return toast(r.message, true);
        m.close();
        if (pw) shareModal(body.name, body.email, pw); else toast('Saved.');
        vUsers();
      } catch (e) { quiet(e); } finally { busy(false); }
    };
  }
  function shareModal(name, email, pw) {
    const link = location.origin + location.pathname;
    const msg = 'Hi ' + name.split(' ')[0] + ',\n\nYou now have access to Logistics Warehouse load photos (seal, trailer, product and damage photos for every inbound and outbound load).\n\n' +
      'Site: ' + link + '\nEmail: ' + email + '\nStarting password: ' + pw + '\n\nYou\'ll pick your own password the first time you sign in.\n\nLogistics Warehouse dock · 479-651-0823';
    const m = modal('Send this to ' + name, '<div class="hint" style="margin:0 0 8px">Copy and send it to them (email or text). The password is only shown now.</div><textarea class="input" rows="11" id="shT" readonly>' + esc(msg) + '</textarea>',
      '<a class="btn btn-ghost" href="mailto:' + encodeURIComponent(email) + '?subject=' + encodeURIComponent('LWH load photos login') + '&body=' + encodeURIComponent(msg) + '">Open in email</a><button class="btn btn-red" type="button" id="shC">Copy</button>');
    $('#shC', m.el).onclick = async () => { try { await navigator.clipboard.writeText(msg); toast('Copied.'); } catch (e) { $('#shT', m.el).select(); } };
  }

  // ---------- start ----------
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  route();
})();
