const test = require('node:test');
const assert = require('node:assert/strict');
process.env.ENCRYPTION_MASTER_KEY ||= '00'.repeat(32);
const { correctionLateMinutes } = require('../src/modules/attendance/attendance.service');

const punch = new Date('2026-12-08T05:00:00.000Z');
const timing = { scheduledStart: punch, graceMinutes: 0 };
const later = new Date('2026-12-08T05:45:00.000Z');

test('flexible correction later than the first punch is never late', () => {
  assert.equal(correctionLateMinutes({ shiftType: 'flexible' }, later, timing), 0);
});

test('fixed correction after scheduled start is still late', () => {
  assert.equal(correctionLateMinutes({ shiftType: 'fixed' }, later, timing), 45);
  assert.equal(correctionLateMinutes({}, later, timing), 45);
});

test('fixed correction on time is not late', () => {
  assert.equal(correctionLateMinutes({ shiftType: 'fixed' }, punch, timing), 0);
});
