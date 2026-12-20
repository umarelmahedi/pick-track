'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { breakThresholdReached, createBackupCsv, dailyReport, downtimeSecs, isScheduledWorkday, normalizePreferences, parseBackupCsv, parseBulk, secOf, stats, workSecs } = require('../app.js');

test('downtime duration includes completed and currently open intervals', () => {
  const day = {
    downtimes: [
      { s: '10:00:00', e: '10:15:00', reason: 'Battery change' },
      { s: '11:00:00', e: '' }
    ]
  };

  assert.equal(downtimeSecs(day, secOf('11:10:00')), 25 * 60);
  assert.equal(downtimeSecs(day), 15 * 60);
});

test('net working time subtracts both breaks and downtime', () => {
  const day = {
    start: '08:00:00',
    end: '17:00:00',
    breaks: [{ s: '12:00:00', e: '12:30:00' }],
    downtimes: [{ s: '14:00:00', e: '14:45:00' }]
  };

  assert.equal(workSecs(day), 7 * 3600 + 45 * 60);
});

test('pieces per hour uses net working time after downtime', () => {
  const day = {
    start: '08:00:00',
    end: '17:00:00',
    breaks: [{ s: '12:00:00', e: '12:30:00' }],
    downtimes: [{ s: '14:00:00', e: '14:45:00' }]
  };
  const result = stats([{ requested: 100, found: 80 }], day);

  assert.equal(result.downtimeSec, 45 * 60);
  assert.equal(result.pph, 80 / 7.75);
});

test('manual orders are excluded from average timed order duration', () => {
  const manual = { requested: 25, found: 22, manual: true, startedAt: 1000, completedAt: 61000 };
  const timed = { requested: 20, found: 20, startedAt: 1000, completedAt: 31000 };

  assert.equal(stats([manual, timed], null).avgTime, 30);
});

test('daily report lists downtime reason and total duration', () => {
  const day = {
    start: '08:00:00',
    end: '17:00:00',
    breaks: [],
    downtimes: [{ s: '14:00:00', e: '14:15:00', reason: 'Changing battery' }]
  };
  const report = dailyReport('2026-12-17', [], day);

  assert.match(report, /Downtime 1 - Changing battery: 14:00 - 14:15 \(15 min\)/);
  assert.match(report, /Total downtime: 15 min/);
});

test('missed-order lines accept WMS and optional store numbers while preserving leading zeros', () => {
  const parsed = parseBulk('25 3 96.5 04521\n40 0 - 07123\n12 1');

  assert.deepEqual(parsed, {
    orders: [
      { requested: 25, missing: 3, wms: 96.5, store: '04521' },
      { requested: 40, missing: 0, wms: null, store: '07123' },
      { requested: 12, missing: 1, wms: null, store: '' }
    ],
    errors: []
  });
  assert.deepEqual(parseBulk('25 3 96 4521 extra').errors, ['Line 1: Too many values on one line.']);
});

test('break suggestions trigger at the configured picked-to-target percentage', () => {
  assert.equal(breakThresholdReached(599, 1200, 50), false);
  assert.equal(breakThresholdReached(600, 1200, 50), true);
  assert.equal(breakThresholdReached(900, 1200, 75), true);
  assert.equal(breakThresholdReached(1, 0, 50), false);
  assert.equal(breakThresholdReached(600, 1200, 0), false);
});

test('profile and break suggestion preferences normalize with useful defaults', () => {
  assert.deepEqual(normalizePreferences(null), {
    profile: { name: '', role: '' },
    breakSuggestion: { enabled: true, threshold: 50 },
    workingDays: [1, 2, 3, 4, 5]
  });
  assert.deepEqual(normalizePreferences({
    profile: { name: 'Umar', role: 'Picker' },
    breakSuggestion: { enabled: false, threshold: 75 },
    workingDays: [0, 2, 6]
  }), {
    profile: { name: 'Umar', role: 'Picker' },
    breakSuggestion: { enabled: false, threshold: 75 },
    workingDays: [0, 2, 6]
  });
});

test('scheduled weekdays allow configured days and default weekends off', () => {
  const weekdays = [1, 2, 3, 4, 5];

  assert.equal(isScheduledWorkday('2026-12-19', weekdays), false);
  assert.equal(isScheduledWorkday('2026-12-20', weekdays), false);
  assert.equal(isScheduledWorkday('2026-12-21', weekdays), true);
  assert.equal(isScheduledWorkday('2026-12-20', [0, 1, 2, 3, 4, 5, 6]), true);
  assert.equal(isScheduledWorkday('2026-02-31', weekdays), false);
});

test('full backup CSV round-trips orders, workdays, settings, and open order data', () => {
  const data = {
    orders: [{ id: 8, date: '2026-12-17', requested: 24, missing: [2], store: 'A1' }],
    days: [{ date: '2026-12-17', target: 1200, breaks: [{ s: '12:00:00', e: '12:30:00' }], downtimes: [{ s: '13:00:00', e: '13:10:00', reason: 'Battery, "change"\nreplacement' }], breakSuggestionDismissed: true }],
    meta: [
      { k: 'target', v: 1200 },
      { k: 'current', v: { date: '2026-12-17', requested: 10, parts: [], store: 'OPEN' } },
      { k: 'preferences', v: { profile: { name: 'Umar', role: 'Picker' }, breakSuggestion: { enabled: true, threshold: 50 }, workingDays: [1, 2, 3, 4, 5] } }
    ]
  };

  assert.deepEqual(parseBackupCsv(createBackupCsv(data, '2026-12-18T00:00:00.000Z')), data);
});

test('backup parser rejects unsupported versions and duplicate primary keys', () => {
  const data = { orders: [{ id: 1, date: '2026-12-17', requested: 1 }], days: [], meta: [] };
  const backup = createBackupCsv(data, '2026-12-18T00:00:00.000Z');
  const legacyPreferences = { k: 'preferences', v: { profile: { name: '', role: '' }, breakSuggestion: { enabled: true, threshold: 50 } } };
  const legacyBackup = parseBackupCsv(createBackupCsv({ orders: [], days: [], meta: [legacyPreferences] }));

  assert.throws(() => parseBackupCsv(backup.replace('backup,version,1', 'backup,version,2')), /version is not supported/);
  assert.throws(() => parseBackupCsv(createBackupCsv({ ...data, orders: [...data.orders, ...data.orders] })), /duplicate order keys/);
  assert.throws(() => parseBackupCsv(createBackupCsv({ orders: [{ id: 2, date: '2026-12-17', requested: 1, store: '<script>' }], days: [], meta: [] })), /invalid order record/);
  assert.throws(() => parseBackupCsv(createBackupCsv({ orders: [], days: [], meta: [{ k: 'preferences', v: { profile: { name: '', role: '' }, breakSuggestion: { enabled: true, threshold: 101 } } }] })), /invalid settings record/);
  assert.throws(() => parseBackupCsv(createBackupCsv({ orders: [], days: [], meta: [{ k: 'preferences', v: { profile: { name: '', role: '' }, breakSuggestion: { enabled: true, threshold: 50 }, workingDays: [1, 1] } }] })), /invalid settings record/);
  assert.throws(() => parseBackupCsv(createBackupCsv({ orders: [], days: [], meta: [{ k: 'preferences', v: { profile: { name: '', role: '' }, breakSuggestion: { enabled: true, threshold: 50 }, workingDays: null } }] })), /invalid settings record/);
  assert.deepEqual(normalizePreferences(legacyBackup.meta[0].v).workingDays, [1, 2, 3, 4, 5]);
});

test('backup parser requires export metadata and rejects impossible workday dates', () => {
  const data = { orders: [], days: [{ date: '2026-02-31', target: 1200 }], meta: [] };
  const impossibleDateBackup = createBackupCsv(data, '2026-12-18T00:00:00.000Z');
  assert.throws(() => parseBackupCsv(impossibleDateBackup), /invalid workday record/);

  const validData = { orders: [], days: [], meta: [] };
  const missingExportBackup = createBackupCsv(validData, '2026-12-18T00:00:00.000Z')
    .replace(/backup,exportedAt,[^\r\n]*(?:\r\n|\n|$)/, '');
  assert.throws(() => parseBackupCsv(missingExportBackup), /missing its export date record/);

  const invalidExportBackup = createBackupCsv(validData, 'not-a-date');
  assert.throws(() => parseBackupCsv(invalidExportBackup), /backup export date is invalid/);
});
