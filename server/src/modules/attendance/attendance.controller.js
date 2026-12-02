/**
 * modules/attendance/attendance.controller.js
 */
const service = require('./attendance.service');

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

const signIn = asyncHandler(async (req, res) => {
  const record = await service.signIn(
    { employeeId: req.user.id, method: req.body.method, notes: req.body.notes },
    req.user
  );
  res.status(200).json({ success: true, data: record });
});

const signOut = asyncHandler(async (req, res) => {
  const record = await service.signOut(
    { employeeId: req.user.id, notes: req.body.notes },
    req.user
  );
  res.status(200).json({ success: true, data: record });
});

const today = asyncHandler(async (req, res) => {
  const record = await service.getTodayAttendance(req.user.id, req.user);
  res.status(200).json({ success: true, data: record || null });
});

const monthlySummary = asyncHandler(async (req, res) => {
  const { year, month } = req.query;
  const employeeId = req.query.employeeId || req.user.id;
  const result = await service.getMonthlySummary(
    employeeId,
    Number(year) || new Date().getFullYear(),
    Number(month) || new Date().getMonth() + 1,
    req.user
  );
  res.status(200).json({ success: true, data: result });
});

const list = asyncHandler(async (req, res) => {
  const result = await service.listAttendances(req.query, req.user);
  res.status(200).json({ success: true, ...result });
});

const getById = asyncHandler(async (req, res) => {
  const record = await service.getAttendanceById(req.params.id, req.user);
  res.status(200).json({ success: true, data: record });
});

const rangeSummary = asyncHandler(async (req, res) => {
  const employeeId = req.query.employeeId || req.user.id;
  const result = await service.getRangeSummary(
    employeeId,
    req.query.dateFrom,
    req.query.dateTo,
    req.user,
    req.query.workMode
  );
  res.status(200).json({ success: true, data: result });
});

const manualCorrection = asyncHandler(async (req, res) => {
  const record = await service.manualCorrection(req.params.id, req.body, req.user);
  res.status(200).json({ success: true, data: record });
});

const requestRegularization = asyncHandler(async (req, res) => {
  const record = await service.requestRegularization(req.params.id, req.body, req.user);
  res.status(200).json({ success: true, data: record });
});

const reviewRegularization = asyncHandler(async (req, res) => {
  const record = await service.reviewRegularization(req.params.id, req.body, req.user);
  req.auditContext = {
    action: 'attendance.regularization_review',
    resourceType: 'attendance',
    resourceId: req.params.id,
    targets: [{ employeeId: record.employeeId?._id || record.employeeId, resourceId: req.params.id, status: record.regularizationStatus }],
  };
  res.status(200).json({ success: true, data: record });
});

const pendingRegularizations = asyncHandler(async (req, res) => {
  const records = await service.getPendingRegularizations(req.user);
  res.status(200).json({ success: true, data: records });
});

const regularizationApprovals = asyncHandler(async (req, res) => {
  const result = await service.listRegularizationApprovals(req.query, req.user);
  res.status(200).json({ success: true, data: result });
});

const syncBiometric = asyncHandler(async (req, res) => {
  const { syncAllBiometric } = require('../../integrations/zkteco/zkteco.service');
  const result = await syncAllBiometric(req.user.companyId);
  res.status(200).json({
    success: true,
    message: 'Biometric sync and attendance backfill completed.',
    data: result,
  });
});

const backfillEmployee = asyncHandler(async (req, res) => {
  const { backfillEmployeeAttendance } = require('../../integrations/zkteco/zkteco.service');
  const result = await backfillEmployeeAttendance(req.params.employeeId);
  res.status(200).json({
    success: true,
    message: 'Employee biometric backfill completed.',
    data: result,
  });
});

const bulkRecovery = asyncHandler(async (req, res) => {
  const result = await service.bulkRecovery(req.body, {
    id: req.user.id,
    role: req.user.role,
    companyId: req.user.companyId,
    branchId: req.user.branchId,
  });
  res.status(200).json({
    success: true,
    message: `Successfully recovered ${result.count} attendance records.`,
    data: result,
  });
});

module.exports = {
  signIn, signOut, today, monthlySummary, rangeSummary, list,
  getById, manualCorrection, requestRegularization,
  reviewRegularization, pendingRegularizations, regularizationApprovals,
  syncBiometric, backfillEmployee, bulkRecovery,
};
