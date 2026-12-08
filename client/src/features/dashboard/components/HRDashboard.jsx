/**
 * features/dashboard/components/HRDashboard.jsx
 */
import { motion } from 'framer-motion';
import {
  UserCheck,
  Clock,
  Cake,
  Award,
  Hourglass,
  UserPlus,
  Users,
  CalendarDays,
  FileWarning,
  Target,
  DoorOpen,
} from 'lucide-react';
import {
  PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis,
  CartesianGrid, ResponsiveContainer, Tooltip, Legend,
} from 'recharts';
import StatCard from '../../../components/ui/StatCard';
import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import DashboardDetailsLink from './DashboardDetailsLink';

const CHART_COLORS = ['#C9971F', '#22c55e', '#f59e0b', '#ef4444', '#8B5E34'];

export default function HRDashboard({ data }) {
  const role = useSelector((state) => state.auth.user?.role);
  const canManageSettings = ['hr', 'super_admin'].includes(role);
  const attendanceData = Object.entries(data.attendanceSummary || {}).map(([name, value]) => ({
    name,
    value,
  }));

  const leaveData = Object.entries(Array.isArray(data.leaveSummary) ? {} : (data.leaveSummary || {})).map(([name, value]) => ({
    name,
    value,
  }));
  const entitlementData = Object.entries(data.leaveEntitlements || {}).map(([name, days]) => ({
    name: name.charAt(0).toUpperCase() + name.slice(1),
    days,
  }));

  return (
    <div className="space-y-6">
      <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}>
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-bold tracking-tight">HR Dashboard</h1><p className="text-muted-foreground">Team overview, approvals & alerts</p></div><Link to="/action-center" className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm">Open HR Action Center</Link></div>
      </motion.div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <StatCard
          delay={0.00}
          title="Pending Leave Approvals"
          to="/leaves?status=pending"
          value={data.pendingLeaveApprovals?.length ?? 0}
          icon={UserCheck}
        />
        <StatCard
          delay={0.06}
          title="Attendance Requests"
          to="/attendance/approvals"
          value={data.pendingAttendanceRequests?.length ?? 0}
          icon={Clock}
        />
        <StatCard
          delay={0.12}
          title="Birthday Alerts"
          to="/dashboard/alerts/birthdays"
          value={data.birthdayAlerts?.length ?? 0}
          subtitle="Next 30 days"
          icon={Cake}
        />
        <StatCard
          delay={0.15}
          title="Work Anniversaries"
          to="/dashboard/alerts/anniversaries"
          value={data.workAnniversaryAlerts?.length ?? 0}
          subtitle="Next 30 days"
          icon={Award}
        />
        <StatCard
          delay={0.18}
          title="Probation Ending"
          to="/dashboard/alerts/probation"
          value={data.probationAlerts?.length ?? 0}
          subtitle="Upcoming & recently ended"
          icon={Hourglass}
        />
        <StatCard
          delay={0.24}
          title="New Joinings"
          to="/dashboard/alerts/joinings"
          value={data.newJoinings?.length ?? 0}
          subtitle="Last 30 days"
          icon={UserPlus}
        />
        <StatCard
          delay={0.30}
          title="Resignations & Clearances"
          to="/exits"
          value={data.resignationSummary?.actionRequired ?? data.resignationRequests?.length ?? 0}
          subtitle="Action required"
          icon={DoorOpen}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-4">
        <motion.div className="glass-card p-5 lg:col-span-1">
          <h3 className="mb-4 font-semibold flex items-center gap-2">
            <Users className="h-4 w-4" />
            Employee Statistics
          </h3>
          <div className="mb-4"><DashboardDetailsLink to="/employees" /></div>
          <div className="space-y-3">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Total</span>
              <span className="font-semibold">{data.employeeStatistics?.total ?? 0}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Active</span>
              <span className="font-semibold text-emerald-600">
                {data.employeeStatistics?.active ?? 0}
              </span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Inactive</span>
              <span className="font-semibold">{data.employeeStatistics?.inactive ?? 0}</span>
            </div>
          </div>
          {(data.employeeStatistics?.byDepartment || []).length > 0 && (
            <div className="mt-4 space-y-2 border-t border-border pt-4">
              <p className="text-xs font-medium text-muted-foreground">By Department</p>
              {data.employeeStatistics.byDepartment.slice(0, 5).map((d) => (
                <div key={d._id} className="flex justify-between text-xs">
                  <span>{d._id || 'Unassigned'}</span>
                  <span className="font-medium">{d.count}</span>
                </div>
              ))}
            </div>
          )}
        </motion.div>

        <motion.div className="glass-card p-5">
          <h3 className="mb-2 font-semibold">Attendance Summary</h3>
          <DashboardDetailsLink to="/attendance" />
          {attendanceData.length > 0 ? (
            <ResponsiveContainer width="100%" height={200}>
              <PieChart>
                <Pie data={attendanceData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={70}>
                  {attendanceData.map((_, i) => (
                    <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <p className="text-sm text-muted-foreground py-8 text-center">No attendance data this month</p>
          )}
        </motion.div>

        <motion.div className="glass-card p-5">
          <h3 className="mb-2 font-semibold">Leave Requests This Month</h3>
          <DashboardDetailsLink to="/leaves" />
          {leaveData.length > 0 ? (
            <ResponsiveContainer width="100%" height={200}>
              <PieChart>
                <Pie data={leaveData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={70}>
                  {leaveData.map((_, i) => (
                    <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <p className="text-sm text-muted-foreground py-8 text-center">No leave requests this month</p>
          )}
        </motion.div>

        <motion.div className="glass-card p-5">
          <h3 className="mb-2 font-semibold">Configured Leave Entitlements</h3>
          {canManageSettings && <DashboardDetailsLink to="/settings?tab=leave" />}
          {entitlementData.length > 0 ? (
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={entitlementData}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 10 }} />
                <Tooltip formatter={(value) => [`${value} days`, 'Entitlement']} />
                <Bar dataKey="days" fill="#8b5cf6" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p className="text-sm text-muted-foreground py-8 text-center">No leave types configured</p>
          )}
        </motion.div>
      </div>

      {(data.monthlyHoursSummary || []).length > 0 && (
        <motion.div className="glass-card p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold flex items-center gap-2">
                <Target className="h-4 w-4 text-primary" />
                Operations / Accounting Monthly Hours
              </h3>
              <p className="text-sm text-muted-foreground">
                Employee-wise progress against their respective monthly target.
              </p>
            </div>
            <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
              {data.monthlyHoursSummary.length} employees
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-sm">
              <thead className="bg-muted/30 text-xs uppercase text-muted-foreground">
                <tr>
                  {['Employee', 'Department', 'Completed', 'Remaining', 'Extra', 'Progress', 'Status'].map((label) => (
                    <th key={label} className="px-4 py-3 text-left">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.monthlyHoursSummary.map((row) => (
                  <tr key={row.employeeId} className="hover:bg-accent/20">
                    <td className="px-4 py-3">
                      <Link to={`/employees?employeeId=${encodeURIComponent(row.employeeId)}`} className="font-medium hover:text-primary hover:underline">{row.employeeName}</Link>
                      <p className="text-xs text-muted-foreground">{row.employeeCode}</p>
                    </td>
                    <td className="px-4 py-3">{row.department}</td>
                    <td className="px-4 py-3 font-semibold text-emerald-600">{row.completedHours}h</td>
                    <td className="px-4 py-3 font-semibold text-primary">{row.remainingHours}h</td>
                    <td className="px-4 py-3">{row.extraHours}h</td>
                    <td className="px-4 py-3">
                      <div className="h-2 w-40 rounded-full bg-muted">
                        <div
                          className="h-2 rounded-full bg-primary"
                          style={{ width: `${Math.min(100, row.completionPercentage || 0)}%` }}
                        />
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{row.completionPercentage}%</p>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                        row.status === 'target_completed'
                          ? 'bg-emerald-500/10 text-emerald-600'
                          : row.status === 'ahead'
                            ? 'bg-blue-500/10 text-blue-600'
                            : row.status === 'on_track'
                              ? 'bg-amber-500/10 text-amber-600'
                              : 'bg-red-500/10 text-red-600'
                      }`}>
                        {row.statusLabel}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </motion.div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <motion.div className="glass-card p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Pending Leave Approvals</h3>
            <DashboardDetailsLink to="/leaves?status=pending" />
            <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">
              {data.pendingLeaveApprovals?.length ?? 0}
            </span>
          </div>
          {(data.pendingLeaveApprovals || []).length > 0 ? (
            <ul className="space-y-2">
              {data.pendingLeaveApprovals.slice(0, 6).map((leave) => (
                <li
                  key={leave._id}
                  className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <div>
                    <Link to="/leaves?status=pending" className="font-medium hover:text-primary hover:underline">{leave.employeeId?.fullName || 'Employee'}</Link>
                    <p className="text-xs capitalize text-muted-foreground">
                      {leave.leaveType} leave · {new Date(leave.startDate).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}
                      {leave.endDate && new Date(leave.endDate).toDateString() !== new Date(leave.startDate).toDateString()
                        ? ` – ${new Date(leave.endDate).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}`
                        : ''}
                      {Number.isFinite(Number(leave.totalDays)) ? ` · ${leave.totalDays} day${Number(leave.totalDays) === 1 ? '' : 's'}` : ''}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">
                    {leave.currentStage === 2 ? 'HR review' : 'Manager review'}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No pending approvals</p>
          )}
        </motion.div>

        <motion.div className="glass-card p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold flex items-center gap-2">
              <CalendarDays className="h-4 w-4" />
              Upcoming Holidays
            </h3>
            {canManageSettings && <DashboardDetailsLink to="/settings?tab=holidays" />}
            <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-semibold text-muted-foreground">
              {(data.upcomingHolidays || data.holidays || []).length}
            </span>
          </div>
          {(data.upcomingHolidays || data.holidays || []).length > 0 ? (
            <ul className="space-y-2">
              {(data.upcomingHolidays || data.holidays).slice(0, 6).map((h) => (
                <li
                  key={h._id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium">{h.title}</p>
                    <p className="text-xs capitalize text-muted-foreground">
                      {(h.eventType || 'full_day').replaceAll('_', ' ')}
                      {h.affectedScope && h.affectedScope !== 'all' ? ` · ${h.affectedDepartment || h.affectedScope}` : ''}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p>{new Date(h.date).toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
                    {h.status === 'pending_hr' && (
                      <p className="text-xs font-medium text-amber-600 dark:text-amber-400">Pending HR confirmation</p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No upcoming holidays are configured for this company.</p>
          )}
        </motion.div>
      </div>

      {((data.birthdayAlerts || []).length > 0 || (data.recentBirthdayAlerts || []).length > 0 || (data.workAnniversaryAlerts || []).length > 0 || (data.probationAlerts || []).length > 0 || (data.resignationRequests || []).length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <motion.div className="glass-card p-5">
          <h3 className="mb-3 font-semibold flex items-center gap-2">
            <Cake className="h-4 w-4 text-pink-500" />
            Upcoming Birthdays (Next 30 Days)
          </h3>
          <div className="mb-4"><DashboardDetailsLink to="/dashboard/alerts/birthdays" /></div>
          <div className="flex flex-wrap gap-2">
            {(data.birthdayAlerts || []).map((emp) => (
              <div
                key={emp._id}
                className="rounded-xl border border-pink-200 bg-pink-50 px-3 py-2 text-sm dark:border-pink-900/40 dark:bg-pink-900/20"
              >
                <Link to={`/employees?employeeId=${encodeURIComponent(emp._id)}`} className="font-medium hover:text-primary hover:underline">{emp.fullName}</Link>
                <p className="text-xs text-muted-foreground">
                  {emp.daysUntil === 0 ? 'Today' : emp.daysUntil === 1 ? 'Tomorrow' : `In ${emp.daysUntil} days`}
                  {' · '}{new Date(emp.nextBirthday).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}
                  {emp.department ? ` · ${emp.department}` : ''}
                </p>
              </div>
            ))}
            {!data.birthdayAlerts?.length && <p className="text-sm text-muted-foreground">No upcoming birthdays in the next 30 days.</p>}
          </div>
          <section className="mt-4 border-t border-border pt-4">
            <h4 className="mb-2 text-sm font-semibold">Recent Birthdays (Past 7 Days)</h4>
            <div className="flex flex-wrap gap-2">
              {(data.recentBirthdayAlerts || []).map((emp) => (
                <div key={emp._id} className="rounded-xl border border-border bg-muted/30 px-3 py-2 text-sm">
                  <Link to={`/employees?employeeId=${encodeURIComponent(emp._id)}`} className="font-medium hover:text-primary hover:underline">{emp.fullName}</Link>
                  <p className="text-xs text-muted-foreground">
                    {emp.daysUntil === -1 ? 'Yesterday' : `${Math.abs(emp.daysUntil)} days ago`}
                    {' · '}{new Date(emp.lastBirthday).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}
                    {emp.department ? ` · ${emp.department}` : ''}
                  </p>
                </div>
              ))}
              {!data.recentBirthdayAlerts?.length && <p className="text-sm text-muted-foreground">No birthdays in the past 7 days.</p>}
            </div>
          </section>
        </motion.div>

          {(data.workAnniversaryAlerts || []).length > 0 ? (
            <motion.div className="glass-card p-5">
              <h3 className="mb-3 flex items-center gap-2 font-semibold">
                <Award className="h-4 w-4 text-primary" />
                Upcoming Work Anniversaries (Next 30 Days)
              </h3>
              <div className="mb-4"><DashboardDetailsLink to="/dashboard/alerts/anniversaries" /></div>
              <div className="flex flex-wrap gap-2">
                {data.workAnniversaryAlerts.map((emp) => (
                  <div key={emp._id} className="rounded-xl border border-primary/25 bg-primary/5 px-3 py-2 text-sm">
                    <Link to={`/employees?employeeId=${encodeURIComponent(emp._id)}`} className="font-medium hover:text-primary hover:underline">{emp.fullName}</Link>
                    <p className="text-xs text-muted-foreground">
                      {emp.daysUntil === 0 ? 'Today' : emp.daysUntil === 1 ? 'Tomorrow' : `In ${emp.daysUntil} days`}
                      {' · '}{emp.years} {emp.years === 1 ? 'year' : 'years'}
                      {' · '}{new Date(emp.nextWorkAnniversary).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}
                      {emp.department ? ` · ${emp.department}` : ''}
                    </p>
                  </div>
                ))}
              </div>
            </motion.div>
          ) : (
            <motion.div className="glass-card flex flex-col justify-center p-5">
              <h3 className="mb-2 flex items-center gap-2 font-semibold text-muted-foreground">
                <Award className="h-4 w-4 text-primary/70" />
                Work Anniversaries
              </h3>
              <p className="text-sm text-muted-foreground">No work anniversaries in the next 30 days.</p>
              <div className="mt-3"><DashboardDetailsLink to="/dashboard/alerts/anniversaries" /></div>
            </motion.div>
          )}

          {(data.probationAlerts || []).length > 0 ? (
            <motion.div className="glass-card p-5">
              <h3 className="mb-3 font-semibold flex items-center gap-2">
                <Hourglass className="h-4 w-4 text-amber-500" />
                Probation Ending Alerts
              </h3>
              <p className="mb-3 text-xs text-muted-foreground">Next 30 days & recently ended</p>
              <div className="mb-4"><DashboardDetailsLink to="/dashboard/alerts/probation" /></div>
              <div className="flex flex-wrap gap-2">
                {data.probationAlerts.map((emp) => (
                  <div
                    key={emp._id}
                    className={`rounded-xl border px-3 py-2 text-sm ${
                      emp.daysUntil <= 0
                        ? 'border-amber-300 bg-amber-50 dark:border-amber-900/40 dark:bg-amber-900/20'
                        : 'border-blue-200 bg-blue-50 dark:border-blue-900/40 dark:bg-blue-900/20'
                    }`}
                  >
                    <Link to={`/employees?employeeId=${encodeURIComponent(emp._id)}`} className="font-medium hover:text-primary hover:underline">{emp.fullName}</Link>
                    <p className="text-xs text-muted-foreground">
                      <span className={emp.daysUntil <= 3 ? 'font-semibold text-amber-600 dark:text-amber-400' : ''}>
                        {emp.daysUntil === 0
                          ? 'Ends Today'
                          : emp.daysUntil === 1
                          ? 'Ends Tomorrow'
                          : emp.daysUntil < 0
                          ? `Ended ${Math.abs(emp.daysUntil)}d ago`
                          : `In ${emp.daysUntil} days`}
                      </span>
                      {' · '}{new Date(emp.probationEndDate).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}
                      {emp.department ? ` · ${emp.department}` : ''}
                    </p>
                  </div>
                ))}
              </div>
            </motion.div>
          ) : (
            <motion.div className="glass-card p-5 flex flex-col justify-center">
              <h3 className="mb-2 font-semibold flex items-center gap-2 text-muted-foreground">
                <Hourglass className="h-4 w-4 text-amber-500/70" />
                Probation Alerts
              </h3>
              <p className="text-sm text-muted-foreground">No employees with probation ending soon.</p>
              <div className="mt-3"><DashboardDetailsLink to="/dashboard/alerts/probation" /></div>
            </motion.div>
          )}

          {(data.resignationRequests || []).length > 0 ? (
            <motion.div className="glass-card p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold flex items-center gap-2">
                  <DoorOpen className="h-4 w-4 text-primary" />
                  Resignations & Clearances
                </h3>
                <DashboardDetailsLink to="/exits" />
              </div>
              <div className="space-y-2">
                {data.resignationRequests.slice(0, 6).map((request) => {
                  const days = request.daysUntil;
                  const dateLabel = request.lastWorkingDay
                    ? new Date(request.lastWorkingDay).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })
                    : 'Date pending';
                  const statusLabel = request.status === 'pending_approval'
                    ? 'Pending approval'
                    : request.status === 'hr_review'
                      ? 'Awaiting HR'
                      : request.status === 'clearance'
                        ? `Clearance${request.pendingClearance ? ` · ${request.pendingClearance} pending` : ''}`
                        : request.status.replaceAll('_', ' ');
                  return (
                    <div key={request._id} className="rounded-xl border border-border px-3 py-2 text-sm">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <Link to={`/employees?employeeId=${encodeURIComponent(request.employeeId?._id || request.employeeId)}`} className="font-medium hover:text-primary hover:underline">{request.employeeId?.fullName || 'Employee'}</Link>
                          <p className="text-xs text-muted-foreground">{statusLabel} · Last day: {dateLabel}</p>
                        </div>
                        {typeof days === 'number' && (
                          <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${days <= 7 ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400' : 'bg-muted text-muted-foreground'}`}>
                            {days < 0 ? `${Math.abs(days)}d overdue` : days === 0 ? 'Today' : `${days}d`}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </motion.div>
          ) : (
            <motion.div className="glass-card p-5 flex flex-col justify-center">
              <h3 className="mb-2 font-semibold flex items-center gap-2 text-muted-foreground">
                <DoorOpen className="h-4 w-4 text-primary/70" />
                Resignations & Clearances
              </h3>
              <p className="text-sm text-muted-foreground">No active resignation or clearance requests.</p>
              <div className="mt-3"><DashboardDetailsLink to="/exits" /></div>
            </motion.div>
          )}
        </div>
      )}

      <motion.div className="glass-card p-5">
        <h3 className="mb-2 font-semibold flex items-center gap-2">
          <FileWarning className="h-4 w-4" />
          Recruitment Status
        </h3>
        <div className="grid grid-cols-3 gap-3 text-center sm:gap-4">
          <div>
            <p className="text-2xl font-bold">{data.recruitmentStatus?.openPositions ?? 0}</p>
            <p className="text-xs text-muted-foreground">Open Positions</p>
          </div>
          <div>
            <p className="text-2xl font-bold">{data.recruitmentStatus?.inInterview ?? 0}</p>
            <p className="text-xs text-muted-foreground">In Interview</p>
          </div>
          <div>
            <p className="text-2xl font-bold">{data.recruitmentStatus?.offersPending ?? 0}</p>
            <p className="text-xs text-muted-foreground">Offers Pending</p>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
