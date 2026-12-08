/**
 * modules/dashboard/dashboard.service.js
 * Role-based dashboard aggregation — each role receives only the widgets
 * and metrics defined in the HRMS requirements document.
 */
const Employee = require('../employees/employees.model');
const Attendance = require('../attendance/attendance.model');
const LeaveRequest = require('../leaves/leaves.model');
const Payslip = require('../payroll/payroll.model');
const Expense = require('../expenses/expenses.model');
const Project = require('../projects/projects.model');
const Holiday = require('../holidays/holidays.model');
const EmployeeExit = require('../exits/exits.model');
const { isOnProbation } = require('../employees/probation');
const settingsService = require('../companySettings/companySettings.service');
const { buildManagerEmployeeScope } = require('../employees/managerScope');
const {
  isMonthlyHourDepartment,
  buildMonthlyHoursSummary,
} = require('../attendance/monthlyHoursPolicy');

function startOfDay(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function endOfDay(date = new Date()) {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
}

function startOfMonth(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function endOfMonth(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0, 23, 59, 59, 999);
}

function daysBetween(from, to) {
  const ms = to.getTime() - from.getTime();
  return {
    years: Math.floor(ms / (365.25 * 24 * 60 * 60 * 1000)),
    months: Math.floor((ms % (365.25 * 24 * 60 * 60 * 1000)) / (30.44 * 24 * 60 * 60 * 1000)),
    days: Math.floor((ms % (30.44 * 24 * 60 * 60 * 1000)) / (24 * 60 * 60 * 1000)),
  };
}

function upcomingBirthday(dateOfBirth, from = new Date(), windowDays = 30) {
  if (!dateOfBirth) return null;
  const dob = new Date(dateOfBirth);
  if (Number.isNaN(dob.getTime())) return null;
  const today = startOfDay(from);
  let next = new Date(today.getFullYear(), dob.getMonth(), dob.getDate());
  if (next < today) next = new Date(today.getFullYear() + 1, dob.getMonth(), dob.getDate());
  const daysUntil = Math.round((next.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  if (daysUntil < 0 || daysUntil > windowDays) return null;
  return { nextBirthday: next, daysUntil };
}

function upcomingWorkAnniversary(joiningDate, from = new Date(), windowDays = 30) {
  if (!joiningDate) return null;
  const joined = new Date(joiningDate);
  if (Number.isNaN(joined.getTime())) return null;

  const today = startOfDay(from);
  const isLeapYear = (year) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const anniversaryDay = (year) => (joined.getMonth() === 1 && joined.getDate() === 29 && !isLeapYear(year) ? 28 : joined.getDate());
  let next = new Date(today.getFullYear(), joined.getMonth(), anniversaryDay(today.getFullYear()));
  if (next < today) {
    const year = today.getFullYear() + 1;
    next = new Date(year, joined.getMonth(), anniversaryDay(year));
  }
  const years = next.getFullYear() - joined.getFullYear();
  const daysUntil = Math.round((next.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  if (years < 1 || daysUntil < 0 || daysUntil > windowDays) return null;
  return { nextWorkAnniversary: next, daysUntil, years };
}

function upcomingProbation(employee, from = new Date(), windowDays = 30) {
  if (!employee || employee.role === 'super_admin') return null;
  if (employee.probationStatus === 'completed') return null;

  let endDate = null;
  if (employee.probationEndDate) {
    endDate = new Date(employee.probationEndDate);
  } else if (employee.joiningDate) {
    endDate = new Date(employee.joiningDate);
    endDate.setMonth(endDate.getMonth() + 3);
  }

  if (!endDate || Number.isNaN(endDate.getTime())) return null;

  const today = startOfDay(from);
  const targetDay = startOfDay(endDate);
  const daysUntil = Math.round((targetDay.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));

  if (daysUntil >= -30 && daysUntil <= windowDays) {
    return {
      probationEndDate: endDate,
      daysUntil,
      isOverdue: daysUntil < 0,
    };
  }
  return null;
}

async function getUpcomingHolidays(companyId, limit = 5, includePendingHR = false) {
  return Holiday.find({
    companyId,
    status: includePendingHR ? { $in: ['confirmed', 'pending_hr'] } : 'confirmed',
    date: { $gte: startOfDay() },
  })
    .sort({ date: 1 })
    .limit(limit)
    .lean();
}

async function getEmployeeDashboard(user) {
  const today = startOfDay();
  const monthStart = startOfMonth();
  const monthEnd = endOfMonth();
  const now = new Date();

  const [employee, settings] = await Promise.all([
    Employee.findById(user.id)
      .populate('shiftId', 'name code shiftType startTime endTime graceMinutes lateHalfDayAfterMinutes requiredMinutes halfDayMinutes overtimeAfterMinutes workingDays isActive')
      .lean(),
    settingsService.getPolicy(user.companyId),
  ]);
  if (!employee) return null;

  const [todayAttendance, monthPayslip, pendingLeaves, monthLateCount, projectIncentives, holidays, monthlyAttendanceRecords] =
    await Promise.all([
      Attendance.findOne({
        employeeId: user.id,
        $or: [
          { signInTime: { $exists: true }, signOutTime: { $exists: false } },
          { date: { $gte: today, $lte: endOfDay() } },
        ],
      }).sort({ signInTime: -1 }).lean(),
      Payslip.findOne({
        employeeId: user.id,
        month: now.getMonth() + 1,
        year: now.getFullYear(),
      }).lean(),
      LeaveRequest.find({ employeeId: user.id, status: 'pending' })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
      Attendance.countDocuments({
        employeeId: user.id,
        date: { $gte: monthStart, $lte: monthEnd },
        status: 'late',
      }),
      Project.find({
        companyId: user.companyId,
        status: 'active',
      })
        .select('name incentivePool status')
        .limit(5)
        .lean(),
      getUpcomingHolidays(user.companyId, 5),
      Attendance.find({
        employeeId: user.id,
        date: { $gte: monthStart, $lte: monthEnd },
      }).sort({ date: 1 }).lean(),
    ]);

  const enabledTypes = settings.leavePolicy?.enabledTypes || ['paid', 'sick', 'annual'];
  const leaveSummary = enabledTypes
    .filter((type) => settings.leavePolicy?.entitlements?.[type] !== undefined)
    .map((type) => {
      const entitlement = Number(settings.leavePolicy.entitlements[type] || 0);
      const used = Number(employee.leaveBalance?.[type]?.used || 0);
      const available = entitlement;
      return {
        type,
        entitlement,
        available,
        used,
        remaining: Math.max(available - used, 0),
      };
    });

  const tenure = employee.joiningDate
    ? daysBetween(new Date(employee.joiningDate), now)
    : { years: 0, months: 0, days: 0 };

  const monthlyHours = isMonthlyHourDepartment(employee.department)
    ? buildMonthlyHoursSummary(monthlyAttendanceRecords, {
      month: now.getMonth() + 1,
      year: now.getFullYear(),
      now,
    })
    : null;

  return {
    role: 'employee',
    greeting: employee.fullName,
    assignedShift: employee.shiftId || null,
    todayAttendance: todayAttendance
      ? {
          signInTime: todayAttendance.signInTime,
          signOutTime: todayAttendance.signOutTime,
          status: todayAttendance.status,
          lateMinutes: todayAttendance.lateMinutes,
        }
      : null,
    salary: monthPayslip
      ? {
          netSalary: monthPayslip.netSalary,
          basicSalary: monthPayslip.basicSalary,
          allowances: monthPayslip.allowances,
          deductions: monthPayslip.deductions,
          bonus: monthPayslip.bonus,
          incentives: monthPayslip.incentives,
          status: monthPayslip.status,
        }
      : null,
    leaveSummary,
    lateCount: monthLateCount,
    pendingLeaveRequests: pendingLeaves,
    notifications: [],
    holidays,
    projectIncentives: projectIncentives.map((p) => ({
      projectName: p.name,
      incentivePool: p.incentivePool,
      status: p.status,
    })),
    salesIncentives: [],
    monthlyHours,
    tenure,
  };
}

async function getHRDashboard(user) {
  const today = startOfDay();
  const now = new Date();
  const monthStart = startOfMonth();
  const monthEnd = endOfMonth();
  const employeeFilter = { companyId: user.companyId };
  if (user.role === 'manager') Object.assign(employeeFilter, await buildManagerEmployeeScope(user));
  else if (user.role !== 'super_admin') employeeFilter.role = { $ne: 'super_admin' };
  const visibleEmployeeIds = await Employee.find(employeeFilter).distinct('_id');

  const [
    pendingLeaveApprovals,
    pendingAttendanceRequests,
    { upcoming: birthdayAlerts, recent: recentBirthdayAlerts },
    workAnniversaryAlerts,
    probationAlerts,
    newJoinings,
    resignationRequests,
    employeeStats,
    attendanceSummary,
    leaveSummary,
    holidays,
    totalEmployees,
    activeEmployees,
    settings,
    monthlyHourEmployees,
  ] = await Promise.all([
    LeaveRequest.find({
      companyId: user.companyId,
      employeeId: { $in: visibleEmployeeIds },
      status: 'pending',
      // HR handles stage 2; managers handle the team's stage 1 requests.
      currentStage: user.role === 'manager' ? 1 : 2,
    })
      .populate('employeeId', 'fullName employeeCode department')
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
    Attendance.find({
      companyId: user.companyId,
      employeeId: { $in: visibleEmployeeIds },
      regularizationStatus: 'pending',
    })
      .populate('employeeId', 'fullName employeeCode')
      .limit(10)
      .lean(),
    Employee.find({
      ...employeeFilter,
      status: 'active',
      dateOfBirth: {
        $exists: true,
        $ne: null,
      },
    })
      .select('fullName employeeCode dateOfBirth department designation probationStatus probationEndDate joiningDate')
      .lean()
      .then((employees) => {
        const weekStart = new Date(today);
        weekStart.setDate(weekStart.getDate() - 7);
        const upcoming = [];
        const recent = [];
        for (const emp of employees) {
          if (isOnProbation(emp, today)) continue;
          const next = upcomingBirthday(emp.dateOfBirth, today, 30);
          if (next) upcoming.push({ ...emp, ...next });
          const past = upcomingBirthday(emp.dateOfBirth, weekStart, 6);
          if (past) recent.push({ ...emp, lastBirthday: past.nextBirthday, daysUntil: past.daysUntil - 7 });
        }
        return {
          upcoming: upcoming.sort((a, b) => a.daysUntil - b.daysUntil),
          recent: recent.sort((a, b) => b.daysUntil - a.daysUntil),
        };
      }),
    Employee.find({
      ...employeeFilter,
      status: 'active',
      joiningDate: { $exists: true, $ne: null },
    })
      .select('fullName employeeCode joiningDate department designation')
      .lean()
      .then((employees) => employees
        .map((emp) => {
          const upcoming = upcomingWorkAnniversary(emp.joiningDate, today, 30);
          return upcoming ? { ...emp, ...upcoming } : null;
        })
        .filter(Boolean)
        .sort((a, b) => a.daysUntil - b.daysUntil)),
    Employee.find({
      ...employeeFilter,
      status: 'active',
      $or: [
        { probationEndDate: { $exists: true, $ne: null } },
        { joiningDate: { $exists: true, $ne: null } },
      ],
    })
      .select('fullName employeeCode joiningDate probationEndDate probationStatus department designation')
      .lean()
      .then((employees) => employees
        .map((emp) => {
          const upcoming = upcomingProbation(emp, today, 30);
          return upcoming ? { ...emp, ...upcoming } : null;
        })
        .filter(Boolean)
        .sort((a, b) => a.daysUntil - b.daysUntil)),
    Employee.find({
      ...employeeFilter,
      joiningDate: { $gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
    })
      .select('fullName joiningDate department designation')
      .sort({ joiningDate: -1 })
      .limit(10)
      .lean(),
    EmployeeExit.find({
      companyId: user.companyId,
      employeeId: { $in: visibleEmployeeIds },
      status: { $in: ['pending_approval', 'hr_review', 'accepted', 'clearance'] },
    })
      .populate('employeeId', 'fullName employeeCode department designation')
      .sort({ proposedLastWorkingDay: 1, createdAt: -1 })
      .limit(10)
      .lean()
      .then((records) => records.map((record) => {
        const lastWorkingDay = record.finalLastWorkingDay || record.proposedLastWorkingDay;
        const daysUntil = lastWorkingDay
          ? Math.ceil((startOfDay(lastWorkingDay).getTime() - today.getTime()) / (24 * 60 * 60 * 1000))
          : null;
        const pendingClearance = record.status === 'clearance'
          ? (record.checklist || []).filter((item) => !item.completed).length
          : 0;
        return { ...record, lastWorkingDay, daysUntil, pendingClearance };
      })),
    Employee.aggregate([
      { $match: employeeFilter },
      { $group: { _id: '$department', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    Attendance.aggregate([
      {
        $match: {
          companyId: user.companyId,
          employeeId: { $in: visibleEmployeeIds },
          date: { $gte: monthStart, $lte: monthEnd },
        },
      },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    LeaveRequest.aggregate([
      {
        $match: {
          companyId: user.companyId,
          employeeId: { $in: visibleEmployeeIds },
          createdAt: { $gte: monthStart, $lte: monthEnd },
        },
      },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    getUpcomingHolidays(user.companyId, 8, ['hr', 'super_admin'].includes(user.role)),
    Employee.countDocuments(employeeFilter),
    Employee.countDocuments({ ...employeeFilter, status: 'active' }),
    settingsService.getPolicy(user.companyId),
    Employee.find({
      ...employeeFilter,
      status: 'active',
    })
      .select('_id fullName employeeCode department currentSalary workMode monthlyTargetHours')
      .lean(),
  ]);

  const enabledLeaveTypes = settings.leavePolicy?.enabledTypes || ['paid', 'sick', 'annual'];
  const leaveEntitlements = Object.fromEntries(enabledLeaveTypes
    .filter((type) => settings.leavePolicy?.entitlements?.[type] !== undefined)
    .map((type) => [type, Number(settings.leavePolicy.entitlements[type] || 0)]));

  const monthlyEmployeeIds = monthlyHourEmployees
    .filter((employee) => isMonthlyHourDepartment(employee.department))
    .map((employee) => employee._id);
  const monthlyAttendanceRecords = monthlyEmployeeIds.length
    ? await Attendance.find({
      companyId: user.companyId,
      employeeId: { $in: monthlyEmployeeIds },
      date: { $gte: monthStart, $lte: monthEnd },
    })
      .populate('employeeId', 'fullName employeeCode department')
      .sort({ date: -1 })
      .lean()
    : [];
  const monthlyAttendanceByEmployee = new Map();
  monthlyAttendanceRecords.forEach((record) => {
    const id = String(record.employeeId?._id || record.employeeId);
    if (!monthlyAttendanceByEmployee.has(id)) monthlyAttendanceByEmployee.set(id, []);
    monthlyAttendanceByEmployee.get(id).push(record);
  });
  const monthlyHoursSummary = monthlyHourEmployees
    .filter((employee) => isMonthlyHourDepartment(employee.department))
    .map((employee) => {
      const records = monthlyAttendanceByEmployee.get(String(employee._id)) || [];
      const overview = buildMonthlyHoursSummary(records, {
        month: now.getMonth() + 1,
        year: now.getFullYear(),
        now,
        targetHours: employee.monthlyTargetHours || 184,
      });
      return {
        employeeId: employee._id,
        employeeName: employee.fullName,
        employeeCode: employee.employeeCode,
        department: employee.department,
        monthlySalary: Number(employee.currentSalary || 0),
        ...overview,
      };
    });

  return {
    role: 'hr',
    pendingLeaveApprovals,
    pendingAttendanceRequests,
    birthdayAlerts,
    recentBirthdayAlerts,
    workAnniversaryAlerts,
    probationAlerts,
    newJoinings,
    resignationRequests,
    resignationSummary: {
      total: resignationRequests.length,
      awaitingApproval: resignationRequests.filter((request) => request.status === 'pending_approval').length,
      awaitingHR: resignationRequests.filter((request) => request.status === 'hr_review').length,
      clearance: resignationRequests.filter((request) => request.status === 'clearance').length,
      actionRequired: resignationRequests.filter((request) => ['pending_approval', 'hr_review', 'clearance'].includes(request.status)).length,
    },
    employeeStatistics: {
      total: totalEmployees,
      active: activeEmployees,
      inactive: totalEmployees - activeEmployees,
      byDepartment: employeeStats,
    },
    attendanceSummary: attendanceSummary.reduce((acc, row) => {
      acc[row._id] = row.count;
      return acc;
    }, {}),
    leaveSummary: leaveSummary.reduce((acc, row) => {
      acc[row._id] = row.count;
      return acc;
    }, {}),
    leaveEntitlements,
    upcomingHolidays: holidays,
    pendingDocuments: [],
    recruitmentStatus: { openPositions: 0, inInterview: 0, offersPending: 0 },
    monthlyHoursSummary,
  };
}

async function getAdminDashboard(user) {
  const monthStart = startOfMonth();
  const monthEnd = endOfMonth();
  const expenseAccess = user.role === 'super_admin';

  const [
    attendanceSummary,
    payrollSummary,
    expenseSummary,
    recentExpenses,
    employeeStats,
    departmentReports,
  ] = await Promise.all([
    Attendance.aggregate([
      {
        $match: {
          companyId: user.companyId,
          date: { $gte: monthStart, $lte: monthEnd },
        },
      },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    Payslip.aggregate([
      {
        $match: {
          companyId: user.companyId,
          month: new Date().getMonth() + 1,
          year: new Date().getFullYear(),
        },
      },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
        },
      },
    ]),
    expenseAccess ? Expense.aggregate([
      {
        $match: {
          companyId: user.companyId,
          expenseDate: { $gte: monthStart, $lte: monthEnd },
        },
      },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          totalAmount: { $sum: '$amount' },
        },
      },
    ]) : Promise.resolve([]),
    expenseAccess ? Expense.find({ companyId: user.companyId })
      .populate('submittedBy', 'fullName employeeCode')
      .sort({ createdAt: -1 })
      .limit(10)
      .lean() : Promise.resolve([]),
    Employee.aggregate([
      { $match: { companyId: user.companyId } },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          active: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } },
        },
      },
    ]),
    Employee.aggregate([
      { $match: { companyId: user.companyId, status: 'active' } },
      { $group: { _id: '$department', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
  ]);

  const paymentStatus = expenseSummary.reduce((acc, row) => {
    acc[row._id] = { count: row.count, amount: row.totalAmount };
    return acc;
  }, {});

  return {
    role: 'admin',
    expenseAccess,
    companyAttendanceSummary: attendanceSummary.reduce((acc, row) => {
      acc[row._id] = row.count;
      return acc;
    }, {}),
    payrollSummary: payrollSummary.map((row) => ({
      status: row._id,
      count: row.count,
    })),
    expensesSummary: expenseSummary.map((row) => ({
      status: row._id,
      count: row.count,
      totalAmount: row.totalAmount,
    })),
    recentExpenses,
    paymentStatus,
    employeeStatistics: employeeStats[0] || { total: 0, active: 0 },
    departmentReports,
    notifications: [],
    activityLogs: [],
  };
}

async function getDashboardForUser(user) {
  const role = user.role;

  if (['employee', 'team_lead'].includes(role)) {
    return getEmployeeDashboard(user);
  }

  if (['manager'].includes(role)) {
    const [employeeDash, hrDash] = await Promise.all([
      getEmployeeDashboard(user),
      getHRDashboard(user),
    ]);
    return { role: 'manager', ...employeeDash, teamOverview: hrDash.employeeStatistics, birthdayAlerts: hrDash.birthdayAlerts, recentBirthdayAlerts: hrDash.recentBirthdayAlerts, workAnniversaryAlerts: hrDash.workAnniversaryAlerts, probationAlerts: hrDash.probationAlerts, resignationRequests: hrDash.resignationRequests, resignationSummary: hrDash.resignationSummary };
  }

  if (role === 'hr') {
    return getHRDashboard(user);
  }

  if (role === 'admin') {
    return getAdminDashboard(user);
  }

  if (role === 'super_admin') {
    const [adminDash, hrDash] = await Promise.all([
      getAdminDashboard(user),
      getHRDashboard(user),
    ]);
    return { ...adminDash, hrOverview: hrDash };
  }

  return getEmployeeDashboard(user);
}

module.exports = { getDashboardForUser };
