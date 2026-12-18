'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dailyReport, downtimeSecs, secOf, stats, workSecs } = require('../app.js');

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
