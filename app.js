'use strict';
/* ---------- Pure logic (unit-tested) ---------- */
const DEFAULT_TARGET = 1200, APP_VERSION = '1.0.0';
const statusOf = (r, f) => f === r ? 'COMPLETE' : f === 0 ? 'NO STOCK' : 'SHORT';
function validate(r, f) {
  if (!Number.isInteger(r) || r < 1) return 'Requested must be a positive whole number.';
  if (!Number.isInteger(f) || f < 0) return 'Found must be a whole number, zero or more.';
  if (f > r) return 'Found cannot exceed Requested.';
  return '';
}
function validateMissing(r, m) {
  if (!Number.isInteger(r) || r < 1) return 'Requested must be a positive whole number.';
  if (!Number.isInteger(m) || m < 0) return 'Missing must be a whole number, zero or more.';
  if (m > r) return 'Total missing cannot exceed Requested.';
  return '';
}
// Normalise stored orders: new records keep a `missing` list; older records only had `found`.
function norm(o) {
  const m = Array.isArray(o.missing) ? o.missing.slice() : (o.found != null && o.requested > o.found ? [o.requested - o.found] : []);
  const t = m.reduce((x, y) => x + y, 0);
  return Object.assign({}, o, { missing: m, missingTotal: t, found: o.requested - t });
}
function parseWms(raw) {
  const t = String(raw == null ? '' : raw).trim().replace(',', '.');
  if (!t) return { v: null, err: '' };
  if (!/^\d+(\.\d+)?$/.test(t) || Number(t) > 999.99) return { v: null, err: 'WMS performance must be a number from 0 to 999.99, or leave it empty.' };
  return { v: Math.round(Number(t) * 100) / 100, err: '' };
}
const toInt = s => /^\d+$/.test(String(s).trim()) ? parseInt(s, 10) : NaN;
const MIN_SHIFT_SEC = 6 * 3600;
function parseBulk(text) {
  const orders = [], errors = [];
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim(); if (!line) return;
    const p = line.split(/[\s,;]+/).filter(Boolean);
    const r = toInt(p[0]), m = p.length > 1 ? toInt(p[1]) : 0, w = parseWms(p[2]);
    const err = validateMissing(r, m) || w.err || (p.length > 3 ? 'Too many values on one line.' : '');
    if (err) errors.push('Line ' + (i + 1) + ': ' + err); else orders.push({ requested: r, missing: m, wms: w.v });
  });
  return { orders, errors };
}
const cleanStore = s => String(s || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
const normStore = s => { const c = cleanStore(s); return /^\d+$/.test(c) ? String(parseInt(c, 10)) : c; };
const parseStores = text => [...new Set(String(text || '').split(/[\s,;]+/).map(normStore).filter(Boolean))];
const isRestricted = (store, list) => !!store && (list || []).includes(normStore(store));
function splitLine(line, delim) {
  if (delim === ' ') return line.trim().split(/\s+/);
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === delim) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out.map(s => s.trim());
}
const stamp = s => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s || '') ? new Date(s.replace(' ', 'T')).getTime() : null;
// Reads a CSV/text file: either an orders CSV exported by this app (with a header row) or plain lines "requested missing wms store".
function parseImport(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map((l, i) => ({ l, n: i + 1 })).filter(x => x.l.trim());
  if (!lines.length) return { rows: [], errors: ['The file is empty.'], hasDates: false };
  if (lines.length > 5001) return { rows: [], errors: ['The file has too many rows (limit 5000).'], hasDates: false };
  const first = lines[0].l, best = [',', ';', '\t'].map(d => [d, first.split(d).length - 1]).sort((a, b) => b[1] - a[1])[0];
  const delim = best[1] > 0 ? best[0] : ' ';
  const cells = lines.map(x => splitLine(x.l, delim));
  const hdr = cells[0].map(x => x.toLowerCase()), isHdr = hdr.some(x => x.includes('request'));
  const rows = [], errors = []; let hasDates = false;
  const at = (...names) => { for (const n of names) { const i = hdr.findIndex(x => x === n); if (i >= 0) return i; } return -1; };
  if (isHdr) {
    const ix = { d: at('date'), r: at('requested'), t: at('total missing', 'missing'), e: at('missing entries'), w: hdr.findIndex(x => x.includes('wms')), s: at('store'), nf: hdr.findIndex(x => x.includes('four-sided')), cg: hdr.findIndex(x => x.includes('cage checked')), st: at('started'), co: at('completed') };
    if (ix.r < 0) return { rows: [], errors: ['The file has no "Requested" column.'], hasDates: false };
    cells.slice(1).forEach((c, k) => {
      const line = lines[k + 1].n, g = i => i >= 0 ? (c[i] || '') : '';
      const r = toInt(g(ix.r));
      let list = [], total = 0;
      if (ix.e >= 0 && g(ix.e)) list = g(ix.e).split('+').map(toInt);
      if (ix.t >= 0 && g(ix.t) !== '') total = toInt(g(ix.t));
      else if (list.length) total = list.reduce((x, y) => x + y, 0);
      if (!(list.length && list.every(n => n > 0) && list.reduce((x, y) => x + y, 0) === total)) list = total > 0 ? [total] : [];
      const w = parseWms(g(ix.w)), date = g(ix.d);
      const err = validateMissing(r, total) || w.err || (date && !/^\d{4}-\d{2}-\d{2}$/.test(date) ? 'Date must look like 2026-12-14.' : '');
      if (err) { errors.push('Line ' + line + ': ' + err); return; }
      if (date) hasDates = true;
      rows.push({ line, date: date || null, requested: r, total, list, wms: w.v, store: cleanStore(g(ix.s)), noFour: /^y/i.test(g(ix.nf)), cageOk: /^y/i.test(g(ix.cg)), startedAt: stamp(g(ix.st)), completedAt: stamp(g(ix.co)) });
    });
  } else {
    cells.forEach((p, k) => {
      const line = lines[k].n, r = toInt(p[0]), total = p.length > 1 ? toInt(p[1]) : 0, w = parseWms(p[2]);
      const err = validateMissing(r, total) || w.err || (p.length > 4 ? 'Too many values on one line.' : '');
      if (err) { errors.push('Line ' + line + ': ' + err); return; }
      rows.push({ line, date: null, requested: r, total, list: total > 0 ? [total] : [], wms: w.v, store: cleanStore(p[3]), noFour: false, cageOk: false, startedAt: null, completedAt: null });
    });
  }
  return { rows, errors, hasDates };
}
const secOf = t => { if (!t) return null; const [h, m, s] = t.split(':').map(Number); return h * 3600 + m * 60 + (s || 0); };
const span = (s, e) => (((e - s) % 86400) + 86400) % 86400;
const LIVE_MAX_MS = 14 * 3600 * 1000;
function startMs(d) {
  if (!d || !d.start) return null;
  const ms = new Date(d.date + 'T' + (d.start.length === 5 ? d.start + ':00' : d.start)).getTime();
  return isNaN(ms) ? null : ms;
}
// A shift is "running" when it has a start, no finish, began no more than 14 h ago and not in the future.
function isLive(d, nowMs) {
  const n = nowMs == null ? Date.now() : nowMs, s = startMs(d);
  return !!s && !d.end && n - s < LIVE_MAX_MS && n - s > -120000;
}
function breakSecs(d, nowSec) {
  if (!d) return 0;
  let t = (d.brk || 0) * 60;
  for (const b of d.breaks || []) {
    const s = secOf(b.s), e = secOf(b.e);
    if (s == null) continue;
    if (e != null) t += span(s, e); else if (nowSec != null) t += span(s, nowSec);
  }
  return t;
}
function downtimeSecs(d, nowSec) {
  if (!d) return 0;
  let t = 0;
  for (const x of d.downtimes || []) {
    const s = secOf(x.s), e = secOf(x.e);
    if (s == null) continue;
    if (e != null) t += span(s, e); else if (nowSec != null) t += span(s, nowSec);
  }
  return t;
}
function workSecs(d, nowSec) {
  if (!d) return null;
  const st = secOf(d.start); if (st == null) return null;
  let en = secOf(d.end); if (en == null) en = nowSec; if (en == null) return null;
  return span(st, en) - breakSecs(d, nowSec) - downtimeSecs(d, nowSec);
}
function durOf(o) { return o.startedAt && o.completedAt ? Math.max(0, Math.round((o.completedAt - o.startedAt) / 1000)) : null; }
function fmtDur(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60, p = x => String(x).padStart(2, '0');
  return h ? h + ':' + p(m) + ':' + p(s) : p(m) + ':' + p(s);
}
function stats(os, d, nowSec) {
  const s = { n: os.length, req: 0, picked: 0, short: 0, complete: 0, shortN: 0, noStock: 0 };
  for (const o of os) {
    s.req += o.requested; s.picked += o.found; s.short += o.requested - o.found;
    const st = statusOf(o.requested, o.found);
    if (st === 'COMPLETE') s.complete++; else if (st === 'SHORT') s.shortN++; else s.noStock++;
  }
  s.timed = 0; s.timeTotal = 0;
  for (const o of os) { const du = durOf(o); if (du != null) { s.timeTotal += du; s.timed++; } }
  s.avgTime = s.timed ? s.timeTotal / s.timed : null;
  s.target = (d && d.target) || DEFAULT_TARGET;
  s.remaining = Math.max(0, s.target - s.picked);
  s.targetPct = s.picked / s.target * 100;
  s.prod = s.req ? s.picked / s.req * 100 : 0;       // picked as % of requested
  const ws = workSecs(d, nowSec), hrs = ws != null && ws > 0 ? ws / 3600 : null;
  s.breakSec = breakSecs(d, nowSec); s.downtimeSec = downtimeSecs(d, nowSec);
  s.hours = hrs; s.pph = hrs ? s.picked / hrs : null;
  return s;
}
function weekStart(date) {
  const d = new Date(date + 'T00:00:00'); const k = (d.getDay() + 6) % 7; d.setDate(d.getDate() - k);
  return ymd(d);
}
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const fmtDate = (s, long) => new Date(s + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: long ? 'numeric' : undefined });
const n0 = x => Math.round(x).toLocaleString('en-GB');
const csvCell = v => /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
function wmsLine(os) {
  const w = os.filter(o => o.wmsPerf != null).map(o => o.wmsPerf);
  return w.length ? ['WMS performance (as entered): ' + (w.reduce((x, y) => x + y, 0) / w.length).toFixed(1) + '% average over ' + w.length + ' order' + (w.length > 1 ? 's' : '')] : [];
}
const fmtMin = sec => { const m = Math.floor(sec / 60), s = sec % 60; return m ? m + ' min' + (s ? ' ' + s + ' s' : '') : s + ' s'; };
function dailyReport(date, os, d, nowSec) {
  const s = stats(os, d, nowSec), t = x => x ? x.slice(0, 5) : null, L = [];
  L.push('Picking report - ' + fmtDate(date, true), '',
    `Orders: ${s.n} (Complete ${s.complete}, Short ${s.shortN}, No stock ${s.noStock})`,
    `Requested: ${n0(s.req)}`, `Picked: ${n0(s.picked)}`, `Shortage: ${n0(s.short)}`,
    `Target: ${n0(s.target)} (${s.targetPct.toFixed(1)}% done, ${n0(s.remaining)} remaining)`,
    `Pick rate: ${s.prod.toFixed(1)}% of requested`, '',
    'Shift start: ' + (t(d && d.start) || 'not recorded'),
    'Shift end: ' + (t(d && d.end) || (d && d.start ? 'in progress' : 'not recorded')),
    s.hours ? `Working time: ${s.hours.toFixed(2)} h, ${s.pph.toFixed(1)} pieces/hour` : 'Working time: not entered');
  const bl = (d && d.breaks) || [];
  if (bl.length || (d && d.brk)) {
    L.push('', 'Breaks:');
    bl.forEach((b, i) => {
      const sec = b.e ? span(secOf(b.s), secOf(b.e)) : nowSec != null ? span(secOf(b.s), nowSec) : null;
      L.push(`  Break ${i + 1}: ${t(b.s)} - ${b.e ? t(b.e) : 'in progress'}${sec != null ? ' (' + fmtMin(sec) + ')' : ''}`);
    });
    if (d.brk) L.push(`  Earlier manual break: ${d.brk} min`);
    L.push('Total break time: ' + fmtMin(s.breakSec));
  } else L.push('', 'Breaks: none recorded');
  const dl = (d && d.downtimes) || [];
  if (dl.length) {
    L.push('', 'Downtime:');
    dl.forEach((x, i) => {
      const sec = x.e ? span(secOf(x.s), secOf(x.e)) : nowSec != null ? span(secOf(x.s), nowSec) : null;
      L.push(`  Downtime ${i + 1}${x.reason ? ' - ' + x.reason : ''}: ${t(x.s)} - ${x.e ? t(x.e) : 'in progress'}${sec != null ? ' (' + fmtMin(sec) + ')' : ''}`);
    });
    L.push('Total downtime: ' + fmtMin(s.downtimeSec));
  } else L.push('', 'Downtime: none recorded');
  const rs = os.filter(o => o.noFour), extra = (s.avgTime != null ? ['Average time per order: ' + fmtDur(Math.round(s.avgTime))] : []).concat(wmsLine(os)).concat(rs.length ? ['Orders for stores without four-sided cages: ' + rs.length + ' (cage confirmed on ' + rs.filter(o => o.cageOk).length + ')'] : []);
  if (extra.length) L.push('', ...extra);
  return L.join('\n');
}
if (typeof module !== 'undefined') module.exports = { cleanStore, normStore, parseStores, isRestricted, parseImport, parseBulk, MIN_SHIFT_SEC, isLive, startMs, parseWms, secOf, span, breakSecs, downtimeSecs, workSecs, durOf, fmtDur, validateMissing, norm, statusOf, validate, toInt, stats, weekStart, dailyReport, csvCell };

/* ---------- Storage (IndexedDB) ---------- */
let db, cur = null, runDate = null, defNoFour = [];
const openDB = () => new Promise((res, rej) => {
  const r = indexedDB.open('pick-tracker', 1);
  r.onupgradeneeded = () => {
    const d = r.result;
    d.createObjectStore('orders', { keyPath: 'id', autoIncrement: true }).createIndex('date', 'date');
    d.createObjectStore('days', { keyPath: 'date' });
    d.createObjectStore('meta', { keyPath: 'k' });
  };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const q = (store, mode, fn) => new Promise((res, rej) => {
  const t = db.transaction(store, mode), req = fn(t.objectStore(store));
  t.oncomplete = () => res(req && req.result); t.onerror = t.onabort = () => rej(t.error);
});

/* ---------- UI ---------- */
let date, orders = [], day, editing = null, defTarget = DEFAULT_TARGET;
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 1800); }

async function load() {
  orders = ((await q('orders', 'readonly', s => s.index('date').getAll(date))) || []).map(norm);
  day = (await q('days', 'readonly', s => s.get(date))) || { date, target: defTarget, start: '', end: '', brk: 0, breaks: [], downtimes: [], noFour: defNoFour.slice() };
  $('#date').value = date;
  day.breaks = day.breaks || []; day.downtimes = day.downtimes || []; day.noFour = day.noFour || []; renderShift();
  render(); renderCur();
}
function render() {
  const s = stats(orders, day, liveSec());
  const cell = (v, l) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`;
  $('#hero').innerHTML = '<div class="hero"><div class="grid3">' + cell(n0(s.picked), 'Picked') + cell(n0(s.target), 'Daily target') + cell(n0(s.remaining), 'Remaining') +
    '</div><div class="bar"><div style="width:' + Math.min(100, s.targetPct) + '%"></div></div><div class="pct">' + s.targetPct.toFixed(1) + '% of target</div></div>';
  $('#stats').innerHTML = '<div class="grid">' +
    cell(s.n, 'Orders') + cell(n0(s.req), 'Requested') + cell(n0(s.short), 'Shortage') + cell(s.prod.toFixed(1) + '%', 'Pick rate') +
    cell(s.pph == null ? '-' : s.pph.toFixed(1), 'Pieces / hour') + cell(s.avgTime == null ? '-' : fmtDur(Math.round(s.avgTime)), 'Avg time / order') + '</div>';
  $('#count').textContent = String(s.n); $('#heroChip').textContent = n0(s.picked) + ' / ' + n0(s.target); $('#repDate').textContent = fmtDate(date);
  $('#list').innerHTML = orders.length ? orders.map((o, i) => ({ o, i })).reverse().map(({ o, i }) => {
    const st = statusOf(o.requested, o.found);
    const du = durOf(o);
    return `<li class="o ${st.replace(' ', '')}"><div class="oh"><span class="num">#${i + 1}</span>${o.manual ? '<span class="tag">Added manually</span>' : o.imported ? '<span class="tag">Imported</span>' : ''}${o.store ? '<span class="tag">Store ' + esc(o.store) + '</span>' : ''}${o.noFour ? '<span class="tag cage">No 4-sided cages' + (o.cageOk ? ' &#10003;' : '') + '</span>' : ''}${du != null ? '<span class="dur">Duration ' + fmtDur(du) + '</span>' : ''}<span class="pill">${st}</span></div>
      ${o.startedAt ? '<div class="order-times">Started ' + esc(fmtOrderTime(o.startedAt)) + (o.completedAt ? ' · Finished ' + esc(fmtOrderTime(o.completedAt)) : '') + '</div>' : ''}
      <div class="om"><span>Requested <b>${o.requested}</b></span><span>Missing <b>${o.missingTotal}</b></span><span>Picked <b>${o.found}</b></span>${o.wmsPerf != null ? '<span>WMS <b>' + o.wmsPerf + '%</b></span>' : ''}</div>
      ${o.missing.length > 1 ? '<div class="note">Missing entries: ' + o.missing.join(' + ') + '</div>' : ''}
      <div class="acts"><button data-edit="${o.id}">Edit</button><button class="del" data-del="${o.id}">Delete</button></div></li>`;
  }).join('') : '<li class="empty">No orders yet for this day. Enter the first one above.</li>';
  $('#report').value = dailyReport(date, orders, day, liveSec());
  $('#report').rows = Math.min(32, $('#report').value.split('\n').length + 1);
  renderReportView(s);
}
async function persistDay() {
  day.date = date; defTarget = day.target;
  await q('days', 'readwrite', s => s.put(day));
  await q('meta', 'readwrite', s => s.put({ k: 'target', v: defTarget }));
  await refreshRun();
  render(); renderShift(); renderCur();
}
async function saveFields() {
  day.target = Math.max(1, parseInt($('#target').value, 10) || DEFAULT_TARGET);
  const st = $('#start').value, en = $('#end').value;
  const ns = st !== (day.start || '').slice(0, 5) ? st : day.start, ne = en !== (day.end || '').slice(0, 5) ? en : day.end;
  if ((ns !== day.start || ne !== day.end) && ns && ne && span(secOf(ns), secOf(ne)) < MIN_SHIFT_SEC) {
    toast('A shift must be at least 6 hours'); await persistDay(); return;
  }
  day.start = ns; day.end = ne; await persistDay();
}
const nowStr = () => new Date().toTimeString().slice(0, 8);
const nowSec = () => secOf(nowStr());
const liveSec = () => isLive(day) ? nowSec() : null;
const fmtHM = sec => Math.floor(sec / 3600) + 'h ' + String(Math.floor(sec % 3600 / 60)).padStart(2, '0') + 'm';
const openBreak = () => { const b = day.breaks[day.breaks.length - 1]; return b && !b.e ? b : null; };
const openDowntime = () => { const d = day.downtimes[day.downtimes.length - 1]; return d && !d.e ? d : null; };
const fmtOrderTime = ms => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
function renderShift() {
  $('#target').value = day.target; $('#start').value = day.start ? day.start.slice(0, 5) : ''; $('#end').value = day.end ? day.end.slice(0, 5) : '';
  $('#noFour').value = (day.noFour || []).join(', '); updateStoreWarn();
  const ob = openBreak(), od = openDowntime(), bb = $('#breakBtn'), dbb = $('#downtimeBtn');
  bb.textContent = ob ? 'End break' : 'Start break'; bb.classList.toggle('on', !!ob);
  dbb.textContent = od ? 'End downtime' : 'Start downtime'; dbb.classList.toggle('on', !!od);
  shiftControls();
  let html = day.breaks.map((x, i) => {
    const open = !x.e;
    return `<li><span class="bn">Break ${i + 1}</span><b class="bd"${open ? ' id="bLive"' : ''}>${open ? '' : fmtMin(span(secOf(x.s), secOf(x.e)))}</b><button class="del" data-bdel="${i}" aria-label="Delete break ${i + 1}">Delete</button>
      <div class="tin"><input type="time" data-bs="${i}" value="${x.s.slice(0, 5)}" aria-label="Break ${i + 1} start">${open ? '<span class="note">in progress</span>' : `<input type="time" data-be="${i}" value="${x.e.slice(0, 5)}" aria-label="Break ${i + 1} end">`}</div></li>`;
  }).join('');
  if (day.brk > 0) html += `<li><span class="bn">Earlier manual break</span><b class="bd">${day.brk} min</b><button class="del" data-bleg="1">Delete</button></li>`;
  $('#breaks').innerHTML = html || '<li class="empty">No breaks recorded.</li>';
  html = day.downtimes.map((x, i) => {
    const open = !x.e;
    return `<li><span class="bn">Downtime ${i + 1}${x.reason ? ': ' + esc(x.reason) : ''}</span><b class="bd"${open ? ' id="dLive"' : ''}>${open ? '' : fmtMin(span(secOf(x.s), secOf(x.e)))}</b><button class="del" data-ddel="${i}" aria-label="Delete downtime ${i + 1}">Delete</button>
      <div class="tin"><input type="time" data-ds="${i}" value="${x.s.slice(0, 5)}" aria-label="Downtime ${i + 1} start">${open ? '<span class="note">in progress</span>' : `<input type="time" data-de="${i}" value="${x.e.slice(0, 5)}" aria-label="Downtime ${i + 1} end">`}<label class="dr">Reason<input type="text" data-dr="${i}" maxlength="80" value="${esc(x.reason || '')}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="Downtime ${i + 1} reason"></label></div></li>`;
  }).join('');
  $('#downtimes').innerHTML = html || '<li class="empty">No downtime recorded.</li>';
  tick();
}
async function startShift() {
  if (day.start || date !== ymd(new Date()) || runDate) { toast('Shift cannot be started now'); return; }
  day.start = nowStr(); day.end = ''; await persistDay(); toast('Shift started ' + day.start.slice(0, 5));
}
async function endShift() {
  if (!day.start || day.end) return;
  if (cur) { toast('Complete or cancel the open order first'); return; }
  if (openBreak() || openDowntime()) { toast('End your break or downtime first'); return; }
  if (Date.now() < finishAt(day)) { toast('A shift must be at least 6 hours. You can finish from ' + clockHM(finishAt(day)) + '.'); return; }
  if (!confirm('Finish the shift now at ' + nowStr().slice(0, 5) + '?\n\nYou will not be able to add new orders until you reopen it.')) return;
  day.end = nowStr(); await persistDay(); toast('Shift finished ' + day.end.slice(0, 5));
}
async function reopenShift() {
  if (!day.end) return;
  if (!canReopen()) { toast('This shift can no longer be reopened. Use Add missed orders instead.'); return; }
  day.end = ''; await persistDay(); toast('Shift reopened');
}
async function toggleBreak() {
  const ob = openBreak();
  if (!ob && date !== runDate) { toast('Break can only be started during a running shift'); return; }
  if (!ob && cur) { toast('Complete or cancel the open order before starting a break'); return; }
  if (!ob && openDowntime()) { toast('End downtime before starting a break'); return; }
  if (ob) { ob.e = nowStr(); toast('Break ended'); } else { day.breaks.push({ s: nowStr(), e: '' }); toast('Break started'); }
  await persistDay();
}
async function toggleDowntime() {
  const od = openDowntime();
  if (!od && date !== runDate) { toast('Downtime can only be started during a running shift'); return; }
  if (!od && cur) { toast('Complete or cancel the open order before starting downtime'); return; }
  if (!od && openBreak()) { toast('End your break before starting downtime'); return; }
  if (od) { od.e = nowStr(); toast('Downtime ended'); }
  else {
    const reason = $('#downtimeReason').value.trim();
    day.downtimes.push({ s: nowStr(), e: '', reason });
    $('#downtimeReason').value = '';
    toast('Downtime started');
  }
  await persistDay();
}
const curMissing = () => cur ? cur.parts.reduce((x, y) => x + y, 0) : 0;
const saveCur = () => q('meta', 'readwrite', s => cur ? s.put({ k: 'current', v: cur }) : s.delete('current'));
const finishAt = d => startMs(d) + MIN_SHIFT_SEC * 1000;
const clockHM = ms => new Date(ms).toTimeString().slice(0, 5);
const canReopen = () => !!day && !!day.start && !!day.end && isLive(Object.assign({}, day, { end: '' })) && (!runDate || runDate === date);
const canOrder = () => !cur && !!day && date === runDate && !!day.start && !day.end && !openBreak() && !openDowntime();
async function refreshRun() {
  const ds = await q('days', 'readonly', s => s.getAll());
  const live = ds.filter(d => isLive(d)).map(d => d.date).sort();
  runDate = live.length ? live[live.length - 1] : null;
}
function startHint() {
  if (date !== ymd(new Date())) return 'Shifts can only be started for today. Tap Today first.';
  if (runDate && runDate !== date) return 'Finish the running shift on ' + fmtDate(runDate) + ' first.';
  return 'Tap Start shift when you begin. Orders can only be added during a running shift.';
}
function guardText() {
  if (canOrder()) return '';
  if (day.start && !day.end && (openBreak() || openDowntime())) return openDowntime() ? 'Downtime is being recorded. End downtime before starting another order.' : 'A break is in progress. End the break before starting another order.';
  if (day.end) return 'The shift for ' + fmtDate(date) + ' is finished (' + day.end.slice(0, 5) + '). ' + (canReopen() ? 'Reopen it to keep adding orders, or add missed orders under Orders.' : 'Use Add missed orders (under Orders) for anything you missed.');
  if (day.start) return 'The shift for ' + fmtDate(date) + ' was never finished. Enter its finish time under Target and working time.';
  if (runDate && runDate !== date) return 'A shift is running on ' + fmtDate(runDate) + '. Open it to add orders.';
  return date === ymd(new Date()) ? 'Start your shift first (Target and working time) to add orders.' : 'Orders can only be added during a running shift. Tap Today to start one.';
}
function renderReportView(s) {
  const t = x => x ? x.slice(0, 5) : '-', live = liveSec();
  const row = (k, v) => `<div class="rrow"><span>${k}</span><b>${v}</b></div>`;
  const bl = day.breaks || [];
  const brk = bl.map((b, i) => {
    const sec = b.e ? span(secOf(b.s), secOf(b.e)) : live != null ? span(secOf(b.s), live) : null;
    return row(`Break ${i + 1} <small>${t(b.s)} - ${b.e ? t(b.e) : 'in progress'}</small>`, sec != null ? fmtMin(sec) : '-');
  }).join('') + (day.brk ? row('Earlier manual break', day.brk + ' min') : '');
  const dl = day.downtimes || [];
  const down = dl.map((x, i) => {
    const sec = x.e ? span(secOf(x.s), secOf(x.e)) : live != null ? span(secOf(x.s), live) : null;
    return row(`Downtime ${i + 1}${x.reason ? ' - ' + esc(x.reason) : ''} <small>${t(x.s)} - ${x.e ? t(x.e) : 'in progress'}</small>`, sec != null ? fmtMin(sec) : '-');
  }).join('');
  const w = orders.filter(o => o.wmsPerf != null).map(o => o.wmsPerf), rs = orders.filter(o => o.noFour);
  $('#reportView').innerHTML = `<div class="rhead"><b>${fmtDate(date, true)}</b><span>${s.n} order${s.n === 1 ? '' : 's'}</span></div>
    <div class="rkpi"><div><b>${n0(s.picked)}</b><span>Picked</span></div><div><b>${s.targetPct.toFixed(1)}%</b><span>Of target</span></div><div><b>${n0(s.short)}</b><span>Shortage</span></div></div>
    <div class="rcard"><h3>Shift</h3>${row('Start', t(day.start))}${row('End', day.end ? t(day.end) : day.start ? 'In progress' : '-')}${row('Working time', s.hours ? fmtHM(Math.round(s.hours * 3600)) : '-')}${row('Pieces per hour', s.pph == null ? '-' : s.pph.toFixed(1))}</div>
    <div class="rcard"><h3>Breaks</h3>${brk || '<div class="rrow"><span>No breaks recorded</span></div>'}${s.breakSec ? row('Total break time', fmtMin(s.breakSec)) : ''}</div>
    <div class="rcard"><h3>Downtime</h3>${down || '<div class="rrow"><span>No downtime recorded</span></div>'}${s.downtimeSec ? row('Total downtime', fmtMin(s.downtimeSec)) : ''}</div>
    <div class="rcard"><h3>Orders</h3>${row('Complete', s.complete)}${row('Short', s.shortN)}${row('No stock', s.noStock)}${row('Requested', n0(s.req))}${row('Pick rate', s.prod.toFixed(1) + '%')}${row('Average time per order', s.avgTime == null ? '-' : fmtDur(Math.round(s.avgTime)))}${rs.length ? row('No four-sided cage stores', rs.length + ' (' + rs.filter(o => o.cageOk).length + ' cage checked)') : ''}</div>
    ${w.length ? `<div class="rcard"><h3>WMS performance (as entered)</h3>${row('Average over ' + w.length + ' order' + (w.length > 1 ? 's' : ''), (w.reduce((x, y) => x + y, 0) / w.length).toFixed(1) + '%')}</div>` : ''}`;
}
let foldKey = null;
function autoFold() {   // open the section in use; only re-decide when the situation changes, so manual folding is respected
  const need = !!day && !day.start && date === ymd(new Date()) && !runDate;
  const key = [canOrder(), !!cur, need, date].join('|');
  if (key === foldKey) return; foldKey = key;
  $('#startSec').open = canOrder(); $('#openSec').open = !!cur; $('#shift').open = need;
}
const curList = () => cur.date === date ? (day.noFour || []) : (cur.list || []);
function updateStoreWarn() {
  const s = cleanStore($('#store').value), r = !!day && isRestricted(s, day.noFour);
  $('#storeWarn').hidden = !r;
  if (r) $('#storeWarnText').textContent = 'Store ' + s + ' cannot receive four-sided cages. Choose the right cage before you start picking.';
}
function updateCurWarn() {
  const r = !!cur && isRestricted(cur.store, curList());
  $('#pWarn').hidden = !r;
  if (r) { $('#pWarnText').textContent = 'Store ' + cur.store + ' cannot receive four-sided cages. Choose the right cage for this order.'; $('#cageOk').checked = !!cur.cageOk; }
}
function renderBanner() {
  const t = !cur && day ? guardText() : '';
  $('#banner').hidden = !t; $('#bannerText').textContent = t;
  $('#goRunning').hidden = !(t && runDate && runDate !== date);
  $('#bannerReopen').hidden = !(t && day.end && canReopen());
  $('#bannerStart').hidden = !(t && !day.start && !runDate && date === ymd(new Date()));
}
function shiftControls() {
  if (!day) return;
  const started = !!day.start, finished = !!day.end, ob = openBreak(), od = openDowntime();
  $('#startShift').disabled = !(!started && date === ymd(new Date()) && !runDate);
  $('#endShift').disabled = !(started && !finished && !cur && !ob && !od && Date.now() >= finishAt(day));
  $('#breakBtn').disabled = !(date === runDate || ob) || (!ob && (!!cur || !!od));
  $('#downtimeBtn').disabled = !(date === runDate || od) || (!od && (!!cur || !!ob));
  $('#start').disabled = !started; $('#end').disabled = !started;
  $('#reopenBtn').hidden = !(finished && canReopen());
}
function setEnabled(sel, on) {
  const el = $(sel);
  el.classList.toggle('off', !on); el.toggleAttribute('inert', !on); el.setAttribute('aria-disabled', String(!on));
  el.querySelectorAll('input,button').forEach(x => { x.disabled = !on; });
}
function renderCur() {
  setEnabled('#addForm', canOrder()); setEnabled('#pick', !!cur);
  $('#addNote').textContent = cur ? 'Complete or cancel the open order first.' : '';
  renderBanner(); shiftControls();
  autoFold(); $('#startChip').textContent = canOrder() ? 'Ready' : 'Locked'; $('#openChip').textContent = cur ? 'In progress' : 'None';
  const st = document.querySelector('#pick .state'); st.textContent = cur ? 'ORDER OPEN' : 'NO ORDER OPEN'; st.classList.toggle('idle', !cur);
  if (!cur) {
    $('#pReq').textContent = $('#pMiss').textContent = $('#pRem').textContent = '-';
    $('#pTimer').textContent = '00:00'; $('#pStarted').textContent = ''; $('#entries').innerHTML = ''; $('#pNote').textContent = ''; $('#pErr').textContent = ''; $('#qty').value = ''; $('#wms').value = ''; $('#pStore').value = ''; $('#cageOk').checked = false; $('#pWarn').hidden = true;
    return;
  }
  const m = curMissing();
  $('#pReq').textContent = cur.requested; $('#pMiss').textContent = m; $('#pRem').textContent = cur.requested - m;
  $('#pStarted').textContent = 'Started at ' + fmtOrderTime(cur.ts);
  $('#entries').innerHTML = cur.parts.map((n, i) => `<li><span>#${i + 1}</span><input type="text" inputmode="numeric" pattern="[0-9]*" value="${n}" data-i="${i}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="Missing entry ${i + 1}"><button class="del" data-d="${i}">Delete</button></li>`).join('');
  if (document.activeElement !== $('#wms')) $('#wms').value = cur.wms || '';
  if (document.activeElement !== $('#pStore')) $('#pStore').value = cur.store || '';
  updateCurWarn();
  $('#pNote').textContent = cur.date !== date ? 'This order belongs to ' + fmtDate(cur.date, true) + '.' : '';
  tick();
}
function tick() {
  if (cur) { $('#pTimer').textContent = fmtDur(Math.max(0, Math.floor((Date.now() - cur.ts) / 1000))); $('#openChip').textContent = $('#pTimer').textContent; }
  if (!day) return;
  shiftControls();
  const ob = openBreak(), od = openDowntime(), L = $('#bLive'), DL = $('#dLive');
  if (ob && L) L.textContent = fmtMin(span(secOf(ob.s), nowSec()));
  if (od && DL) DL.textContent = fmtMin(span(secOf(od.s), nowSec()));
  const ns = isLive(day) ? nowSec() : null, ws = workSecs(day, ns), bs = breakSecs(day, ns), ds = downtimeSecs(day, ns);
  $('#breakTotal').textContent = bs ? 'Total ' + fmtMin(bs) : '';
  $('#downtimeTotal').textContent = ds ? 'Total ' + fmtMin(ds) : '';
  let note = ws != null && ws > 0 ? (day.end ? 'Net working time ' : 'Working time so far ') + fmtHM(ws) + '.' : (day.start ? '' : startHint());
  if (cur && day.start && !day.end) note += (note ? ' ' : '') + 'Complete or cancel the open order before finishing the shift.';
  if (day.start && !day.end) {
    if (Date.now() < finishAt(day)) note += (note ? ' ' : '') + 'You can finish the shift from ' + clockHM(finishAt(day)) + ' (6 hours after the start).';
    else if (ob || od) note += (note ? ' ' : '') + 'End your break or downtime before finishing the shift.';
  }
  $('#shiftNote').textContent = note;
  $('#sumStat').textContent = ob ? 'On break' : od ? 'Downtime' : day.start && !day.end ? 'Shift running' : day.end ? 'Shift done' : '';
}
async function startOrder(e) {
  e.preventDefault();
  if (!canOrder()) return;
  const r = toInt($('#req').value), err = validateMissing(r, 0);
  $('#err').textContent = err; if (err) return;
  cur = { date, requested: r, parts: [], wms: '', store: cleanStore($('#store').value), cageOk: false, list: (day.noFour || []).slice(), ts: Date.now() };
  await saveCur(); $('#req').value = ''; $('#store').value = ''; updateStoreWarn(); renderCur(); $('#qty').focus();
}
async function addQty(n) {
  const room = cur.requested - curMissing();
  const err = !Number.isInteger(n) || n < 1 ? 'Enter a whole number, 1 or more.' : n > room ? 'Only ' + room + ' left that can be marked missing.' : '';
  $('#pErr').textContent = err; if (err) return false;
  cur.parts.push(n); $('#qty').value = ''; await saveCur(); renderCur(); $('#qty').focus(); return true;
}
async function editEntry(i, n) {
  const total = curMissing() - cur.parts[i] + n;
  const err = !Number.isInteger(n) || n < 1 ? 'Enter 1 or more, or delete the entry.' : total > cur.requested ? 'Total missing cannot exceed Requested (' + cur.requested + ').' : '';
  if (!err) { cur.parts[i] = n; await saveCur(); }
  renderCur(); $('#pErr').textContent = err;
}
async function delEntry(i) { cur.parts.splice(i, 1); await saveCur(); renderCur(); $('#pErr').textContent = ''; }
async function completeOrder() {
  const w = parseWms($('#wms').value);
  if (w.err) { $('#pErr').textContent = w.err; return; }
  const restricted = isRestricted(cur.store, curList());
  if (restricted && !cur.cageOk && !confirm('Store ' + cur.store + ' cannot receive four-sided cages.\n\nDid you choose the right cage?\n\nOK = yes, complete the order. Cancel = go back.')) return;
  if ($('#qty').value.trim() && !(await addQty(toInt($('#qty').value)))) return;
  const m = curMissing();
  if (m === cur.requested && !confirm('Everything is missing. Complete this order as NO STOCK?')) return;
  const now = Date.now(), o = { date: cur.date, requested: cur.requested, missing: cur.parts.slice(), ts: now, startedAt: cur.ts, completedAt: now };
  if (w.v != null) o.wmsPerf = w.v;
  if (cur.store) o.store = cleanStore(cur.store);
  if (restricted) { o.noFour = true; o.cageOk = !!cur.cageOk; }
  o.id = await q('orders', 'readwrite', s => s.add(o));
  if (o.date === date) orders.push(norm(o));
  cur = null; $('#wms').value = ''; $('#pStore').value = ''; await saveCur(); renderCur(); render(); $('#pErr').textContent = ''; toast('Order completed'); $('#req').focus();
}
async function cancelOrder() {
  if (!confirm('Cancel this order? Nothing will be saved.')) return;
  cur = null; $('#wms').value = ''; await saveCur(); renderCur(); $('#pErr').textContent = ''; $('#req').focus();
}
async function bulkAdd() {
  const err = m => { $('#bulkErr').textContent = m; };
  if (date > ymd(new Date())) { err('Orders cannot be added to a future date.'); return; }
  const r = parseBulk($('#bulk').value);
  if (r.errors.length) { err(r.errors.slice(0, 4).join(' ') + (r.errors.length > 4 ? ' (and more)' : '') + ' Nothing was added.'); return; }
  if (!r.orders.length) { err('Type at least one order, one per line.'); return; }
  if (!confirm('Add ' + r.orders.length + ' order' + (r.orders.length > 1 ? 's' : '') + ' to ' + fmtDate(date, true) + '?')) return;
  const t0 = Date.now(), recs = r.orders.map((x, i) => {
    const o = { date, requested: x.requested, missing: x.missing > 0 ? [x.missing] : [], ts: t0 + i, manual: true };
    if (x.wms != null) o.wmsPerf = x.wms; return o;
  });
  await new Promise((res, rej) => {
    const t = db.transaction('orders', 'readwrite'), s = t.objectStore('orders');
    recs.forEach(o => { const rq = s.add(o); rq.onsuccess = () => { o.id = rq.result; }; });
    t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error);
  });
  recs.forEach(o => orders.push(norm(o)));
  $('#bulk').value = ''; err(''); render(); toast(recs.length + ' order' + (recs.length > 1 ? 's' : '') + ' added');
}
let importData = null;
const readFile = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsText(f); });
async function onImportFile() {
  const f = $('#importFile').files[0], er = m => { $('#importErr').textContent = m; };
  importData = null; $('#importGo').disabled = true; er(''); $('#importPreview').textContent = ''; $('#keepDatesRow').hidden = true;
  if (!f) return;
  if (f.size > 5e6) { er('That file is too large.'); return; }
  const r = parseImport(await readFile(f));
  if (r.errors.length) { er(r.errors.slice(0, 4).join(' ') + (r.errors.length > 4 ? ' (and more)' : '') + ' Nothing was imported.'); return; }
  if (!r.rows.length) { er('No orders found in the file.'); return; }
  importData = r; $('#keepDates').checked = false; $('#keepDatesRow').hidden = !r.hasDates; $('#importGo').disabled = false;
  const st = r.rows.filter(x => x.store).length;
  $('#importPreview').textContent = r.rows.length + ' order' + (r.rows.length > 1 ? 's' : '') + ' found' + (st ? ', ' + st + ' with a store number' : '') + (r.hasDates ? '. The file contains dates.' : '.');
}
async function importGo() {
  const er = m => { $('#importErr').textContent = m; };
  if (!importData) return;
  const keep = importData.hasDates && $('#keepDates').checked, today = ymd(new Date());
  if (!keep && date > today) { er('Orders cannot be added to a future date.'); return; }
  const sigOf = o => [o.date, o.requested, (o.missing || []).join('+'), o.wmsPerf == null ? '' : o.wmsPerf, o.store || '', o.startedAt ? Math.floor(o.startedAt / 1000) : '', o.completedAt ? Math.floor(o.completedAt / 1000) : ''].join('|');
  const cnt = new Map();
  if (keep) (await q('orders', 'readonly', s => s.getAll())).map(norm).forEach(o => { const k = sigOf(o); cnt.set(k, (cnt.get(k) || 0) + 1); });
  const recs = []; let skipped = 0; const t0 = Date.now();
  for (const [i, x] of importData.rows.entries()) {
    const d = keep && x.date ? x.date : date;
    if (d > today) { er('Line ' + x.line + ': the date ' + d + ' is in the future. Nothing was imported.'); return; }
    const o = { date: d, requested: x.requested, missing: x.list, ts: t0 + i, imported: true };
    if (keep && x.startedAt && x.completedAt) { o.startedAt = x.startedAt; o.completedAt = x.completedAt; }
    if (x.wms != null) o.wmsPerf = x.wms;
    if (x.store) o.store = x.store;
    if (x.noFour) { o.noFour = true; if (x.cageOk) o.cageOk = true; }
    const k = sigOf(o);
    if (keep && cnt.get(k) > 0) { cnt.set(k, cnt.get(k) - 1); skipped++; continue; }   // already in the app
    recs.push(o);
  }
  if (!recs.length) { er('All orders in the file are already in the app. Nothing was imported.'); return; }
  const days = [...new Set(recs.map(o => o.date))];
  if (!confirm('Import ' + recs.length + ' order' + (recs.length > 1 ? 's' : '') + (keep ? ' using the dates in the file (' + days.length + ' day' + (days.length > 1 ? 's' : '') + ')' : ' into ' + fmtDate(date, true)) + (skipped ? '. ' + skipped + ' already in the app will be skipped' : '') + '?')) return;
  await new Promise((res, rej) => {
    const t = db.transaction('orders', 'readwrite'), s = t.objectStore('orders');
    recs.forEach(o => s.add(o)); t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error);
  });
  importData = null; $('#importFile').value = ''; $('#importGo').disabled = true; $('#importPreview').textContent = ''; $('#keepDatesRow').hidden = true; er('');
  await load(); toast(recs.length + ' imported' + (skipped ? ', ' + skipped + ' skipped' : ''));
}
async function showHistory() {
  const all = (await q('orders', 'readonly', s => s.getAll())).map(norm), ds = await q('days', 'readonly', s => s.getAll());
  const by = {}; all.forEach(o => (by[o.date] = by[o.date] || []).push(o));
  const meta = Object.fromEntries(ds.map(d => [d.date, d]));
  const rows = Object.keys(by).sort().reverse().map(d => ({ d, s: stats(by[d], meta[d]) }));
  const top = Math.max(0, ...rows.map(r => r.s.picked));
  $('#days').innerHTML = rows.length ? rows.map(({ d, s }) => `<button class="row${s.picked === top && top ? ' best' : ''}" data-open="${d}">
    <b>${fmtDate(d)}${s.picked === top && top ? ' (most productive)' : ''}</b><b>${n0(s.picked)} picked</b>
    <span class="m">${s.n} orders, shortage ${n0(s.short)}, target ${s.targetPct.toFixed(0)}%${s.pph ? ', ' + s.pph.toFixed(0) + '/h' : ''}</span><i style="width:${top ? s.picked / top * 100 : 0}%"></i></button>`).join('')
    : '<p class="empty">No saved workdays yet.</p>';
  const wk = {};
  rows.forEach(({ d, s }) => { const w = wk[weekStart(d)] = wk[weekStart(d)] || { days: 0, n: 0, picked: 0, short: 0 }; w.days++; w.n += s.n; w.picked += s.picked; w.short += s.short; });
  $('#weeks').innerHTML = Object.keys(wk).sort().reverse().map(k => { const w = wk[k];
    return `<div class="row"><b>Week of ${fmtDate(k)}</b><b>${n0(w.picked)} picked</b><span class="m">${w.days} days, ${w.n} orders, shortage ${n0(w.short)}, average ${n0(w.picked / w.days)} per day</span></div>`; }).join('') || '<p class="empty">No weeks yet.</p>';
}
const clock = ms => ms ? ymd(new Date(ms)) + ' ' + new Date(ms).toLocaleTimeString('en-GB') : '';
function download(name, text) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv' }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function exportCSV(kind) {
  const all = (await q('orders', 'readonly', s => s.getAll())).map(norm), ds = await q('days', 'readonly', s => s.getAll());
  const meta = Object.fromEntries(ds.map(d => [d.date, d])); let lines;
  all.sort((a, b) => a.date.localeCompare(b.date) || a.ts - b.ts);
  if (kind === 'orders') lines = [['Date', 'Requested', 'Missing entries', 'Total missing', 'Expected picked', 'Status', 'Started', 'Completed', 'Duration (sec)', 'WMS performance %', 'Entry', 'Store', 'No four-sided cages', 'Cage checked']].concat(all.map(o => [o.date, o.requested, o.missing.join('+'), o.missingTotal, o.found, statusOf(o.requested, o.found), clock(o.startedAt), clock(o.completedAt), durOf(o) == null ? '' : durOf(o), o.wmsPerf == null ? '' : o.wmsPerf, o.imported ? 'Imported' : o.manual ? 'Manual' : 'Live', o.store || '', o.noFour ? 'Yes' : '', o.noFour ? (o.cageOk ? 'Yes' : 'No') : '']));
  else { const by = {}; all.forEach(o => (by[o.date] = by[o.date] || []).push(o));
    const dates = [...new Set([...Object.keys(by), ...Object.keys(meta)])].sort();
    lines = [['Date', 'Orders', 'Requested', 'Picked', 'Shortage', 'Complete', 'Short', 'No stock', 'Target', 'Target %', 'Pieces per hour', 'Avg seconds per order', 'Shift start', 'Shift end', 'Break minutes', 'Downtime minutes']].concat(dates.map(d => { const s = stats(by[d] || [], meta[d]);
      return [d, s.n, s.req, s.picked, s.short, s.complete, s.shortN, s.noStock, s.target, s.targetPct.toFixed(1), s.pph == null ? '' : s.pph.toFixed(1), s.avgTime == null ? '' : Math.round(s.avgTime), ((meta[d] && meta[d].start) || '').slice(0, 5), ((meta[d] && meta[d].end) || '').slice(0, 5), s.breakSec ? Math.round(s.breakSec / 6) / 10 : '', s.downtimeSec ? Math.round(s.downtimeSec / 6) / 10 : '']; })); }
  download(`picking-${kind}-${ymd(new Date())}.csv`, lines.map(r => r.map(csvCell).join(',')).join('\r\n'));
}
async function init() {
  db = await openDB();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  const m = await q('meta', 'readonly', s => s.get('target')); if (m) defTarget = m.v;
  const m2 = await q('meta', 'readonly', s => s.get('noFour')); if (m2) defNoFour = m2.v || [];
  const c = await q('meta', 'readonly', s => s.get('current')); cur = c ? c.v : null;
  await refreshRun(); date = cur ? cur.date : (runDate || ymd(new Date())); await load();
  $('#addForm').addEventListener('submit', startOrder);
  $('#qty').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addQty(toInt($('#qty').value)); } });
  $('#qAdd').onclick = () => addQty(toInt($('#qty').value));
  $('#entries').addEventListener('change', e => { if (e.target.dataset.i != null) editEntry(+e.target.dataset.i, toInt(e.target.value)); });
  $('#entries').addEventListener('click', e => { if (e.target.dataset.d != null) delEntry(+e.target.dataset.d); });
  $('#wms').addEventListener('input', async () => { if (cur) { cur.wms = $('#wms').value; await saveCur(); } });
  $('#confirm').onclick = completeOrder; $('#cancel').onclick = cancelOrder;
  $('#date').addEventListener('change', e => { if (e.target.value) { date = e.target.value; load(); } });
  $('#todayBtn').onclick = () => { date = ymd(new Date()); load(); };
  ['target', 'start', 'end'].forEach(id => $('#' + id).addEventListener('change', saveFields));
  $('#bannerStart').onclick = startShift;
  $('#store').addEventListener('input', updateStoreWarn);
  $('#pStore').addEventListener('input', async () => { if (!cur) return; cur.store = $('#pStore').value; await saveCur(); updateCurWarn(); });
  $('#cageOk').addEventListener('change', async () => { if (cur) { cur.cageOk = $('#cageOk').checked; await saveCur(); } });
  $('#noFour').addEventListener('change', async () => { day.noFour = parseStores($('#noFour').value); defNoFour = day.noFour.slice(); await q('meta', 'readwrite', s => s.put({ k: 'noFour', v: defNoFour })); await persistDay(); });
  $('#importFile').addEventListener('change', onImportFile); $('#importGo').onclick = importGo;
  $('#reopenBtn').onclick = reopenShift; $('#bannerReopen').onclick = reopenShift; $('#bulkAdd').onclick = bulkAdd;
  $('#goRunning').onclick = () => { if (runDate) { date = runDate; load(); } };
  document.addEventListener('visibilitychange', async () => { if (!document.hidden && db && day) { await refreshRun(); renderShift(); renderCur(); } });
  $('#startShift').onclick = startShift; $('#endShift').onclick = endShift; $('#breakBtn').onclick = toggleBreak; $('#downtimeBtn').onclick = toggleDowntime;
  $('#breaks').addEventListener('change', async e => {
    const t = e.target, k = t.dataset.bs != null ? 's' : t.dataset.be != null ? 'e' : null; if (!k) return;
    const b = day.breaks[+(t.dataset.bs ?? t.dataset.be)];
    if (!t.value) { renderShift(); return; }
    if (t.value !== b[k].slice(0, 5)) b[k] = t.value + ':00';
    await persistDay();
  });
  $('#breaks').addEventListener('click', async e => {
    const t = e.target;
    if (t.dataset.bdel != null && confirm('Delete this break?')) { day.breaks.splice(+t.dataset.bdel, 1); await persistDay(); }
    if (t.dataset.bleg && confirm('Delete the earlier manual break?')) { day.brk = 0; await persistDay(); }
  });
  $('#downtimes').addEventListener('change', async e => {
    const t = e.target, k = t.dataset.ds != null ? 's' : t.dataset.de != null ? 'e' : null;
    if (k) {
      const d = day.downtimes[+(t.dataset.ds ?? t.dataset.de)];
      if (!t.value) { renderShift(); return; }
      if (t.value !== d[k].slice(0, 5)) d[k] = t.value + ':00';
      await persistDay();
    } else if (t.dataset.dr != null) {
      day.downtimes[+t.dataset.dr].reason = t.value.trim();
      await persistDay();
    }
  });
  $('#downtimes').addEventListener('click', async e => {
    const t = e.target;
    if (t.dataset.ddel != null && confirm('Delete this downtime record?')) {
      day.downtimes.splice(+t.dataset.ddel, 1); await persistDay();
    }
  });
  document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
    document.querySelectorAll('nav button').forEach(x => x.classList.toggle('on', x === b));
    ['today', 'history', 'reports'].forEach(t => $('#tab-' + t).hidden = t !== b.dataset.tab);
    window.scrollTo(0, 0);
    if (b.dataset.tab === 'history') showHistory();
  });
  $('#list').addEventListener('click', async e => {
    const id = +(e.target.dataset.del || e.target.dataset.edit); if (!id) return;
    const o = orders.find(x => x.id === id);
    if (e.target.dataset.del) {
      if (!confirm(`Delete order (requested ${o.requested}, missing ${o.missingTotal})? This cannot be undone.`)) return;
      await q('orders', 'readwrite', s => s.delete(id)); orders = orders.filter(x => x.id !== id); render(); toast('Order deleted');
    } else { editing = o; $('#eReq').value = o.requested; $('#eMiss').value = o.missingTotal; $('#eStore').value = o.store || ''; $('#eWms').value = o.wmsPerf != null ? o.wmsPerf : ''; $('#eErr').textContent = ''; $('#dlg').showModal(); }
  });
  $('#eCancel').onclick = () => $('#dlg').close();
  $('#editForm').addEventListener('submit', async e => {
    const r = toInt($('#eReq').value), m = toInt($('#eMiss').value), w = parseWms($('#eWms').value), err = validateMissing(r, m) || w.err;
    if (err) { e.preventDefault(); $('#eErr').textContent = err; return; }
    const rec = { id: editing.id, date: editing.date, requested: r, missing: m > 0 ? [m] : [], ts: editing.ts, startedAt: editing.startedAt, completedAt: editing.completedAt };
    if (w.v != null) rec.wmsPerf = w.v;
    if (editing.manual) rec.manual = true;
    if (editing.imported) rec.imported = true;
    const stv = cleanStore($('#eStore').value);
    if (stv) { rec.store = stv; if (isRestricted(stv, day.noFour)) { rec.noFour = true; if (editing.cageOk) rec.cageOk = true; } }
    await q('orders', 'readwrite', s => s.put(rec));
    orders = orders.map(x => x.id === rec.id ? norm(rec) : x); render(); toast('Order updated');
  });
  $('#days').addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (!b) return; date = b.dataset.open; load(); document.querySelector('[data-tab=today]').click(); });
  $('#copyBtn').onclick = async () => {
    const t = $('#report').value;
    try { await navigator.clipboard.writeText(t); } catch (_) { $('#report').select(); document.execCommand('copy'); }
    toast('Summary copied');
  };
  $('#csvOrders').onclick = () => exportCSV('orders'); $('#csvDays').onclick = () => exportCSV('days');
  setInterval(tick, 1000);
  $('#ver').textContent = 'Version ' + APP_VERSION;
  if ('serviceWorker' in navigator) {
    const had = !!navigator.serviceWorker.controller; let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !reloaded) { reloaded = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js').then(reg => document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update(); }));
  }
}
if (typeof document !== 'undefined') init().catch(e => { document.body.insertAdjacentHTML('afterbegin', '<p style="padding:16px;color:#b3261e">Storage could not be opened: ' + e + '</p>'); });
