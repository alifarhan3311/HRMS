/**
 * modules/employees/employees.service.js
 * Business logic for Employee management. All domain rules live here;
 * controllers call this and repository methods handle DB I/O.
 */
const bcrypt = require('bcrypt');
const createHttpError = require('http-errors');
const repository = require('./employees.repository');
const Session = require('../auth/auth.model');
const Shift = require('../shifts/shifts.model');
const Attendance = require('../attendance/attendance.model');
const { companyDateKey, dateKey, recordPreBiometricAttendance } = require('../attendance/biometricOnboarding');
const LeaveRequest = require('../leaves/leaves.model');
const settingsService = require('../companySettings/companySettings.service');
const { emitToUser } = require('../../config/socket');
const logger = require('../../utils/logger');
const {
  normalizeDepartments,
  buildManagerEmployeeScope,
  managerCanAccessEmployee,
} = require('./managerScope');

const PASSWORD_SALT_ROUNDS = 12;
const LEAVE_BALANCE_TYPES = ['paid', 'sick', 'annual'];
const MANAGEABLE_ROLES = {
  super_admin: ['admin', 'hr', 'manager', 'floor_head', 'team_lead', 'employee'],
  hr: ['manager', 'floor_head', 'team_lead', 'employee'],
};

// -------------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------------

function scheduleBiometricBackfill(employee) {
  if (!employee?.biometricDeviceUserId || employee.status !== 'active') return;
  setImmediate(() => {
    const { backfillEmployeeAttendance } = require('../../integrations/zkteco/zkteco.service');
    backfillEmployeeAttendance(employee._id).catch((error) => logger.error('[zkteco] Employee attendance backfill failed', {
      employeeId: employee._id,
      deviceUserId: employee.biometricDeviceUserId,
      error: error.message,
    }));
  });
}

function validateBiometricStartDate(startDate, joiningDate, settings) {
  if (!startDate) return;
  if (dateKey(startDate) < dateKey(joiningDate)) {
    throw createHttpError(422, 'Biometric Start Date cannot be before the Joining Date.');
  }
  if (dateKey(startDate) > companyDateKey(new Date(), settings.company?.timezone || 'Asia/Karachi')) {
    throw createHttpError(422, 'Biometric Start Date cannot be in the future.');
  }
}

function scheduleOnboardingAttendance(employee, settings) {
  if (!employee.biometricStartDate) return;
  setImmediate(() => {
    recordPreBiometricAttendance(employee, settings).catch((error) => logger.error('Pre-biometric attendance backfill failed', {
      employeeId: employee._id,
      error: error.message,
    }));
  });
}

async function generateEmployeeIdentifiers(companyId) {
  const sequence = await repository.nextSequence(companyId);
  const companyTag = String(companyId).slice(-4).toUpperCase();
  const number = String(sequence).padStart(6, '0');
  return {
    employeeCode: `EMP-${companyTag}-${number}`,
    employeeCardNumber: `CARD-${companyTag}-${number}`,
  };
}

/**
 * Calculate company tenure in Years / Months / Days.
 */
function calcTenure(joiningDate) {
  const now = new Date();
  const joined = new Date(joiningDate);
  const ms = now - joined;
  const totalDays = Math.floor(ms / (1000 * 60 * 60 * 24));
  const years = Math.floor(totalDays / 365);
  const months = Math.floor((totalDays % 365) / 30);
  const days = totalDays % 30;
  return { years, months, days };
}

function normalizeOptionalReferences(payload) {
  const normalized = { ...payload };
  for (const field of ['managerId', 'floorHeadId', 'teamLeadId', 'shiftId']) {
    if (normalized[field] === '') normalized[field] = null;
  }
  return normalized;
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isHumanResourcesDepartment(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
  return ['hr', 'human resource', 'human resources', 'human resources department'].includes(normalized);
}

async function validateAssignedShift(shiftId, companyId) {
  if (!shiftId) return;
  const exists = await Shift.exists({ _id: shiftId, companyId, isActive: true });
  if (!exists) throw createHttpError(422, 'Selected shift is invalid or inactive.');
}

async function validateReportingLine({ managerId, floorHeadId, teamLeadId, department, role }, companyId, employeeId = null) {
  if (employeeId && [managerId, floorHeadId, teamLeadId].filter(Boolean).some((id) => String(id) === String(employeeId))) {
    throw createHttpError(422, 'An employee cannot report to themselves.');
  }
  const [manager, floorHead, teamLead] = await Promise.all([
    managerId ? repository.findById(managerId) : null,
    floorHeadId ? repository.findById(floorHeadId) : null,
    teamLeadId ? repository.findById(teamLeadId) : null,
  ]);
  if (managerId && (!manager || String(manager.companyId) !== String(companyId) || manager.role !== 'manager' || manager.status !== 'active')) {
    throw createHttpError(422, 'Selected Reporting Manager is invalid or inactive.');
  }
  const managerDepartments = manager
    ? normalizeDepartments([manager.department, ...(manager.managedDepartments || [])])
    : [];
  if (manager && !managerDepartments.includes(String(department || '').trim().toLowerCase())) {
    throw createHttpError(422, 'Selected Reporting Manager belongs to a different department.');
  }
  if (floorHeadId && (!floorHead || String(floorHead.companyId) !== String(companyId) || floorHead.role !== 'floor_head' || floorHead.status !== 'active')) {
    throw createHttpError(422, 'Selected Floor Head is invalid or inactive.');
  }
  if (floorHead && String(floorHead.department || '').trim().toLowerCase() !== String(department || '').trim().toLowerCase()) {
    throw createHttpError(422, 'Selected Floor Head belongs to a different department.');
  }
  if (manager && floorHead?.managerId && String(floorHead.managerId?._id || floorHead.managerId) !== String(manager._id)) {
    throw createHttpError(422, 'Selected Floor Head belongs to a different Manager.');
  }
  if (teamLeadId && (!teamLead || String(teamLead.companyId) !== String(companyId) || teamLead.role !== 'team_lead' || teamLead.status !== 'active')) {
    throw createHttpError(422, 'Selected Team Lead is invalid or inactive.');
  }
  if (teamLead && String(teamLead.department || '').trim().toLowerCase() !== String(department || '').trim().toLowerCase()) {
    throw createHttpError(422, 'Selected Team Lead belongs to a different department.');
  }
  if (manager && teamLead?.managerId && String(teamLead.managerId?._id || teamLead.managerId) !== String(manager._id)) {
    throw createHttpError(422, 'Selected Team Lead belongs to a different Manager.');
  }
  if (floorHead && teamLead?.floorHeadId && String(teamLead.floorHeadId?._id || teamLead.floorHeadId) !== String(floorHead._id)) {
    throw createHttpError(422, 'Selected Team Lead belongs to a different Floor Head.');
  }
  if (role === 'employee' && department && !teamLeadId) {
    const departmentTeamLeads = await repository.findActiveDepartmentTeamLeads(companyId, department);
    if (departmentTeamLeads.length) {
      throw createHttpError(422, 'Select the Team Lead this employee will report to.');
    }
  }
}

async function applyDepartmentReportingLine(payload, companyId, role, employeeId = null) {
  const department = String(payload.department || '').trim();
  if (role === 'manager') {
    payload.managerId = null;
    payload.floorHeadId = null;
    payload.teamLeadId = null;
    normalizeManagedDepartments(payload, role);
    for (const managedDepartment of payload.managedDepartments) {
      // eslint-disable-next-line no-await-in-loop
      const duplicate = await repository.findActiveDepartmentManager(companyId, managedDepartment, employeeId);
      if (duplicate) {
        throw createHttpError(409, `${managedDepartment} already has an active Manager: ${duplicate.fullName}.`);
      }
    }
    return;
  }
  if (payload.managedDepartments !== undefined) payload.managedDepartments = [];
  if (!['floor_head', 'team_lead', 'employee'].includes(role) || !department) return;
  const departmentManager = await repository.findActiveDepartmentManager(companyId, department);
  if (departmentManager) payload.managerId = departmentManager._id;

  if (role === 'floor_head') {
    payload.floorHeadId = null;
    payload.teamLeadId = null;
    return;
  }
  if (role === 'team_lead') {
    payload.teamLeadId = null;
    return;
  }
}

function assertCanManageEmployee(actor, target, { allowSelf = false, action = 'manage' } = {}) {
  const isSelf = String(actor.id) === String(target._id);
  if (isSelf) {
    if (allowSelf) return;
    throw createHttpError(400, `You cannot ${action} your own account.`);
  }

  const manageableRoles = MANAGEABLE_ROLES[actor.role] || [];
  if (!manageableRoles.includes(target.role)) {
    if (target.role === 'super_admin') {
      throw createHttpError(403, 'Super Admin accounts are protected and cannot be managed or deactivated.');
    }
    throw createHttpError(403, `Your role cannot ${action} this account.`);
  }
}

function assertCanAssignRole(actor, role) {
  const manageableRoles = MANAGEABLE_ROLES[actor.role] || [];
  if (!manageableRoles.includes(role)) {
    throw createHttpError(403, `Your role cannot create or assign the ${role} role.`);
  }
}

async function teamLeaderCanView(actor, employee) {
  if (actor.role !== 'super_admin' && employee.role === 'super_admin') return false;
  if (['employee', 'admin'].includes(actor.role)) {
    return String(employee._id) === String(actor.id);
  }
  if (!['manager', 'floor_head', 'team_lead'].includes(actor.role)) return true;
  const actorId = String(actor.id);
  if (String(employee._id) === actorId) return true;
  if (actor.role === 'manager') return managerCanAccessEmployee(actor, employee);
  if (actor.role === 'floor_head') {
    return String(employee.floorHeadId?._id || employee.floorHeadId || '') === actorId;
  }
  const reportingField = employee.teamLeadId;
  return String(reportingField?._id || reportingField || '') === actorId;
}

function normalizeManagedDepartments(payload, role) {
  if (role !== 'manager') {
    payload.managedDepartments = [];
    return;
  }
  payload.managedDepartments = normalizeDepartments([
    payload.department,
    ...(payload.managedDepartments || []),
  ]);
  if (payload.managedDepartments.some(isHumanResourcesDepartment)) {
    throw createHttpError(422, 'Human Resources is reserved and cannot be assigned to employees.');
  }
}

function redactManagerPrivateFields(employee) {
  const visible = { ...employee };
  for (const field of [
    'cnic', 'currentSalary', 'salaryHistory', 'insuranceCardNumber',
    'salaryPaymentMethod', 'salaryAccountNumber', 'salaryAccountTitle',
    'fatherName', 'dateOfBirth', 'maritalStatus', 'address', 'emergencyContact',
  ]) delete visible[field];
  return visible;
}

function enforceLeaveBalanceVisibility(employee, actor) {
  if (String(employee._id) === String(actor.id)) return employee;
  if (['manager', 'floor_head', 'team_lead', 'hr', 'super_admin'].includes(actor.role)) return employee;
  const visible = { ...employee };
  delete visible.leaveBalance;
  return visible;
}

function balanceFromPolicy(entitlements, existingBalance = {}) {
  return Object.fromEntries(LEAVE_BALANCE_TYPES.map((type) => [type, {
    available: Number(entitlements?.[type] || 0),
    used: Number(existingBalance?.[type]?.used || 0),
  }]));
}

function visibleLeaveBalance(balance, enabledTypes = LEAVE_BALANCE_TYPES, entitlements = {}) {
  return Object.fromEntries(Object.entries(balance || {})
    .filter(([type]) => enabledTypes.includes(type))
    .map(([type, values]) => {
      const entitlement = Number(entitlements?.[type] || 0);
      return [type, {
        ...values,
        available: Number(values?.available ?? entitlement),
        entitlement: Number(values?.available ?? entitlement),
      }];
    }));
}

async function reconcileLeaveBalance(employee) {
  const settings = await settingsService.getPolicy(employee.companyId);
  const initializedForCurrentYear = Number(employee.leaveBalanceInitialization?.year) === new Date().getFullYear();
  const expected = balanceFromPolicy(
    settings.leavePolicy?.entitlements,
    employee.leaveBalance
  );
  const needsUpdate = !initializedForCurrentYear && LEAVE_BALANCE_TYPES.some((type) => (
    Number(employee.leaveBalance?.[type]?.available || 0) !== expected[type].available
  ));

  if (needsUpdate) {
    employee.leaveBalance = expected;
    await employee.save();
  }
  return {
    employee,
    enabledTypes: settings.leavePolicy?.enabledTypes || LEAVE_BALANCE_TYPES,
    entitlements: settings.leavePolicy?.entitlements || {},
  };
}

async function initializeLeaveBalance(id, payload, actor) {
  const employee = await repository.findById(id);
  if (!employee || String(employee.companyId) !== String(actor.companyId)) {
    throw createHttpError(404, 'Employee not found.');
  }
  const year = new Date().getFullYear();
  const effectiveDate = new Date(Date.UTC(year, 0, 1, 12));
  const existingYear = Number(employee.leaveBalanceInitialization?.year || 0);
  const isReinitialization = existingYear === year;
  if (isReinitialization && !payload.confirmAdjustment) {
    throw createHttpError(409, 'This employee already has an opening leave balance for this year. Confirm the adjustment to continue.');
  }

  const balances = {};
  for (const type of ['annual', 'sick']) {
    const entitlement = Number(payload.balances[type].entitlement);
    const used = Number(payload.balances[type].used);
    if (used > entitlement) {
      throw createHttpError(422, `${type} leave used cannot exceed its entitlement.`);
    }
    employee.leaveBalance[type] = { available: entitlement, used };
    balances[type] = { entitlement, used, remaining: entitlement - used };
  }
  employee.leaveBalance.casual = { available: 0, used: 0 };
  employee.leaveBalanceInitialization = {
    year,
    mode: 'full_year',
    effectiveDate,
    initializedAt: new Date(),
    initializedBy: actor.id,
    notes: payload.reason || '',
  };
  employee.leaveBalanceAdjustments.push({
    year,
    mode: 'full_year',
    effectiveDate,
    balances,
    reason: payload.reason || '',
    adjustedBy: actor.id,
    adjustedAt: new Date(),
    wasReinitialization: isReinitialization,
  });
  await employee.save();
  emitToUser(employee._id, 'employee:updated', { id: String(employee._id), action: 'leave_balance_adjusted' });
  return getEmployeeById(id, actor);
}

// -------------------------------------------------------------------------
// Core CRUD
// -------------------------------------------------------------------------

async function createEmployee(payload, actor) {
  payload = normalizeOptionalReferences(payload);
  payload.department = String(payload.department || '').trim().toLowerCase();
  if (isHumanResourcesDepartment(payload.department)) {
    throw createHttpError(422, 'Human Resources is reserved and cannot be assigned to employees.');
  }
  assertCanAssignRole(actor, payload.role);
  await applyDepartmentReportingLine(payload, actor.companyId, payload.role);
  // Validate uniqueness
  const existing = await repository.findByEmail(payload.email, actor.companyId);
  if (existing) throw createHttpError(409, 'An employee with this email already exists.');

  if (payload.cnic) {
    const cnicExists = await repository.findByCnic(payload.cnic, actor.companyId);
    if (cnicExists) throw createHttpError(409, 'An employee with this CNIC already exists.');
  }

  await validateAssignedShift(payload.shiftId, actor.companyId);
  await validateReportingLine(payload, actor.companyId);

  // Both identifiers come from one atomic company sequence, so concurrent
  // employee creation cannot issue duplicate codes or card numbers.
  const settings = await settingsService.getPolicy(actor.companyId);
  validateBiometricStartDate(payload.biometricStartDate, payload.joiningDate, settings);
  const identifiers = await generateEmployeeIdentifiers(actor.companyId);

  // Hash the initial password
  const passwordHash = await bcrypt.hash(payload.password, PASSWORD_SALT_ROUNDS);
  const currentYear = new Date().getFullYear();

  const data = {
    ...payload,
    ...identifiers,
    passwordHash,
    leaveBalance: balanceFromPolicy(settings.leavePolicy?.entitlements),
    leaveCycle: {
      basis: 'calendar_year',
      lastProcessedYear: currentYear,
      lastProcessedAt: new Date(),
      nextResetDate: new Date(Date.UTC(currentYear + 1, 0, 1)),
    },
    companyId: actor.companyId,
    branchId: actor.branchId,
  };
  delete data.password; // never store plaintext

  let employee;
  try {
    employee = await repository.create(data);
  } catch (err) {
    if (err.code === 11000) throwDuplicateKeyError(err);
    throw err;
  }
  if (employee.role === 'manager') {
    for (const department of employee.managedDepartments || [employee.department]) {
      // eslint-disable-next-line no-await-in-loop
      await repository.assignDepartmentManager(actor.companyId, department, employee._id);
    }
  }
  scheduleBiometricBackfill(employee);
  scheduleOnboardingAttendance(employee, settings);
  return sanitize(employee);
}

async function getEmployeeById(id, actor) {
  let record = await repository.findById(id);
  if (!record) throw createHttpError(404, 'Employee not found.');
  if (!await teamLeaderCanView(actor, record)) {
    throw createHttpError(403, 'You can only view employees assigned to your team.');
  }
  const reconciled = await reconcileLeaveBalance(record);
  record = reconciled.employee;
  const obj = record.toObject({ getters: true });
  obj.enabledLeaveTypes = reconciled.enabledTypes;
  obj.leaveBalance = visibleLeaveBalance(
    obj.leaveBalance,
    reconciled.enabledTypes,
    reconciled.entitlements
  );
  obj.tenure = obj.joiningDate ? calcTenure(obj.joiningDate) : null;
  const visible = !['hr', 'super_admin'].includes(actor.role) && String(actor.id) !== String(obj._id)
    ? redactManagerPrivateFields(obj)
    : obj;
  return enforceLeaveBalanceVisibility(visible, actor);
}

async function listEmployees(query, actor) {
  const {
    page = 1,
    limit = 20,
    search,
    department,
    status,
    role,
    sort = '-createdAt',
  } = query;

  const filter = { companyId: actor.companyId };

  // The Super Admin identity is private/protected from every lower role.
  if (actor.role !== 'super_admin') filter.role = { $ne: 'super_admin' };

  // Managers see only their direct department team. Department automation
  // assigns both Team Leads and Employees to managerId, so this includes the
  // complete team without exposing another manager's staff.
  if (actor.role === 'manager') filter.$and = [await buildManagerEmployeeScope(actor)];
  if (actor.role === 'floor_head') filter.floorHeadId = actor.id;
  if (actor.role === 'team_lead') filter.teamLeadId = actor.id;

  if (status) filter.status = status;
  if (department) filter.department = new RegExp(department, 'i');
  if (role) {
    if (actor.role !== 'super_admin' && role === 'super_admin') {
      throw createHttpError(403, 'Super Admin accounts are not visible to your role.');
    }
    filter.role = role;
  }
  if (search) {
    const safeSearch = new RegExp(escapeRegex(String(search).trim()), 'i');
    filter.$or = [
      { fullName: safeSearch },
      { email: safeSearch },
      { employeeCode: safeSearch },
      { designation: safeSearch },
    ];
  }

  const [result, settings] = await Promise.all([
    repository.findAll({
      filter,
      page: Number(page),
      limit: Math.min(Number(limit), 100),
      sort,
    }),
    settingsService.getPolicy(actor.companyId),
  ]);
  const enabledTypes = settings.leavePolicy?.enabledTypes || LEAVE_BALANCE_TYPES;

  result.items = result.items.map((e) => {
    const obj = e.toObject ? e.toObject({ getters: true }) : e;
    const item = {
      ...obj,
      enabledLeaveTypes: enabledTypes,
      leaveBalance: visibleLeaveBalance(
        obj.leaveBalance,
        enabledTypes,
        settings.leavePolicy?.entitlements
      ),
      tenure: obj.joiningDate ? calcTenure(obj.joiningDate) : null,
    };
    const visible = !['hr', 'super_admin'].includes(actor.role) && String(actor.id) !== String(item._id)
      ? redactManagerPrivateFields(item)
      : item;
    return enforceLeaveBalanceVisibility(visible, actor);
  });

  return result;
}

async function updateEmployee(id, payload, actor) {
  payload = normalizeOptionalReferences(payload);
  if (payload.department !== undefined) {
    payload.department = String(payload.department || '').trim().toLowerCase();
  }
  const existing = await repository.findById(id);
  if (!existing) throw createHttpError(404, 'Employee not found.');
  if (
    payload.department !== undefined
    && isHumanResourcesDepartment(payload.department)
    && !isHumanResourcesDepartment(existing.department)
  ) {
    throw createHttpError(422, 'Human Resources is reserved and cannot be assigned to employees.');
  }
  assertCanManageEmployee(actor, existing, { allowSelf: true, action: 'edit' });
  if (payload.probationStatus !== undefined) {
    if (actor.role !== 'hr' || String(actor.id) === String(id)) {
      throw createHttpError(403, 'Only HR can complete another employee’s probation.');
    }
    if (existing.status !== 'active' || payload.probationStatus !== 'completed' || Object.keys(payload).length !== 1) {
      throw createHttpError(422, 'Complete probation separately for an active employee.');
    }
    const updated = await repository.updateById(id, { probationStatus: 'completed' });
    if (!updated) throw createHttpError(404, 'Employee not found.');
    return sanitize(updated);
  }
  const effectiveDepartment = payload.department !== undefined ? payload.department : existing.department;
  payload.department = effectiveDepartment;
  if (existing.role === 'manager' && payload.managedDepartments === undefined) {
    payload.managedDepartments = existing.managedDepartments || [];
  }
  await applyDepartmentReportingLine(payload, actor.companyId, existing.role, id);

  // If email is being changed, check uniqueness
  if (payload.email && payload.email !== existing.email) {
    const emailTaken = await repository.findByEmail(payload.email, existing.companyId);
    if (emailTaken && String(emailTaken._id) !== id) {
      throw createHttpError(409, 'Email is already in use by another employee.');
    }
  }

  await validateAssignedShift(payload.shiftId, actor.companyId);
  await validateReportingLine({ ...payload, role: existing.role }, actor.companyId, id);

  const biometricStartDate = payload.biometricStartDate || existing.biometricStartDate;
  const onboardingSettings = biometricStartDate ? await settingsService.getPolicy(actor.companyId) : null;
  if (onboardingSettings) validateBiometricStartDate(biometricStartDate, payload.joiningDate || existing.joiningDate, onboardingSettings);

  // Never allow these fields via general update
  const forbidden = ['passwordHash', 'password', 'companyId', 'role', 'employeeCode', 'employeeCardNumber'];
  forbidden.forEach((f) => delete payload[f]);

  if (
    payload.currentSalary !== undefined
    && String(payload.currentSalary) !== String(existing.currentSalary || '')
  ) {
    payload.salaryHistory = [
      ...(existing.salaryHistory || []),
      {
        previousSalary: existing.currentSalary || '',
        salary: String(payload.currentSalary),
        effectiveDate: new Date(),
        changedBy: actor.id,
        changedByRole: actor.role,
        reason: 'Employee profile salary update',
      },
    ];
  }

  let updated;
  try {
    updated = await repository.updateById(id, payload);
  } catch (err) {
    if (err.code === 11000) throwDuplicateKeyError(err);
    throw err;
  }
  if (!updated) throw createHttpError(404, 'Employee not found.');
  if (existing.role === 'manager') {
    await repository.clearManagerReferences(id);
    if (updated.status === 'active') {
      for (const department of updated.managedDepartments || [updated.department]) {
        // eslint-disable-next-line no-await-in-loop
        await repository.assignDepartmentManager(actor.companyId, department, updated._id);
      }
    }
  }
  if (existing.role === 'team_lead') {
    if (String(existing.department || '').toLowerCase() !== String(updated.department || '').toLowerCase()) {
      await repository.clearTeamLeadReferences(id);
    }
  }
  if (
    updated.biometricDeviceUserId
    && updated.status === 'active'
    && (
      String(updated.biometricDeviceUserId) !== String(existing.biometricDeviceUserId || '')
      || existing.status !== 'active'
    )
  ) scheduleBiometricBackfill(updated);
  if (onboardingSettings) scheduleOnboardingAttendance(updated, onboardingSettings);
  return sanitize(updated);
}

async function resetEmployeePassword(id, { newPassword }, actor) {
  const employee = await repository.findById(id);
  if (!employee) throw createHttpError(404, 'Employee not found.');
  assertCanManageEmployee(actor, employee, { action: 'reset the password for' });

  const passwordHash = await bcrypt.hash(newPassword, PASSWORD_SALT_ROUNDS);
  await repository.resetPassword(id, passwordHash);
  await Session.updateMany(
    { employeeId: id, revoked: false },
    { $set: { revoked: true } },
  );
  emitToUser(id, 'session:revoked', { reason: 'password_reset' });

  return { message: `${employee.fullName}'s password was reset and all active sessions were signed out.` };
}

async function deleteEmployee(id, actor) {
  const existing = await repository.findById(id);
  if (!existing) throw createHttpError(404, 'Employee not found.');
  assertCanManageEmployee(actor, existing, { action: 'permanently delete' });

  // Preserve historical business records, but remove live account/session and
  // reporting-line references so no employee points at a deleted account.
  await Promise.all([
    Session.deleteMany({ employeeId: id }),
    repository.clearReportingReferences(id),
    Attendance.updateMany(
      { employeeId: id },
      { $set: { employeeName: existing.fullName, employeeCode: existing.employeeCode } },
    ),
    LeaveRequest.updateMany(
      { employeeId: id },
      { $set: { employeeName: existing.fullName, employeeCode: existing.employeeCode } },
    ),
  ]);

  const deleted = await repository.deleteById(id);
  if (!deleted) throw createHttpError(404, 'Employee not found.');
  return { message: 'Employee permanently deleted.' };
}

async function getEmployeeHierarchy(actor) {
  const filter = { companyId: actor.companyId };
  if (actor.role !== 'super_admin') filter.role = { $ne: 'super_admin' };
  if (actor.role === 'manager') {
    filter.$or = [{ _id: actor.id }, await buildManagerEmployeeScope(actor)];
  } else if (actor.role === 'floor_head') {
    filter.$or = [{ _id: actor.id }, { floorHeadId: actor.id }];
  } else if (actor.role === 'team_lead') {
    filter.$or = [{ _id: actor.id }, { teamLeadId: actor.id }];
  }
  return repository.getHierarchy(filter);
}

// -------------------------------------------------------------------------
// Status Management
// -------------------------------------------------------------------------

async function changeStatus(id, { status, reason }, actor) {
  const employee = await repository.findById(id);
  if (!employee) throw createHttpError(404, 'Employee not found.');
  assertCanManageEmployee(actor, employee, { action: status === 'active' ? 'activate' : 'deactivate' });

  const update = { status };
  if (status === 'resigned') {
    update.exitDate = new Date();
    update.exitReason = reason || '';
  }

  const managedDepartments = normalizeDepartments([
    employee.department,
    ...(employee.managedDepartments || []),
  ]);
  if (employee.role === 'manager' && status === 'active') {
    for (const department of managedDepartments) {
      // eslint-disable-next-line no-await-in-loop
      const duplicate = await repository.findActiveDepartmentManager(employee.companyId, department, employee._id);
      if (duplicate) throw createHttpError(409, `${department} already has an active Manager: ${duplicate.fullName}.`);
    }
  }
  const updated = await repository.updateById(id, update);
  if (employee.role === 'manager') {
    if (status === 'active') {
      for (const department of managedDepartments) {
        // eslint-disable-next-line no-await-in-loop
        await repository.assignDepartmentManager(employee.companyId, department, employee._id);
      }
    } else {
      await repository.clearManagerReferences(employee._id);
    }
  }
  if (employee.role === 'team_lead') {
    if (status !== 'active') {
      await repository.clearTeamLeadReferences(employee._id);
    }
  }
  return sanitize(updated);
}

// -------------------------------------------------------------------------
// Promotion / Transfer
// -------------------------------------------------------------------------

async function promoteEmployee(id, promotionData, actor) {
  if (promotionData.department) {
    promotionData.department = String(promotionData.department).trim().toLowerCase();
  }
  const employee = await repository.findById(id);
  if (!employee) throw createHttpError(404, 'Employee not found.');
  if (
    promotionData.department
    && isHumanResourcesDepartment(promotionData.department)
    && !isHumanResourcesDepartment(employee.department)
  ) {
    throw createHttpError(422, 'Human Resources is reserved and cannot be assigned to employees.');
  }
  assertCanManageEmployee(actor, employee, { action: 'promote' });
  if (promotionData.role) assertCanAssignRole(actor, promotionData.role);
  const nextRole = promotionData.role || employee.role;
  const nextDepartment = promotionData.department || employee.department;
  const automaticAssignment = { department: nextDepartment };
  await applyDepartmentReportingLine(automaticAssignment, employee.companyId, nextRole, employee._id);

  const historyEntry = {
    designation: employee.designation,
    department: employee.department,
    role: employee.role,
    currentSalary: employee.currentSalary,
    incrementAmount: promotionData.incrementAmount || 0,
    effectiveDate: new Date(promotionData.effectiveDate),
    remarks: promotionData.remarks || '',
    changedBy: actor.id,
    changedAt: new Date(),
  };

  const update = {
    $push: { promotionHistory: historyEntry },
    $set: {},
  };

  if (promotionData.designation) update.$set.designation = promotionData.designation;
  if (promotionData.department) update.$set.department = promotionData.department;
  if (promotionData.role) update.$set.role = promotionData.role;
  if (nextRole === 'manager') {
    update.$set.managerId = null;
    update.$set.teamLeadId = null;
  } else if (automaticAssignment.managerId) {
    update.$set.managerId = automaticAssignment.managerId;
  }
  if (nextRole === 'team_lead') {
    update.$set.teamLeadId = null;
  } else if (automaticAssignment.teamLeadId) {
    update.$set.teamLeadId = automaticAssignment.teamLeadId;
  }
  if (promotionData.currentSalary) {
    update.$set.currentSalary = promotionData.currentSalary;
    update.$set.lastIncrementAmount = promotionData.incrementAmount || 0;
    update.$set.lastIncrementDate = new Date(promotionData.effectiveDate);
    // Append to salary history
    const newSalaryEntry = {
      salary: promotionData.currentSalary,
      effectiveDate: new Date(promotionData.effectiveDate),
      incrementAmount: promotionData.incrementAmount || 0,
      changedBy: actor.id,
    };
    update.$push.salaryHistory = newSalaryEntry;
  }

  const updated = await repository.updateRaw(id, update);
  if (!updated) throw createHttpError(404, 'Employee not found.');
  if (employee.role === 'manager' && (nextRole !== 'manager' || String(employee.department || '').toLowerCase() !== String(nextDepartment || '').toLowerCase())) {
    await repository.clearManagerReferences(employee._id);
  }
  if (employee.role === 'team_lead' && (nextRole !== 'team_lead' || String(employee.department || '').toLowerCase() !== String(nextDepartment || '').toLowerCase())) {
    await repository.clearTeamLeadReferences(employee._id);
  }
  if (nextRole === 'manager' && nextDepartment) {
    await repository.assignDepartmentManager(employee.companyId, nextDepartment, employee._id);
  }
  return sanitize(updated);
}

// -------------------------------------------------------------------------
// Department Statistics (for dashboards, filters)
// -------------------------------------------------------------------------

async function getDepartmentList(companyId) {
  await repository.normalizeDepartmentNames(companyId);
  const [settings, employeeDepartments] = await Promise.all([
    settingsService.getPolicy(companyId),
    repository.getDistinctDepartments(companyId),
  ]);
  const departments = [
    ...(settings.departments || []),
    ...employeeDepartments,
  ]
    .map((department) => String(department || '').trim().toLowerCase())
    .filter((department) => department && !isHumanResourcesDepartment(department));

  return [...new Set(departments)]
    .sort((left, right) => left.localeCompare(right));
}

async function createDepartment(name, actor) {
  const normalizedName = String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (isHumanResourcesDepartment(normalizedName)) {
    throw createHttpError(422, 'Human Resources is a reserved department and is not available for employee assignment.');
  }
  const departments = await getDepartmentList(actor.companyId);
  const existing = departments.find(
    (department) => department.toLowerCase() === normalizedName.toLowerCase()
  );
  if (existing) {
    throw createHttpError(409, `Department “${existing}” already exists.`);
  }

  await settingsService.addDepartment(actor.companyId, normalizedName, actor.id);
  return {
    name: normalizedName,
    departments: await getDepartmentList(actor.companyId),
  };
}

async function deleteDepartment(name, actor) {
  const normalizedName = String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normalizedName || isHumanResourcesDepartment(normalizedName)) {
    throw createHttpError(422, 'Selected department cannot be deleted.');
  }
  const departments = await getDepartmentList(actor.companyId);
  if (!departments.includes(normalizedName)) {
    throw createHttpError(404, 'Department not found.');
  }
  const assignedCount = await repository.countDepartmentAssignments(actor.companyId, normalizedName);
  if (assignedCount > 0) {
    throw createHttpError(409, `Department cannot be deleted because ${assignedCount} employee(s) are assigned to it.`);
  }
  await settingsService.removeDepartment(actor.companyId, normalizedName, actor.id);
  return { name: normalizedName, departments: await getDepartmentList(actor.companyId) };
}

async function getEmployeeStats(actor) {
  const filter = { companyId: actor.companyId };
  if (actor.role !== 'super_admin') filter.role = { $ne: 'super_admin' };
  if (actor.role === 'manager') filter.$and = [await buildManagerEmployeeScope(actor)];
  if (actor.role === 'team_lead') filter.teamLeadId = actor.id;
  return repository.getStats(filter);
}

// -------------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------------

/**
 * Translates a MongoDB duplicate-key (E11000) error into a human-readable
 * 409 Conflict HTTP error so the client sees a clear message instead of a
 * raw database error string.
 */
function throwDuplicateKeyError(err) {
  const keys = err.keyPattern || {};
  if (keys.email) {
    throw createHttpError(409, 'An employee with this email already exists.');
  }
  if (keys.biometricDeviceUserId) {
    throw createHttpError(
      409,
      'Biometric Device ID is already assigned to another employee. Please use a different ID.'
    );
  }
  if (keys.employeeCardNumber) {
    throw createHttpError(409, 'Employee card number conflict. Please try again.');
  }
  // Generic fallback for any other unique index
  throw createHttpError(409, 'A record with these details already exists. Please check for duplicates.');
}

/** Strip passwordHash from any returned object. */
function sanitize(employee) {
  const obj = employee.toObject ? employee.toObject({ getters: true }) : { ...employee };
  delete obj.passwordHash;
  delete obj.__v;
  return obj;
}

module.exports = {
  createEmployee,
  getEmployeeById,
  listEmployees,
  getEmployeeHierarchy,
  updateEmployee,
  initializeLeaveBalance,
  resetEmployeePassword,
  deleteEmployee,
  changeStatus,
  promoteEmployee,
  getDepartmentList,
  createDepartment,
  deleteDepartment,
  getEmployeeStats,
};
