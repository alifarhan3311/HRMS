/**
 * modules/payroll/payroll.service.js
 * Payroll calculation engine:
 *  - Generate payslip from employee salary + attendance data
 *  - Salary breakdown: basic + allowances - deductions + bonus + incentives
 *  - Deductions: absence penalty, late deductions, loan, advance, tax
 *  - Approval workflow: draft → approved → paid
 */
const createHttpError = require('http-errors');
const repository = require('./payroll.repository');
const Payslip = require('./payroll.model');
const { clearPeriodSchema } = require('./payroll.validation');
const { buildPayrollPeriod } = require('./prorationPolicy');
const Employee = require('../employees/employees.model');
const Attendance = require('../attendance/attendance.model');
const LeaveRequest = require('../leaves/leaves.model');
const Fine = require('../fines/fine.model');
const salesCommissionService = require('../training/salesCommission.service');
const allowanceService = require('./payrollAllowance.service');
const settingsService = require('../companySettings/companySettings.service');
const notificationService = require('../notifications/notifications.service');
const {
  isMonthlyHourDepartment,
  buildMonthlyHoursSummary,
  calculateMonthlyHoursDeduction,
  MONTHLY_HOUR_TARGET,
} = require('../attendance/monthlyHoursPolicy');

async function notifyEmployee(record, type, title, message, suffix) {
  const employeeId = record.employeeId?._id || record.employeeId;
  await notificationService.createNotification({
    recipientId: employeeId,
    companyId: record.companyId,
    type,
    title,
    message,
    link: '/payroll',
    metadata: { payslipId: record._id, month: record.month, year: record.year },
    dedupeKey: `payslip-${suffix}:${record._id}`,
  });
}

// ─── Calculation Engine ───────────────────────────────────────────────────────

function calculateAttendancePayroll({
  basicSalary, workingDays, absent, halfDay, late, deductibleLate = late, unpaidLeave,
  requiredMinutes = 480, lateMinutes = 0, payrollPolicy = {},
}) {
  const perDaySalary = Number(basicSalary) / 30;
  const requiredHours = Number(requiredMinutes || 480) / 60;
  const perHourSalary = requiredHours ? perDaySalary / requiredHours : 0;
  const chargeableLates = Number(deductibleLate || 0);
  const lateGroups = Math.floor(chargeableLates / 3);
  const lateDeductionDays = lateGroups;
  const lateDeduction = Math.round(perDaySalary * lateDeductionDays);
  return {
    perDaySalary,
    perHourSalary,
    absenceDeduction: Math.round(perDaySalary * Number(absent || 0)),
    halfDayDeduction: Math.round(perDaySalary * Number(halfDay || 0) * 0.5),
    lateDeductionDays,
    lateDeduction,
    lateConversionGroupsAvailable: lateGroups,
    unusedLates: chargeableLates % 3,
    unpaidLeaveDeduction: Math.round(perDaySalary * Number(unpaidLeave || 0)),
  };
}

function buildAttendancePayrollRecord(employee, records, approvedLeaves, month, year, period) {
  const targetHours = Number(((employee.monthlyTargetHours || MONTHLY_HOUR_TARGET) * period.salaryProration.salaryDays / 30).toFixed(2));
  let monthlyHours = buildMonthlyHoursSummary(records, { month, year, targetHours });

  const paidLeaveDates = new Set();
  const unpaidLeaveDates = new Set();
  for (const leave of approvedLeaves) {
    if (leave.requestKind === 'late_conversion') continue;
    for (const dutyDate of leaveDutyDates(leave)) {
      if (dutyDate < period.salaryProration.periodStart || dutyDate > period.salaryProration.periodEnd) continue;
      (leave.leaveType === 'unpaid' ? unpaidLeaveDates : paidLeaveDates).add(dutyDate);
    }
  }
  for (const date of unpaidLeaveDates) paidLeaveDates.delete(date);

  // Unpaid leave is represented as absence in payroll. Exclude its approved
  // leave hours from the monthly-hours credit as well, so it cannot be paid.
  const unpaidLeaveHours = Math.min(monthlyHours.leaveHours, unpaidLeaveDates.size * 8);
  const leaveHours = Math.max(0, monthlyHours.leaveHours - unpaidLeaveHours);
  const totalEffectiveHours = Number((monthlyHours.completedHours + leaveHours).toFixed(2));
  const remainingHours = Math.max(0, Number((targetHours - totalEffectiveHours).toFixed(2)));
  const extraHours = Math.max(0, Number((totalEffectiveHours - targetHours).toFixed(2)));
  const completionPercentage = targetHours > 0
    ? Number(Math.min(100, totalEffectiveHours / targetHours * 100).toFixed(1))
    : 0;
  const elapsed = Math.min(period.salaryProration.eligibleDays, Math.max(0, monthlyHours.daysElapsed - (period.start.getUTCDate() - 1)));
  const remaining = Math.max(0, period.salaryProration.eligibleDays - elapsed);
  const averageHoursPerDay = elapsed
    ? Number((totalEffectiveHours / elapsed).toFixed(2))
    : 0;
  const projectedMonthlyTotal = elapsed
    ? Number((averageHoursPerDay * period.salaryProration.eligibleDays).toFixed(2))
    : totalEffectiveHours;
  const status = totalEffectiveHours >= targetHours
    ? 'target_completed'
    : extraHours > 0 ? 'ahead' : projectedMonthlyTotal >= targetHours ? 'on_track' : 'behind';
  monthlyHours = {
    ...monthlyHours,
    daysElapsed: elapsed,
    daysRemaining: remaining,
    leaveHours,
    totalEffectiveHours,
    remainingHours,
    shortHours: remainingHours,
    extraHours,
    completionPercentage,
    averageHoursPerDay,
    requiredAverageHoursPerRemainingDay: remaining
      ? Number((remainingHours / remaining).toFixed(2))
      : 0,
    projectedMonthlyTotal,
    status,
    statusLabel: {
      target_completed: 'Target Completed', ahead: 'Ahead', on_track: 'On Track', behind: 'Behind',
    }[status],
  };
  const monthlyDeduction = calculateMonthlyHoursDeduction({
    monthlySalary: Number(employee.currentSalary) || 0,
    completedHours: monthlyHours.totalEffectiveHours,
    targetHours,
  });
  const absentDates = new Set([
    ...records.filter(isPayrollAbsentRecord).map(record => record.shiftDate || dateKey(record.date)),
    ...unpaidLeaveDates,
  ]);

  const workingDayNumbers = employee.shiftId?.workingDays?.length
    ? employee.shiftId.workingDays
    : [1, 2, 3, 4, 5];
  const sandwichDates = calculateSandwichDates({
    start: period.start,
    end: period.end,
    workingDayNumbers,
    records,
    unpaidLeaveDates,
  });

  return {
    present: monthlyHours.present,
    absent: absentDates.size,
    late: monthlyHours.late,
    deductibleLate: monthlyHours.late,
    lateMinutes: records.reduce((sum, record) => sum + Number(record.lateMinutes || 0), 0),
    halfDay: monthlyHours.half_day,
    paidLeave: paidLeaveDates.size,
    unpaidLeave: 0,
    sandwichLeave: sandwichDates.size,
    holiday: monthlyHours.holiday,
    weekend: monthlyHours.weekend,
    workingDays: records.length,
    workedMinutes: monthlyHours.completedMinutes,
    monthlyHours,
    monthlyDeduction,
  };
}

function calcTaxDeduction(gross) {
  return 0; // Income tax deduction disabled as per request
}

function dateKey(value) {
  return new Date(value).toISOString().slice(0, 10);
}

function monthBounds(month, year) {
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 0, 23, 59, 59, 999)),
  };
}

function leaveDutyDates(leave) {
  if (leave.dutyDates?.length) return leave.dutyDates;
  const dates = [];
  const cursor = new Date(leave.startDate);
  const end = new Date(leave.endDate);
  while (cursor <= end) {
    dates.push(dateKey(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function calculateSandwichDates({ start, end, workingDayNumbers, records, unpaidLeaveDates }) {
  const statusByDate = new Map(records.map(record => [record.shiftDate || dateKey(record.date), record.status]));
  const deductionDates = new Set(unpaidLeaveDates);
  for (const record of records) {
    if (record.status === 'absent') deductionDates.add(record.shiftDate || dateKey(record.date));
  }
  const offDates = new Set();
  const cursor = new Date(start);
  while (cursor <= end) {
    const key = dateKey(cursor);
    const status = statusByDate.get(key);
    if (!workingDayNumbers.includes(cursor.getUTCDay()) || ['holiday', 'weekend'].includes(status)) offDates.add(key);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  const ordered = [...offDates].sort();
  const sandwich = new Set();
  for (let index = 0; index < ordered.length;) {
    const block = [ordered[index]];
    while (ordered[index + 1] && new Date(`${ordered[index + 1]}T00:00:00Z`) - new Date(`${ordered[index]}T00:00:00Z`) === 86400000) {
      index += 1;
      block.push(ordered[index]);
    }
    const before = new Date(`${block[0]}T00:00:00Z`);
    const after = new Date(`${block[block.length - 1]}T00:00:00Z`);
    before.setUTCDate(before.getUTCDate() - 1);
    after.setUTCDate(after.getUTCDate() + 1);
    if (deductionDates.has(dateKey(before)) && deductionDates.has(dateKey(after))) {
      block.forEach(key => sandwich.add(key));
    }
    index += 1;
  }
  return sandwich;
}

function isPayrollAbsentRecord(record) {
  return record.status === 'absent';
}

function isPayrollLateRecord(record) {
  return record.status === 'late';
}

async function getAttendanceData(employee, month, year, period) {
  const { start, end } = period;
  const [rawRecords, approvedLeaves] = await Promise.all([
    Attendance.find({ employeeId: employee._id, date: { $gte: start, $lte: end } }),
    LeaveRequest.find({
      employeeId: employee._id,
      status: 'approved',
      startDate: { $lte: end },
      endDate: { $gte: start },
    }).select('leaveType startDate endDate dutyDates requestKind selectedLateAttendanceIds'),
  ]);
  // Defense against legacy/misdated records or leave spanning the joining day.
  const records = rawRecords.filter(record => {
    const key = record.shiftDate || (record.date ? dateKey(record.date) : null);
    return key && key >= period.salaryProration.periodStart && key <= period.salaryProration.periodEnd;
  });
  const monthlyMode = isMonthlyHourDepartment(employee.department);
  if (monthlyMode) {
    return buildAttendancePayrollRecord(employee, records, approvedLeaves, month, year, period);
  }

  const present = records.filter(r => r.status === 'present' || r.status === 'late').length;
  // Missing sign-out is a half day. Only final late-status records participate
  // in the three-lates payroll deduction rule.
  const attendanceAbsentDates = new Set(records
    .filter(isPayrollAbsentRecord)
    .map(record => record.shiftDate || dateKey(record.date)));
  const lateRecords = records.filter(isPayrollLateRecord);
  const late = lateRecords.length;
  const waivedLateIds = new Set(approvedLeaves
    .filter(leave => leave.requestKind === 'late_conversion')
    .flatMap(leave => leave.selectedLateAttendanceIds || [])
    .map(String));
  const deductibleLate = lateRecords.filter(record => !waivedLateIds.has(String(record._id))).length;
  const lateMinutes = records.reduce((sum, record) => sum + Number(record.lateMinutes || 0), 0);
  const halfDay = records.filter(r => r.status === 'half_day').length;
  const holiday = records.filter(r => r.status === 'holiday').length;
  const weekend = records.filter(r => r.status === 'weekend').length;
  const workedMinutes = records.reduce((sum, record) => sum + Number(record.workedMinutes || 0), 0);
  const paidLeaveDates = new Set();
  const unpaidLeaveDates = new Set();
  for (const leave of approvedLeaves) {
    if (leave.requestKind === 'late_conversion') continue;
    for (const dutyDate of leaveDutyDates(leave)) {
      if (dutyDate < dateKey(start) || dutyDate > dateKey(end)) continue;
      (leave.leaveType === 'unpaid' ? unpaidLeaveDates : paidLeaveDates).add(dutyDate);
    }
  }
  for (const date of unpaidLeaveDates) paidLeaveDates.delete(date);
  const absentDates = new Set([...attendanceAbsentDates, ...unpaidLeaveDates]);

  const workingDayNumbers = employee.shiftId?.workingDays?.length
    ? employee.shiftId.workingDays
    : [1, 2, 3, 4, 5];
  const sandwichDates = calculateSandwichDates({
    start, end, workingDayNumbers, records, unpaidLeaveDates,
  });
  let workingDays = 0;
  const cur = new Date(start);
  while (cur <= end) {
    if (workingDayNumbers.includes(cur.getUTCDay())) workingDays++;
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return {
    present, absent: absentDates.size, late, deductibleLate, waivedLate: late - deductibleLate,
    lateMinutes, halfDay, holiday, weekend, workingDays,
    paidLeave: paidLeaveDates.size,
    unpaidLeave: 0,
    sandwichLeave: sandwichDates.size,
    workedMinutes,
    monthlyHours: null,
    monthlyDeduction: null,
  };
}

// ─── Generate / Create ────────────────────────────────────────────────────────
function validateGenerationOptions(payload, actor) {
  if (!Number.isInteger(payload.month) || payload.month < 1 || payload.month > 12
    || !Number.isInteger(payload.year) || payload.year < 2000 || payload.year > 2100) {
    throw createHttpError(400, 'Select a valid payroll month and year.');
  }
  if (payload.approveImmediately !== undefined && typeof payload.approveImmediately !== 'boolean') {
    throw createHttpError(400, 'approveImmediately must be a boolean.');
  }
  if (payload.approveImmediately && !['admin', 'super_admin', 'hr'].includes(actor.role)) {
    throw createHttpError(403, 'You cannot approve payroll.');
  }
}

async function generatePayslip(payload, actor) {
  validateGenerationOptions(payload, actor);
  const { employeeId, month, year, allowanceItems = [], bonus = 0, incentives = 0,
    loanDeduction = 0, advanceSalary = 0, notes } = payload;

  // Check duplicate
  const existing = await repository.findByEmployeeAndPeriod(employeeId, month, year);
  if (existing) throw createHttpError(409, `Payslip for ${month}/${year} already exists for this employee.`);

  const employee = await Employee.findOne({ _id: employeeId, companyId: actor.companyId }).populate('shiftId');
  if (!employee) throw createHttpError(404, 'Employee not found.');

  const basicSalary = Number(employee.currentSalary) || 0;
  if (basicSalary <= 0) throw createHttpError(422, 'Employee salary must be configured before generating payroll.');
  const period = buildPayrollPeriod({ joiningDate: employee.joiningDate, monthlySalary: basicSalary, month, year });
  if (!period.employedDuringPeriod) throw createHttpError(422, 'Employee had not joined during the selected payroll month.');
  const commissionItems = await salesCommissionService.getPayrollCommissionItems(employee, month, year);
  const commissionTotal = commissionItems.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const attendance = await getAttendanceData(employee, month, year, period);
  const {
    present, absent, late, deductibleLate, lateMinutes, halfDay, paidLeave, unpaidLeave, sandwichLeave, holiday, weekend,
    workingDays, workedMinutes,
  } = attendance;

  // Allowances
  const monthlyAllowance = await allowanceService.getAmount(employee, month, year);
  const payrollAllowanceItems = allowanceService.withMonthlyAllowance(allowanceItems, monthlyAllowance);
  const allowanceTotal = payrollAllowanceItems.reduce((s, a) => s + (Number(a.amount) || 0), 0);

  // Deductions
  const settings = await settingsService.getPolicy(actor.companyId);

  const fineRecords = await Fine.find({
    employeeId: employeeId,
    voidedAt: { $exists: false },
    $or: [
      { payrollMonth: month, payrollYear: year },
      { payrollMonth: { $exists: false }, createdAt: { $gte: monthBounds(month, year).start, $lte: monthBounds(month, year).end } }
    ]
  });
  const totalFines = fineRecords.reduce((sum, f) => sum + f.amount, 0);
  const monthlyMode = isMonthlyHourDepartment(employee.department);
  const monthlyHours = monthlyMode ? attendance.monthlyHours : null;
  const calculation = monthlyMode
    ? calculateMonthlyHoursDeduction({
      monthlySalary: basicSalary,
      completedHours: monthlyHours?.totalEffectiveHours || 0,
      targetHours: monthlyHours.targetHours,
    })
    : calculateAttendancePayroll({
      basicSalary,
      workingDays,
      absent,
      halfDay,
      late,
      deductibleLate,
      unpaidLeave: unpaidLeave + sandwichLeave,
      requiredMinutes: employee.shiftId?.requiredMinutes,
      lateMinutes,
      payrollPolicy: settings.payrollPolicy,
    });
  const {
    perDaySalary, perHourSalary, absenceDeduction, halfDayDeduction,
    lateDeductionDays, lateDeduction, unpaidLeaveDeduction,
    attendanceDeduction = 0, shortHours = 0, shortDaysEquivalent = 0,
  } = calculation;
  const deductionItems = monthlyMode
    ? [
      { label: `Monthly Hours Shortfall (${shortHours}h)`, amount: attendanceDeduction },
      { label: 'Loan', amount: Number(loanDeduction) || 0 },
      { label: 'Advance Salary', amount: Number(advanceSalary) || 0 },
      { label: 'Fines', amount: totalFines },
    ].filter(d => d.amount > 0)
    : [
      { label: 'Absence Deduction', amount: absenceDeduction },
      { label: 'Half Day Deduction', amount: halfDayDeduction },
      { label: `Late Deduction (${lateDeductionDays} day)`, amount: lateDeduction },
      { label: 'Sandwich Leave Deduction', amount: unpaidLeaveDeduction },
      { label: 'Loan', amount: Number(loanDeduction) || 0 },
      { label: 'Advance Salary', amount: Number(advanceSalary) || 0 },
      { label: 'Fines', amount: totalFines },
    ].filter(d => d.amount > 0);

  const deductionTotal = deductionItems.reduce((s, d) => s + d.amount, 0);
  const grossSalary = period.periodBasicSalary + allowanceTotal + Number(bonus) + Number(incentives) + commissionTotal;
  const taxDeduction = calcTaxDeduction(grossSalary);
  const netSalary = Math.max(0, grossSalary - deductionTotal - taxDeduction);

  const payslip = await repository.create({
    employeeId,
    month,
    year,
    basicSalary: String(basicSalary),
    periodBasicSalary: String(period.periodBasicSalary),
    salaryProration: period.salaryProration,
    grossSalary: String(grossSalary),
    netSalary: String(netSalary),
    allowanceItems: payrollAllowanceItems,
    commissionItems,
    commissionTotal,
    allowances: allowanceTotal,
    deductionItems,
    deductions: deductionTotal,
    taxDeduction,
    bonus: Number(bonus) || 0,
    incentives: Number(incentives) || 0,
    loanDeduction: Number(loanDeduction) || 0,
    advanceSalary: Number(advanceSalary) || 0,
    presentDays: present,
    absentDays: absent,
    lateDays: late,
    halfDays: halfDay,
    paidLeaveDays: paidLeave,
    unpaidLeaveDays: 0,
    sandwichLeaveDays: sandwichLeave,
    holidayDays: holiday,
    weekendDays: weekend,
    workingDays,
    workedMinutes,
    monthlyTargetHours: monthlyMode ? monthlyHours.targetHours : null,
    monthlyCompletedHours: monthlyMode ? monthlyHours?.completedHours || 0 : null,
    monthlyLeaveHours: monthlyMode ? monthlyHours?.leaveHours || 0 : null,
    monthlyTotalEffectiveHours: monthlyMode ? monthlyHours?.totalEffectiveHours || 0 : null,
    monthlyRemainingHours: monthlyMode ? monthlyHours?.remainingHours || 0 : null,
    monthlyShortHours: monthlyMode ? shortHours : null,
    monthlyExtraHours: monthlyMode ? monthlyHours?.extraHours || 0 : null,
    monthlyCompletionPercentage: monthlyMode ? monthlyHours?.completionPercentage || 0 : null,
    monthlyStatus: monthlyMode ? monthlyHours?.status || null : null,
    monthlyAttendanceDeduction: monthlyMode ? attendanceDeduction : null,
    perDaySalary: Math.round(perDaySalary),
    perHourSalary: Math.round(perHourSalary),
    absenceDeduction,
    halfDayDeduction,
    lateDeduction,
    unpaidLeaveDeduction,
    // Save approval together with generation; the shortcut never marks salary paid.
    status: payload.approveImmediately ? 'approved' : 'draft',
    ...(payload.approveImmediately ? { approvedBy: actor.id, approvedAt: new Date() } : {}),
    notes: notes || '',
    companyId: actor.companyId,
  });

  const result = payslip.toObject({ getters: true });
  if (payload.approveImmediately) {
    try {
      await notifyEmployee(payslip, 'payslip_approved', 'Payslip approved',
        `Your payslip for ${month}/${year} has been approved.`, 'approved');
    } catch {
      // The saved approval remains successful even if notification delivery fails.
      result.notificationWarning = true;
    }
  }
  return result;
}

async function bulkGeneratePayslips(payload, actor, onGenerated) {
  validateGenerationOptions(payload, actor);
  const { month, year, department } = payload;
  const filter = { companyId: actor.companyId, status: 'active' };
  if (department) filter.department = department;
  
  const employees = await Employee.find(filter);
  let generatedCount = 0;
  let skippedCount = 0;
  let notificationWarningCount = 0;
  const failures = [];
  
  for (const employee of employees) {
    try {
      if (!employee.currentSalary || Number(employee.currentSalary) <= 0) {
        failures.push({ employeeId: employee._id, name: employee.fullName, reason: 'Salary is not configured.' });
        continue;
      }
      const existing = await repository.findByEmployeeAndPeriod(employee._id, month, year);
      if (existing) { skippedCount++; continue; }
      const result = await generatePayslip({
        employeeId: employee._id,
        month,
        year,
        allowanceItems: [],
        bonus: 0,
        incentives: 0,
        loanDeduction: 0,
        advanceSalary: 0,
        notes: 'Bulk generated',
        approveImmediately: payload.approveImmediately,
      }, actor);
      generatedCount++;
      onGenerated?.(result, employee._id);
      if (result.notificationWarning) notificationWarningCount++;
    } catch (err) {
      if (err.status === 409 || err.code === 11000) skippedCount++;
      else failures.push({ employeeId: employee._id, name: employee.fullName, reason: err.expose ? err.message : 'Could not generate payslip.' });
    }
  }
  
  return { generatedCount, skippedCount, failedCount: failures.length, failures, notificationWarningCount };
}

async function clearPayrollPeriod(payload, actor) {
  if (!actor?.id || !actor.companyId || !['hr', 'admin'].includes(actor.role)) {
    throw createHttpError(403, 'Only HR and Admin can clear payroll.');
  }
  const { error, value } = clearPeriodSchema.validate(payload, { convert: false });
  if (error || !value) throw createHttpError(400, 'Select a valid month and year and provide the clear confirmation.');
  const { month, year, confirmation } = value;
  const expected = `CLEAR ${year}-${String(month).padStart(2, '0')}`;
  if (confirmation !== expected) throw createHttpError(400, `Type ${expected} to clear this payroll period.`);
  const result = await repository.clearPeriodWithArchive({ companyId: actor.companyId, month, year }, actor.id);
  return { ...result, month, year };
}

// ─── Update payslip (before approval) ────────────────────────────────────────
async function updatePayslip(id, payload, actor) {
  const record = await repository.findById(id);
  if (!record) throw createHttpError(404, 'Payslip not found.');
  if (['approved', 'paid', 'locked'].includes(record.status)) {
    throw createHttpError(400, 'Cannot modify an approved or locked payslip.');
  }
  const updated = await repository.updateById(id, payload);
  return updated.toObject({ getters: true });
}

// ─── Workflow ─────────────────────────────────────────────────────────────────
async function approvePayslip(id, actor) {
  const record = await repository.findById(id);
  if (!record) throw createHttpError(404, 'Payslip not found.');
  if (!['draft', 'pending_approval'].includes(record.status)) {
    throw createHttpError(400, 'Only draft payslips can be approved.');
  }
  const updated = await repository.updateById(id, {
    status: 'approved', approvedBy: actor.id, approvedAt: new Date(),
  });
  await notifyEmployee(updated, 'payslip_approved', 'Payslip approved',
    `Your payslip for ${updated.month}/${updated.year} has been approved.`, 'approved');
  return updated.toObject({ getters: true });
}

async function markPaid(id, actor) {
  const record = await repository.findById(id);
  if (!record) throw createHttpError(404, 'Payslip not found.');
  if (record.status !== 'approved') throw createHttpError(400, 'Only approved payslips can be marked paid.');
  const updated = await repository.updateById(id, { status: 'paid', paidAt: new Date() });
  await notifyEmployee(updated, 'salary_paid', 'Salary marked paid',
    `Your salary for ${updated.month}/${updated.year} has been marked paid.`, 'paid');
  return updated.toObject({ getters: true });
}

// ─── List ────────────────────────────────────────────────────────────────────
async function listPayslips(query, actor) {
  const { page = 1, limit = 20, month, year, status, employeeId, sort = '-year -month' } = query;
  const filter = { companyId: actor.companyId };

  if (!['super_admin', 'hr'].includes(actor.role)) {
    filter.employeeId = actor.id;
  } else if (employeeId) {
    filter.employeeId = employeeId;
  }
  if (status === 'draft') filter.status = { $in: ['draft', 'pending_approval'] };
  else if (status === 'paid') filter.status = { $in: ['paid', 'locked'] };
  else if (status) filter.status = status;
  if (month) filter.month = Number(month);
  if (year) filter.year = Number(year);

  return repository.findAll({ filter, page: Number(page), limit: Math.min(Number(limit), 100), sort });
}

async function getPayslipById(id, actor) {
  const record = await repository.findById(id);
  if (!record) throw createHttpError(404, 'Payslip not found.');
  if (String(record.companyId) !== String(actor.companyId)) throw createHttpError(404, 'Payslip not found.');
  const employeeId = record.employeeId?._id || record.employeeId;
  if (!['super_admin', 'hr'].includes(actor.role) && String(employeeId) !== String(actor.id)) {
    throw createHttpError(403, 'You can only view your own payslips.');
  }
  return record.toObject({ getters: true });
}

async function getLivePayroll(query, actor) {
  const now = new Date();
  const month = Number(query.month || now.getMonth() + 1);
  const year = Number(query.year || now.getFullYear());
  const employeeFilter = { companyId: actor.companyId, status: { $in: ['active', 'on_leave'] } };
  if (!['super_admin', 'hr'].includes(actor.role)) {
    employeeFilter._id = actor.id;
  }
  const [employees, settings] = await Promise.all([
    Employee.find(employeeFilter).populate('shiftId').sort({ fullName: 1 }),
    settingsService.getPolicy(actor.companyId),
  ]);
  const eligibleEmployees = employees.filter(employee => buildPayrollPeriod({ joiningDate: employee.joiningDate, monthlySalary: employee.currentSalary, month, year }).employedDuringPeriod);
  const savedPayslips = await Payslip.find({
    companyId: actor.companyId, month, year,
    employeeId: { $in: eligibleEmployees.map(employee => employee._id) },
  }).select('employeeId status').lean();
  const savedStatusByEmployee = new Map(savedPayslips.map(payslip => [String(payslip.employeeId), payslip.status]));
  const items = await Promise.all(eligibleEmployees.map(async (employee) => {
    const period = buildPayrollPeriod({ joiningDate: employee.joiningDate, monthlySalary: employee.currentSalary, month, year });
    const attendance = await getAttendanceData(employee, month, year, period);
    
    const fineRecords = await Fine.find({
      employeeId: employee._id,
      voidedAt: { $exists: false },
      $or: [
        { payrollMonth: month, payrollYear: year },
        { payrollMonth: { $exists: false }, createdAt: { $gte: monthBounds(month, year).start, $lte: monthBounds(month, year).end } }
      ]
    });
    const totalFines = fineRecords.reduce((sum, f) => sum + f.amount, 0);

    const basicSalary = Number(employee.currentSalary) || 0;
    const commissionItems = await salesCommissionService.getPayrollCommissionItems(employee, month, year);
    const commissionTotal = commissionItems.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const allowanceState = await allowanceService.getState(employee, month, year);
    const allowanceAmount = allowanceState.allowanceAmount;
    const monthlyMode = isMonthlyHourDepartment(employee.department);
    const calculation = monthlyMode
      ? calculateMonthlyHoursDeduction({
        monthlySalary: basicSalary,
        completedHours: attendance.monthlyHours?.totalEffectiveHours || 0,
        targetHours: attendance.monthlyHours.targetHours,
      })
      : calculateAttendancePayroll({
        basicSalary,
        workingDays: attendance.workingDays,
        absent: attendance.absent,
        halfDay: attendance.halfDay,
        late: attendance.late,
        deductibleLate: attendance.deductibleLate,
        lateMinutes: attendance.lateMinutes,
        unpaidLeave: attendance.unpaidLeave + attendance.sandwichLeave,
        requiredMinutes: employee.shiftId?.requiredMinutes,
        payrollPolicy: settings.payrollPolicy,
      });
    const deductions = monthlyMode
      ? calculation.attendanceDeduction + totalFines
      : calculation.absenceDeduction + calculation.halfDayDeduction
        + calculation.lateDeduction + calculation.unpaidLeaveDeduction + totalFines;
    const creditedDays = monthlyMode
      ? Math.min(30, Math.max(0, attendance.monthlyHours?.totalEffectiveHours || 0) / 8)
      : attendance.present + (attendance.halfDay * 0.5)
        + attendance.paidLeave + attendance.holiday;
    const earnedSalary = monthlyMode
      ? Math.max(0, period.periodBasicSalary - deductions) + commissionTotal + allowanceAmount
      : Math.min(period.periodBasicSalary, Math.round(calculation.perDaySalary * creditedDays)) + commissionTotal + allowanceAmount;
    return {
      employeeId: employee._id,
      employeeName: employee.fullName,
      employeeCode: employee.employeeCode,
      designation: employee.designation,
      department: employee.department,
      joiningDate: employee.joiningDate,
      savedPayrollStatus: savedStatusByEmployee.get(String(employee._id)) ?? null,
      monthlySalary: basicSalary,
      periodBasicSalary: period.periodBasicSalary,
      salaryProration: period.salaryProration,
      dailySalary: Math.round(calculation.perDaySalary),
      earnedSalary,
      totalFines,
      deductions,
      netPayable: Math.max(0, period.periodBasicSalary + commissionTotal + allowanceAmount - deductions),
      ...allowanceState,
      commissionItems,
      commissionTotal,
      month,
      year,
      ...attendance,
      ...calculation,
      monthlyTargetHours: monthlyMode ? attendance.monthlyHours.targetHours : null,
      monthlyCompletedHours: monthlyMode ? attendance.monthlyHours.completedHours : null,
      monthlyLeaveHours: monthlyMode ? attendance.monthlyHours.leaveHours : null,
      monthlyTotalEffectiveHours: monthlyMode ? attendance.monthlyHours.totalEffectiveHours : null,
      monthlyRemainingHours: monthlyMode ? attendance.monthlyHours.remainingHours : null,
      monthlyCompletionPercentage: monthlyMode ? attendance.monthlyHours.completionPercentage : null,
      monthlyStatus: monthlyMode ? attendance.monthlyHours.status : null,
      monthlyShortHours: monthlyMode ? calculation.shortHours : null,
      monthlyAttendanceDeduction: monthlyMode ? calculation.attendanceDeduction : null,
    };
  }));
  return { items, month, year, total: items.length };
}

module.exports = {
  clearPayrollPeriod,
  generatePayslip, bulkGeneratePayslips, updatePayslip, listPayslips, getPayslipById,
  approvePayslip, markPaid,
  calculateAttendancePayroll, calculateSandwichDates,
  isPayrollAbsentRecord, isPayrollLateRecord, getLivePayroll,
};
