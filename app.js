'use strict';
/* ---------- Pure logic (unit-tested) ---------- */
const DEFAULT_TARGET = 1200, APP_VERSION = '1.2.1';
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
function parseBulk(text) {
  const orders = [], errors = [];
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim(); if (!line) return;
    const p = line.split(/[\s,;]+/).filter(Boolean);
    const r = toInt(p[0]), m = p.length > 1 ? toInt(p[1]) : 0, w = p[2] === '-' ? { v: null, err: '' } : parseWms(p[2]);
    const store = p[3] ? cleanStore(p[3]) : '';
    const lineErr = validateMissing(r, m) || w.err || (p.length > 4 ? 'Too many values on one line.' : '');
    if (lineErr) errors.push('Line ' + (i + 1) + ': ' + lineErr); else orders.push({ requested: r, missing: m, wms: w.v, store });
  });
  return { orders, errors };
}
const cleanStore = s => String(s || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
const normStore = s => { const c = cleanStore(s); return /^\d+$/.test(c) ? String(parseInt(c, 10)) : c; };
const parseStores = text => [...new Set(String(text || '').split(/[\s,;]+/).map(normStore).filter(Boolean))];
const isRestricted = (store, list) => !!store && (list || []).includes(normStore(store));
const secOf = t => { if (!t) return null; const [h, m, s] = t.split(':').map(Number); return h * 3600 + m * 60 + (s || 0); };
const span = (s, e) => (((e - s) % 86400) + 86400) % 86400;
const LIVE_MAX_MS = 14 * 3600 * 1000;
function validateOrderTimeRange(date, start, finish) {
  if (!start) return '';
  const startedAt = new Date(date + 'T' + (start.length === 5 ? start + ':00' : start)).getTime();
  if (!Number.isFinite(startedAt)) return 'Enter a valid start time.';
  if (!finish) return '';
  const completedAt = new Date(date + 'T' + (finish.length === 5 ? finish + ':00' : finish)).getTime();
  if (!Number.isFinite(completedAt)) return 'Enter a valid finish time.';
  if (completedAt <= startedAt) return 'Finish time must be after start time.';
  return '';
}
function targetRemainingById(os, target) {
  const chronological = (os || []).slice().sort((a, b) => {
    const aTime = a.completedAt ?? a.startedAt ?? a.ts ?? 0;
    const bTime = b.completedAt ?? b.startedAt ?? b.ts ?? 0;
    return aTime - bTime || (a.id || 0) - (b.id || 0);
  });
  const remaining = new Map();
  let picked = 0;
  for (const order of chronological) {
    picked += order.found != null ? order.found : 0;
    remaining.set(order.id, Math.max(0, target - picked));
  }
  return remaining;
}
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
// Downtime times are clock times on the shift date (or the next day for night shifts).
function msOf(d, t) {
  const s = secOf(t), a = secOf(d.start), b = secOf(d.end);
  const next = a != null && s < a && ((b != null && b < a && s <= b) || a - s > 43200);
  return new Date(d.date + 'T00:00:00').getTime() + (s + (next ? 86400 : 0)) * 1000;
}
function downtimeDuring(o, d, nowMs = Date.now()) {
  const from = o.startedAt, to = o.completedAt ?? (o.manual ? null : nowMs);
  if (!d || !d.date || from == null || to == null) return [];
  return (d.downtimes || []).map(x => {
    const s = msOf(d, x.s), e = x.e ? s + span(secOf(x.s), secOf(x.e)) * 1000 : nowMs;
    return { x, sec: Math.round((Math.min(e, to) - Math.max(s, from)) / 1000) };
  }).filter(h => h.sec > 0);
}
const sumSec = list => list.reduce((t, h) => t + h.sec, 0);
const withDowntime = (os, d) => os.map(o => { const hits = downtimeDuring(o, d); return Object.assign({}, o, { hits, downtimeSec: sumSec(hits) }); });
const ordersDuring = (x, os, d) => os.map((o, i) => downtimeDuring(o, d).some(h => h.x === x) ? 'order #' + (i + 1) + (o.store ? ' (store ' + o.store + ')' : '') : '').filter(Boolean);
// Only downtime inside the shift reduces working time.
function downtimeInShift(d, nowSec) {
  const st = secOf(d.start), len = span(st, secOf(d.end) ?? nowSec);
  return (d.downtimes || []).reduce((t, x) => {
    const s = secOf(x.s), e = secOf(x.e) ?? nowSec;
    if (s == null || e == null) return t;
    return [span(st, s), span(st, s) - 86400].reduce((sum, k) => sum + Math.max(0, Math.min(k + span(s, e), len) - Math.max(k, 0)), t);
  }, 0);
}
function downtimeError(d, s, e, skip, nowMs = Date.now()) {
  if (!s || !e) return 'Enter both a start and a finish time.';
  const a = secOf(d.start), b = secOf(d.end);
  const overnight = a != null && secOf(s) >= a && (b != null ? b < a : d.date < ymd(new Date(nowMs)));
  if (s === e || (secOf(e) < secOf(s) && !overnight)) return 'Finish must be after start.';
  const range = x => { const from = msOf(d, x.s.slice(0, 5)); return [from, x.e ? from + span(secOf(x.s.slice(0, 5)), secOf(x.e.slice(0, 5))) * 1000 : nowMs]; };
  const [from, to] = range({ s, e });
  if (to > nowMs) return 'Downtime cannot be in the future.';
  const clash = (d.downtimes || []).concat(d.breaks || []).some(x => { if (x === skip) return false; const [f, t] = range(x); return from < t && f < to; });
  return clash ? 'This overlaps another downtime or a break.' : '';
}
function workSecs(d, nowSec) {
  if (!d) return null;
  const st = secOf(d.start); if (st == null) return null;
  let en = secOf(d.end); if (en == null) en = nowSec; if (en == null) return null;
  return span(st, en) - breakSecs(d, nowSec) - downtimeInShift(d, nowSec);
}
function elapsedOrderMs(o, nowMs = Date.now()) {
  const start = o.startedAt ?? o.ts;
  if (!Number.isFinite(start)) return 0;
  const end = o.completedAt ?? nowMs;
  let paused = Math.max(0, o.pausedSec || 0) * 1000;
  if (o.pauseStartedAt != null) paused += Math.max(0, end - Math.max(start, o.pauseStartedAt));
  return Math.max(0, end - start - Math.max(paused, (o.downtimeSec || 0) * 1000));
}
function durOf(o) { return o.startedAt != null && o.completedAt != null ? Math.round(elapsedOrderMs(o, o.completedAt) / 1000) : null; }
function fmtDur(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60, p = x => String(x).padStart(2, '0');
  return h ? h + ':' + p(m) + ':' + p(s) : p(m) + ':' + p(s);
}
function stats(os, d, nowSec) {
  os = withDowntime(os, d);
  const s = { n: os.length, req: 0, picked: 0, short: 0, complete: 0, shortN: 0, noStock: 0 };
  for (const o of os) {
    s.req += o.requested; s.picked += o.found; s.short += o.requested - o.found;
    const st = statusOf(o.requested, o.found);
    if (st === 'COMPLETE') s.complete++; else if (st === 'SHORT') s.shortN++; else s.noStock++;
  }
  s.timed = 0; s.timeTotal = 0;
  for (const o of os) { if (o.manual) continue; const du = durOf(o); if (du != null) { s.timeTotal += du; s.timed++; } }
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
function orderPerformance(os) {
  const completed = os.filter(order => order.completedAt != null)
    .slice().sort((a, b) => a.completedAt - b.completedAt || (a.id || 0) - (b.id || 0));
  const previousById = new Map();
  completed.forEach((order, index) => {
    if (order.id != null && index > 0) previousById.set(order.id, completed[index - 1]);
  });
  const durations = completed.filter(order => !order.manual).map(durOf).filter(value => value != null);
  const wms = completed.map(order => order.wmsPerf).filter(Number.isFinite);
  return {
    previousById,
    bestDurationSec: durations.length ? Math.min(...durations) : null,
    bestWms: wms.length ? Math.max(...wms) : null
  };
}
function weekStart(date) {
  const d = new Date(date + 'T00:00:00'); const k = (d.getDay() + 6) % 7; d.setDate(d.getDate() - k);
  return ymd(d);
}
function isoWeekNumber(date) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
}
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const fmtDate = (s, long) => new Date(s + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: long ? 'numeric' : undefined });
const n0 = x => Math.round(x).toLocaleString('en-GB');
const csvCell = v => /[",\r\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
const DEFAULT_PREFERENCES = Object.freeze({
  profile: Object.freeze({ name: '', role: '' }),
  breakSuggestion: Object.freeze({ enabled: true, threshold: 50 }),
  workingDays: Object.freeze([1, 2, 3, 4, 5])
});
function normalizePreferences(value) {
  const profile = value && value.profile || {}, suggestion = value && value.breakSuggestion || {};
  const workingDays = Array.isArray(value && value.workingDays)
    ? [...new Set(value.workingDays.filter(day => Number.isInteger(day) && day >= 0 && day <= 6))]
    : DEFAULT_PREFERENCES.workingDays.slice();
  return {
    profile: {
      name: typeof profile.name === 'string' ? profile.name.slice(0, 60) : '',
      role: typeof profile.role === 'string' ? profile.role.slice(0, 60) : ''
    },
    breakSuggestion: {
      enabled: suggestion.enabled !== false,
      threshold: Number.isInteger(suggestion.threshold) && suggestion.threshold >= 1 && suggestion.threshold <= 100 ? suggestion.threshold : 50
    },
    workingDays: workingDays.length ? workingDays : DEFAULT_PREFERENCES.workingDays.slice()
  };
}
function breakThresholdReached(picked, target, threshold) {
  return Number.isFinite(picked) && Number.isFinite(target) && target > 0 &&
    Number.isInteger(threshold) && threshold >= 1 && threshold <= 100 &&
    picked >= target * threshold / 100;
}
function isScheduledWorkday(date, workingDays) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + 'T00:00:00');
  return !isNaN(parsed.getTime()) && ymd(parsed) === date && Array.isArray(workingDays) && workingDays.includes(parsed.getDay());
}
const BACKUP_VERSION = 1;
function createBackupCsv(data, exportedAt = new Date().toISOString()) {
  const rows = [
    ['Record type', 'Key', 'JSON data'],
    ['backup', 'version', JSON.stringify(BACKUP_VERSION)],
    ['backup', 'exportedAt', JSON.stringify(exportedAt)],
    ...(data.orders || []).map(record => ['order', String(record.id), JSON.stringify(record)]),
    ...(data.days || []).map(record => ['day', record.date, JSON.stringify(record)]),
    ...(data.meta || []).map(record => ['meta', record.k, JSON.stringify(record)])
  ];
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}
function upsertMetaRecord(records, record) {
  return records.filter(item => item.k !== record.k).concat(record);
}
function parseBackupCsv(text) {
  const validDate = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + 'T00:00:00');
    return !isNaN(parsed.getTime()) && ymd(parsed) === value;
  };
  const validTime = value => value == null || value === '' || /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value);
  const validStores = value => Array.isArray(value) && value.every(store => typeof store === 'string' && cleanStore(store) === store);
  const validPreferences = value => value && typeof value === 'object' && !Array.isArray(value) &&
    value.profile && typeof value.profile === 'object' && !Array.isArray(value.profile) &&
    typeof value.profile.name === 'string' && value.profile.name.length <= 60 &&
    typeof value.profile.role === 'string' && value.profile.role.length <= 60 &&
    value.breakSuggestion && typeof value.breakSuggestion === 'object' && !Array.isArray(value.breakSuggestion) &&
    typeof value.breakSuggestion.enabled === 'boolean' &&
    Number.isInteger(value.breakSuggestion.threshold) && value.breakSuggestion.threshold >= 1 && value.breakSuggestion.threshold <= 100 &&
    (!Object.prototype.hasOwnProperty.call(value, 'workingDays') || (
      Array.isArray(value.workingDays) && value.workingDays.length > 0 &&
      value.workingDays.every(day => Number.isInteger(day) && day >= 0 && day <= 6) &&
      new Set(value.workingDays).size === value.workingDays.length
    ));
  const validIntervals = (value, withReason) => Array.isArray(value) && value.every(item =>
    item && typeof item === 'object' && validTime(item.s) && item.s &&
    validTime(item.e) && (withReason ? item.reason == null || (typeof item.reason === 'string' && item.reason.length <= 80) : true));
  const validCurrentOrder = value => value == null || (
    value && typeof value === 'object' && validDate(value.date) && Number.isSafeInteger(value.requested) && value.requested > 0 &&
    Array.isArray(value.parts) && value.parts.every(part => Number.isSafeInteger(part) && part > 0) &&
    value.parts.reduce((sum, part) => sum + part, 0) <= value.requested &&
    (value.ts == null || Number.isFinite(value.ts)) &&
    (value.pausedSec == null || (Number.isSafeInteger(value.pausedSec) && value.pausedSec >= 0)) &&
    (value.pauseStartedAt == null || Number.isFinite(value.pauseStartedAt)) &&
    (value.store == null || (typeof value.store === 'string' && cleanStore(value.store) === value.store)) &&
    (value.wms == null || typeof value.wms === 'string') &&
    (value.cageOk == null || typeof value.cageOk === 'boolean') &&
    (value.list == null || validStores(value.list)));
  const source = String(text || '').replace(/^\uFEFF/, '');
  const rows = []; let row = [], cell = '', quoted = false, afterQuote = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"') {
        if (source[i + 1] === '"') { cell += '"'; i++; }
        else { quoted = false; afterQuote = true; }
      } else cell += c;
    } else if (c === ',') {
      row.push(cell); cell = ''; afterQuote = false;
    } else if (c === '\r' || c === '\n') {
      row.push(cell); rows.push(row); row = []; cell = ''; afterQuote = false;
      if (c === '\r' && source[i + 1] === '\n') i++;
    } else if (c === '"' && !cell && !afterQuote) {
      quoted = true;
    } else if (afterQuote || c === '"') {
      throw new Error('The CSV contains an invalid quoted field.');
    } else cell += c;
  }
  if (quoted) throw new Error('The CSV contains an unterminated quoted field.');
  if (cell || row.length || (source && !/[\r\n]$/.test(source))) { row.push(cell); rows.push(row); }
  const records = rows.filter(r => r.some(value => value !== ''));
  if (!records.length || records[0].length !== 3 || records[0][0] !== 'Record type' || records[0][1] !== 'Key' || records[0][2] !== 'JSON data') {
    throw new Error('This is not a supported Pick Track backup CSV.');
  }
  const result = { orders: [], days: [], meta: [] }, keys = { order: new Set(), day: new Set(), meta: new Set() };
  let version = null; const backupKeys = new Set();
  for (const [index, fields] of records.slice(1).entries()) {
    if (fields.length !== 3) throw new Error('CSV row ' + (index + 2) + ' must contain three fields.');
    const [type, key, json] = fields;
    let value;
    try { value = JSON.parse(json); } catch { throw new Error('CSV row ' + (index + 2) + ' contains invalid JSON.'); }
    if (type === 'backup') {
      if (!['version', 'exportedAt'].includes(key) || backupKeys.has(key)) throw new Error('The backup metadata is invalid.');
      backupKeys.add(key);
      if (key === 'version') {
        if (value !== BACKUP_VERSION) throw new Error('This backup version is not supported.');
        version = value;
      } else if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || isNaN(new Date(value).getTime())) throw new Error('The backup export date is invalid.');
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(keys, type)) throw new Error('CSV row ' + (index + 2) + ' has an unknown record type.');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('CSV row ' + (index + 2) + ' must contain a JSON object.');
    const repeatedExportDate = type === 'meta' && key === 'lastBackupExport' && keys.meta.has(key);
    if (keys[type].has(key) && !repeatedExportDate) throw new Error('The backup contains duplicate ' + type + ' keys.');
    if (type === 'order' && (
      !Number.isSafeInteger(value.id) || value.id < 1 || key !== String(value.id) || !validDate(value.date) ||
      !Number.isSafeInteger(value.requested) || value.requested < 1 ||
      (value.missing != null && (!Array.isArray(value.missing) || value.missing.some(part => !Number.isSafeInteger(part) || part < 1) || value.missing.reduce((sum, part) => sum + part, 0) > value.requested)) ||
      (value.found != null && (!Number.isSafeInteger(value.found) || value.found < 0 || value.found > value.requested)) ||
      ['ts', 'startedAt', 'completedAt', 'pauseStartedAt'].some(field => value[field] != null && !Number.isFinite(value[field])) ||
      (value.pausedSec != null && (!Number.isSafeInteger(value.pausedSec) || value.pausedSec < 0)) ||
      (value.store != null && (typeof value.store !== 'string' || cleanStore(value.store) !== value.store)) ||
      (value.wmsPerf != null && (!Number.isFinite(value.wmsPerf) || value.wmsPerf < 0 || value.wmsPerf > 999.99)) ||
      ['manual', 'imported', 'noFour', 'cageOk'].some(field => value[field] != null && typeof value[field] !== 'boolean')
    )) {
      throw new Error('CSV row ' + (index + 2) + ' contains an invalid order record.');
    }
    if (type === 'day' && (
      !validDate(value.date) || key !== value.date ||
      !validTime(value.start) || !validTime(value.end) ||
      (value.target != null && (!Number.isSafeInteger(value.target) || value.target < 1)) ||
      (value.brk != null && (!Number.isFinite(value.brk) || value.brk < 0)) ||
      (value.breaks != null && !validIntervals(value.breaks, false)) ||
      (value.downtimes != null && !validIntervals(value.downtimes, true)) ||
      (value.noFour != null && !validStores(value.noFour)) ||
      (value.breakSuggestionDismissed != null && typeof value.breakSuggestionDismissed !== 'boolean')
    )) {
      throw new Error('CSV row ' + (index + 2) + ' contains an invalid workday record.');
    }
    if (type === 'meta' && (
      typeof value.k !== 'string' || !value.k || key !== value.k ||
      (value.k === 'target' && (!Number.isSafeInteger(value.v) || value.v < 1)) ||
      (value.k === 'noFour' && !validStores(value.v)) ||
      (value.k === 'current' && !validCurrentOrder(value.v)) ||
      (value.k === 'preferences' && !validPreferences(value.v))
    )) {
      throw new Error('CSV row ' + (index + 2) + ' contains an invalid settings record.');
    }
    keys[type].add(key);
    if (repeatedExportDate) {
      const previous = result.meta.findIndex(record => record.k === key);
      result.meta[previous] = value;
    } else {
      result[type === 'order' ? 'orders' : type === 'day' ? 'days' : 'meta'].push(value);
    }
  }
  if (version !== BACKUP_VERSION) throw new Error('The backup is missing its version record.');
  if (!backupKeys.has('exportedAt')) throw new Error('The backup is missing its export date record.');
  return result;
}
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
      const during = ordersDuring(x, os, d);
      L.push(`  Downtime ${i + 1}${x.reason ? ' - ' + x.reason : ''}${during.length ? ' [during ' + during.join(', ') + ']' : ''}: ${t(x.s)} - ${x.e ? t(x.e) : 'in progress'}${sec != null ? ' (' + fmtMin(sec) + ')' : ''}`);
    });
    L.push('Total downtime: ' + fmtMin(s.downtimeSec));
  } else L.push('', 'Downtime: none recorded');
  const rs = os.filter(o => o.noFour), extra = (s.avgTime != null ? ['Average time per order: ' + fmtDur(Math.round(s.avgTime))] : []).concat(wmsLine(os)).concat(rs.length ? ['Orders for stores without four-sided cages: ' + rs.length + ' (cage confirmed on ' + rs.filter(o => o.cageOk).length + ')'] : []);
  if (extra.length) L.push('', ...extra);
  return L.join('\n');
}
if (typeof module !== 'undefined') module.exports = { downtimeDuring, downtimeError, cleanStore, normStore, parseStores, isRestricted, parseBulk, parseBackupCsv, createBackupCsv, upsertMetaRecord, normalizePreferences, breakThresholdReached, isScheduledWorkday, isLive, startMs, parseWms, secOf, span, breakSecs, downtimeSecs, workSecs, durOf, elapsedOrderMs, orderPerformance, targetRemainingById, validateOrderTimeRange, canFinishShift, fmtDur, validateMissing, norm, statusOf, validate, toInt, stats, weekStart, isoWeekNumber, dailyReport, csvCell };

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
let preferences = normalizePreferences(DEFAULT_PREFERENCES);
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 1800); }
function updateProfilePreview() {
  const name = $('#profileName').value.trim(), role = $('#profileRole').value.trim();
  const initials = name ? name.split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase() : 'PT';
  $('#profileInitials').textContent = initials;
  $('#profileSummaryName').textContent = name || 'Your profile';
  $('#profileSummaryRole').textContent = role || 'Saved on this device';
}
function renderSettings() {
  $('#profileName').value = preferences.profile.name;
  $('#profileRole').value = preferences.profile.role;
  document.querySelectorAll('input[name="workingDay"]').forEach(input => {
    input.checked = preferences.workingDays.includes(Number(input.value));
  });
  $('#breakSuggestionEnabled').checked = preferences.breakSuggestion.enabled;
  $('#breakThreshold').value = preferences.breakSuggestion.threshold;
  $('#breakThreshold').disabled = !preferences.breakSuggestion.enabled;
  updateProfilePreview();
  renderHeaderStatus();
}
async function savePreferences(e) {
  e.preventDefault();
  const name = $('#profileName').value.trim(), role = $('#profileRole').value.trim();
  const enabled = $('#breakSuggestionEnabled').checked, enteredThreshold = toInt($('#breakThreshold').value);
  const workingDays = [...document.querySelectorAll('input[name="workingDay"]:checked')].map(input => Number(input.value));
  if (!name) { $('#settingsError').textContent = 'Enter a display name for your local profile.'; return; }
  if (!workingDays.length) { $('#settingsError').textContent = 'Select at least one scheduled workday.'; return; }
  if (enabled && (!Number.isInteger(enteredThreshold) || enteredThreshold < 1 || enteredThreshold > 100)) {
    $('#settingsError').textContent = 'Break suggestion target must be a whole percentage from 1 to 100.';
    return;
  }
  const threshold = Number.isInteger(enteredThreshold) && enteredThreshold >= 1 && enteredThreshold <= 100
    ? enteredThreshold : preferences.breakSuggestion.threshold;
  const next = {
    profile: { name: name.slice(0, 60), role: role.slice(0, 60) },
    breakSuggestion: { enabled, threshold },
    workingDays
  };
  $('#settingsError').textContent = '';
  try {
    await q('meta', 'readwrite', s => s.put({ k: 'preferences', v: next }));
    preferences = next;
    renderSettings();
    render();
    renderShift();
    renderCur();
    toast('Profile and settings saved');
  } catch (error) {
    $('#settingsError').textContent = `Could not save profile and settings: ${error.message}`;
  }
}
function renderBreakSuggestion(s) {
  const threshold = preferences.breakSuggestion.threshold;
  const visible = preferences.breakSuggestion.enabled && date === runDate && isLive(day) && !day.end &&
    !cur && !openBreak() && !openDowntime() && !day.breakSuggestionDismissed &&
    breakThresholdReached(s.picked, s.target, threshold);
  const banner = $('#breakSuggestion');
  banner.hidden = !visible;
  if (visible) {
    const message = `You've picked ${n0(s.picked)} of ${n0(s.target)} pieces (${threshold}% target reached). Consider taking a break.`;
    if ($('#breakSuggestionText').textContent !== message) $('#breakSuggestionText').textContent = message;
  }
}

async function load() {
  $('#breakSuggestionError').textContent = '';
  orders = ((await q('orders', 'readonly', s => s.index('date').getAll(date))) || []).map(norm);
  day = (await q('days', 'readonly', s => s.get(date))) || { date, target: defTarget, start: '', end: '', brk: 0, breaks: [], downtimes: [], noFour: defNoFour.slice() };
  $('#date').value = date; $('#dtErr').textContent = ''; $('#dtFrom').value = $('#dtTo').value = '';
  otherDay = cur && cur.date !== date ? await q('days', 'readonly', s => s.get(cur.date)) : null;
  day.breaks = day.breaks || []; day.downtimes = day.downtimes || []; day.noFour = day.noFour || []; renderShift();
  render(); renderCur();
}
function render() {
  const s = stats(orders, day, liveSec());
  const cell = (v, l) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`;
  $('#hero').innerHTML = '<div class="hero"><div class="grid3">' + cell(n0(s.picked), 'Picked') + cell(n0(s.target), 'Daily target') + cell(n0(s.remaining), 'Remaining') +
    '</div><div class="bar"><div style="width:' + Math.min(100, s.targetPct) + '%"></div></div><div class="pct">' + s.targetPct.toFixed(1) + '% of target</div></div>';
  const statCard = (icon, value, label, tone = '') => `<div class="stat ${tone}"><span class="stat-icon" aria-hidden="true"><svg class="ui-icon"><use href="#i-${icon}"></use></svg></span><div><b>${value}</b><span>${label}</span></div></div>`;
  $('#stats').innerHTML = '<div class="grid stats-grid">' +
    statCard('package', s.n, 'Orders') + statCard('order', n0(s.req), 'Requested') + statCard('close', n0(s.short), 'Shortage', 'stat-warn') +
    statCard('chart', s.prod.toFixed(1) + '%', 'Pick rate', 'stat-good') + statCard('clock', s.pph == null ? '-' : s.pph.toFixed(1), 'Pieces / hour', 'stat-good') +
    statCard('timer', s.avgTime == null ? '-' : fmtDur(Math.round(s.avgTime)), 'Avg time / order') + '</div>';
  $('#count').textContent = String(s.n); $('#heroChip').textContent = n0(s.picked) + ' / ' + n0(s.target); $('#repDate').textContent = fmtDate(date);
  const shown = withDowntime(orders, day), performance = orderPerformance(shown);
  const targetRemaining = targetRemainingById(shown, s.target);
  $('#list').innerHTML = shown.length ? shown.map((o, i) => ({ o, i })).reverse().map(({ o, i }) => {
    const st = statusOf(o.requested, o.found);
    const du = durOf(o);
    const previous = performance.previousById.get(o.id);
    const tags = [
      o.hits.length ? '<span class="tag dt">Downtime during order</span>' : '',
      o.manual ? '<span class="tag">Added manually</span>' : o.imported ? '<span class="tag">Imported</span>' : '',
      o.noFour ? '<span class="tag cage">No four-sided cages' + (o.cageOk ? ' &#10003;' : '') + '</span>' : '',
      !o.manual && du != null && du === performance.bestDurationSec ? '<span class="tag best-order">Best duration</span>' : '',
      o.wmsPerf != null && o.wmsPerf === performance.bestWms ? '<span class="tag best-order">Best WMS</span>' : ''
    ].filter(Boolean).join('');
    const previousDuration = previous ? durOf(previous) : null;
    const wmsDelta = previous && o.wmsPerf != null && previous.wmsPerf != null ? o.wmsPerf - previous.wmsPerf : null;
    const comparison = previous ? [
      du != null && previousDuration != null ? {
        text: du < previousDuration ? fmtDur(previousDuration - du) + ' faster' : du > previousDuration ? fmtDur(du - previousDuration) + ' slower' : 'Same duration',
        tone: du < previousDuration ? 'better' : du > previousDuration ? 'worse' : 'same'
      } : null,
      wmsDelta != null ? {
        text: 'WMS ' + (wmsDelta > 0 ? '+' : '') + wmsDelta.toFixed(1) + ' pts',
        tone: wmsDelta > 0 ? 'better' : wmsDelta < 0 ? 'worse' : 'same'
      } : null
    ].filter(Boolean) : [];
    const times = o.startedAt ? `<div class="order-times">
      <span class="time-point"><small>Started</small><b>${esc(fmtOrderTime(o.startedAt))}</b></span>
      ${o.completedAt ? `<span class="time-point"><small>Finished</small><b>${esc(fmtOrderTime(o.completedAt))}</b></span>` : ''}
      ${du != null ? `<span class="time-point time-duration"><small>Duration</small><b>${fmtDur(du)}</b></span>` : ''}
    </div>` : '';
    return `<li class="o ${st.replace(' ', '')}">
      <div class="order-head"><div class="order-id"><span class="order-number"><small>ORDER</small><b>#${i + 1}</b></span>${o.store ? `<span class="order-store"><small>STORE</small><b>${esc(o.store)}</b></span>` : ''}</div><span class="pill">${st}</span></div>
      ${tags || o.wmsPerf != null ? `<div class="order-highlights">${tags ? '<div class="order-tags">' + tags + '</div>' : ''}${o.wmsPerf != null ? `<div class="wms-performance"><span>WMS performance</span><b>${o.wmsPerf}%</b></div>` : ''}</div>` : ''}
      ${times}
      ${comparison.length ? `<div class="order-comparison"><small>vs previous order</small>${comparison.map(item => `<span class="${item.tone}">${item.text}</span>`).join('')}</div>` : ''}
      ${o.hits.length ? `<div class="order-downtime"><b>Downtime during this order: ${fmtMin(o.downtimeSec)}</b>${o.hits.map(h => `<span>${h.x.s.slice(0, 5)} to ${h.x.e ? h.x.e.slice(0, 5) : 'now'}, ${esc(h.x.reason || 'no reason given')}</span>`).join('')}</div>` : ''}
      <div class="om"><span class="metric"><span>Requested</span><b>${o.requested}</b></span><span class="metric"><span>Missing</span><b>${o.missingTotal}</b></span><span class="metric picked"><span>Picked</span><b>${o.found}</b></span></div>
      <div class="target-left"><span>Left for target</span><b>${n0(targetRemaining.get(o.id) ?? s.remaining)}</b></div>
      ${o.missing.length > 1 ? `<div class="order-missing">Missing entries: ${o.missing.join(' + ')}</div>` : ''}
      <div class="acts"><button data-edit="${o.id}" class="icon-button"><svg class="ui-icon" aria-hidden="true"><use href="#i-edit"></use></svg><span>Edit</span></button><button class="del icon-button" data-del="${o.id}"><svg class="ui-icon" aria-hidden="true"><use href="#i-trash"></use></svg><span>Delete</span></button></div></li>`;
  }).join('') : '<li class="empty">No orders yet for this day. Enter the first one above.</li>';
  $('#report').value = dailyReport(date, orders, day, liveSec());
  $('#report').rows = Math.min(32, $('#report').value.split('\n').length + 1);
  renderReportView(s);
  renderBreakSuggestion(s);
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
  day.start = ns; day.end = ne; await persistDay();
}
const nowStr = () => new Date().toTimeString().slice(0, 8);
const nowSec = () => secOf(nowStr());
const liveSec = () => isLive(day) ? nowSec() : null;
const fmtHM = sec => Math.floor(sec / 3600) + 'h ' + String(Math.floor(sec % 3600 / 60)).padStart(2, '0') + 'm';
const openBreak = () => { const b = day.breaks[day.breaks.length - 1]; return b && !b.e ? b : null; };
const openDowntime = () => day.downtimes.find(x => !x.e) || null;
let otherDay = null;
const curHits = () => downtimeDuring({ startedAt: cur.ts }, cur.date === date ? day : otherDay);
const curElapsed = () => elapsedOrderMs(Object.assign({}, cur, { downtimeSec: sumSec(curHits()) }));
async function releasePause(x) {   // give back time a changed or deleted downtime had paused
  const one = Object.assign({}, day, { downtimes: [x] });
  for (const o of orders) {
    const h = downtimeDuring(o, one)[0];
    if (!h || !o.pausedSec) continue;
    o.pausedSec = Math.max(0, o.pausedSec - h.sec);
    const { missingTotal, ...rec } = o;
    await q('orders', 'readwrite', s => s.put(rec));
  }
  if (cur && cur.date === date) {
    if (!x.e) delete cur.pauseStartedAt;
    else if (cur.pausedSec) cur.pausedSec = Math.max(0, cur.pausedSec - sumSec(downtimeDuring({ startedAt: cur.ts }, one)));
    await saveCur();
  }
}
async function addDowntime() {
  const s = $('#dtFrom').value, e = $('#dtTo').value;
  const err = date > ymd(new Date()) ? 'Downtime cannot be added to a future date.' : downtimeError(day, s, e);
  $('#dtErr').textContent = err; if (err) return;
  day.downtimes.push({ s: s + ':00', e: e + ':00', reason: $('#downtimeReason').value.trim() });
  day.downtimes.sort((a, b) => msOf(day, a.s) - msOf(day, b.s));
  $('#dtFrom').value = $('#dtTo').value = $('#downtimeReason').value = '';
  await persistDay(); toast('Downtime added');
}
function renderHeaderStatus() {
  const el = $('#headerStatus');
  if (!el) return;
  if (cur) {
    const elapsed = Math.floor(curElapsed() / 1000);
    el.textContent = 'ORDER ' + fmtDur(elapsed);
  } else if (day) {
    const downtime = openDowntime(), breakTime = openBreak();
    if (downtime) {
      el.textContent = 'DOWNTIME ' + fmtDur(span(secOf(downtime.s), nowSec()));
    } else if (breakTime) {
      el.textContent = 'BREAK ' + fmtDur(span(secOf(breakTime.s), nowSec()));
    } else if (isLive(day)) {
      const started = startMs(day);
      el.textContent = 'SHIFT ' + fmtDur(Math.max(0, Math.floor((Date.now() - started) / 1000)));
    } else {
      el.textContent = preferences.profile.name || 'Your profile';
    }
  } else {
    el.textContent = preferences.profile.name || 'Your profile';
  }
  const tag = el.closest('.brand-tag');
  if (tag) {
    const timerActive = !!cur || !!(day && (openBreak() || openDowntime() || isLive(day)));
    tag.classList.toggle('is-timer', timerActive);
  }
}
const fmtOrderTime = ms => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
function renderShift() {
  $('#target').value = day.target; $('#start').value = day.start ? day.start.slice(0, 5) : ''; $('#end').value = day.end ? day.end.slice(0, 5) : '';
  $('#noFour').value = (day.noFour || []).join(', '); updateStoreWarn();
  const ob = openBreak(), od = openDowntime(), bb = $('#breakBtn'), dbb = $('#downtimeBtn');
  $('#breakBtnLabel').textContent = ob ? 'End break' : 'Start break'; $('#breakBtn use').setAttribute('href', ob ? '#i-stop' : '#i-play'); bb.classList.toggle('on', !!ob);
  $('#downtimeBtnLabel').textContent = od ? 'End downtime' : 'Start downtime'; $('#downtimeBtn use').setAttribute('href', od ? '#i-stop' : '#i-play'); dbb.classList.toggle('on', !!od);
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
    const during = ordersDuring(x, orders, day).concat(cur && cur.date === date && curHits().some(h => h.x === x) ? ['the open order'] : []);
    return `<li><span class="bn">Downtime ${i + 1}${x.reason ? ': ' + esc(x.reason) : ''}${during.length ? `<small class="during">During ${esc(during.join(', '))}</small>` : ''}</span><b class="bd"${open ? ' id="dLive"' : ''}>${open ? '' : fmtMin(span(secOf(x.s), secOf(x.e)))}</b><button class="del" data-ddel="${i}" aria-label="Delete downtime ${i + 1}">Delete</button>
      <div class="tin"><input type="time" data-ds="${i}" value="${x.s.slice(0, 5)}" aria-label="Downtime ${i + 1} start">${open ? '<span class="note">in progress</span>' : `<input type="time" data-de="${i}" value="${x.e.slice(0, 5)}" aria-label="Downtime ${i + 1} end">`}<label class="dr">Reason<input type="text" data-dr="${i}" maxlength="80" value="${esc(x.reason || '')}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="Downtime ${i + 1} reason"></label></div></li>`;
  }).join('');
  $('#downtimes').innerHTML = html || '<li class="empty">No downtime recorded.</li>';
  tick();
}
async function startShift() {
  if (date === ymd(new Date()) && !isScheduledWorkday(date, preferences.workingDays)) { toast('Today is marked as a day off in Profile & Settings'); return; }
  if (day.start || date !== ymd(new Date()) || runDate) { toast('Shift cannot be started now'); return; }
  day.start = nowStr(); day.end = ''; await persistDay(); toast('Shift started ' + day.start.slice(0, 5));
}
async function endShift() {
  if (!day.start || day.end) return;
  if (cur) { toast('Complete or cancel the open order first'); return; }
  if (openBreak() || openDowntime()) { toast('End your break or downtime first'); return; }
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
  if (ob) { ob.e = nowStr(); toast('Break ended'); } else {
    if (preferences.breakSuggestion.enabled && breakThresholdReached(stats(orders, day, liveSec()).picked, day.target || defTarget, preferences.breakSuggestion.threshold)) day.breakSuggestionDismissed = true;
    day.breaks.push({ s: nowStr(), e: '' }); toast('Break started');
  }
  await persistDay();
}
async function toggleDowntime() {
  const od = openDowntime();
  if (!od && date !== runDate) { toast('Downtime can only be started during a running shift'); return; }
  if (!od && openBreak()) { toast('End your break before starting downtime'); return; }
  if (od) {
    od.e = nowStr();
    if (cur && cur.pauseStartedAt != null) {
      cur.pausedSec = (cur.pausedSec || 0) + Math.max(0, Math.round((Date.now() - cur.pauseStartedAt) / 1000));
      delete cur.pauseStartedAt;
      await saveCur();
    }
    toast('Downtime ended');
  }
  else {
    const reason = $('#downtimeReason').value.trim();
    day.downtimes.push({ s: nowStr(), e: '', reason });
    if (cur) { cur.pauseStartedAt = Date.now(); await saveCur(); }
    $('#downtimeReason').value = '';
    toast('Downtime started');
  }
  await persistDay();
}
const curMissing = () => cur ? cur.parts.reduce((x, y) => x + y, 0) : 0;
const saveCur = () => q('meta', 'readwrite', s => cur ? s.put({ k: 'current', v: cur }) : s.delete('current'));
const canReopen = () => !!day && !!day.start && !!day.end && isLive(Object.assign({}, day, { end: '' })) && (!runDate || runDate === date);
function canFinishShift(workday, hasOrder, hasBreak, hasDowntime) {
  return !!workday && !!workday.start && !workday.end && !hasOrder && !hasBreak && !hasDowntime;
}
const canOrder = () => !cur && !!day && date === runDate && !!day.start && !day.end && !openBreak() && !openDowntime();
async function refreshRun() {
  const ds = await q('days', 'readonly', s => s.getAll());
  const live = ds.filter(d => isLive(d)).map(d => d.date).sort();
  runDate = live.length ? live[live.length - 1] : null;
}
function startHint() {
  if (date !== ymd(new Date())) return 'Shifts can only be started for today. Tap Today first.';
  if (!isScheduledWorkday(date, preferences.workingDays)) return 'Today is set as a day off. Update your scheduled shift days in Profile & Settings to start a shift.';
  if (runDate && runDate !== date) return 'Finish the running shift on ' + fmtDate(runDate) + ' first.';
  return 'Tap Start shift when you begin. Orders can only be added during a running shift.';
}
function guardText() {
  if (canOrder()) return '';
  if (day.start && !day.end && (openBreak() || openDowntime())) return openDowntime() ? 'Downtime is being recorded. End downtime before starting another order.' : 'A break is in progress. End the break before starting another order.';
  if (day.end) return 'The shift for ' + fmtDate(date) + ' is finished (' + day.end.slice(0, 5) + '). ' + (canReopen() ? 'Reopen it to keep adding orders, or add missed orders under Orders.' : 'Use Add missed orders (under Orders) for anything you missed.');
  if (day.start) return 'The shift for ' + fmtDate(date) + ' was never finished. Enter its finish time under Target and working time.';
  if (runDate && runDate !== date) return 'A shift is running on ' + fmtDate(runDate) + '. Open it to add orders.';
  if (date === ymd(new Date()) && !isScheduledWorkday(date, preferences.workingDays)) return 'Today is set as a day off. Update your scheduled shift days in Profile & Settings to start a shift.';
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
    return row(`Downtime ${i + 1}${x.reason ? ' - ' + esc(x.reason) : ''} <small>${t(x.s)} - ${x.e ? t(x.e) : 'in progress'}${ordersDuring(x, orders, day).map(n => ', during ' + esc(n)).join('')}</small>`, sec != null ? fmtMin(sec) : '-');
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
  $('#bannerStart').hidden = !(t && !day.start && !runDate && date === ymd(new Date()) && isScheduledWorkday(date, preferences.workingDays));
}
function shiftControls() {
  if (!day) return;
  const started = !!day.start, finished = !!day.end, ob = openBreak(), od = openDowntime();
  $('#startShift').disabled = !(!started && date === ymd(new Date()) && !runDate && isScheduledWorkday(date, preferences.workingDays));
  $('#endShift').disabled = !canFinishShift(day, !!cur, !!ob, !!od);
  $('#breakBtn').disabled = !(date === runDate || ob) || (!ob && (!!cur || !!od));
  $('#downtimeBtn').disabled = !(date === runDate || od) || (!od && !!ob);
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
  $('#entries').innerHTML = cur.parts.map((n, i) => `<li><span class="entry-number">#${i + 1}</span><input type="text" inputmode="numeric" pattern="[0-9]*" value="${n}" data-i="${i}" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="Missing entry ${i + 1}"><button class="del icon-button" data-d="${i}" aria-label="Delete missing entry ${i + 1}"><svg class="ui-icon" aria-hidden="true"><use href="#i-trash"></use></svg><span>Delete</span></button></li>`).join('');
  if (document.activeElement !== $('#wms')) $('#wms').value = cur.wms || '';
  if (document.activeElement !== $('#pStore')) $('#pStore').value = cur.store || '';
  updateCurWarn();
  const notes = [];
  if (cur.date !== date) notes.push('This order belongs to ' + fmtDate(cur.date, true) + '.');
  if (openDowntime()) notes.push('Order timer paused while downtime is recorded.');
  const hits = curHits();
  if (hits.length) notes.push('Downtime during this order: ' + fmtMin(sumSec(hits)) + '.');
  $('#pNote').textContent = notes.join(' ');
  tick();
}
function tick() {
  renderHeaderStatus();
  if (cur) {
    $('#pTimer').textContent = fmtDur(Math.floor(curElapsed() / 1000));
    $('#openChip').textContent = $('#pTimer').textContent;
    $('#confirm').disabled = !!openDowntime();
  }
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
    if (ob || od) note += (note ? ' ' : '') + 'End your break or downtime before finishing the shift.';
  }
  $('#shiftNote').textContent = note;
  $('#sumStat').textContent = ob ? 'On break' : od ? 'Downtime' : day.start && !day.end ? 'Shift running' : day.end ? 'Shift done' : '';
  renderBreakSuggestion(stats(orders, day, ns));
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
  if (openDowntime()) { toast('End downtime before completing this order'); return; }
  const w = parseWms($('#wms').value);
  if (w.err) { $('#pErr').textContent = w.err; return; }
  const restricted = isRestricted(cur.store, curList());
  if (restricted && !cur.cageOk && !confirm('Store ' + cur.store + ' cannot receive four-sided cages.\n\nDid you choose the right cage?\n\nOK = yes, complete the order. Cancel = go back.')) return;
  if ($('#qty').value.trim() && !(await addQty(toInt($('#qty').value)))) return;
  const m = curMissing();
  if (m === cur.requested && !confirm('Everything is missing. Complete this order as NO STOCK?')) return;
  const now = Date.now(), o = { date: cur.date, requested: cur.requested, missing: cur.parts.slice(), ts: now, startedAt: cur.ts, completedAt: now };
    if (cur.pausedSec) o.pausedSec = cur.pausedSec;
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
  const r = toInt($('#bulkReq').value), m = toInt($('#bulkMiss').value), w = parseWms($('#bulkWms').value);
  const validation = validateMissing(r, m) || w.err;
  if (validation) { err(validation); return; }
  const started = $('#bulkStart').value, finished = $('#bulkFinish').value;
  const timeError = validateOrderTimeRange(date, started, finished);
  if (timeError) { err(timeError); return; }
  if (!started && finished) { err('Enter a start time before adding a finish time.'); return; }
  if (!confirm('Add this missed order to ' + fmtDate(date, true) + '?')) return;
  const o = { date, requested: r, missing: m > 0 ? [m] : [], ts: Date.now(), manual: true };
  const store = cleanStore($('#bulkStore').value);
  if (store) o.store = store;
  if (w.v != null) o.wmsPerf = w.v;
  if (store && isRestricted(store, day.noFour)) {
    o.noFour = true;
    o.cageOk = $('#bulkCageOk').checked;
  }
  if (started) {
    const startedAt = new Date(date + 'T' + (started.length === 5 ? started + ':00' : started)).getTime();
    if (!Number.isFinite(startedAt)) { err('Enter a valid start time.'); return; }
    o.startedAt = startedAt; o.ts = startedAt;
    if (finished) {
      const completedAt = new Date(date + 'T' + (finished.length === 5 ? finished + ':00' : finished)).getTime();
      if (!Number.isFinite(completedAt)) { err('Enter a valid finish time.'); return; }
      o.completedAt = completedAt;
    }
  } else if (finished) {
    err('Enter a start time before adding a finish time.'); return;
  }
  o.id = await q('orders', 'readwrite', s => s.add(o));
  orders.push(norm(o));
  $('#bulkReq').value = $('#bulkMiss').value = $('#bulkStore').value = $('#bulkWms').value = '';
  $('#bulkCageOk').checked = false; $('#bulkCageField').hidden = true;
  $('#bulkStart').value = $('#bulkFinish').value = '';
  err(''); render(); $('#bulkDlg').close(); toast('Missed order added');
}
const readFile = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsText(f); });
let historyDayLimit = 20, historyWeekLimit = 12;
let historyRows = [], historyWeeks = [];
async function showHistory() {
  const all = (await q('orders', 'readonly', s => s.getAll())).map(norm), ds = await q('days', 'readonly', s => s.getAll());
  const by = {}; all.forEach(o => (by[o.date] = by[o.date] || []).push(o));
  const meta = Object.fromEntries(ds.map(d => [d.date, d]));
  const workdayDates = new Set([...Object.keys(by), ...ds.map(d => d.date)]);
  historyRows = [...workdayDates].sort().reverse().map(d => ({ d, s: stats(by[d] || [], meta[d]) }));
  const top = Math.max(0, ...historyRows.map(r => r.s.picked));
  const visibleDays = historyRows.slice(0, historyDayLimit);
  $('#historyDayCount').textContent = `${historyRows.length} ${historyRows.length === 1 ? 'day' : 'days'}`;
  $('#days').innerHTML = visibleDays.length ? visibleDays.map(({ d, s }) => `<button class="row${s.picked === top && top ? ' best' : ''}" data-open="${d}">
    <b>${fmtDate(d)}${s.picked === top && top ? ' (most productive)' : ''}</b><b>${n0(s.picked)} picked</b>
    <span class="m">${s.n} orders, shortage ${n0(s.short)}, target ${s.targetPct.toFixed(0)}%${s.pph ? ', ' + s.pph.toFixed(0) + '/h' : ''}</span><i style="width:${top ? s.picked / top * 100 : 0}%"></i></button>`).join('') +
    (historyRows.length > historyDayLimit ? `<button id="loadMoreDays" class="history-load-more" type="button">Show more workdays (${historyRows.length - historyDayLimit} remaining)</button>` : '')
    : '<p class="empty">No saved workdays yet.</p>';
  const wk = {};
  historyRows.forEach(({ d, s }) => { const w = wk[weekStart(d)] = wk[weekStart(d)] || { days: 0, n: 0, picked: 0, short: 0 }; w.days++; w.n += s.n; w.picked += s.picked; w.short += s.short; });
  historyWeeks = Object.keys(wk).sort().reverse();
  $('#historyWeekCount').textContent = `${historyWeeks.length} ${historyWeeks.length === 1 ? 'week' : 'weeks'}`;
  $('#weeks').innerHTML = historyWeeks.length ? historyWeeks.slice(0, historyWeekLimit).map(k => {
    const w = wk[k];
    return `<div class="row"><b>Week ${isoWeekNumber(k)} <small>${fmtDate(k)}</small></b><b>${n0(w.picked)} picked</b><span class="m">${w.days} days, ${w.n} orders, shortage ${n0(w.short)}, average ${n0(w.picked / w.days)} per day</span></div>`;
  }).join('') + (historyWeeks.length > historyWeekLimit ? `<button id="loadMoreWeeks" class="history-load-more" type="button">Show more weeks (${historyWeeks.length - historyWeekLimit} remaining)</button>` : '')
    : '<p class="empty">No weeks yet.</p>';
}
function download(name, text) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv' }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function exportBackup() {
  const exportedAt = new Date().toISOString();
  const [orders, days, meta] = await Promise.all([
    q('orders', 'readonly', s => s.getAll()),
    q('days', 'readonly', s => s.getAll()),
    q('meta', 'readonly', s => s.getAll())
  ]);
  const normalizedMeta = upsertMetaRecord(meta.map(record => record.k === 'preferences' ? { ...record, v: normalizePreferences(record.v) } : record), { k: 'lastBackupExport', v: exportedAt });
  await q('meta', 'readwrite', s => s.put({ k: 'lastBackupExport', v: exportedAt }));
  download(`pick-track-backup-${ymd(new Date())}.csv`, createBackupCsv({ orders, days, meta: normalizedMeta }, exportedAt));
  renderBackupStatus(exportedAt);
}
let backupData = null;
function renderBackupStatus(value) {
  const el = $('#backupStatus');
  if (!value) { el.textContent = 'No backup exported from this device yet.'; return; }
  const date = new Date(value);
  el.textContent = isNaN(date.getTime())
    ? 'Backup export date unavailable.'
    : 'Last backup exported ' + date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) + '.';
}
async function onBackupFile() {
  const file = $('#backupFile').files[0];
  backupData = null; $('#backupRestore').disabled = true; $('#backupError').textContent = ''; $('#backupPreview').textContent = '';
  if (!file) return;
  if (file.size > 5e7) { $('#backupError').textContent = 'That file is too large (maximum 50 MB).'; return; }
  try {
    backupData = parseBackupCsv(await readFile(file));
    $('#backupPreview').textContent = `${backupData.orders.length} orders, ${backupData.days.length} workdays, and ${backupData.meta.length} settings records found.`;
    $('#backupRestore').disabled = false;
  } catch (error) {
    $('#backupError').textContent = `Could not read this backup: ${error.message}`;
  }
}
async function restoreBackup() {
  if (!backupData) return;
  const { orders, days, meta } = backupData;
  const message = `Replace ALL data saved on this device with this backup?\n\n${orders.length} orders, ${days.length} workdays, and ${meta.length} settings records will be restored. Any current records not in this file, including an open order, will be permanently removed. This cannot be undone.`;
  if (!confirm(message)) return;
  $('#backupRestore').disabled = true; $('#backupError').textContent = '';
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['orders', 'days', 'meta'], 'readwrite');
      const orderStore = tx.objectStore('orders'), dayStore = tx.objectStore('days'), metaStore = tx.objectStore('meta');
      orderStore.clear(); dayStore.clear(); metaStore.clear();
      orders.forEach(record => orderStore.put(record));
      days.forEach(record => dayStore.put(record));
      meta.forEach(record => metaStore.put(record));
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('The database transaction failed.'));
    });
  } catch (error) {
    $('#backupError').textContent = `Restore failed; the database transaction was rolled back and existing data was preserved: ${error.message}`;
    $('#backupRestore').disabled = false;
    return;
  }
  try {
    const [target, noFour, current, savedPreferences] = await Promise.all([
      q('meta', 'readonly', s => s.get('target')),
      q('meta', 'readonly', s => s.get('noFour')),
      q('meta', 'readonly', s => s.get('current')),
      q('meta', 'readonly', s => s.get('preferences'))
    ]);
    defTarget = target ? target.v : DEFAULT_TARGET;
    defNoFour = noFour ? noFour.v || [] : [];
    cur = current ? current.v : null;
    preferences = normalizePreferences(savedPreferences ? savedPreferences.v : DEFAULT_PREFERENCES);
    renderSettings();
    await refreshRun();
    date = cur ? cur.date : (runDate || ymd(new Date()));
    await load();
    backupData = null; $('#backupFile').value = ''; $('#backupPreview').textContent = '';
    toast('Backup restored');
  } catch (error) {
    $('#backupError').textContent = `Backup was restored, but the app could not refresh its display: ${error.message}. Reload the page to see the restored data.`;
  }
}
async function init() {
  db = await openDB();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  const m = await q('meta', 'readonly', s => s.get('target')); if (m) defTarget = m.v;
  const m2 = await q('meta', 'readonly', s => s.get('noFour')); if (m2) defNoFour = m2.v || [];
  const savedPreferences = await q('meta', 'readonly', s => s.get('preferences'));
  preferences = normalizePreferences(savedPreferences ? savedPreferences.v : DEFAULT_PREFERENCES);
  const lastBackupExport = await q('meta', 'readonly', s => s.get('lastBackupExport'));
  renderBackupStatus(lastBackupExport ? lastBackupExport.v : null);
  renderSettings();
  const c = await q('meta', 'readonly', s => s.get('current')); cur = c ? c.v : null;
  await refreshRun(); date = cur ? cur.date : (runDate || ymd(new Date())); await load();
  $('#addForm').addEventListener('submit', startOrder);
  $('#qty').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addQty(toInt($('#qty').value)); } });
  $('#qAdd').onclick = () => addQty(toInt($('#qty').value));
  $('#entries').addEventListener('change', e => { if (e.target.dataset.i != null) editEntry(+e.target.dataset.i, toInt(e.target.value)); });
  $('#entries').addEventListener('click', e => {
    const button = e.target.closest('[data-d]');
    if (button) delEntry(+button.dataset.d);
  });
  $('#wms').addEventListener('input', async () => { if (cur) { cur.wms = $('#wms').value; await saveCur(); } });
  $('#confirm').onclick = completeOrder; $('#cancel').onclick = cancelOrder;
  $('#date').addEventListener('change', e => { if (e.target.value) { date = e.target.value; load(); } });
  $('#todayBtn').onclick = () => { date = ymd(new Date()); load(); };
  $('#settingsForm').addEventListener('submit', savePreferences);
  ['profileName', 'profileRole'].forEach(id => $('#' + id).addEventListener('input', updateProfilePreview));
  $('#breakSuggestionEnabled').addEventListener('change', e => { $('#breakThreshold').disabled = !e.target.checked; });
  $('#suggestBreakStart').onclick = () => { $('#breakSuggestionError').textContent = ''; toggleBreak(); };
  $('#dismissBreakSuggestion').onclick = async () => {
    day.breakSuggestionDismissed = true;
    $('#breakSuggestionError').textContent = '';
    try {
      await persistDay();
      toast('Break suggestion dismissed for today');
    } catch (error) {
      day.breakSuggestionDismissed = false;
      render();
      $('#breakSuggestionError').textContent = `Could not dismiss the suggestion: ${error.message}`;
    }
  };
  ['target', 'start', 'end'].forEach(id => $('#' + id).addEventListener('change', saveFields));
  $('#bannerStart').onclick = startShift;
  $('#store').addEventListener('input', updateStoreWarn);
  $('#pStore').addEventListener('input', async () => { if (!cur) return; cur.store = cleanStore($('#pStore').value); await saveCur(); updateCurWarn(); });
  $('#cageOk').addEventListener('change', async () => { if (cur) { cur.cageOk = $('#cageOk').checked; await saveCur(); } });
  $('#noFour').addEventListener('change', async () => { day.noFour = parseStores($('#noFour').value); defNoFour = day.noFour.slice(); await q('meta', 'readwrite', s => s.put({ k: 'noFour', v: defNoFour })); await persistDay(); });
  $('#reopenBtn').onclick = reopenShift; $('#bannerReopen').onclick = reopenShift; $('#bulkAdd').onclick = bulkAdd;
  $('#openBulkDialog').onclick = () => { $('#bulkDialogDate').textContent = 'Enter the order details for ' + fmtDate(date, true) + '.'; $('#bulkErr').textContent = ''; $('#bulkReq').value = $('#bulkMiss').value = $('#bulkStore').value = $('#bulkWms').value = ''; $('#bulkCageOk').checked = false; $('#bulkCageField').hidden = true; $('#bulkStart').value = $('#bulkFinish').value = ''; $('#bulkDlg').showModal(); setTimeout(() => $('#bulkReq').focus(), 0); };
  $('#bulkStore').addEventListener('input', () => {
    const store = cleanStore($('#bulkStore').value);
    $('#bulkCageField').hidden = !isRestricted(store, day.noFour);
  });
  $('#bulkCancel').onclick = () => $('#bulkDlg').close();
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
    const control = e.target.closest('[data-bdel], [data-bleg]');
    if (!control) return;
    if (control.dataset.bdel != null && confirm('Delete this break?')) { day.breaks.splice(+control.dataset.bdel, 1); await persistDay(); }
    if (control.dataset.bleg && confirm('Delete the earlier manual break?')) { day.brk = 0; await persistDay(); }
  });
  $('#dtAdd').onclick = addDowntime;
  $('#downtimes').addEventListener('change', async e => {
    const t = e.target, k = t.dataset.ds != null ? 's' : t.dataset.de != null ? 'e' : null;
    if (k) {
      const d = day.downtimes[+(t.dataset.ds ?? t.dataset.de)];
      if (!t.value) { renderShift(); return; }
      if (t.value === d[k].slice(0, 5)) return;
      const next = Object.assign({}, d, { [k]: t.value + ':00' });
      const err = d.e ? downtimeError(day, next.s.slice(0, 5), next.e.slice(0, 5), d) : '';
      if (err) { toast(err); renderShift(); return; }
      if (d.e) await releasePause(d);
      d[k] = next[k];
      await persistDay();
    } else if (t.dataset.dr != null) {
      day.downtimes[+t.dataset.dr].reason = t.value.trim();
      await persistDay();
    }
  });
  $('#downtimes').addEventListener('click', async e => {
    const control = e.target.closest('[data-ddel]');
    if (control && confirm('Delete this downtime record?')) {
      await releasePause(day.downtimes[+control.dataset.ddel]); day.downtimes.splice(+control.dataset.ddel, 1); await persistDay();
    }
  });
  document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
    document.querySelectorAll('nav button').forEach(x => {
      x.classList.toggle('on', x === b);
      if (x === b) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current');
    });
    ['today', 'history', 'reports', 'settings'].forEach(t => $('#tab-' + t).hidden = t !== b.dataset.tab);
    window.scrollTo(0, 0);
    if (b.dataset.tab === 'history') showHistory();
  });
  $('#days').addEventListener('click', e => {
    const more = e.target.closest('#loadMoreDays');
    if (more) { historyDayLimit += 20; showHistory(); }
  });
  $('#weeks').addEventListener('click', e => {
    const more = e.target.closest('#loadMoreWeeks');
    if (more) { historyWeekLimit += 12; showHistory(); }
  });
  $('#list').addEventListener('click', async e => {
    const control = e.target.closest('[data-del], [data-edit]');
    if (!control) return;
    const id = +(control.dataset.del || control.dataset.edit); if (!id) return;
    const o = orders.find(x => x.id === id);
    if (control.dataset.del) {
      if (!confirm(`Delete order (requested ${o.requested}, missing ${o.missingTotal})? This cannot be undone.`)) return;
      await q('orders', 'readwrite', s => s.delete(id)); orders = orders.filter(x => x.id !== id); render(); toast('Order deleted');
    } else {
      editing = o;
      $('#eReq').value = o.requested; $('#eMiss').value = o.missingTotal;
      $('#eStore').value = o.store || ''; $('#eWms').value = o.wmsPerf != null ? o.wmsPerf : '';
      const restricted = isRestricted(o.store, day.noFour);
      $('#eCageField').hidden = !restricted && !o.noFour;
      $('#eCageOk').checked = !!o.cageOk;
      $('#eTimeFields').hidden = o.startedAt == null;
      if (o.startedAt) {
        const start = new Date(o.startedAt), finish = o.completedAt ? new Date(o.completedAt) : null;
        const timeValue = value => value ? String(value.getHours()).padStart(2, '0') + ':' + String(value.getMinutes()).padStart(2, '0') + ':' + String(value.getSeconds()).padStart(2, '0') : '';
        $('#eStart').value = timeValue(start); $('#eFinish').value = timeValue(finish);
      } else { $('#eStart').value = ''; $('#eFinish').value = ''; }
      $('#eErr').textContent = ''; $('#dlg').showModal();
    }
  });
  $('#eCancel').onclick = () => $('#dlg').close();
  $('#editForm').addEventListener('submit', async e => {
    e.preventDefault();
    const r = toInt($('#eReq').value), m = toInt($('#eMiss').value), w = parseWms($('#eWms').value), err = validateMissing(r, m) || w.err;
    if (err) { e.preventDefault(); $('#eErr').textContent = err; return; }
    const rec = { id: editing.id, date: editing.date, requested: r, missing: m > 0 ? [m] : [], ts: editing.ts, startedAt: editing.startedAt, completedAt: editing.completedAt };
    if (w.v != null) rec.wmsPerf = w.v;
    if (editing.manual) rec.manual = true;
    if (editing.pausedSec) rec.pausedSec = editing.pausedSec;
    if (editing.imported) rec.imported = true;
    const stv = cleanStore($('#eStore').value);
    if (stv) {
      rec.store = stv;
      if (isRestricted(stv, day.noFour)) {
        rec.noFour = true;
        rec.cageOk = $('#eCageOk').checked;
      }
    }
    if (editing.startedAt && $('#eStart').value) {
      const toTimestamp = value => value ? new Date(editing.date + 'T' + (value.length === 5 ? value + ':00' : value)).getTime() : null;
      const startedAt = toTimestamp($('#eStart').value), completedAt = $('#eFinish').value ? toTimestamp($('#eFinish').value) : null;
      const timeError = validateOrderTimeRange(editing.date, $('#eStart').value, $('#eFinish').value);
      if (timeError) { $('#eErr').textContent = timeError; return; }
      if (!Number.isFinite(startedAt) || (completedAt != null && !Number.isFinite(completedAt))) { $('#eErr').textContent = 'Enter valid start and finish times.'; return; }
      rec.startedAt = startedAt;
      if (completedAt != null) rec.completedAt = completedAt;
      else delete rec.completedAt;
    }
    await q('orders', 'readwrite', s => s.put(rec));
    orders = orders.map(x => x.id === rec.id ? norm(rec) : x);
    render(); $('#dlg').close(); toast('Order updated');
  });
  $('#days').addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (!b) return; date = b.dataset.open; load(); document.querySelector('[data-tab=today]').click(); });
  $('#copyBtn').onclick = async () => {
    const t = $('#report').value;
    try { await navigator.clipboard.writeText(t); } catch (_) { $('#report').select(); document.execCommand('copy'); }
    toast('Summary copied');
  };
  $('#backupExport').onclick = async () => {
    try { await exportBackup(); } catch (error) { $('#backupError').textContent = `Backup export failed: ${error.message}`; }
  };
  $('#backupFile').addEventListener('change', onBackupFile); $('#backupRestore').onclick = restoreBackup;
  setInterval(tick, 1000);
  $('#ver').textContent = 'Version ' + APP_VERSION;
  if ('serviceWorker' in navigator) {
    const had = !!navigator.serviceWorker.controller; let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !reloaded) { reloaded = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js').then(reg => {
      reg.addEventListener('updatefound', () => toast('Pick Track update downloading'));
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update(); });
    });
  }
}
if (typeof document !== 'undefined') init().catch(e => { document.body.insertAdjacentHTML('afterbegin', '<p style="padding:16px;color:#b3261e">Storage could not be opened: ' + e + '</p>'); });
