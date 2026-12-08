const AUTO_ABSENCE_NOTE = 'No attendance punches were received; marked absent.';
const ONBOARDING_NOTE = 'Present: pre-biometric onboarding (no punch times recorded).';

function dateKey(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function companyDateKey(value, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(value);
  const part = (name) => parts.find(({ type }) => type === name).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function onboardingWorkDates({ joiningDate, biometricStartDate, workingDays, resetDate, holidays, onLeave }) {
  const dates = [];
  if (!joiningDate || !biometricStartDate) return dates;
  for (const day = new Date(`${joiningDate}T12:00:00Z`); dateKey(day) < biometricStartDate; day.setUTCDate(day.getUTCDate() + 1)) {
    const key = dateKey(day);
    if ((!resetDate || key > resetDate) && workingDays.includes(day.getUTCDay()) && !holidays.has(key) && !onLeave(key)) {
      dates.push(key);
    }
  }
  return dates;
}

async function recordPreBiometricAttendance(employee, policy) {
  const joiningDate = dateKey(employee.joiningDate);
  const biometricStartDate = dateKey(employee.biometricStartDate);
  if (!joiningDate || !biometricStartDate || biometricStartDate <= joiningDate || employee.status !== 'active' || employee.workMode === 'wfh') return;

  const Attendance = require('./attendance.model');
  const Shift = require('../shifts/shifts.model');
  const Holiday = require('../holidays/holidays.model');
  const Leave = require('../leaves/leaves.model');
  const { appliesToEmployee } = require('./closurePolicy');
  const scope = { employeeId: employee._id, companyId: employee.companyId };
  const start = new Date(`${joiningDate}T00:00:00Z`);
  const end = new Date(`${biometricStartDate}T00:00:00Z`);
  const [shift, holidays, leaves] = await Promise.all([
    employee.shiftId ? Shift.findById(employee.shiftId._id || employee.shiftId).select('workingDays').lean() : null,
    Holiday.find({ companyId: employee.companyId, status: 'confirmed', date: { $gte: start, $lt: end } }).lean(),
    Leave.find({ ...scope, status: 'approved', requestKind: { $ne: 'late_conversion' }, startDate: { $lt: end }, endDate: { $gte: start } })
      .select('dutyDates startDate endDate').lean(),
  ]);
  const timeZone = policy.company?.timezone || 'Asia/Karachi';
  const dates = onboardingWorkDates({
    joiningDate,
    biometricStartDate,
    workingDays: shift?.workingDays?.length ? shift.workingDays : [0, 1, 2, 3, 4, 5, 6].filter((day) => !(policy.timing?.weekendDays || [0]).includes(day)),
    resetDate: policy.attendanceResetAt ? companyDateKey(policy.attendanceResetAt, timeZone) : null,
    holidays: new Set(holidays.filter((holiday) => (!holiday.eventType || holiday.eventType === 'full_day') && appliesToEmployee(holiday, employee)).map((holiday) => dateKey(holiday.date))),
    onLeave: (key) => leaves.some((leave) => leave.dutyDates?.length
      ? leave.dutyDates.includes(key)
      : dateKey(leave.startDate) <= key && key <= dateKey(leave.endDate)),
  });
  if (!dates.length) return;

  const now = new Date();
  const operations = dates.flatMap((shiftDate) => {
    const dayStart = new Date(`${shiftDate}T00:00:00Z`);
    const filter = { ...scope, $or: [{ shiftDate }, { shiftDate: null, date: { $gte: dayStart, $lt: new Date(dayStart.getTime() + 86400000) } }] };
    return [
      { updateOne: { filter, update: { $setOnInsert: {
        ...scope, shiftDate, date: new Date(`${shiftDate}T12:00:00Z`), branchId: employee.branchId,
        employeeName: employee.fullName, employeeCode: employee.employeeCode, workMode: 'office',
        status: 'present', method: 'manual', notes: ONBOARDING_NOTE, createdAt: now, updatedAt: now,
      } }, upsert: true, timestamps: false } },
      { updateOne: { filter: { ...filter, status: 'absent', method: 'manual', notes: AUTO_ABSENCE_NOTE,
        signInTime: null, signOutTime: null, manualStatusOverride: null, 'correctionHistory.0': { $exists: false },
        regularizationStatus: { $in: ['none', null] }, missedPunchType: null,
      }, update: { $set: { shiftDate, status: 'present', notes: ONBOARDING_NOTE } } } },
    ];
  });
  // Ordered writes let the update see either an existing record or the newly inserted row.
  await Attendance.bulkWrite(operations);
}

module.exports = { AUTO_ABSENCE_NOTE, companyDateKey, dateKey, onboardingWorkDates, recordPreBiometricAttendance };
