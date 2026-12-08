const Employee = require('../modules/employees/employees.model');
const { isOnProbation } = require('../modules/employees/probation');
const Attendance = require('../modules/attendance/attendance.model');
const { AUTO_ABSENCE_NOTE } = require('../modules/attendance/biometricOnboarding');
const LeaveRequest = require('../modules/leaves/leaves.model');
const Holiday = require('../modules/holidays/holidays.model');
const notificationService = require('../modules/notifications/notifications.service');
const { sendCompanyMail } = require('../config/mailer');
const settingsService = require('../modules/companySettings/companySettings.service');
const logger = require('../utils/logger');
const { appliesToEmployee } = require('../modules/attendance/closurePolicy');
const { isSaturdayShiftDate } = require('../modules/attendance/saturdayPolicy');
const { processAssetExpiryNotifications } = require('../modules/assets/assets.service');
const { syncApprovedLeaveAttendance } = require('../modules/leaves/leaves.service');
const { replayStoredPunchesForAttendance } = require('../integrations/zkteco/zkteco.service');

const DAY_MS = 24 * 60 * 60 * 1000;
const AUTOMATION_INTERVAL_MS = Number(process.env.HR_AUTOMATION_INTERVAL_MS)
  || 6 * 60 * 60 * 1000;
const LOOKBACK_DAYS = Math.min(Number(process.env.ATTENDANCE_RECONCILIATION_DAYS) || 7, 31);
const BIRTHDAY_CHECK_INTERVAL_MS = 60 * 1000;
const MISSED_SIGN_OUT_GRACE_MS = 30 * 60 * 1000;
const MISSED_PUNCH_HALF_DAY_MINUTES = 150;

const BALANCE_TYPES = ['paid', 'sick', 'annual'];

function startOfDay(value = new Date()) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
}

function endOfDay(value = new Date()) {
  const date = new Date(value);
  date.setHours(23, 59, 59, 999);
  return date;
}

function zonedCalendarParts(value, timeZone = 'Asia/Karachi') {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(value)).reduce((parts, part) => {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
    return parts;
  }, {});
}

function zonedDateKey(value, timeZone = 'Asia/Karachi') {
  const parts = zonedCalendarParts(value, timeZone);
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

function isAttendanceDateAfterReset(attendanceDate, resetAt, timeZone = 'Asia/Karachi') {
  if (!resetAt) return true;
  return zonedDateKey(attendanceDate, timeZone) > zonedDateKey(resetAt, timeZone);
}

function missingPunchStatus(record, missedPunchType) {
  if (missedPunchType === 'sign_out' && record?.signInTime) {
    return 'half_day';
  }
  if (missedPunchType === 'sign_in' && record?.signOutTime) {
    return 'half_day';
  }
  return 'absent';
}

function missedSignOutClosure(now = new Date(), record = {}) {
  return {
    autoClosedAt: now,
    totalHours: 0,
    workedMinutes: 0,
    overtimeMinutes: 0,
    status: missingPunchStatus(record, 'sign_out'),
    missedPunchType: 'sign_out',
    notes: 'Missing sign-out: no worked hours were assumed and the attendance was marked half day.',
  };
}

function saturdayMissedSignOutClosure(now = new Date()) {
  return {
    autoClosedAt: now,
    totalHours: 0,
    workedMinutes: 0,
    overtimeMinutes: 0,
    status: 'present',
    lateMinutes: 0,
  };
}

function addCalendarDay(parts) {
  return addCalendarDays(parts, 1);
}

function addCalendarDays(parts, amount) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + amount, 12));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function birthdayDateContext(now, timeZone) {
  const today = zonedCalendarParts(now, timeZone);
  const tomorrow = addCalendarDay(today);
  return {
    today,
    tomorrow,
    todayKey: `${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`,
    isMidnightMinute: today.hour === 0 && today.minute === 0,
    isTwoHourReminderMinute: today.hour === 22 && today.minute === 0,
  };
}

function anniversaryDateContext(now, timeZone) {
  const today = zonedCalendarParts(now, timeZone);
  return {
    today,
    tomorrow: addCalendarDays(today, 1),
    nextWeek: addCalendarDays(today, 7),
    isMidnightMinute: today.hour === 0 && today.minute === 0,
  };
}

function birthMonthDay(value) {
  const date = new Date(value);
  return { month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>'"]/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
  })[char]);
}

async function createAutomatedNotification({ data, emailEnabled, email, subject, html }) {
  const notification = await notificationService.createNotification(data);
  if (!emailEnabled || !email) {
    return { notification, emailed: false };
  }

  // The atomic claim ensures that only one application instance sends the
  // email when the scheduler runs concurrently across multiple pods.
  const claimed = await notificationService.claimEmailDelivery(notification._id);
  if (!claimed) return { notification, emailed: false };

  try {
    await sendCompanyMail(data.companyId, { to: email, subject, html });
    const completed = await notificationService.finishEmailDelivery(notification._id, 'sent');
    return { notification: completed || claimed, emailed: true };
  } catch (error) {
    await notificationService.finishEmailDelivery(notification._id, 'failed', error.message);
    logger.error('[automation] Email delivery failed', {
      recipientId: String(data.recipientId),
      type: data.type,
      error: error.message,
    });
    return { notification, emailed: false };
  }
}

async function processBirthdayNotifications(now = new Date(), { force = false } = {}) {
  const companyIds = await Employee.find({
    status: 'active',
    dateOfBirth: { $exists: true, $ne: null },
  }).distinct('companyId');
  let employeeWishes = 0;
  let hrAlerts = 0;

  for (const companyId of companyIds) {
    const settings = await settingsService.getPolicy(companyId);
    const timeZone = settings.company?.timezone || 'Asia/Karachi';
    const context = birthdayDateContext(now, timeZone);
    if (!force && !context.isMidnightMinute && !context.isTwoHourReminderMinute) continue;

    const employees = await Employee.find({
      companyId,
      status: 'active',
      dateOfBirth: { $exists: true, $ne: null },
    }).select('_id fullName email dateOfBirth probationStatus probationEndDate joiningDate');
    const eligibleEmployees = employees.filter((employee) => !isOnProbation(employee, now));
    const todaysBirthdays = eligibleEmployees.filter((employee) => {
      const dob = birthMonthDay(employee.dateOfBirth);
      return dob.month === context.today.month && dob.day === context.today.day;
    });
    const tomorrowsBirthdays = eligibleEmployees.filter((employee) => {
      const dob = birthMonthDay(employee.dateOfBirth);
      return dob.month === context.tomorrow.month && dob.day === context.tomorrow.day;
    });

    for (const employee of context.isMidnightMinute || force ? todaysBirthdays : []) {
      const wish = `Wishing you a beautiful birthday filled with happiness, success, and wonderful moments. May the year ahead bring you endless reasons to smile. Have an amazing day!`;
      await createAutomatedNotification({
        data: {
          recipientId: employee._id,
          companyId,
          type: 'birthday_wish',
          title: `🎉 Happy Birthday, ${employee.fullName}!`,
          message: `${wish} 🎂✨`,
          link: '/notifications',
          metadata: { birthdayDate: context.todayKey },
          dedupeKey: `birthday-wish:${employee._id}:${context.today.year}`,
        },
        emailEnabled: settings.notifications?.emailEnabled === true,
        email: employee.email,
        subject: `Happy Birthday, ${employee.fullName}! 🎉`,
        html: `<div style="font-family:Arial,sans-serif;line-height:1.7;color:#2f2a24"><h2 style="color:#d49a16">Happy Birthday, ${escapeHtml(employee.fullName)}! 🎉</h2><p>${wish}</p><p>May your special day be as wonderful as you are. 🎂✨</p><p>Warm wishes,<br><strong>HR Team</strong></p></div>`,
      });
      employeeWishes += 1;
    }

    if ((context.isMidnightMinute || force) && tomorrowsBirthdays.length) {
      let hrRecipients = await Employee.find({
        companyId,
        role: 'hr',
        status: 'active',
      }).select('_id fullName email');
      if (!hrRecipients.length) {
        hrRecipients = await Employee.find({
          companyId,
          role: 'super_admin',
          status: 'active',
        }).select('_id fullName email');
      }
      for (const birthdayEmployee of tomorrowsBirthdays) {
        for (const hr of hrRecipients) {
          const reminder = `${birthdayEmployee.fullName}'s birthday is tomorrow. A thoughtful wish or a small celebration would make their day extra special.`;
          await createAutomatedNotification({
            data: {
              recipientId: hr._id,
              companyId,
              type: 'birthday_upcoming',
              title: '🎈 Birthday reminder for tomorrow',
              message: `${reminder} 🎂`,
              link: '/employees',
              metadata: {
                employeeId: birthdayEmployee._id,
                birthdayMonth: context.tomorrow.month,
                birthdayDay: context.tomorrow.day,
              },
              dedupeKey: `birthday-hr-reminder:${birthdayEmployee._id}:${hr._id}:${context.tomorrow.year}`,
            },
            emailEnabled: settings.notifications?.emailEnabled === true,
            email: hr.email,
            subject: `Birthday reminder: ${birthdayEmployee.fullName} 🎂`,
            html: `<div style="font-family:Arial,sans-serif;line-height:1.7;color:#2f2a24"><h2 style="color:#d49a16">Birthday reminder for tomorrow 🎈</h2><p>Hello ${escapeHtml(hr.fullName || 'HR Team')},</p><p><strong>${escapeHtml(birthdayEmployee.fullName)}</strong>'s birthday is tomorrow.</p><p>A thoughtful wish or a small celebration would make their day extra special. 🎂</p><p>Regards,<br><strong>HRMS</strong></p></div>`,
          });
          hrAlerts += 1;
        }
      }
    }

    if ((context.isTwoHourReminderMinute || force) && tomorrowsBirthdays.length) {
      let hrRecipients = await Employee.find({
        companyId,
        role: 'hr',
        status: 'active',
      }).select('_id fullName email');
      if (!hrRecipients.length) {
        hrRecipients = await Employee.find({
          companyId,
          role: 'super_admin',
          status: 'active',
        }).select('_id fullName email');
      }
      for (const birthdayEmployee of tomorrowsBirthdays) {
        for (const hr of hrRecipients) {
          const reminder = `${birthdayEmployee.fullName}'s birthday starts in 2 hours.`;
          await createAutomatedNotification({
            data: {
              recipientId: hr._id,
              companyId,
              type: 'birthday_upcoming',
              title: 'Birthday in 2 hours',
              message: `${reminder} Please prepare their birthday wish.`,
              link: '/employees',
              metadata: { employeeId: birthdayEmployee._id, reminderHours: 2 },
              dedupeKey: `birthday-hr-two-hour:${birthdayEmployee._id}:${hr._id}:${context.tomorrow.year}`,
            },
            emailEnabled: true,
            email: hr.email,
            subject: `2-hour birthday reminder: ${birthdayEmployee.fullName}`,
            html: `<div style="font-family:Arial,sans-serif;line-height:1.7;color:#2f2a24"><h2 style="color:#d49a16">Birthday starts in 2 hours</h2><p>Hello ${escapeHtml(hr.fullName || 'HR Team')},</p><p><strong>${escapeHtml(birthdayEmployee.fullName)}</strong>'s birthday starts in 2 hours.</p><p>Please prepare their birthday wish or celebration.</p><p>Regards,<br><strong>HRMS</strong></p></div>`,
          });
          hrAlerts += 1;
        }
      }
    }
  }
  return { employeeWishes, hrAlerts };
}

function anniversaryYears(joiningDate, anniversaryDate) {
  if (!joiningDate || !anniversaryDate) return 0;
  return Math.max(0, anniversaryDate.year - new Date(joiningDate).getUTCFullYear());
}

function matchesWorkAnniversary(joiningDate, targetDate) {
  if (!joiningDate || !targetDate) return false;
  const joined = birthMonthDay(joiningDate);
  // A 29 February joining date is celebrated on 28 February in non-leap years.
  const isLeapYear = targetDate.year % 4 === 0 && (targetDate.year % 100 !== 0 || targetDate.year % 400 === 0);
  return joined.month === targetDate.month
    && (joined.day === targetDate.day || (joined.month === 2 && joined.day === 29 && !isLeapYear && targetDate.day === 28));
}

function formatCalendarDate(parts) {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12))
    .toLocaleDateString('en-PK', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function tenureLabel(years) {
  return `${years} ${years === 1 ? 'year' : 'years'}`;
}

async function workAnniversaryHrRecipients(companyId) {
  let recipients = await Employee.find({
    companyId,
    role: 'hr',
    status: 'active',
  }).select('_id fullName email');
  if (!recipients.length) {
    recipients = await Employee.find({
      companyId,
      role: 'super_admin',
      status: 'active',
    }).select('_id fullName email');
  }
  return recipients;
}

async function processWorkAnniversaryNotifications(now = new Date(), { force = false } = {}) {
  const companyIds = await Employee.find({
    status: 'active',
    joiningDate: { $exists: true, $ne: null },
  }).distinct('companyId');
  let employeeWishes = 0;
  let hrReminders = 0;

  for (const companyId of companyIds) {
    const settings = await settingsService.getPolicy(companyId);
    const context = anniversaryDateContext(now, settings.company?.timezone || 'Asia/Karachi');
    if (!force && !context.isMidnightMinute) continue;

    const employees = await Employee.find({
      companyId,
      status: 'active',
      joiningDate: { $exists: true, $ne: null },
    }).select('_id fullName email joiningDate');

    const anniversaryEmployees = (targetDate) => employees.filter((employee) => (
      anniversaryYears(employee.joiningDate, targetDate) > 0
      && matchesWorkAnniversary(employee.joiningDate, targetDate)
    ));
    const todaysAnniversaries = anniversaryEmployees(context.today);
    const oneDayAnniversaries = anniversaryEmployees(context.tomorrow);
    const oneWeekAnniversaries = anniversaryEmployees(context.nextWeek);
    const emailEnabled = settings.notifications?.emailEnabled === true;

    for (const employee of todaysAnniversaries) {
      const years = anniversaryYears(employee.joiningDate, context.today);
      const tenure = tenureLabel(years);
      await createAutomatedNotification({
        data: {
          recipientId: employee._id,
          companyId,
          type: 'work_anniversary_wish',
          title: `🎉 Happy ${tenure} Work Anniversary!`,
          message: `Congratulations, ${employee.fullName}! Today marks ${tenure} with the company. Thank you for your contribution.`,
          link: '/profile',
          metadata: { anniversaryYear: context.today.year, years },
          dedupeKey: `work-anniversary-wish:${employee._id}:${context.today.year}`,
        },
        emailEnabled,
        email: employee.email,
        subject: `Happy ${tenure} Work Anniversary, ${employee.fullName}! 🎉`,
        html: `<div style="font-family:Arial,sans-serif;line-height:1.7;color:#2f2a24"><h2 style="color:#d49a16">Happy Work Anniversary, ${escapeHtml(employee.fullName)}! 🎉</h2><p>Congratulations on completing <strong>${tenure}</strong> with the company.</p><p>Thank you for your commitment and contribution. We wish you continued success ahead.</p><p>Warm wishes,<br><strong>HR Team</strong></p></div>`,
      });
      employeeWishes += 1;
    }

    const reminders = [
      { employees: oneWeekAnniversaries, targetDate: context.nextWeek, daysBefore: 7, label: 'one week' },
      { employees: oneDayAnniversaries, targetDate: context.tomorrow, daysBefore: 1, label: 'tomorrow' },
    ];
    const hrRecipients = (oneWeekAnniversaries.length || oneDayAnniversaries.length)
      ? await workAnniversaryHrRecipients(companyId)
      : [];

    for (const reminderGroup of reminders) {
      for (const employee of reminderGroup.employees) {
        const years = anniversaryYears(employee.joiningDate, reminderGroup.targetDate);
        const tenure = tenureLabel(years);
        const anniversaryDate = formatCalendarDate(reminderGroup.targetDate);
        for (const hr of hrRecipients) {
          await createAutomatedNotification({
            data: {
              recipientId: hr._id,
              companyId,
              type: 'work_anniversary_upcoming',
              title: `Work anniversary reminder: ${reminderGroup.label}`,
              message: `${employee.fullName} completes ${tenure} on ${anniversaryDate}.`,
              link: '/employees',
              metadata: {
                employeeId: employee._id,
                anniversaryYear: reminderGroup.targetDate.year,
                years,
                daysBefore: reminderGroup.daysBefore,
              },
              dedupeKey: `work-anniversary-hr-${reminderGroup.daysBefore}d:${employee._id}:${hr._id}:${reminderGroup.targetDate.year}`,
            },
            emailEnabled,
            email: hr.email,
            subject: `Work anniversary ${reminderGroup.label}: ${employee.fullName}`,
            html: `<div style="font-family:Arial,sans-serif;line-height:1.7;color:#2f2a24"><h2 style="color:#d49a16">Work anniversary reminder</h2><p>Hello ${escapeHtml(hr.fullName || 'HR Team')},</p><p><strong>${escapeHtml(employee.fullName)}</strong> completes <strong>${tenure}</strong> on <strong>${escapeHtml(anniversaryDate)}</strong>.</p><p>This is a ${reminderGroup.label} reminder.</p><p>Regards,<br><strong>HRMS</strong></p></div>`,
          });
          hrReminders += 1;
        }
      }
    }
  }
  return { employeeWishes, hrReminders };
}

async function processCalendarYearLeaveCycles(now = new Date()) {
  // One-time legacy cleanup: remove only the amount that was explicitly
  // recorded as carry-forward, then delete the obsolete audit field. Manual
  // HR opening balances are not touched because they are not stored here.
  await Employee.collection.updateMany(
    { 'leaveCycle.carriedForward': { $exists: true } },
    [
      {
        $set: Object.fromEntries(BALANCE_TYPES.map((type) => [
          `leaveBalance.${type}.available`,
          {
            $max: [
              0,
              {
                $subtract: [
                  { $ifNull: [`$leaveBalance.${type}.available`, 0] },
                  { $ifNull: [`$leaveCycle.carriedForward.${type}`, 0] },
                ],
              },
            ],
          },
        ])),
      },
      { $unset: 'leaveCycle.carriedForward' },
    ],
  );

  const employees = await Employee.find({
    status: 'active',
    joiningDate: { $lte: now },
  });

  let updated = 0;
  const policyCache = new Map();
  for (const employee of employees) {
    const companyKey = String(employee.companyId);
    if (!policyCache.has(companyKey)) {
      policyCache.set(companyKey, await settingsService.getPolicy(employee.companyId));
    }
    const policy = policyCache.get(companyKey).leavePolicy;
    const year = now.getFullYear();

    // Migrate legacy joining-anniversary cycles into a clean current-year
    // baseline. Their old carry is not valid under the calendar-year policy.
    if (employee.leaveCycle?.basis !== 'calendar_year') {
      for (const type of BALANCE_TYPES) {
        employee.set(`leaveBalance.${type}.available`, policy.entitlements[type] || 0);
      }
      employee.leaveCycle = {
        basis: 'calendar_year',
        lastProcessedYear: year,
        lastProcessedAt: now,
        nextResetDate: new Date(Date.UTC(year + 1, 0, 1)),
      };
      await employee.save();
      updated += 1;
      continue;
    }

    if ((employee.leaveCycle?.lastProcessedYear || 0) >= year) continue;

    for (const type of BALANCE_TYPES) {
      const entitlement = policy.entitlements[type] || 0;
      employee.set(`leaveBalance.${type}.available`, entitlement);
      employee.set(`leaveBalance.${type}.used`, 0);
    }

    employee.leaveCycle = {
      basis: 'calendar_year',
      lastProcessedYear: year,
      lastProcessedAt: now,
      nextResetDate: new Date(Date.UTC(year + 1, 0, 1)),
    };
    await employee.save();

    await notificationService.createNotification({
      recipientId: employee._id,
      companyId: employee.companyId,
      type: 'leave_balance_updated',
      title: 'Leave balance updated',
      message: 'Your leave balance was reset to the new calendar-year entitlement.',
      link: '/leaves',
      metadata: { cycleYear: year },
      dedupeKey: `leave-calendar-year:${employee._id}:${year}`,
    });
    updated += 1;
  }

  return updated;
}

// Backwards-compatible export name for any existing callers.
const processLeaveAnniversaries = processCalendarYearLeaveCycles;

async function reconcileAttendance(now = new Date()) {
  const superAdminIds = await Employee.find({ role: 'super_admin' }).distinct('_id');
  if (superAdminIds.length) {
    const openSuperAdminRecords = await Attendance.find({
      employeeId: { $in: superAdminIds },
      signInTime: { $exists: true },
      signOutTime: { $exists: false },
      $or: [
        { scheduledEnd: { $lte: now } },
        { scheduledEnd: { $exists: false }, signInTime: { $lte: new Date(now.getTime() - DAY_MS) } },
      ],
    });
    for (const record of openSuperAdminRecords) {
      const fallbackEnd = new Date(new Date(record.signInTime).getTime() + (8 * 60 * 60 * 1000));
      const automaticSignOut = record.scheduledEnd && new Date(record.scheduledEnd) > new Date(record.signInTime)
        ? new Date(record.scheduledEnd)
        : fallbackEnd;
      const workedMinutes = Math.max(0, Math.round((automaticSignOut - new Date(record.signInTime)) / 60000));
      record.signOutTime = automaticSignOut;
      record.totalHours = Number((workedMinutes / 60).toFixed(2));
      record.workedMinutes = workedMinutes;
      record.status = 'present';
      record.lateMinutes = 0;
      record.earlyLeaveMinutes = 0;
      record.overtimeMinutes = 0;
      record.notes = `${record.notes || ''} [Attendance-exempt Super Admin shift auto-closed without penalty.]`.trim();
      await record.save();
    }
    await Promise.all([
      Employee.updateMany({ _id: { $in: superAdminIds } }, { $set: { lateCount: 0 } }),
      Attendance.updateMany({
        employeeId: { $in: superAdminIds },
        status: { $in: ['late', 'absent', 'half_day'] },
      }, {
        $set: { status: 'present', lateMinutes: 0, earlyLeaveMinutes: 0, overtimeMinutes: 0 },
        $unset: { missedPunchType: '', lateCountAppliedAt: '' },
      }),
    ]);
  }

  const employees = await Employee.find({ status: 'active', role: { $ne: 'super_admin' } })
    .select('_id fullName employeeCode companyId branchId joiningDate department workMode shiftId')
    .populate('shiftId', 'workingDays');
  if (!employees.length) return 0;
  const employeeIds = employees.map((employee) => employee._id);

  const policyCache = new Map();
  for (const employee of employees) {
    const key = String(employee.companyId);
    if (!policyCache.has(key)) {
      policyCache.set(key, await settingsService.getPolicy(employee.companyId));
    }
  }

  // Normalize historical missed sign-outs as well as new ones. This is
  // intentionally idempotent so records outside the rolling reconciliation
  // window cannot remain counted as lates after this policy change.
  // ONLY target records where signOutTime is actually absent/null.
  const historicalMissingSignOuts = await Attendance.find({
    employeeId: { $in: employeeIds },
    missedPunchType: 'sign_out',
    status: { $nin: ['on_leave', 'holiday', 'weekend'] },
    $or: [
      { signOutTime: { $exists: false } },
      { signOutTime: null },
    ],
    $and: [
      {
        $or: [
          { status: { $ne: 'half_day' } },
          { lateCountAppliedAt: { $exists: true } },
        ],
      },
    ],
  }).limit(5000);
  for (const record of historicalMissingSignOuts) {
    const hadAppliedLate = Boolean(record.lateCountAppliedAt);
    if (isSaturdayShiftDate(record.shiftDate || zonedDateKey(record.date))) {
      Object.assign(record, saturdayMissedSignOutClosure(now));
      record.missedPunchType = undefined;
    } else {
      record.status = 'half_day';
      record.totalHours = 0;
      record.workedMinutes = 0;
      record.overtimeMinutes = 0;
      record.notes = 'Missing sign-out: no worked hours were assumed and the attendance was marked half day.';
    }
    record.lateCountAppliedAt = undefined;
    await record.save();
    if (hadAppliedLate) {
      await Employee.updateOne(
        { _id: record.employeeId, lateCount: { $gt: 0 } },
        { $inc: { lateCount: -1 } },
      );
    }
  }

  // Self-heal any attendance records where both punches exist but carry a stale
  // missed-punch marker, zero total hours, stale notes, or incorrect half-day status.
  const recordsToHeal = await Attendance.find({
    employeeId: { $in: employeeIds },
    signInTime: { $exists: true, $ne: null },
    signOutTime: { $exists: true, $ne: null },
    $or: [
      { missedPunchType: { $exists: true, $ne: null } },
      { autoClosedAt: { $exists: true, $ne: null } },
      { totalHours: 0, workedMinutes: 0 },
      { notes: { $regex: /Missing sign-out/i } },
      { notes: { $regex: /Missing sign-in/i } },
      { status: 'half_day', shiftType: 'flexible' },
    ],
    status: { $nin: ['on_leave', 'holiday', 'weekend'] },
  }).limit(2000);

  for (const record of recordsToHeal) {
    if (new Date(record.signOutTime) <= new Date(record.signInTime)) continue;
    const hadPenalty = Boolean(record.lateCountAppliedAt);
    record.missedPunchType = undefined;
    record.autoClosedAt = undefined;
    record.lateCountAppliedAt = undefined;
    if (record.notes && record.notes.includes('Missing sign-out')) {
      record.notes = record.notes.replace(/Missing sign-out:[^.]*\.?/gi, '').trim();
    }
    if (record.notes && record.notes.includes('Missing sign-in')) {
      record.notes = record.notes.replace(/Missing sign-in:[^.]*\.?/gi, '').trim();
    }
    const clockMinutes = Math.max(0, Math.round((new Date(record.signOutTime) - new Date(record.signInTime)) / 60000));
    record.workedMinutes = clockMinutes;
    record.totalHours = Number((clockMinutes / 60).toFixed(2));
    const reqMinutes = Number(record.effectiveRequiredMinutes || record.shiftRequiredMinutes || 480);
    // Use the same completion tolerance as attendance.service.js
    const completionTolerance = Number(record.shiftLateHalfDayAfterMinutes || 150);
    const isFlex = record.shiftType === 'flexible';
    if (isFlex) {
      record.status = clockMinutes >= (reqMinutes - 149)
        ? 'present'
        : (clockMinutes >= (Number(record.shiftHalfDayMinutes) || 240) ? 'half_day' : 'absent');
    } else if (isSaturdayShiftDate(record.shiftDate || zonedDateKey(record.date))) {
      record.status = 'present';
      record.lateMinutes = 0;
    } else {
      const isLateArrival = Number(record.lateMinutes) > 0;
      const isEarlyDeparture = Number(record.earlyLeaveMinutes) > 0;
      const isLateOrEarly = isLateArrival || isEarlyDeparture;
      const isHalfDayArrival = Number(record.shiftLateHalfDayAfterMinutes) > 0
        && Number(record.lateMinutes) > Number(record.shiftLateHalfDayAfterMinutes);
      if (clockMinutes >= Math.max(0, reqMinutes - completionTolerance)) {
        record.status = isHalfDayArrival ? 'half_day' : (isLateOrEarly ? 'late' : 'present');
      } else if (clockMinutes >= (Number(record.shiftHalfDayMinutes) || Math.ceil(reqMinutes / 2))) {
        record.status = 'half_day';
      } else {
        record.status = 'absent';
      }
    }
    await record.save();
    if (hadPenalty) {
      await Employee.updateOne(
        { _id: record.employeeId, lateCount: { $gt: 0 } },
        { $inc: { lateCount: -1 } },
      );
    }
  }

  let created = 0;
  for (let daysAgo = LOOKBACK_DAYS; daysAgo >= 1; daysAgo -= 1) {
    const date = startOfDay(new Date(now.getTime() - daysAgo * DAY_MS));
    const dayEnd = endOfDay(date);
    const [holidays, approvedLeaves] = await Promise.all([
      Holiday.find({ date: { $gte: date, $lte: dayEnd }, status: 'confirmed' })
        .select('companyId eventType affectedScope affectedDepartment affectedShiftId'),
      LeaveRequest.find({
        status: 'approved',
        $or: [
          { dutyDates: date.toISOString().slice(0, 10) },
          {
            $and: [
              { $or: [{ dutyDates: { $exists: false } }, { dutyDates: { $size: 0 } }] },
              { startDate: { $lte: dayEnd } },
              { endDate: { $gte: date } },
            ],
          },
        ],
      }).select('employeeId companyId dutyDates startDate endDate requestKind'),
    ]);
    for (const approvedLeave of approvedLeaves) {
      await syncApprovedLeaveAttendance(approvedLeave);
    }
    const employeesOnLeave = new Set(approvedLeaves.map((item) => String(item.employeeId)));

    const operations = employees
      .filter((employee) => new Date(employee.joiningDate) <= dayEnd)
      .filter((employee) => {
        const policy = policyCache.get(String(employee.companyId));
        return isAttendanceDateAfterReset(
          date,
          policy?.attendanceResetAt,
          policy?.company?.timezone || 'Asia/Karachi',
        );
      })
      .filter((employee) => !holidays.some((holiday) => (
        String(holiday.companyId) === String(employee.companyId)
        && (!holiday.eventType || holiday.eventType === 'full_day')
        && appliesToEmployee(holiday, employee)
      )))
      .filter((employee) => {
        const settings = policyCache.get(String(employee.companyId));
        if (employee.shiftId?.workingDays?.length) {
          return employee.shiftId.workingDays.includes(date.getDay());
        }
        return !settings.timing.weekendDays.includes(date.getDay());
      })
      .map((employee) => {
        const onLeave = employeesOnLeave.has(String(employee._id));
        const settings = policyCache.get(String(employee.companyId));
        const shiftDate = zonedDateKey(date, settings?.company?.timezone || 'Asia/Karachi');
        return ({
          updateOne: {
            filter: {
              employeeId: employee._id,
              $or: [
                { shiftDate },
                { date: { $gte: date, $lte: dayEnd } },
              ],
            },
            update: {
              $setOnInsert: {
                employeeId: employee._id,
                employeeName: employee.fullName,
                employeeCode: employee.employeeCode,
                workMode: employee.workMode === 'wfh' ? 'wfh' : 'office',
                companyId: employee.companyId,
                branchId: employee.branchId,
                date,
                shiftDate,
                status: onLeave ? 'on_leave' : 'absent',
                method: 'manual',
                notes: onLeave
                  ? 'Approved leave recorded by HR automation.'
                  : AUTO_ABSENCE_NOTE,
              },
            },
            upsert: true,
          },
        });
      });

    if (operations.length) {
      const result = await Attendance.bulkWrite(operations, { ordered: false });
      created += result.upsertedCount || 0;
    }

    const invalidClosedRecords = await Attendance.find({
      employeeId: { $in: employeeIds },
      date: { $gte: date, $lte: dayEnd },
      signInTime: { $exists: true, $ne: null },
      signOutTime: { $exists: true, $ne: null },
      $expr: { $lte: ['$signOutTime', '$signInTime'] },
      autoClosedAt: { $exists: false },
    });
    for (const record of invalidClosedRecords) {
      if (record.manualStatusOverride?.status) continue;
      record.signOutTime = undefined;
      record.autoClosedAt = now;
      record.totalHours = 0;
      record.workedMinutes = 0;
      record.overtimeMinutes = 0;
      record.missedPunchType = 'sign_out';
      if (isSaturdayShiftDate(record.shiftDate || zonedDateKey(record.date))) {
        const hadAppliedPenalty = Boolean(record.lateCountAppliedAt);
        Object.assign(record, saturdayMissedSignOutClosure(now));
        record.missedPunchType = undefined;
        record.lateCountAppliedAt = undefined;
        if (hadAppliedPenalty) {
          await Employee.updateOne(
            { _id: record.employeeId, lateCount: { $gt: 0 } },
            { $inc: { lateCount: -1 } },
          );
        }
      } else {
        record.status = missingPunchStatus(record, 'sign_out');
      }
      record.notes = `${record.notes || ''} [Invalid sign-out ignored; attendance marked half day.]`.trim();
      await record.save();
    }

    // Give biometric polling/realtime delivery time to persist the final
    // punch before treating an open shift as a missed sign-out.
    const missedSignOutCutoff = new Date(now.getTime() - MISSED_SIGN_OUT_GRACE_MS);
    const expiredOpenRecords = await Attendance.find({
      employeeId: { $in: employeeIds },
      date: { $gte: date, $lte: dayEnd },
      signInTime: { $exists: true, $ne: null },
      signOutTime: { $exists: false },
      autoClosedAt: { $exists: false },
      // Overnight and late shifts can still be legitimately open when the
      // calendar-day automation runs. Do not flag a missed sign-out until the
      // employee's own scheduled shift end has actually passed.
      $or: [
        { scheduledEnd: { $lte: missedSignOutCutoff } },
        { scheduledEnd: { $exists: false } },
      ],
      status: { $nin: ['on_leave', 'holiday', 'weekend'] },
    });
    for (const record of expiredOpenRecords) {
      if (record.manualStatusOverride?.status) continue;
      if (isSaturdayShiftDate(record.shiftDate || zonedDateKey(record.date))) {
        Object.assign(record, saturdayMissedSignOutClosure(now));
        record.missedPunchType = undefined;
        record.lateCountAppliedAt = undefined;
        record.notes = `${record.notes || ''} [Saturday sign-in counted as present; sign-out is not required.]`.trim();
        await record.save();
        continue;
      }
      // A scheduled shift end is not evidence that the employee remained at
      // work until that time. Close the open punch without inventing worked
      // hours; actual status is calculated after regularization/HR correction.
      Object.assign(record, missedSignOutClosure(now, record));
      await record.save();
    }

    const missingSignInRecords = await Attendance.find({
      employeeId: { $in: employeeIds },
      date: { $gte: date, $lte: dayEnd },
      signInTime: { $exists: false },
      signOutTime: { $exists: true, $ne: null },
      status: { $nin: ['on_leave', 'holiday', 'weekend'] },
    });
    for (const record of missingSignInRecords) {
      if (record.manualStatusOverride?.status) continue;
      if (isSaturdayShiftDate(record.shiftDate || zonedDateKey(record.date))) continue;
      record.status = missingPunchStatus(record, 'sign_in');
      record.missedPunchType = 'sign_in';
      record.totalHours = 0;
      record.workedMinutes = 0;
      record.overtimeMinutes = 0;
      record.notes = 'Missing sign-in: no worked hours were assumed. The 150-minute missed-punch rule was applied.';
      await record.save();
    }

    // Records closed by an older release can already carry a missed-punch
    // marker. Re-evaluate them so the same 150-minute rule applies to every
    // employee, including attendance created before this deployment.
    const existingMissingPunchRecords = await Attendance.find({
      employeeId: { $in: employeeIds },
      date: { $gte: date, $lte: dayEnd },
      missedPunchType: { $in: ['sign_in', 'sign_out'] },
      status: { $nin: ['on_leave', 'holiday', 'weekend'] },
    });
    for (const record of existingMissingPunchRecords) {
      if (record.manualStatusOverride?.status) continue;
      if (isSaturdayShiftDate(record.shiftDate || zonedDateKey(record.date))) continue;
      // If both punches are now present, heal the record and do not treat as missed
      if (record.signInTime && record.signOutTime && new Date(record.signOutTime) > new Date(record.signInTime)) {
        const hadPenalty = Boolean(record.lateCountAppliedAt);
        record.missedPunchType = undefined;
        record.autoClosedAt = undefined;
        record.lateCountAppliedAt = undefined;
        if (record.notes && record.notes.includes('Missing sign-out')) {
          record.notes = record.notes.replace(/Missing sign-out:[^.]*\.?/gi, '').trim();
        }
        if (record.notes && record.notes.includes('Missing sign-in')) {
          record.notes = record.notes.replace(/Missing sign-in:[^.]*\.?/gi, '').trim();
        }
        const clockMinutes = Math.max(0, Math.round((new Date(record.signOutTime) - new Date(record.signInTime)) / 60000));
        record.workedMinutes = clockMinutes;
        record.totalHours = Number((clockMinutes / 60).toFixed(2));
        const reqMinutes = Number(record.effectiveRequiredMinutes || record.shiftRequiredMinutes || 480);
        // Use the same completion tolerance as attendance.service.js
        const completionTolerance = Number(record.shiftLateHalfDayAfterMinutes || 150);
        const isFlex = record.shiftType === 'flexible';
        if (isFlex) {
          record.status = clockMinutes >= (reqMinutes - 149)
            ? 'present'
            : (clockMinutes >= (Number(record.shiftHalfDayMinutes) || 240) ? 'half_day' : 'absent');
        } else if (isSaturdayShiftDate(record.shiftDate || zonedDateKey(record.date))) {
          record.status = 'present';
          record.lateMinutes = 0;
        } else {
          const isLateArrival = Number(record.lateMinutes) > 0;
          const isEarlyDeparture = Number(record.earlyLeaveMinutes) > 0;
          const isLateOrEarly = isLateArrival || isEarlyDeparture;
          const isHalfDayArrival = Number(record.shiftLateHalfDayAfterMinutes) > 0
            && Number(record.lateMinutes) > Number(record.shiftLateHalfDayAfterMinutes);
          if (clockMinutes >= Math.max(0, reqMinutes - completionTolerance)) {
            record.status = isHalfDayArrival ? 'half_day' : (isLateOrEarly ? 'late' : 'present');
          } else if (clockMinutes >= (Number(record.shiftHalfDayMinutes) || Math.ceil(reqMinutes / 2))) {
            record.status = 'half_day';
          } else {
            record.status = 'absent';
          }
        }
        await record.save();
        if (hadPenalty) {
          await Employee.updateOne(
            { _id: record.employeeId, lateCount: { $gt: 0 } },
            { $inc: { lateCount: -1 } },
          );
        }
        continue;
      }

      const nextStatus = missingPunchStatus(record, record.missedPunchType);
      if (record.status !== nextStatus) {
        const removeOldLatePenalty = nextStatus !== 'late' && Boolean(record.lateCountAppliedAt);
        record.status = nextStatus;
        record.totalHours = 0;
        record.workedMinutes = 0;
        record.overtimeMinutes = 0;
        if (removeOldLatePenalty) record.lateCountAppliedAt = undefined;
        await record.save();
        if (removeOldLatePenalty) {
          await Employee.updateOne(
            { _id: record.employeeId, lateCount: { $gt: 0 } },
            { $inc: { lateCount: -1 } },
          );
        }
      }
    }

    const violations = await Attendance.find({
      employeeId: { $in: employeeIds },
      date: { $gte: date, $lte: dayEnd },
      missedPunchType: { $in: ['sign_in', 'sign_out'] },
      status: 'late',
      lateCountAppliedAt: { $exists: false },
      'manualStatusOverride.status': { $exists: false },
    }).select('_id employeeId companyId missedPunchType date');
    for (const violation of violations) {
      const claimed = await Attendance.findOneAndUpdate(
        { _id: violation._id, lateCountAppliedAt: { $exists: false } },
        { $set: { lateCountAppliedAt: now } },
        { new: true },
      );
      if (!claimed) continue;
      await Employee.updateOne({ _id: violation.employeeId }, { $inc: { lateCount: 1 } });
      await notificationService.createNotification({
        recipientId: violation.employeeId,
        companyId: violation.companyId,
        type: 'attendance_missed_punch',
        title: violation.missedPunchType === 'sign_in' ? 'Missed sign-in counted as late' : 'Missed sign-out counted as late',
        message: `Your missed ${violation.missedPunchType === 'sign_in' ? 'sign-in' : 'sign-out'} on ${violation.date.toLocaleDateString('en-GB')} was counted as one late. You can submit a regularization request.`,
        link: '/attendance',
        metadata: { attendanceId: violation._id, missedPunchType: violation.missedPunchType },
        dedupeKey: `attendance-missed-punch:${violation._id}`,
      });
    }
  }

  return created;
}

async function repairBiometricAttendanceOverwrittenByLeave() {
  const candidates = await Attendance.find({
    status: 'on_leave',
    'biometricPunchKeys.0': { $exists: true },
    shiftDate: { $type: 'string' },
  }).select('_id employeeId companyId shiftDate').limit(1000);

  let repaired = 0;
  for (const record of candidates) {
    const [year, month, day] = record.shiftDate.split('-').map(Number);
    const dayStart = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    const dayEnd = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
    const approvedLeave = await LeaveRequest.exists({
      employeeId: record.employeeId,
      companyId: record.companyId,
      status: 'approved',
      requestKind: { $ne: 'late_conversion' },
      $or: [
        { dutyDates: record.shiftDate },
        {
          $and: [
            { $or: [{ dutyDates: { $exists: false } }, { dutyDates: { $size: 0 } }] },
            { startDate: { $lte: dayEnd } },
            { endDate: { $gte: dayStart } },
          ],
        },
      ],
    });
    if (approvedLeave) continue;

    const result = await replayStoredPunchesForAttendance(record._id);
    if (result.restored) repaired += 1;
    else logger.warn('[hr-automation] Biometric leave repair skipped', {
      attendanceId: String(record._id),
      reason: result.reason,
    });
  }
  return repaired;
}

async function sendMissingLeaveApplicationReminders(now = new Date()) {
  const scanStart = startOfDay(new Date(now.getTime() - 120 * DAY_MS));
  const employeeIds = await Employee.find({ role: { $ne: 'super_admin' } }).distinct('_id');
  const absences = await Attendance.find({
    employeeId: { $in: employeeIds },
    status: 'absent',
    date: { $gte: scanStart, $lte: endOfDay(new Date(now.getTime() - DAY_MS)) },
    leaveApplicationReminderSentAt: null,
  }).limit(2000);

  let notified = 0;
  const policyCache = new Map();
  for (const attendance of absences) {
    const companyKey = String(attendance.companyId);
    if (!policyCache.has(companyKey)) {
      policyCache.set(companyKey, await settingsService.getPolicy(attendance.companyId));
    }
    const reminderDays = policyCache.get(companyKey).leavePolicy.delayedApplicationReminderDays;
    const deadline = endOfDay(new Date(attendance.date.getTime() + reminderDays * DAY_MS));
    if (now <= deadline) continue;

    const dayStart = startOfDay(attendance.date);
    const dayEnd = endOfDay(attendance.date);
    const leaveExists = await LeaveRequest.exists({
      employeeId: attendance.employeeId,
      status: { $in: ['pending', 'approved'] },
      startDate: { $lte: dayEnd },
      endDate: { $gte: dayStart },
    });

    if (!leaveExists) {
      await notificationService.createNotification({
        recipientId: attendance.employeeId,
        companyId: attendance.companyId,
        type: 'pending_leave_application',
        title: 'Leave application pending',
        message: `You were absent on ${dayStart.toLocaleDateString('en-GB')} and have not submitted a leave application within 3 days.`,
        link: '/leaves',
        metadata: { attendanceId: attendance._id, absenceDate: dayStart },
        dedupeKey: `missing-leave:${attendance._id}`,
      });
      notified += 1;
    }

    attendance.leaveApplicationReminderSentAt = now;
    await attendance.save();
  }

  return notified;
}

async function runHrAutomation(now = new Date()) {
  const leaveCyclesUpdated = await processCalendarYearLeaveCycles(now);
  const biometricLeaveRowsRepaired = await repairBiometricAttendanceOverwrittenByLeave();
  const attendanceCreated = await reconcileAttendance(now);
  const remindersSent = await sendMissingLeaveApplicationReminders(now);
  const assetExpiryNotifications = await processAssetExpiryNotifications(now);
  const result = {
    leaveCyclesUpdated,
    biometricLeaveRowsRepaired,
    attendanceCreated,
    remindersSent,
    assetExpiryNotifications,
  };
  logger.info('[hr-automation] Cycle completed', result);
  return result;
}

function startHrAutomation() {
  if (process.env.HR_AUTOMATION_ENABLED === 'false') {
    logger.info('[hr-automation] Disabled by environment configuration');
    return () => { };
  }

  runHrAutomation().catch((error) => {
    logger.error('[hr-automation] Initial cycle failed', { error: error.message });
  });
  processBirthdayNotifications().catch((error) => {
    logger.error('[birthday-automation] Initial check failed', { error: error.message });
  });
  processWorkAnniversaryNotifications().catch((error) => {
    logger.error('[work-anniversary-automation] Initial check failed', { error: error.message });
  });

  const timer = setInterval(() => {
    runHrAutomation().catch((error) => {
      logger.error('[hr-automation] Scheduled cycle failed', { error: error.message });
    });
  }, AUTOMATION_INTERVAL_MS);
  timer.unref();

  const delayToNextMinute = BIRTHDAY_CHECK_INTERVAL_MS - (Date.now() % BIRTHDAY_CHECK_INTERVAL_MS);
  let birthdayTimer;
  const birthdayStartTimer = setTimeout(() => {
    processBirthdayNotifications().catch((error) => {
      logger.error('[birthday-automation] Scheduled check failed', { error: error.message });
    });
    processWorkAnniversaryNotifications().catch((error) => {
      logger.error('[work-anniversary-automation] Scheduled check failed', { error: error.message });
    });
    birthdayTimer = setInterval(() => {
      processBirthdayNotifications().catch((error) => {
        logger.error('[birthday-automation] Scheduled check failed', { error: error.message });
      });
      processWorkAnniversaryNotifications().catch((error) => {
        logger.error('[work-anniversary-automation] Scheduled check failed', { error: error.message });
      });
    }, BIRTHDAY_CHECK_INTERVAL_MS);
    birthdayTimer.unref();
  }, delayToNextMinute);
  birthdayStartTimer.unref();

  return () => {
    clearInterval(timer);
    clearTimeout(birthdayStartTimer);
    if (birthdayTimer) clearInterval(birthdayTimer);
  };
}

module.exports = {
  processCalendarYearLeaveCycles,
  processLeaveAnniversaries,
  reconcileAttendance,
  repairBiometricAttendanceOverwrittenByLeave,
  sendMissingLeaveApplicationReminders,
  birthdayDateContext,
  anniversaryDateContext,
  anniversaryYears,
  matchesWorkAnniversary,
  isAttendanceDateAfterReset,
  missingPunchStatus,
  missedSignOutClosure,
  saturdayMissedSignOutClosure,
  processBirthdayNotifications,
  processWorkAnniversaryNotifications,
  runHrAutomation,
  startHrAutomation,
};
