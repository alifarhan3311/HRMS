const { test } = require('node:test');
const assert = require('node:assert/strict');
const { companyDateKey, onboardingWorkDates } = require('../src/modules/attendance/biometricOnboarding');

const schedule = {
  joiningDate: '2026-11-05',
  biometricStartDate: '2026-11-12',
  workingDays: [1, 2, 3, 4, 5, 6],
  holidays: new Set(),
  onLeave: () => false,
};

test('fills from joining up to, but not including, biometric enrollment', () => {
  assert.deepEqual(onboardingWorkDates(schedule), [
    '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-09', '2026-11-10', '2026-11-11',
  ]);
  assert.deepEqual(onboardingWorkDates({ ...schedule, biometricStartDate: schedule.joiningDate }), []);
});

test('respects the reset cutoff, holidays and approved leave', () => {
  assert.deepEqual(onboardingWorkDates({
    ...schedule,
    resetDate: '2026-11-06',
    holidays: new Set(['2026-11-09']),
    onLeave: (key) => key === '2026-11-10',
  }), ['2026-11-07', '2026-11-11']);
});

test('the company date changes at local midnight', () => {
  assert.equal(companyDateKey(new Date('2026-12-07T19:05:00Z'), 'Asia/Karachi'), '2026-12-08');
});
