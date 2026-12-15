const test = require('node:test');
const assert = require('node:assert/strict');
process.env.ENCRYPTION_MASTER_KEY ||= '00'.repeat(32);
const { computeMonthlyLeaveIndexes } = require('../src/modules/leaves/leaves.service');

const leave = (id, employeeId, startDate, status = 'pending', extra = {}) => ({
  _id: id, employeeId, startDate: new Date(`${startDate}T00:00:00.000Z`), status,
  createdAt: new Date(`${startDate}T00:00:00.000Z`), ...extra,
});

test('3rd pending leave in a month gets index 3, even if none are approved yet', () => {
  const idx = computeMonthlyLeaveIndexes([
    leave('c', 'e1', '2027-01-11'),
    leave('a', 'e1', '2027-01-02'),
    leave('b', 'e1', '2027-01-07'),
    leave('d', 'e1', '2027-01-20', 'approved'),
  ]);
  assert.equal(idx.get('a'), 1);
  assert.equal(idx.get('b'), 2);
  assert.equal(idx.get('c'), 3);
  assert.equal(idx.get('d'), 4);
});

test('rejected, cancelled and legacy late leaves are not counted; months and employees are separate', () => {
  const idx = computeMonthlyLeaveIndexes([
    leave('a', 'e1', '2027-01-02', 'rejected'),
    leave('b', 'e1', '2027-01-07', 'cancelled'),
    leave('c', 'e1', '2027-01-09', 'approved', { requestKind: 'late_conversion' }),
    leave('d', 'e1', '2027-01-11'),
    leave('e', 'e1', '2027-02-01'),
    leave('f', 'e2', '2027-01-12'),
  ]);
  assert.equal(idx.has('a'), false);
  assert.equal(idx.has('b'), false);
  assert.equal(idx.has('c'), false);
  assert.equal(idx.get('d'), 1);
  assert.equal(idx.get('e'), 1);
  assert.equal(idx.get('f'), 1);
});
