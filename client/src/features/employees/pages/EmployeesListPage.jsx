/**
 * features/employees/pages/EmployeesListPage.jsx
 * Full-featured enterprise employee management page.
 * Features: search, filter by dept/status/role, sortable table, pagination,
 * create/edit modal, detail panel, promote modal, status change, delete confirm.
 */
import { useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Users, Plus, Search, Filter, ChevronLeft, ChevronRight,
  MoreHorizontal, Edit, Trash2, UserX, UserCheck, TrendingUp,
  Eye, Download, RefreshCw, Building2, Briefcase, Network,
  X,
} from 'lucide-react';
import { useSelector } from 'react-redux';
import { useSearchParams } from 'react-router-dom';
import { toast } from '../../../utils/toast';

import {
  useListEmployeesQuery,
  useGetEmployeeByIdQuery,
  useCreateEmployeeMutation,
  useUpdateEmployeeMutation,
  useInitializeEmployeeLeaveBalanceMutation,
  useResetEmployeePasswordMutation,
  useDeleteEmployeeMutation,
  useChangeEmployeeStatusMutation,
  usePromoteEmployeeMutation,
  useGetEmployeeStatsQuery,
  useGetEmployeeHierarchyQuery,
} from '../api/employees.api';

import { Avatar } from '../../../components/ui/Avatar';
import { StatusBadge, RoleBadge } from '../../../components/ui/Badge';
import Button from '../../../components/ui/Button';
import { Modal, ModalFooter } from '../../../components/ui/Modal';
import { Input } from '../../../components/ui/Input';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import StatCard from '../../../components/ui/StatCard';
import { Skeleton } from '../../../components/ui/Skeleton';
import EmployeeForm from '../components/EmployeeForm';
import EmployeeDetailPanel from '../components/EmployeeDetailPanel';
import PromoteEmployeeModal from '../components/PromoteEmployeeModal';

function ResetPasswordModal({ employee, isOpen, onClose, onSubmit, isLoading }) {
  const [form, setForm] = useState({ newPassword: '', confirmPassword: '' });
  const [errors, setErrors] = useState({});

  useEffect(() => {
    if (isOpen) {
      setForm({ newPassword: '', confirmPassword: '' });
      setErrors({});
    }
  }, [employee?._id, isOpen]);

  function submit(event) {
    event.preventDefault();
    const nextErrors = {};
    if (form.newPassword.length < 8) nextErrors.newPassword = 'Password must be at least 8 characters';
    else if (!/(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/.test(form.newPassword)) {
      nextErrors.newPassword = 'Include uppercase, lowercase and a number';
    }
    if (form.confirmPassword !== form.newPassword) nextErrors.confirmPassword = 'Passwords do not match';
    setErrors(nextErrors);
    if (!Object.keys(nextErrors).length) onSubmit(form);
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Reset Employee Password" size="sm">
      <form onSubmit={submit}>
        <div className="space-y-4 px-6 py-5">
          <p className="text-sm text-muted-foreground">
            Set a new password for <span className="font-medium text-foreground">{employee?.fullName}</span>.
            All of this employee&apos;s active sessions will be signed out.
          </p>
          <Input label="New Password" required type="password" autoComplete="new-password"
            value={form.newPassword} error={errors.newPassword}
            onChange={(event) => setForm((current) => ({ ...current, newPassword: event.target.value }))} />
          <Input label="Confirm New Password" required type="password" autoComplete="new-password"
            value={form.confirmPassword} error={errors.confirmPassword}
            onChange={(event) => setForm((current) => ({ ...current, confirmPassword: event.target.value }))} />
          <p className="text-xs text-muted-foreground">Minimum 8 characters with uppercase, lowercase and a number.</p>
        </div>
        <ModalFooter>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" size="sm" disabled={isLoading}>
            {isLoading ? 'Resetting...' : 'Reset Password'}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

function LeaveBalanceModal({ employee, isOpen, onClose, onSubmit, isLoading }) {
  const [form, setForm] = useState({
    reason: '',
    annualEntitlement: 0, annualUsed: 0, sickEntitlement: 0, sickUsed: 0,
    confirmAdjustment: false,
  });

  useEffect(() => {
    if (!isOpen || !employee) return;
    setForm({
      reason: '',
      annualEntitlement: Number(employee.leaveBalance?.annual?.available || 0),
      annualUsed: Number(employee.leaveBalance?.annual?.used || 0),
      sickEntitlement: Number(employee.leaveBalance?.sick?.available || 0),
      sickUsed: Number(employee.leaveBalance?.sick?.used || 0),
      confirmAdjustment: Number(employee.leaveBalanceInitialization?.year) === new Date().getFullYear(),
    });
  }, [employee, isOpen]);

  function submit(event) {
    event.preventDefault();
    const annual = Number(form.annualEntitlement || 0);
    const sick = Number(form.sickEntitlement || 0);
    if (Number(form.annualUsed) > annual || Number(form.sickUsed) > sick) {
      return toast.error('Used leave cannot exceed the calculated entitlement');
    }
    onSubmit({
      reason: form.reason.trim(),
      confirmAdjustment: form.confirmAdjustment,
      balances: {
        annual: { entitlement: annual, used: Number(form.annualUsed) },
        sick: { entitlement: sick, used: Number(form.sickUsed) },
      },
    });
  }

  const annualFinal = Number(form.annualEntitlement || 0);
  const sickFinal = Number(form.sickEntitlement || 0);
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Leave Balance Initialization" size="md">
      <form onSubmit={submit}>
        <div className="space-y-4 px-6 py-5">
          <div className="rounded-xl bg-primary/5 p-3 text-sm">
            <span className="font-semibold">{employee?.fullName}</span>
            <p className="mt-1 text-xs text-muted-foreground">Set opening entitlement and leaves already used. Remaining balance is calculated automatically.</p>
          </div>
          <div className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
            Calculation mode: <span className="font-semibold">Full yearly balance</span>
          </div>
          <div className="grid gap-3 rounded-xl border border-border p-4 sm:grid-cols-2">
            <Input label="Annual entitlement" type="number" min="0" step="0.01"
              value={form.annualEntitlement} onChange={(e) => setForm((v) => ({ ...v, annualEntitlement: e.target.value }))} />
            <Input label="Annual already used" type="number" min="0" step="0.01"
              value={form.annualUsed} onChange={(e) => setForm((v) => ({ ...v, annualUsed: e.target.value }))} />
            <Input label="Sick entitlement" type="number" min="0" step="0.01"
              value={form.sickEntitlement} onChange={(e) => setForm((v) => ({ ...v, sickEntitlement: e.target.value }))} />
            <Input label="Sick already used" type="number" min="0" step="0.01"
              value={form.sickUsed} onChange={(e) => setForm((v) => ({ ...v, sickUsed: e.target.value }))} />
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="rounded-lg bg-emerald-500/10 p-3">Annual: <b>{annualFinal}</b> total · <b>{Math.max(0, annualFinal - Number(form.annualUsed || 0))}</b> remaining</div>
            <div className="rounded-lg bg-rose-500/10 p-3">Sick: <b>{sickFinal}</b> total · <b>{Math.max(0, sickFinal - Number(form.sickUsed || 0))}</b> remaining</div>
          </div>
          <label className="block text-sm font-medium">HR reason / notes <span className="font-normal text-muted-foreground">(optional)</span>
            <textarea className="mt-1.5 min-h-20 w-full rounded-lg border border-border bg-background p-3 text-sm"
              value={form.reason} onChange={(e) => setForm((v) => ({ ...v, reason: e.target.value }))}
              placeholder="Opening balance source or adjustment reason..." />
          </label>
          {form.confirmAdjustment && <p className="rounded-lg bg-amber-500/10 p-3 text-xs text-amber-700">This employee is already initialized for this year. Saving will create a new audited adjustment.</p>}
        </div>
        <ModalFooter>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" size="sm" disabled={isLoading}>{isLoading ? 'Saving...' : 'Save Opening Balance'}</Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

const STATUSES = ['active', 'inactive', 'on_leave', 'resigned'];
const ROLES = ['employee', 'team_lead', 'floor_head', 'manager', 'hr', 'admin', 'super_admin'];
const HIDDEN_TEAM_DEPARTMENTS = new Set([
  'hr', 'human resource', 'human resources', 'human resources department',
]);

function TableSkeleton() {
  return (
    <div className="space-y-2">
      {[...Array(8)].map((_, i) => (
        <div key={i} className="flex items-center gap-4 p-4 border border-border rounded-xl">
          <Skeleton className="h-9 w-9 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-40" />
            <Skeleton className="h-3 w-28" />
          </div>
          <Skeleton className="h-5 w-16 rounded-full" />
          <Skeleton className="h-5 w-20 rounded-full" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-8 w-8 rounded-lg" />
        </div>
      ))}
    </div>
  );
}

function TeamStructure({ employees = [] }) {
  const idOf = (value) => String(value?._id || value || '');
  const normalizeDepartment = (value) => String(value || '').trim().toLowerCase();
  const departments = [...new Set(employees.flatMap((employee) => [
    employee.department,
    ...(employee.role === 'manager' ? employee.managedDepartments || [] : []),
  ]).map((department) => String(department || '').trim()).filter((department) => (
    department && !HIDDEN_TEAM_DEPARTMENTS.has(department.toLowerCase())
  )))]
    .sort((left, right) => left.localeCompare(right));
  const [activeDepartment, setActiveDepartment] = useState(() => departments[0] || '');
  const selectedDepartment = departments.some(
    (department) => normalizeDepartment(department) === normalizeDepartment(activeDepartment),
  ) ? activeDepartment : departments[0] || '';
  const belongsToDepartment = (employee) => (
    normalizeDepartment(employee.department) === normalizeDepartment(selectedDepartment)
  );
  const managesDepartment = (employee) => [
    employee.department,
    ...(employee.managedDepartments || []),
  ].some((department) => normalizeDepartment(department) === normalizeDepartment(selectedDepartment));

  const teamLeads = employees.filter(
    (employee) => employee.role === 'team_lead' && belongsToDepartment(employee),
  );
  const floorHeads = employees.filter(
    (employee) => employee.role === 'floor_head' && belongsToDepartment(employee),
  );
  const members = employees.filter(
    (employee) => employee.role === 'employee' && belongsToDepartment(employee),
  );
  const scopedManagerIds = new Set([
    ...floorHeads.map((head) => idOf(head.managerId)),
    ...teamLeads.map((lead) => idOf(lead.managerId)),
    ...members.map((member) => idOf(member.managerId)),
  ].filter(Boolean));
  const managers = employees.filter((employee) => (
    employee.role === 'manager'
    && (managesDepartment(employee) || scopedManagerIds.has(idOf(employee)))
  ));

  function Person({ employee }) {
    const managedDepartments = employee.role === 'manager'
      ? [...new Set([
        employee.department,
        ...(employee.managedDepartments || []),
      ].map((department) => String(department || '').trim()).filter(Boolean))]
      : [];
    return (
      <div className="flex min-w-0 items-center gap-3 rounded-xl border border-border bg-background px-3 py-3 shadow-sm transition-colors hover:border-primary/30 hover:bg-accent/30">
        <Avatar name={employee.fullName} src={employee.profilePicture} size="xs" />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{employee.fullName}</p>
          <p className="truncate text-[11px] text-muted-foreground">{employee.designation || employee.employeeCode}</p>
          {managedDepartments.length > 0 && (
            <p className="mt-1 text-[11px] font-medium capitalize text-primary">
              Manages: {managedDepartments.join(' · ')}
            </p>
          )}
        </div>
      </div>
    );
  }

  function LeadTeam({ lead }) {
    const assigned = members.filter((member) => idOf(member.teamLeadId) === idOf(lead));
    return (
      <div className="min-w-0 rounded-2xl border border-primary/20 bg-primary/5 p-3 sm:p-4">
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-primary">
          Team Lead{lead.department ? ` · ${lead.department}` : ''}
        </p>
        <Person employee={lead} />
        <div className="ml-3 mt-3 space-y-2 border-l-2 border-primary/15 pl-3 sm:ml-5 sm:pl-4">
          {assigned.length ? assigned.map((member) => <Person key={member._id} employee={member} />) : <p className="py-2 text-xs text-muted-foreground">No members assigned</p>}
        </div>
      </div>
    );
  }

  const managerIds = new Set(managers.map(idOf));
  const independentLeads = teamLeads.filter((lead) => !lead.managerId || !managerIds.has(idOf(lead.managerId)));
  const unassigned = members.filter((member) => !member.managerId && !member.teamLeadId);

  return (
    <div className="space-y-5 p-3 sm:p-5 lg:p-6">
      {departments.length > 0 && (
        <div className="sticky top-0 z-10 -mx-1 rounded-2xl border border-border bg-card/95 p-2 shadow-sm backdrop-blur">
          <div className="flex gap-2 overflow-x-auto">
            {departments.map((department) => {
              const isActive = normalizeDepartment(department) === normalizeDepartment(selectedDepartment);
              return (
                <button
                  key={department}
                  type="button"
                  onClick={() => setActiveDepartment(department)}
                  className={`shrink-0 rounded-xl px-4 py-2 text-sm font-semibold capitalize transition-colors ${
                    isActive
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'bg-muted/60 text-muted-foreground hover:bg-accent hover:text-foreground'
                  }`}
                >
                  {department}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {selectedDepartment && (
        <div>
          <h2 className="text-lg font-semibold capitalize">{selectedDepartment}</h2>
          <p className="text-xs text-muted-foreground">Showing only this department&apos;s reporting structure.</p>
        </div>
      )}
      {managers.map((manager) => {
        const heads = floorHeads.filter((head) => idOf(head.managerId) === idOf(manager));
        const leads = teamLeads.filter((lead) => idOf(lead.managerId) === idOf(manager) && !lead.floorHeadId);
        const direct = members.filter((member) => idOf(member.managerId) === idOf(manager) && !member.teamLeadId);
        return (
          <section key={manager._id} className="overflow-hidden rounded-2xl border border-border bg-muted/10 p-3 sm:p-4">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Manager</p>
            <Person employee={manager} />
            <div className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr))]">
              {heads.map((head) => (
                <div key={head._id} className="rounded-2xl border border-violet-500/25 bg-violet-500/5 p-3">
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-violet-600">Floor Head</p>
                  <Person employee={head} />
                  <div className="mt-3 grid gap-3">
                    {teamLeads.filter((lead) => idOf(lead.floorHeadId) === idOf(head)).map((lead) => <LeadTeam key={lead._id} lead={lead} />)}
                  </div>
                </div>
              ))}
              {leads.map((lead) => <LeadTeam key={lead._id} lead={lead} />)}
              {direct.length > 0 && <div className="rounded-xl border border-border p-3"><p className="mb-2 text-xs font-semibold">Direct Reports</p><div className="space-y-2">{direct.map((member) => <Person key={member._id} employee={member} />)}</div></div>}
            </div>
            {!heads.length && !leads.length && !direct.length && <p className="mt-3 text-xs text-muted-foreground">No team assigned to this manager.</p>}
          </section>
        );
      })}
      {independentLeads.length > 0 && <section className="rounded-2xl border border-dashed border-border bg-muted/5 p-3 sm:p-4"><h3 className="mb-3 font-semibold">Teams without a Manager</h3><div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr))]">{independentLeads.map((lead) => <LeadTeam key={lead._id} lead={lead} />)}</div></section>}
      {unassigned.length > 0 && <section className="rounded-xl border border-dashed border-amber-500/40 bg-amber-500/5 p-4"><h3 className="mb-3 font-semibold text-amber-600">Unassigned Employees ({unassigned.length})</h3><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{unassigned.map((member) => <Person key={member._id} employee={member} />)}</div></section>}
      {!employees.length && <p className="py-12 text-center text-muted-foreground">No hierarchy data available.</p>}
      {employees.length > 0 && !managers.length && !independentLeads.length && !unassigned.length && (
        <p className="py-12 text-center text-muted-foreground">No team members are assigned to this department.</p>
      )}
    </div>
  );
}

export default function EmployeesListPage() {
  const { user } = useSelector((s) => s.auth);
  const canManage = ['hr', 'super_admin'].includes(user?.role);
  const canViewTeamStructure = ['team_lead', 'floor_head', 'manager', 'hr', 'super_admin'].includes(user?.role);
  const manageableRoles = user?.role === 'super_admin'
    ? ['admin', 'hr', 'manager', 'floor_head', 'team_lead', 'employee']
    : user?.role === 'hr'
      ? ['manager', 'floor_head', 'team_lead', 'employee']
      : [];
  const canManageEmployee = (employee) => (
    String(user?.id || user?._id) !== String(employee?._id)
    && manageableRoles.includes(employee?.role)
  );
  const assignableRoles = manageableRoles;
  const visibleFilterRoles = user?.role === 'super_admin'
    ? ROLES
    : ROLES.filter((role) => role !== 'super_admin');

  // Filters
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [filters, setFilters] = useState({ status: '', department: '', role: '' });
  const [showFilters, setShowFilters] = useState(false);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState('-createdAt');
  const LIMIT = 15;

  // Modals
  const [formOpen, setFormOpen] = useState(false);
  const [editEmployee, setEditEmployee] = useState(null);
  const [detailEmployee, setDetailEmployee] = useState(null);
  const [probationTarget, setProbationTarget] = useState(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedEmployeeId = searchParams.get('employeeId');
  const { currentData: linkedEmployee, isFetching: loadingLinkedEmployee, isError: linkedEmployeeError } = useGetEmployeeByIdQuery(linkedEmployeeId, { skip: !linkedEmployeeId });
  useEffect(() => {
    if (linkedEmployeeId && linkedEmployee?.data) setDetailEmployee(linkedEmployee.data);
  }, [linkedEmployeeId, linkedEmployee]);
  function closeEmployeeDetails() {
    setDetailEmployee(null);
    if (linkedEmployeeId) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('employeeId');
      setSearchParams(nextParams, { replace: true });
    }
  }
  const [promoteEmployee, setPromoteEmployee] = useState(null);
  const [resetPasswordTarget, setResetPasswordTarget] = useState(null);
  const [leaveBalanceTarget, setLeaveBalanceTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [statusTarget, setStatusTarget] = useState(null); // { employee, newStatus }
  const [actionMenuId, setActionMenuId] = useState(null);
  const [actionMenuAnchor, setActionMenuAnchor] = useState(null);
  const [teamViewOpen, setTeamViewOpen] = useState(false);

  // Queries & mutations
  const queryParams = {
    page,
    limit: LIMIT,
    sort,
    ...(search && { search }),
    ...(filters.status && { status: filters.status }),
    ...(filters.department && { department: filters.department }),
    ...(filters.role && { role: filters.role }),
  };
  const { data, isLoading, isFetching, refetch } = useListEmployeesQuery(queryParams);
  const { data: statsData } = useGetEmployeeStatsQuery();
  const { data: hierarchyData } = useGetEmployeeHierarchyQuery();

  const [createEmployee, { isLoading: isCreating }] = useCreateEmployeeMutation();
  const [updateEmployee, { isLoading: isUpdating }] = useUpdateEmployeeMutation();
  const [initializeLeaveBalance, { isLoading: isInitializingLeave }] = useInitializeEmployeeLeaveBalanceMutation();
  const [resetEmployeePassword, { isLoading: isResettingPassword }] = useResetEmployeePasswordMutation();
  const [deleteEmployee, { isLoading: isDeleting }] = useDeleteEmployeeMutation();
  const [changeStatus, { isLoading: isChangingStatus }] = useChangeEmployeeStatusMutation();
  const [promoteEmp, { isLoading: isPromoting }] = usePromoteEmployeeMutation();

  const employees = data?.items || [];
  const total = data?.total || 0;
  const totalPages = data?.totalPages || 1;
  const stats = statsData?.data;
  const hierarchyEmployees = (hierarchyData?.data || []).filter(
    (employee) => employee.status === 'active',
  );
  const managers = hierarchyEmployees.filter((employee) => employee.role === 'manager' && employee._id !== editEmployee?._id);
  const floorHeads = hierarchyEmployees.filter((employee) => employee.role === 'floor_head' && employee._id !== editEmployee?._id);
  const teamLeads = hierarchyEmployees.filter((employee) => employee.role === 'team_lead' && employee._id !== editEmployee?._id);

  // Search with debounce on Enter / blur
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  function handleSearchSubmit(e) {
    e.preventDefault();
    setSearch(searchInput.trim());
    setPage(1);
  }

  function applyFilter(key, value) {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
  }

  function clearFilters() {
    setFilters({ status: '', department: '', role: '' });
    setSearch('');
    setSearchInput('');
    setPage(1);
  }

  // -----------------------------------------------------------------------
  // CRUD handlers
  // -----------------------------------------------------------------------

  async function handleCreate(payload) {
    try {
      await createEmployee(payload).unwrap();
      toast.success('Employee created successfully');
      setFormOpen(false);
      return true;
    } catch (err) {
      toast.error(err?.data?.error?.message || 'Failed to create employee');
      return false;
    }
  }

  async function handleUpdate(payload) {
    try {
      await updateEmployee({ id: editEmployee._id, ...payload }).unwrap();
      toast.success('Employee updated successfully');
      setEditEmployee(null);
      setFormOpen(false);
    } catch (err) {
      toast.error(err?.data?.error?.message || 'Failed to update employee');
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    try {
      await deleteEmployee(deleteTarget._id).unwrap();
      toast.success('Employee permanently deleted');
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err?.data?.error?.message || 'Failed to delete employee');
    }
  }

  async function handleStatusChange() {
    if (!statusTarget) return;
    try {
      await changeStatus({ id: statusTarget.employee._id, status: statusTarget.newStatus }).unwrap();
      toast.success(`Employee marked as ${statusTarget.newStatus}`);
      setStatusTarget(null);
      if (detailEmployee?._id === statusTarget.employee._id) {
        setDetailEmployee(null);
      }
    } catch (err) {
      toast.error(err?.data?.error?.message || 'Failed to update status');
    }
  }

  async function handlePromote(payload) {
    try {
      await promoteEmp({ id: promoteEmployee._id, ...payload }).unwrap();
      toast.success('Employee promoted successfully');
      setPromoteEmployee(null);
    } catch (err) {
      toast.error(err?.data?.error?.message || 'Failed to promote employee');
    }
  }

  async function handleResetPassword(payload) {
    if (!resetPasswordTarget) return;
    try {
      await resetEmployeePassword({ id: resetPasswordTarget._id, ...payload }).unwrap();
      toast.success(`${resetPasswordTarget.fullName}'s password was reset. All sessions were signed out.`);
      setResetPasswordTarget(null);
    } catch (err) {
      toast.error(err?.data?.error?.message || 'Failed to reset employee password');
    }
  }

  async function handleLeaveBalance(payload) {
    try {
      await initializeLeaveBalance({ id: leaveBalanceTarget._id, ...payload }).unwrap();
      toast.success(`${leaveBalanceTarget.fullName}'s leave balance updated`);
      setLeaveBalanceTarget(null);
    } catch (err) {
      toast.error(err?.data?.error?.message || 'Failed to update leave balance');
    }
  }

  function openEdit(emp) {
    setEditEmployee(emp);
    setFormOpen(true);
    setActionMenuId(null);
  }

  function openDetail(emp) {
    setDetailEmployee(emp);
    setActionMenuId(null);
  }

  const activeFiltersCount = [filters.status, filters.department, filters.role, search].filter(Boolean).length;

  const formatDate = (d) => {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-PK', { month: 'short', day: 'numeric', year: 'numeric' });
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      {linkedEmployeeId && loadingLinkedEmployee && <p role="status" className="text-sm text-muted-foreground">Loading employee details...</p>}
      {linkedEmployeeId && linkedEmployeeError && <p role="alert" className="text-sm text-destructive">Unable to open this employee. The record may be unavailable or outside your access.</p>}
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
      >
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Employees</h1>
          <p className="text-muted-foreground text-sm mt-0.5">
            Manage your workforce — {total} total {total === 1 ? 'employee' : 'employees'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary" size="sm"
            className="gap-1.5"
            onClick={() => refetch()}
            disabled={isFetching}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            {isFetching ? 'Refreshing' : 'Refresh'}
          </Button>
          {canViewTeamStructure && (
              <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => setTeamViewOpen(true)}>
                <Network className="h-4 w-4" /> Team Structure
              </Button>
          )}
          {canManage && (
              <Button
                variant="primary" size="sm"
                className="gap-1.5"
                onClick={() => { setEditEmployee(null); setFormOpen(true); }}
              >
                <Plus className="h-4 w-4" />
                Add Employee
              </Button>
          )}
        </div>
      </motion.div>

      {/* Stats Row */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          title="Total Employees"
          value={isLoading ? '—' : (stats?.total ?? total)}
          icon={Users}
        />
        <StatCard
          title="Active"
          value={isLoading ? '—' : (stats?.active ?? '—')}
          icon={UserCheck}
          trend={{ label: 'Currently working', positive: true }}
        />
        <StatCard
          title="On Leave"
          value={isLoading ? '—' : (stats?.onLeave ?? '—')}
          icon={Briefcase}
        />
        <StatCard
          title="Inactive / Resigned"
          value={isLoading ? '—' : ((stats?.inactive ?? 0) + (stats?.resigned ?? 0))}
          icon={UserX}
        />
      </div>

      {/* Toolbar */}
      <div className="glass-card p-4">
        <div className="flex flex-wrap gap-3 items-center">
          {/* Search */}
          <form onSubmit={handleSearchSubmit} className="flex-1 min-w-[200px] max-w-sm">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                type="text"
                placeholder="Search name, email, code..."
                className="w-full rounded-lg border border-border bg-background py-2 pl-9 pr-4 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                aria-label="Search employees"
              />
              {searchInput && (
                <button type="button" aria-label="Clear employee search"
                  onClick={() => { setSearchInput(''); setSearch(''); setPage(1); }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </form>

          {/* Filter toggle */}
          <Button
            variant={showFilters ? 'primary' : 'secondary'}
            size="sm"
            className="gap-1.5 relative"
            onClick={() => setShowFilters((v) => !v)}
          >
            <Filter className="h-3.5 w-3.5" />
            Filters
            {activeFiltersCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 h-4 w-4 rounded-full bg-primary text-[10px] text-white flex items-center justify-center">
                {activeFiltersCount}
              </span>
            )}
          </Button>

          {activeFiltersCount > 0 && (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="text-muted-foreground gap-1">
              <X className="h-3.5 w-3.5" /> Clear
            </Button>
          )}

          {/* Sort */}
          <select
            className="ml-auto rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
            value={sort}
            onChange={(e) => { setSort(e.target.value); setPage(1); }}
          >
            <option value="-createdAt">Newest First</option>
            <option value="createdAt">Oldest First</option>
            <option value="fullName">Name A–Z</option>
            <option value="-fullName">Name Z–A</option>
            <option value="joiningDate">Joining Date ↑</option>
            <option value="-joiningDate">Joining Date ↓</option>
          </select>
        </div>

        {/* Filter Panel */}
        <AnimatePresence>
          {showFilters && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <div className="pt-4 mt-3 border-t border-border grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Status</label>
                  <select
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                    value={filters.status}
                    onChange={(e) => applyFilter('status', e.target.value)}
                  >
                    <option value="">All Statuses</option>
                    {STATUSES.map((s) => (
                      <option key={s} value={s}>{s.replace('_', ' ').replace(/\b\w/g, c => c.toUpperCase())}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Role</label>
                  <select
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                    value={filters.role}
                    onChange={(e) => applyFilter('role', e.target.value)}
                  >
                    <option value="">All Roles</option>
                    {visibleFilterRoles.map((r) => (
                      <option key={r} value={r}>{r.replace('_', ' ').replace(/\b\w/g, c => c.toUpperCase())}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Department</label>
                  <input
                    type="text"
                    placeholder="Engineering..."
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                    value={filters.department}
                    onChange={(e) => applyFilter('department', e.target.value)}
                  />
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Table */}
      <div className="glass-card overflow-hidden">
        {isLoading ? (
          <div className="p-4"><TableSkeleton /></div>
        ) : employees.length === 0 ? (
          <EmptyState hasFilters={activeFiltersCount > 0} onClear={clearFilters} onAdd={() => setFormOpen(true)} canManage={canManage} />
        ) : (
          <>
            {/* Table Header */}
            <div className="hidden md:grid grid-cols-[2.5fr_1.5fr_1fr_1fr_1fr_80px] gap-4 px-5 py-3 border-b border-border bg-muted/30">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Employee</span>
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Department</span>
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Status</span>
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Role</span>
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Joined</span>
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"></span>
            </div>

            {/* Rows */}
            <div className="divide-y divide-border">
              {employees.map((emp, i) => (
                <motion.div
                  key={emp._id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: Math.min(i * 0.04, 0.6), duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                  whileHover={{ backgroundColor: 'hsl(var(--accent) / 0.4)', x: 2 }}
                  className="grid grid-cols-1 md:grid-cols-[2.5fr_1.5fr_1fr_1fr_1fr_80px] gap-4 px-5 py-3.5 transition-colors cursor-pointer group"
                  onClick={() => openDetail(emp)}
                >
                  {/* Employee */}
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar name={emp.fullName} src={emp.profilePicture} size="sm" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{emp.fullName}</p>
                      <p className="text-xs text-muted-foreground truncate">{emp.email}</p>
                    </div>
                    <span className="ml-1 text-xs text-muted-foreground/60 hidden xl:block">{emp.employeeCode}</span>
                  </div>

                  {/* Department / Designation */}
                  <div className="flex items-center min-w-0">
                    <div className="min-w-0">
                      <p className="text-sm truncate">{emp.department || '—'}</p>
                      <p className="text-xs text-muted-foreground truncate">{emp.designation || '—'}</p>
                    </div>
                  </div>

                  {/* Status */}
                  <div className="flex items-center">
                    <StatusBadge status={emp.status} />
                  </div>

                  {/* Role */}
                  <div className="flex items-center">
                    <RoleBadge role={emp.role} />
                  </div>

                  {/* Joined */}
                  <div className="flex items-center">
                    <span className="text-sm text-muted-foreground">{formatDate(emp.joiningDate)}</span>
                  </div>

                  {/* Actions */}
                  <div
                    className="flex items-center justify-end"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="relative">
                      <button
                        type="button"
                        onClick={(event) => {
                          if (actionMenuId === emp._id) {
                            setActionMenuId(null);
                            setActionMenuAnchor(null);
                            return;
                          }
                          setActionMenuAnchor(event.currentTarget.getBoundingClientRect());
                          setActionMenuId(emp._id);
                        }}
                        className={`rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground group-hover:opacity-100 ${actionMenuId === emp._id ? 'bg-accent text-foreground opacity-100' : 'opacity-0'}`}
                        aria-label="Actions"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                      <AnimatePresence>
                        {actionMenuId === emp._id && (
                          <ActionMenu
                            employee={emp}
                            canManage={canManageEmployee(emp)}
                            canDelete={user?.role === 'super_admin' && canManageEmployee(emp)}
                            isSelf={String(user?.id || user?._id) === String(emp._id)}
                            anchorRect={actionMenuAnchor}
                            onView={() => openDetail(emp)}
                            onEdit={() => openEdit(emp)}
                            onPromote={() => { setPromoteEmployee(emp); setActionMenuId(null); }}
                            onActivate={() => { setStatusTarget({ employee: emp, newStatus: 'active' }); setActionMenuId(null); }}
                            onDeactivate={() => { setStatusTarget({ employee: emp, newStatus: 'inactive' }); setActionMenuId(null); }}
                            onDelete={() => { setDeleteTarget(emp); setActionMenuId(null); }}
                            onClose={() => { setActionMenuId(null); setActionMenuAnchor(null); }}
                          />
                        )}
                      </AnimatePresence>
                    </div>
                  </div>
                </motion.div>
              ))}
            </div>
          </>
        )}

        {/* Pagination */}
        {!isLoading && totalPages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-border bg-muted/20">
            <p className="text-xs text-muted-foreground">
              Showing {((page - 1) * LIMIT) + 1}–{Math.min(page * LIMIT, total)} of {total}
            </p>
            <div className="flex items-center gap-1">
              <Button
                variant="secondary" size="sm"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                className="px-2"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              {[...Array(Math.min(totalPages, 5))].map((_, i) => {
                const pageNum = i + 1;
                return (
                  <button
                    key={pageNum}
                    onClick={() => setPage(pageNum)}
                    className={`h-7 w-7 rounded-md text-xs font-medium transition-colors
                      ${page === pageNum
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:bg-accent'
                      }`}
                  >
                    {pageNum}
                  </button>
                );
              })}
              {totalPages > 5 && <span className="text-muted-foreground text-xs px-1">...</span>}
              <Button
                variant="secondary" size="sm"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
                className="px-2"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      <Modal
        isOpen={formOpen}
        onClose={() => { setFormOpen(false); setEditEmployee(null); }}
        title={editEmployee ? 'Edit Employee' : 'Add New Employee'}
        size="xl"
      >
        <EmployeeForm
          initial={editEmployee}
          allowedRoles={assignableRoles}
          managers={managers}
          floorHeads={floorHeads}
          teamLeads={teamLeads}
          onSubmit={editEmployee ? handleUpdate : handleCreate}
          onClose={() => { setFormOpen(false); setEditEmployee(null); }}
          isLoading={isCreating || isUpdating}
        />
      </Modal>

      <Modal isOpen={teamViewOpen} onClose={() => setTeamViewOpen(false)} title={['manager', 'floor_head', 'team_lead'].includes(user?.role) ? 'My Team Structure' : 'Company Team Structure'} size="full">
        <TeamStructure employees={hierarchyEmployees} />
      </Modal>

      {/* Detail Panel */}
      <EmployeeDetailPanel
        employee={detailEmployee}
        isOpen={!!detailEmployee}
        onClose={closeEmployeeDetails}
        onEdit={(emp) => { openEdit(emp); closeEmployeeDetails(); }}
        onStatusChange={(emp, status) => { setStatusTarget({ employee: emp, newStatus: status }); closeEmployeeDetails(); }}
        onPromote={(emp) => { setPromoteEmployee(emp); closeEmployeeDetails(); }}
        onResetPassword={(emp) => { setResetPasswordTarget(emp); closeEmployeeDetails(); }}
        onLeaveBalance={(emp) => { setLeaveBalanceTarget(emp); closeEmployeeDetails(); }}
        canManage={canManageEmployee(detailEmployee)}
        completingProbation={isUpdating}
        onCompleteProbation={user?.role === 'hr' && canManageEmployee(detailEmployee) ? setProbationTarget : undefined}
      />

      <ConfirmDialog
        isOpen={Boolean(probationTarget)}
        title="Complete Probation"
        message={`Mark probation as completed for ${probationTarget?.fullName}?`}
        confirmLabel="Complete Probation"
        variant="primary"
        isLoading={isUpdating}
        onCancel={() => setProbationTarget(null)}
        onConfirm={async () => {
          const emp = probationTarget;
          if (!emp || isUpdating) return;
          try {
            await updateEmployee({ id: emp._id, probationStatus: 'completed' }).unwrap();
            setDetailEmployee(current => current?._id === emp._id ? { ...current, probationStatus: 'completed' } : current);
            setProbationTarget(null);
            toast.success('Probation completed.');
          } catch (error) {
            toast.error(error?.data?.error?.message || 'Could not complete probation.');
          }
        }}
        canInitializeLeaveBalance={user?.role === 'hr'}
      />

      <LeaveBalanceModal
        employee={leaveBalanceTarget}
        isOpen={Boolean(leaveBalanceTarget)}
        onClose={() => setLeaveBalanceTarget(null)}
        onSubmit={handleLeaveBalance}
        isLoading={isInitializingLeave}
      />

      <ResetPasswordModal
        employee={resetPasswordTarget}
        isOpen={Boolean(resetPasswordTarget)}
        onClose={() => setResetPasswordTarget(null)}
        onSubmit={handleResetPassword}
        isLoading={isResettingPassword}
      />

      {/* Promote Modal */}
      <PromoteEmployeeModal
        employee={promoteEmployee}
        allowedRoles={assignableRoles}
        isOpen={!!promoteEmployee}
        onClose={() => setPromoteEmployee(null)}
        onSubmit={handlePromote}
        isLoading={isPromoting}
      />

      {/* Status Change Confirm */}
      <ConfirmDialog
        isOpen={!!statusTarget}
        onCancel={() => setStatusTarget(null)}
        onConfirm={handleStatusChange}
        isLoading={isChangingStatus}
        title={statusTarget?.newStatus === 'inactive' ? 'Deactivate Employee?' : 'Activate Employee?'}
        message={
          statusTarget?.newStatus === 'inactive'
            ? `${statusTarget?.employee?.fullName} will no longer be able to log in.`
            : `${statusTarget?.employee?.fullName}'s account will be reactivated.`
        }
        confirmLabel={statusTarget?.newStatus === 'inactive' ? 'Deactivate' : 'Activate'}
        variant={statusTarget?.newStatus === 'inactive' ? 'danger' : 'primary'}
      />

      {/* Delete Confirm */}
      <ConfirmDialog
        isOpen={!!deleteTarget}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        isLoading={isDeleting}
        title="Permanently Delete Employee?"
        message={`This will permanently delete ${deleteTarget?.fullName}'s account. This action cannot be undone. Use Deactivate if their records should be preserved.`}
        confirmLabel="Delete Permanently"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function ActionMenu({ employee, canManage, canDelete, isSelf, anchorRect, onView, onEdit, onPromote, onActivate, onDeactivate, onDelete, onClose }) {
  if (!anchorRect) return null;

  const estimatedHeight = canManage && !isSelf ? 238 : canManage ? 112 : 44;
  const opensUpward = anchorRect.bottom + estimatedHeight + 12 > window.innerHeight;
  const menuStyle = {
    top: opensUpward
      ? Math.max(8, anchorRect.top - estimatedHeight - 8)
      : anchorRect.bottom + 8,
    right: Math.max(8, window.innerWidth - anchorRect.right),
  };

  return createPortal(
    <>
      <div className="fixed inset-0 z-[90]" onClick={onClose} />
      <motion.div
        initial={{ opacity: 0, scale: 0.9, y: -4 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.9, y: -4 }}
        transition={{ duration: 0.1 }}
        style={menuStyle}
        className="fixed z-[100] w-52 overflow-hidden rounded-xl border border-border bg-card py-1 text-card-foreground shadow-2xl"
      >
        <MenuItem icon={Eye} label="View Profile" onClick={onView} />
        {canManage && (
          <>
            <MenuItem icon={Edit} label="Edit" onClick={onEdit} />
            <MenuItem icon={TrendingUp} label="Promote / Transfer" onClick={onPromote} />
            {!isSelf && (
              <>
                <div className="my-1 h-px bg-border" />
                {employee.status === 'active' ? (
                  <MenuItem icon={UserX} label="Deactivate" onClick={onDeactivate} className="text-amber-600" />
                ) : (
                  <MenuItem icon={UserCheck} label="Activate" onClick={onActivate} className="text-emerald-600" />
                )}
                {canDelete && (
                  <MenuItem icon={Trash2} label="Delete Permanently" onClick={onDelete} className="text-destructive" />
                )}
              </>
            )}
          </>
        )}
      </motion.div>
    </>,
    document.body
  );
}

function MenuItem({ icon: Icon, label, onClick, className = '' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors hover:bg-accent ${className}`}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
    </button>
  );
}

function EmptyState({ hasFilters, onClear, onAdd, canManage }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-center px-4">
      <div className="h-16 w-16 rounded-full bg-primary/10 flex items-center justify-center mb-4">
        <Users className="h-8 w-8 text-primary" />
      </div>
      <h3 className="font-semibold text-lg">
        {hasFilters ? 'No employees match your filters' : 'No employees yet'}
      </h3>
      <p className="text-muted-foreground text-sm mt-1 max-w-xs">
        {hasFilters
          ? 'Try adjusting or clearing your filters to see more results.'
          : 'Add your first employee to get started.'}
      </p>
      <div className="flex gap-2 mt-4">
        {hasFilters && (
          <Button variant="secondary" size="sm" onClick={onClear}>Clear Filters</Button>
        )}
        {canManage && (
          <Button variant="primary" size="sm" onClick={onAdd} className="gap-1.5">
            <Plus className="h-4 w-4" /> Add Employee
          </Button>
        )}
      </div>
    </div>
  );
}

// Missing X import — add it
