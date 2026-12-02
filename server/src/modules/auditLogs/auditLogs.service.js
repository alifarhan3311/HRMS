const AuditLog = require('./auditLogs.model');
const Employee = require('../employees/employees.model');
const Attendance = require('../attendance/attendance.model');

async function listAuditLogs(query, actor) {
  const page = Math.max(Number(query.page) || 1, 1);
  const limit = Math.min(Math.max(Number(query.limit) || 30, 1), 100);
  const filter = actor.role === 'super_admin' && query.companyId
    ? { companyId: query.companyId }
    : { companyId: actor.companyId };

  if (actor.role !== 'super_admin') {
    filter.userId = {
      $in: await Employee.find({ companyId: actor.companyId, role: { $ne: 'super_admin' } }).distinct('_id'),
    };
  }

  if (query.userId) {
    const visible = await Employee.exists({
      _id: query.userId,
      companyId: actor.companyId,
      ...(actor.role !== 'super_admin' && { role: { $ne: 'super_admin' } }),
    });
    if (!visible) return { items: [], total: 0, page, limit, totalPages: 0 };
    filter.userId = query.userId;
  }
  if (query.action) filter.action = query.action;
  if (query.dateFrom || query.dateTo) {
    filter.createdAt = {};
    if (query.dateFrom) filter.createdAt.$gte = new Date(query.dateFrom);
    if (query.dateTo) filter.createdAt.$lte = new Date(query.dateTo);
  }

  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    AuditLog.find(filter)
      .populate('userId', 'fullName employeeCode role')
      .sort('-createdAt')
      .skip(skip)
      .limit(limit)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  const attendanceId = (log) => log.resourceType === 'attendance' && /^[a-f0-9]{24}$/i.test(log.resourceId || '') ? log.resourceId : null;
  const attendanceIds = items.filter(log => !log.targets?.length && log.statusCode >= 200 && log.statusCode < 300).map(attendanceId).filter(Boolean);
  const attendance = attendanceIds.length ? await Attendance.find({
    companyId: filter.companyId, _id: { $in: attendanceIds },
  }).select('employeeId').lean() : [];
  const attendanceOwners = new Map(attendance.map(record => [String(record._id), String(record.employeeId)]));
  const targetsFor = (log) => {
    if (log.targets?.length) return log.targets;
    const owner = attendanceOwners.get(attendanceId(log));
    if (owner && log.statusCode >= 200 && log.statusCode < 300) return [{ employeeId: owner, resourceId: log.resourceId }];
    const employeeId = log.changes?.employeeId || (log.resourceType === 'employees' ? log.resourceId : null);
    return typeof employeeId === 'string' && /^[a-f0-9]{24}$/i.test(employeeId) ? [{ employeeId }] : [];
  };
  const ids = [...new Set(items.flatMap(log => targetsFor(log).map(target => target.employeeId))
    .filter(id => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)))];
  const employees = ids.length ? await Employee.find({
    _id: { $in: ids },
    companyId: filter.companyId,
    ...(actor.role !== 'super_admin' && { role: { $ne: 'super_admin' } }),
  }).select('fullName employeeCode').lean() : [];
  const byId = new Map(employees.map(employee => [String(employee._id), employee]));
  for (const log of items) {
    log.targets = targetsFor(log).map(target => ({
      ...target, employee: byId.get(target.employeeId),
    }));
  }
  return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
}

module.exports = { listAuditLogs };
