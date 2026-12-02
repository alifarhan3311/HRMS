/**
 * features/payroll/pages/PayrollListPage.jsx
 * Full payroll management:
 *  - Employee: view own payslips + salary breakup
 *  - Admin: generate, approve, and mark paid
 *  - Payslip detail modal with full breakdown
 */
import { useEffect, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useSelector } from 'react-redux';
import {
  Wallet, Plus, CheckCircle2, CreditCard,
  RefreshCw, ChevronRight, Eye, EyeOff,
  TrendingUp, TrendingDown, Banknote, FileText, Target,
  Download, Printer, Search, Trash2,
} from 'lucide-react';
import {
  useListPayrollQuery, useGetLivePayrollQuery, useGeneratePayrollMutation,
  useBulkGeneratePayrollMutation, useClearPayrollPeriodMutation,
  useApprovePayrollMutation, useMarkPayrollPaidMutation,
  useSavePayrollAllowanceMutation,
} from '../api/payroll.api';
import { useListEmployeesQuery } from '../../employees/api/employees.api';
import { toast } from '../../../utils/toast';
import StatCard from '../../../components/ui/StatCard';
import Button from '../../../components/ui/Button';
import { Badge } from '../../../components/ui/Badge';
import { Modal, ModalFooter } from '../../../components/ui/Modal';
import { Input, Select } from '../../../components/ui/Input';
import { Avatar } from '../../../components/ui/Avatar';
import { Skeleton } from '../../../components/ui/Skeleton';
import { useFormDraft } from '../../../hooks/useFormDraft';
import SensitiveValue from '../../../components/ui/SensitiveValue';
import Pagination from '../../../components/ui/Pagination';

// ─── Constants ────────────────────────────────────────────────────────────────
const STATUS_STYLES = {
  draft:            { label: 'Draft',            variant: 'gray'   },
  approved:         { label: 'Approved',         variant: 'blue'   },
  paid:             { label: 'Paid',             variant: 'green'  },
};
const LEGACY_STATUS_STYLE = {
  pending_approval: STATUS_STYLES.draft,
  locked: STATUS_STYLES.paid,
};
const getStatusStyle = (status) => STATUS_STYLES[status] || LEGACY_STATUS_STYLE[status] || STATUS_STYLES.draft;
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function fmtPKR(v) {
  const n = Number(v);
  if (isNaN(n)) return v || '—';
  return `PKR ${n.toLocaleString()}`;
}
function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-PK', { day:'numeric', month:'short', year:'numeric' });
}

function formatPeriodLabel(month, year) {
  return `${MONTHS[Number(month) - 1] || '—'} ${year || ''}`.trim();
}

function commissionTotalFor(record) {
  return Number(record.commissionTotal ?? (record.commissionItems || []).reduce((sum, item) => sum + Number(item.amount || 0), 0));
}

const allowanceTotalFor = record => Number(record.allowanceAmount ?? record.allowances ?? (record.allowanceItems || []).reduce((sum, item) => sum + Number(item.amount || 0), 0));

function periodBasicFor(record) {
  return Number(record.periodBasicSalary ?? record.monthlySalary ?? record.basicSalary ?? 0);
}

function basicPayLabel(record) {
  return record.salaryProration?.applied ? 'Prorated Basic Salary' : 'Basic Salary';
}

export function PayrollProrationNote({ record, visible = true }) {
  const proration = record.salaryProration;
  if (!proration?.applied) return null;
  return (
    <section aria-label="Joining-month adjustment" className="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm">
      <h3 className="font-semibold">Joining-month salary adjustment</h3>
      <p className="text-xs text-muted-foreground">{proration.periodStart} to {proration.periodEnd} · {proration.eligibleDays} calendar days, including weekly offs. Salary basis: {proration.salaryDays}/{proration.basisDays} days. Pre-joining days are not absences.</p>
      <p className="flex flex-wrap items-center gap-1 font-semibold">
        <SensitiveValue value={record.monthlySalary ?? record.basicSalary} formatter={fmtPKR} visible={visible} showToggle={false} />
        <span>× {proration.salaryDays} ÷ {proration.basisDays} =</span>
        <SensitiveValue value={periodBasicFor(record)} formatter={fmtPKR} visible={visible} showToggle={false} />
      </p>
    </section>
  );
}

function commissionDescription(item) {
  return item.unit === 'percent'
    ? `${Number(item.rate || 0)}% of ${fmtPKR(item.salesAmount || 0)} sales`
    : `${Number(item.quantity || 0)} sale(s) × ${fmtPKR(item.rate || 0)} per sale`;
}

export function LivePayrollCardSalary({ employee, visible = false }) {
  return (
    <div className="mt-3 space-y-2 rounded-xl border border-primary/15 bg-primary/5 px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="text-xs font-medium text-muted-foreground">Net Payable · {formatPeriodLabel(employee.month, employee.year)}</span>
        <SensitiveValue className="text-lg font-bold text-primary" value={employee.netPayable}
          formatter={fmtPKR} visible={visible} showToggle={false} />
      </div>
      <div className="space-y-1.5 border-t border-primary/10 pt-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Monthly Salary</span>
          <SensitiveValue value={employee.monthlySalary} formatter={fmtPKR} visible={visible} showToggle={false} />
        </div>
        {employee.salaryProration?.applied && <div className="flex items-center justify-between gap-2"><span className="text-muted-foreground">Prorated Basic Pay ({employee.salaryProration.salaryDays}/{employee.salaryProration.basisDays} days)</span><SensitiveValue value={periodBasicFor(employee)} formatter={fmtPKR} visible={visible} showToggle={false} /></div>}
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Deductions</span>
          <SensitiveValue className="text-red-500" value={employee.deductions} formatter={value => `− ${fmtPKR(value)}`} visible={visible} showToggle={false} />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Commission (included)</span>
          <SensitiveValue className="font-semibold text-emerald-600" value={commissionTotalFor(employee)}
            formatter={value => `+ ${fmtPKR(value)}`} visible={visible} showToggle={false} />
        </div>
        {allowanceTotalFor(employee) > 0 && <div className="flex items-center justify-between gap-2"><span className="text-muted-foreground">Allowance (included)</span><SensitiveValue className="font-semibold text-emerald-600" value={allowanceTotalFor(employee)} formatter={value => `+ ${fmtPKR(value)}`} visible={visible} showToggle={false} /></div>}
      </div>
    </div>
  );
}

function normalizeDeductionItems(items = []) {
  const totals = new Map();
  for (const item of items) {
    const label = item.label === 'Unpaid Leave Deduction' ? 'Absence Deduction' : item.label;
    totals.set(label, (totals.get(label) || 0) + Number(item.amount || 0));
  }
  return [...totals].map(([label, amount]) => ({ label, amount }));
}

function titleCase(value) {
  return String(value || '')
    .replaceAll('_', ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function numberToWords(num) {
  if (num === 0) return 'Zero';
  const a = ['','One ','Two ','Three ','Four ', 'Five ','Six ','Seven ','Eight ','Nine ','Ten ','Eleven ','Twelve ','Thirteen ','Fourteen ','Fifteen ','Sixteen ','Seventeen ','Eighteen ','Nineteen '];
  const b = ['', '', 'Twenty','Thirty','Forty','Fifty', 'Sixty','Seventy','Eighty','Ninety'];
  if ((num = num.toString()).length > 9) return 'overflow';
  const n = ('000000000' + num).substr(-9).match(/^(\d{2})(\d{2})(\d{2})(\d{1})(\d{2})$/);
  if (!n) return;
  let str = '';
  str += (n[1] != 0) ? (a[Number(n[1])] || b[n[1][0]] + ' ' + a[n[1][1]]) + 'Crore ' : '';
  str += (n[2] != 0) ? (a[Number(n[2])] || b[n[2][0]] + ' ' + a[n[2][1]]) + 'Lakh ' : '';
  str += (n[3] != 0) ? (a[Number(n[3])] || b[n[3][0]] + ' ' + a[n[3][1]]) + 'Thousand ' : '';
  str += (n[4] != 0) ? (a[Number(n[4])] || b[n[4][0]] + ' ' + a[n[4][1]]) + 'Hundred ' : '';
  str += (n[5] != 0) ? ((str != '') ? 'and ' : '') + (a[Number(n[5])] || b[n[5][0]] + ' ' + a[n[5][1]]) : '';
  return str.trim() ? str.trim() : '';
}

export function PayrollPrintView({ payload }) {
  if (!payload) return null;
  const {
    employeeName,
    employeeCode,
    designation,
    department,
    joiningDate,
    period,
    payslipNumber,
    location,
    monthlySalary,
    month,
    year,
    earnedSalary,
    netPayable,
    deductions,
    taxNumber = '',
    salaryRows = [],
    bankName,
    accountNumber,
    accountTitle,
    paymentMode,
    attendanceSummaryRows = [],
  } = payload;

  const amount = (value) => Number(value || 0);
  const money = (value) => `PKR ${amount(value).toLocaleString('en-PK')}`;
  const earningRows = salaryRows.filter((row) => row.group !== 'deduction');
  const grossPay = amount(payload.grossSalary ?? earnedSalary ?? monthlySalary);
  const totalDeductions = amount(deductions);
  const listedDeductions = salaryRows.filter((row) => row.group === 'deduction');
  const listedDeductionTotal = listedDeductions.reduce((sum, row) => sum + amount(row.amount), 0);
  const deductionRows = listedDeductionTotal < totalDeductions
    ? [...listedDeductions, { label: 'Other deductions', amount: totalDeductions - listedDeductionTotal }]
    : listedDeductions;
  const netPay = amount(netPayable ?? (grossPay - totalDeductions));
  const daysWorked = attendanceSummaryRows.find((row) => row[0] === 'Working Days')?.[1] ?? '—';
  const fiscalYear = Number(month) >= 7
    ? `${year}-${Number(year) + 1}`
    : `${Number(year) - 1}-${year}`;
  const shortMonth = month && year ? `${MONTHS[Number(month) - 1]}-${String(year).slice(-2)}` : period || '—';
  const printDate = (date) => date
    ? new Date(date).toLocaleDateString('en-PK', { day: '2-digit', month: 'short', year: 'numeric' })
    : '—';

  return createPortal(
    <div className="payroll-print-root">
      <article className="payroll-slip">
        <header className="payroll-slip-header">
          <img src="/payroll-logo.png" alt="MH Enterprises" className="payroll-slip-logo" />
          <div className="payroll-slip-company">
            <h1>MH Enterprises</h1>
            <p>PAYROLL SLIP</p>
          </div>
          <div className="payroll-slip-period">
            <span>Pay period</span>
            <strong>{period || '—'}</strong>
          </div>
        </header>
        <h2 className="payroll-slip-title">Pay Slip for the Month of: FY {year ? fiscalYear : '—'}</h2>

        <section className="payroll-slip-employee">
          <div><span>Staff No</span><b>{employeeCode || '—'}</b></div>
          <div><span>Location</span><b>{location || '—'}</b></div>
          <div><span>Name</span><b>{employeeName || '—'}</b></div>
          <div><span>Designation</span><b>{designation || '—'}</b></div>
          <div><span>Date of Joining</span><b>{printDate(joiningDate)}</b></div>
          <div><span>Department</span><b>{department || '—'}</b></div>
          <div><span>Month</span><b>{shortMonth}</b></div>
          <div><span>Salary Slip No</span><b>{payslipNumber || '—'}</b></div>
          <div><span>Days Worked</span><b>{daysWorked}</b></div>
        </section>

        {payload.salaryProration?.applied && <p className="payroll-slip-proration">Joining-month pay: {payload.salaryProration.periodStart} to {payload.salaryProration.periodEnd} · {payload.salaryProration.salaryDays}/{payload.salaryProration.basisDays} salary days (weekly offs included).</p>}

        <section className="payroll-slip-section">
          <h3>Earnings / Allowances</h3>
          <table>
            <thead><tr><th>Description</th><th>Amount (PKR)</th></tr></thead>
            <tbody>
              {(earningRows.length ? earningRows : [{ label: 'Basic Salary', amount: monthlySalary }]).map((row, index) => (
                <tr key={`${row.label}-${index}`}><td>{row.label}</td><td>{money(row.amount)}</td></tr>
              ))}
            </tbody>
            <tfoot><tr><th>Gross Salary</th><th>{money(grossPay)}</th></tr></tfoot>
          </table>
        </section>

        <section className="payroll-slip-section">
          <h3>Deductions</h3>
          <table>
            <thead><tr><th>Description</th><th>Amount (PKR)</th></tr></thead>
            <tbody>
              {deductionRows.length ? deductionRows.map((row, index) => (
                <tr key={`${row.label}-${index}`}><td>{row.label}</td><td>{money(row.amount)}</td></tr>
              )) : <tr><td>No deductions</td><td>{money(0)}</td></tr>}
            </tbody>
            <tfoot><tr><th>Total Deductions</th><th>{money(totalDeductions)}</th></tr></tfoot>
          </table>
        </section>

        <div className="payroll-slip-net"><span>Net Salary</span><strong>{money(netPay)}</strong></div>

        <section className="payroll-slip-payment">
          <div><span>Payment mode</span><b>{paymentMode || '—'}</b></div>
          <div><span>Account #</span><b>{accountNumber || '—'}</b></div>
          <div><span>Bank</span><b>{bankName || '—'}</b></div>
          {accountTitle && <div><span>Account title</span><b>{accountTitle}</b></div>}
        </section>
        <footer className="payroll-slip-footer">
          <span>Computer-generated payslip</span>
          <span>MH Enterprises</span>
        </footer>
      </article>
    </div>,
    document.body
  );
}

// ─── Payslip Detail Modal ─────────────────────────────────────────────────────
export function PayslipDetailModal({ payslip, isOpen, onClose, onAction, onPrint, canGenerate, canApprove, isActioning, revealSensitive = false, onToggleSensitive }) {
  if (!payslip) return null;
  const emp = payslip.employeeId;
  const st = getStatusStyle(payslip.status);

  const rows = [
    { label: basicPayLabel(payslip), amount: periodBasicFor(payslip), type: 'base' },
    ...(payslip.allowanceItems||[]).map(a => ({ label: a.label, amount: a.amount, type: 'add' })),
    ...(payslip.commissionItems||[]).map(item => ({ label: item.label || `${item.name} Commission`, amount: item.amount, type: 'add' })),
    ...(payslip.bonus     ? [{ label: 'Bonus',       amount: payslip.bonus,      type: 'add' }] : []),
    ...(payslip.incentives? [{ label: 'Incentives',  amount: payslip.incentives, type: 'add' }] : []),
    ...normalizeDeductionItems(payslip.deductionItems).map(d => ({ label: d.label, amount: d.amount, type: 'deduct' })),
    ...(payslip.taxDeduction ? [{ label: 'Income Tax', amount: payslip.taxDeduction, type: 'deduct' }] : []),
  ];
  const totalDeductions = Number(payslip.deductions || 0) + Number(payslip.taxDeduction || 0);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Payslip Details" size="lg">
      <div className="px-6 py-5 space-y-5">
        {/* Employee card */}
        <div className="flex items-center gap-4 p-4 rounded-xl bg-primary/5 border border-primary/10">
          <Avatar name={emp?.fullName} size="lg" />
          <div className="flex-1 min-w-0">
            <p className="font-bold text-base">{emp?.fullName}</p>
            <p className="text-sm text-muted-foreground">{emp?.designation} · {emp?.department}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{emp?.employeeCode}</p>
          </div>
          <div className="text-right shrink-0">
            <p className="text-xs text-muted-foreground">Period</p>
            <p className="font-semibold">{MONTHS[payslip.month - 1]} {payslip.year}</p>
            <Badge variant={st.variant} className="mt-1">{st.label}</Badge>
          </div>
        </div>

        <PayrollProrationNote record={payslip} visible={revealSensitive} />

        {/* Attendance summary */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: 'Working Days', val: payslip.workingDays },
            { label: 'Present', val: payslip.presentDays, cls: 'text-emerald-600' },
            { label: 'Absent',  val: Number(payslip.absentDays || 0) + Number(payslip.unpaidLeaveDays || 0),  cls: 'text-red-500' },
            { label: 'Late',    val: payslip.lateDays,    cls: 'text-amber-500' },
            { label: 'Half Days', val: payslip.halfDays, cls: 'text-orange-500' },
            { label: 'Paid Leave', val: payslip.paidLeaveDays, cls: 'text-blue-500' },
            { label: 'Holidays', val: payslip.holidayDays, cls: 'text-violet-500' },
          ].map(({ label, val, cls }) => (
            <div key={label} className="glass-card p-3 text-center">
              <p className={`text-xl font-bold ${cls || ''}`}>{val ?? 0}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{label}</p>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: 'Per Day', value: payslip.perDaySalary },
            { label: 'Per Hour', value: payslip.perHourSalary },
            { label: 'Gross Salary', value: payslip.grossSalary, cls: 'text-emerald-600' },
            { label: 'Commission (included in gross)', value: commissionTotalFor(payslip), cls: 'text-emerald-600' },
            { label: 'Allowances (included in gross)', value: allowanceTotalFor(payslip), cls: 'text-emerald-600' },
            { label: 'Total Deductions', value: totalDeductions, cls: 'text-red-500' },
          ].map(item => (
            <div key={item.label} className="rounded-xl border border-border bg-muted/20 p-3">
              <p className="text-xs text-muted-foreground">{item.label}</p>
              <p className={`mt-1 text-sm font-bold ${item.cls || ''}`}>
                <SensitiveValue value={item.value} formatter={fmtPKR} visible={revealSensitive} showToggle={false} />
              </p>
            </div>
          ))}
        </div>

        {/* Salary breakdown table */}
        <div className="glass-card overflow-hidden">
          <div className="px-4 py-2.5 border-b border-border bg-muted/30 flex justify-between items-center">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Salary Breakdown</p>
            {onToggleSensitive && (
              <button type="button" onClick={onToggleSensitive} className="text-muted-foreground hover:text-primary transition-colors" title={revealSensitive ? "Hide salary" : "Show salary"}>
                {revealSensitive ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            )}
          </div>
          <div className="divide-y divide-border">
            {rows.map((row, i) => (
              <div key={i} className="flex items-center justify-between px-4 py-2.5">
                <div className="flex items-center gap-2">
                  {row.type === 'add'    && <TrendingUp   className="h-3.5 w-3.5 text-emerald-500" />}
                  {row.type === 'deduct' && <TrendingDown  className="h-3.5 w-3.5 text-red-500" />}
                  {row.type === 'base'   && <Banknote      className="h-3.5 w-3.5 text-primary" />}
                  <span className="text-sm">{row.label}</span>
                </div>
                <span className={`text-sm font-medium ${
                  row.type === 'add' ? 'text-emerald-600' :
                  row.type === 'deduct' ? 'text-red-500' : ''}`}>
                  {row.type === 'deduct' ? '−' : row.type === 'add' ? '+' : ''} <SensitiveValue value={row.amount} formatter={fmtPKR} visible={revealSensitive} showToggle={false} />
                </span>
              </div>
            ))}
          </div>
          <div className="space-y-2 border-t border-border bg-muted/20 px-4 py-3 text-sm">
            <div className="flex justify-between"><span>Gross Salary</span><SensitiveValue className="font-semibold text-emerald-600" value={payslip.grossSalary} formatter={fmtPKR} visible={revealSensitive} showToggle={false} /></div>
            <div className="flex justify-between"><span>Total Deductions</span><SensitiveValue className="font-semibold text-red-500" value={totalDeductions} formatter={(value) => `− ${fmtPKR(value)}`} visible={revealSensitive} showToggle={false} /></div>
          </div>
          {/* Net total */}
          <div className="flex items-center justify-between px-4 py-3 bg-primary/5 border-t-2 border-primary/20">
            <span className="font-bold">Net Salary</span>
            <SensitiveValue className="text-xl font-bold text-primary" value={payslip.netSalary} formatter={fmtPKR} visible={revealSensitive} showToggle={false} />
          </div>
        </div>

        {payslip.notes && (
          <div className="text-sm text-muted-foreground bg-muted/40 rounded-lg px-3 py-2 italic">
            {payslip.notes}
          </div>
        )}

        {/* Action buttons */}
        {(canGenerate || canApprove) && (
          <div className="flex gap-2 flex-wrap">
            {canApprove && ['draft', 'pending_approval'].includes(payslip.status) && (
              <Button variant="primary" size="sm" className="gap-1.5 bg-emerald-600 hover:bg-emerald-700"
                onClick={() => onAction('approve', payslip._id)} disabled={isActioning}>
                <CheckCircle2 className="h-4 w-4" /> Approve
              </Button>
            )}
            {canGenerate && payslip.status === 'approved' && (
              <Button variant="primary" size="sm" className="gap-1.5"
                onClick={() => onAction('paid', payslip._id)} disabled={isActioning}>
                <CreditCard className="h-4 w-4" /> Mark as Paid
              </Button>
            )}
            <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => onPrint?.(payslip)}>
              <Printer className="h-4 w-4" /> PDF / Print
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function MonthlyAllowanceEditor({ employee }) {
  const [amount, setAmount] = useState(String(employee.allowanceAmount || 0));
  const [saveAllowance, { isLoading: saving }] = useSavePayrollAllowanceMutation();
  useEffect(() => { setAmount(String(employee.allowanceAmount || 0)); }, [employee.allowanceAmount]);
  const locked = !!employee.allowanceLocked;
  async function save(value) {
    const parsed = Number(value);
    if (value === '' || !Number.isFinite(parsed) || parsed < 0 || parsed > 100000000 || Math.abs(parsed * 100 - Math.round(parsed * 100)) > 0.000001) {
      return toast.error('Enter a non-negative amount with up to two decimal places.');
    }
    try {
      await saveAllowance({ employeeId: employee.employeeId, month: Number(employee.month), year: Number(employee.year), amount: parsed }).unwrap();
      setAmount(String(parsed));
      toast.success(parsed === 0 ? 'Allowance removed for this month.' : 'Allowance saved for this month.');
    } catch (error) {
      toast.error(error?.data?.error?.message || 'Unable to save allowance.');
    }
  }
  return <section aria-label="Manage monthly allowance" className="rounded-xl border border-primary/20 bg-primary/5 p-4">
    <h3 className="text-sm font-semibold">Allowance · {formatPeriodLabel(employee.month, employee.year)}</h3>
    <p className="mt-1 text-xs text-muted-foreground">HR only · Optional extra pay for this month. No automatic rules.</p>
    {locked ? <p className="mt-3 text-sm text-amber-600">Read-only: this employee’s payroll is {employee.allowancePayrollStatus?.replaceAll('_', ' ')}. Clear that payroll before changing the allowance.</p>
      : <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm"><span>Allowance amount (PKR)</span><input aria-label="Allowance amount (PKR)" className="w-48 rounded-lg border border-border bg-background px-3 py-2 outline-none focus:border-primary" type="number" min="0" max="100000000" step="0.01" value={amount} disabled={saving} onChange={event => setAmount(event.target.value)} /></label>
        <Button size="sm" loading={saving} disabled={amount === '' || Number(amount) === Number(employee.allowanceAmount || 0)} onClick={() => save(amount)}>Save Allowance</Button>
        {Number(employee.allowanceAmount) > 0 && <Button size="sm" variant="outline" disabled={saving} onClick={() => save(0)}>Remove</Button>}
      </div>}
  </section>;
}

export function LivePayrollDetailModal({ employee, isOpen, onClose, onPrint, canEditAllowance = false }) {
  if (!employee) return null;
  const monthlyMode = employee.monthlyTargetHours != null;
  const commissionTotal = commissionTotalFor(employee);
  const attendance = [
    ['Present', employee.present, 'text-emerald-600'],
    ['Absent', Number(employee.absent || 0) + Number(employee.unpaidLeave || 0), 'text-red-500'],
    ['Half Days', employee.halfDay, 'text-orange-500'],
    ['Paid Leave', employee.paidLeave, 'text-blue-500'],
    ['Sandwich Leave', employee.sandwichLeave, 'text-red-600'],
    ['Late', employee.late, 'text-amber-500'],
    ['Holidays', employee.holiday, 'text-violet-500'],
    ['Working Days', employee.workingDays, ''],
  ];
  const deductions = [
    ['Absence deduction', employee.absenceDeduction],
    ['Half-day deduction', employee.halfDayDeduction],
    ['Sandwich leave deduction', employee.unpaidLeaveDeduction],
    ['Late deduction', employee.lateDeduction],
    ['Fines', employee.totalFines],
  ];

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Live Payroll Details" size="lg">
      <div className="space-y-5 px-4 py-5 sm:px-6">
        <div className="flex items-center gap-4 rounded-2xl border border-primary/15 bg-primary/5 p-4">
          <Avatar name={employee.employeeName} size="lg" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-bold">{employee.employeeName}</p>
            <p className="truncate text-sm text-muted-foreground">{employee.designation || 'Employee'} · {employee.department || 'No department'}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{employee.employeeCode}</p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-xs text-muted-foreground">Payroll period</p>
            <p className="font-semibold">{MONTHS[Number(employee.month) - 1]} {employee.year}</p>
          </div>
          </div>

        <PayrollProrationNote record={employee} />

        {canEditAllowance && ['callcenter', 'callcentre'].includes(String(employee.department || '').toLowerCase().replace(/[^a-z]/g, '')) && <MonthlyAllowanceEditor key={`${employee.employeeId}-${employee.year}-${employee.month}`} employee={employee} />}

        {monthlyMode && (
          <section className="rounded-2xl border border-primary/15 bg-primary/5 p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Monthly target</p>
                <p className="mt-1 text-2xl font-bold text-primary">{employee.monthlyCompletionPercentage ?? 0}%</p>
              </div>
              <Target className="h-5 w-5 text-primary" />
            </div>
            <div className="mt-3 h-2 rounded-full bg-background/70">
              <div
                className="h-2 rounded-full bg-primary"
                style={{ width: `${Math.min(100, employee.monthlyCompletionPercentage || 0)}%` }}
              />
            </div>
            <div className="mt-3 grid gap-2 text-sm sm:grid-cols-4">
              <div className="rounded-xl bg-background/70 p-3">
                <p className="text-xs text-muted-foreground">Target</p>
                <p className="mt-1 font-semibold">{employee.monthlyTargetHours}h</p>
              </div>
              <div className="rounded-xl bg-background/70 p-3">
                <p className="text-xs text-muted-foreground">Completed</p>
                <p className="mt-1 font-semibold text-emerald-600">{employee.monthlyCompletedHours}h</p>
              </div>
              <div className="rounded-xl bg-background/70 p-3">
                <p className="text-xs text-muted-foreground">Remaining</p>
                <p className="mt-1 font-semibold text-primary">{employee.monthlyRemainingHours}h</p>
              </div>
              <div className="rounded-xl bg-background/70 p-3">
                <p className="text-xs text-muted-foreground">Status</p>
                <p className="mt-1 font-semibold">{employee.monthlyStatus?.replaceAll('_', ' ') || '—'}</p>
              </div>
            </div>
          </section>
        )}

        <section>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Salary summary</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[
              { label: 'Monthly Salary', value: employee.monthlySalary, formatter: fmtPKR },
              ...(employee.salaryProration?.applied ? [{ label: 'Prorated Basic Salary', value: periodBasicFor(employee), formatter: fmtPKR }] : []),
              { label: 'Daily Salary', value: employee.dailySalary, formatter: fmtPKR },
              { label: 'Earned So Far', value: employee.earnedSalary, formatter: fmtPKR, color: 'text-emerald-600' },
              { label: 'Commission', value: commissionTotal, formatter: (value) => `+ ${fmtPKR(value)}`, color: 'text-emerald-600' },
              { label: 'Allowance', value: allowanceTotalFor(employee), formatter: (value) => `+ ${fmtPKR(value)}`, color: 'text-emerald-600' },
              { label: 'Total Deductions', value: employee.deductions, formatter: (value) => `− ${fmtPKR(value)}`, color: 'text-red-500' },
              { label: 'Projected Net Payable', value: employee.netPayable, formatter: fmtPKR, color: 'text-primary' },
              ...(monthlyMode
                ? [
                  { label: 'Shortfall Hours', value: employee.monthlyShortHours ?? 0, formatter: (value) => `${Number(value || 0).toFixed(2)}h`, color: 'text-orange-500' },
                  { label: 'Monthly Deduction', value: employee.monthlyAttendanceDeduction ?? 0, formatter: (value) => `− ${fmtPKR(value)}`, color: 'text-red-500' },
                ]
                : []),
            ].map((item) => (
              <div key={item.label} className="rounded-xl border border-border bg-muted/20 p-4">
                <p className="text-xs text-muted-foreground">{item.label}</p>
                <p className={`mt-1 text-lg font-bold ${item.color || ''}`}>{item.formatter(item.value)}</p>
              </div>
            ))}
          </div>
          {(commissionTotal > 0 || allowanceTotalFor(employee) > 0) && <p className="mt-2 text-xs text-muted-foreground">Earned So Far and Projected Net Payable already include commission and allowance. They are not added a second time.</p>}
          {!monthlyMode && <div className="mt-3 rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-3 text-sm">
            <p className="font-semibold text-amber-600">3 Lates = 1 Full-Day Salary Deduction</p>
            <p className="mt-1 text-muted-foreground">
              {employee.late ?? 0} total late(s) · {employee.waivedLate ?? 0} covered by approved paid leave · {employee.lateDeductionDays ?? 0} deduction day(s) · {employee.unusedLates ?? 0} unused late(s)
            </p>
          </div>}
        </section>

        <section aria-label="Commission breakdown" className="overflow-hidden rounded-xl border border-emerald-500/20">
          <div className="border-b border-border bg-emerald-500/5 px-4 py-3">
            <h3 className="text-sm font-semibold">Commission breakdown · {formatPeriodLabel(employee.month, employee.year)}</h3>
          </div>
          <div className="divide-y divide-border">
            {(employee.commissionItems || []).map((item, index) => (
              <div key={`${item.label || item.name}-${index}`} className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                <div><p className="font-medium">{item.label || `${item.name} Commission`}</p><p className="mt-1 text-xs text-muted-foreground">{commissionDescription(item)}</p></div>
                <span className="shrink-0 font-semibold text-emerald-600">+ {fmtPKR(item.amount)}</span>
              </div>
            ))}
            {!(employee.commissionItems || []).length && <p className="px-4 py-3 text-sm text-muted-foreground">{commissionTotal > 0 ? 'Commission included in this payroll period.' : 'No commission recorded for this payroll period.'}</p>}
            <div className="flex justify-between gap-4 bg-emerald-500/5 px-4 py-3 text-sm font-semibold"><span>Total Commission</span><span className="text-emerald-600">+ {fmtPKR(commissionTotal)}</span></div>
          </div>
        </section>

        <section aria-label="Net salary calculation" className="space-y-2 rounded-xl border border-border bg-muted/20 px-4 py-3 text-sm">
          <h3 className="mb-3 font-semibold">How your net salary is calculated</h3>
          <div className="flex justify-between gap-4"><span>Monthly Salary</span><span>{fmtPKR(employee.monthlySalary)}</span></div>
          {employee.salaryProration?.applied && <div className="flex justify-between gap-4"><span>Prorated Basic Salary ({employee.salaryProration.salaryDays}/{employee.salaryProration.basisDays} days)</span><span>{fmtPKR(periodBasicFor(employee))}</span></div>}
          <div className="flex justify-between gap-4"><span>Total Deductions</span><span className="text-red-500">− {fmtPKR(employee.deductions)}</span></div>
          <div className="flex justify-between gap-4"><span>Salary after deductions</span><span>{fmtPKR(periodBasicFor(employee) - Number(employee.deductions || 0))}</span></div>
          <div className="flex justify-between gap-4"><span>Commission</span><span className="text-emerald-600">+ {fmtPKR(commissionTotal)}</span></div>
          <div className="flex justify-between gap-4"><span>Allowance</span><span className="text-emerald-600">+ {fmtPKR(allowanceTotalFor(employee))}</span></div>
          <div className="flex justify-between gap-4 border-t border-border pt-2 font-bold"><span>Projected Net Payable</span><span className="text-primary">{fmtPKR(employee.netPayable)}</span></div>
        </section>

        <section>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Attendance calculation</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {attendance.map(([label, value, color]) => (
              <div key={label} className="rounded-xl border border-border bg-background p-3 text-center">
                <p className={`text-xl font-bold ${color}`}>{value ?? 0}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{label}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="overflow-hidden rounded-xl border border-border">
          <div className="border-b border-border bg-muted/30 px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Deduction breakdown</p>
          </div>
          <div className="divide-y divide-border">
            {deductions.map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                <span>{label}</span>
                <span className="font-semibold text-red-500">− {fmtPKR(value || 0)}</span>
              </div>
            ))}
            <div className="flex items-center justify-between gap-4 bg-primary/5 px-4 py-4">
              <span className="font-bold">Projected payable salary</span>
              <span className="text-xl font-bold text-primary">{fmtPKR(employee.netPayable)}</span>
            </div>
          </div>
        </section>
        <div className="flex justify-end">
          <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => onPrint?.(employee)}>
            <Printer className="h-4 w-4" /> PDF / Print
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ─── Generate Payslip Form ────────────────────────────────────────────────────
function GenerateForm({ onSubmit, onClose, isLoading, draftKey, employees, period }) {
  const now = new Date();
  
  const uniqueDepartments = useMemo(() => {
    const deps = new Set(employees.map(r => r.department).filter(Boolean));
    return Array.from(deps).sort();
  }, [employees]);

  const [form, setForm, clearDraft] = useFormDraft(draftKey, {
    employeeId: '',
    month: Number(period?.month) || now.getMonth() + 1,
    year: Number(period?.year) || now.getFullYear(),
    bonus: '', incentives: '',
    loanDeduction: '', advanceSalary: '', notes: '',
    allowanceItems: [{ label: 'House Rent', amount: '' }, { label: 'Transport', amount: '' }],
  });
  function set(k, v) { setForm(p => ({ ...p, [k]: v })); }
  function setAllowance(i, k, v) {
    setForm(p => {
      const items = [...p.allowanceItems];
      items[i] = { ...items[i], [k]: v };
      return { ...p, allowanceItems: items };
    });
  }
  function addAllowance() { setForm(p => ({ ...p, allowanceItems: [...p.allowanceItems, { label: '', amount: '' }] })); }
  function removeAllowance(i) { setForm(p => ({ ...p, allowanceItems: p.allowanceItems.filter((_, idx) => idx !== i) })); }

  async function handleSubmit(e) {
    e.preventDefault();
    if (isLoading) return;
    if (!form.employeeId) { toast.error('Please select an employee'); return; }
    const saved = await onSubmit({
      ...form,
      approveImmediately: e.nativeEvent.submitter?.value !== 'draft',
      month: Number(form.month),
      year: Number(form.year),
      bonus: Number(form.bonus) || 0,
      incentives: Number(form.incentives) || 0,
      loanDeduction: Number(form.loanDeduction) || 0,
      advanceSalary: Number(form.advanceSalary) || 0,
      allowanceItems: form.allowanceItems
        .filter(a => a.label && a.amount)
        .map(a => ({ label: a.label, amount: Number(a.amount) })),
    });
    if (saved !== false) clearDraft();
  }

  return (
    <form onSubmit={handleSubmit}>
      <div className="px-6 py-5 space-y-4 max-h-[65vh] overflow-y-auto">
        <p className="rounded-lg bg-primary/10 p-3 text-sm">Select employees and a month, then Generate &amp; Approve. Mark Paid separately after payment. Use Save Draft only if you want to review first.</p>
        <Select label="Employee" required value={form.employeeId} onChange={(e) => set('employeeId', e.target.value)}>
          <option value="">Select employee</option>
          <option value="ALL" className="font-bold text-primary">✅ Bulk Generate All Employees</option>
          {uniqueDepartments.map(dep => (
            <option key={`BULK_${dep}`} value={`BULK_${dep}`} className="font-bold text-emerald-600">
              ✅ Bulk Generate {dep.charAt(0).toUpperCase() + dep.slice(1)}
            </option>
          ))}
          {employees.map(employee => (
            <option key={employee._id} value={employee._id}>
              {employee.fullName} · {employee.employeeCode} · {employee.department}
            </option>
          ))}
        </Select>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Select label="Month" value={form.month} onChange={(e) => set('month', e.target.value)}>
            {MONTHS.map((m, i) => <option key={i} value={i+1}>{m}</option>)}
          </Select>
          <Input label="Year" type="number" required min="2000" max="2100" value={form.year} onChange={(e) => set('year', e.target.value)} />
        </div>

        {String(form.employeeId) !== 'ALL' && !String(form.employeeId).startsWith('BULK_') && (
          <details className="rounded-lg border border-border p-3" open={Boolean(form.bonus || form.incentives || form.loanDeduction || form.advanceSalary || form.notes || form.allowanceItems.some(a => a.amount)) || undefined}>
            <summary className="cursor-pointer text-sm font-medium">Optional adjustments — allowances, bonus &amp; deductions</summary>
            <div className="mt-4 space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium">Allowances</label>
                <button type="button" onClick={addAllowance}
                  className="text-xs text-primary hover:underline">+ Add</button>
              </div>
              {form.allowanceItems.map((a, i) => (
                <div key={i} className="flex gap-2">
                  <Input placeholder="Label (e.g. House Rent)" value={a.label}
                    onChange={(e) => setAllowance(i, 'label', e.target.value)} />
                  <Input placeholder="Amount" type="number" sensitive value={a.amount}
                    onChange={(e) => setAllowance(i, 'amount', e.target.value)} className="w-32" />
                  <button type="button" onClick={() => removeAllowance(i)}
                    className="text-muted-foreground hover:text-destructive text-xs px-1">✕</button>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input label="Bonus (PKR)" type="number" sensitive placeholder="0" value={form.bonus} onChange={(e) => set('bonus', e.target.value)} />
              <Input label="Incentives (PKR)" type="number" sensitive placeholder="0" value={form.incentives} onChange={(e) => set('incentives', e.target.value)} />
              <Input label="Loan Deduction (PKR)" type="number" sensitive placeholder="0" value={form.loanDeduction} onChange={(e) => set('loanDeduction', e.target.value)} />
              <Input label="Advance Salary (PKR)" type="number" sensitive placeholder="0" value={form.advanceSalary} onChange={(e) => set('advanceSalary', e.target.value)} />
            </div>
            <Input label="Notes" placeholder="Optional notes..." value={form.notes} onChange={(e) => set('notes', e.target.value)} />
            </div>
          </details>
        )}
        
        {(String(form.employeeId) === 'ALL' || String(form.employeeId).startsWith('BULK_')) && (
          <div className="p-4 bg-primary/10 text-primary rounded-lg text-sm font-medium">
            Generates payroll for the selected group using saved salary, attendance and fines. Existing payslips are skipped, not overwritten. For custom allowances or deductions, select an individual employee.
          </div>
        )}
      </div>
      <ModalFooter>
        <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={isLoading}>Cancel</Button>
        <Button type="submit" name="generationAction" value="approve" variant="primary" size="sm" disabled={isLoading} className="gap-1.5">
          <CheckCircle2 className="h-4 w-4" /> {isLoading ? 'Generating...' : 'Generate & Approve'}
        </Button>
        <Button type="submit" name="generationAction" value="draft" variant="secondary" size="sm" disabled={isLoading}>Save Draft</Button>
      </ModalFooter>
    </form>
  );
}

export function ClearPayrollDialog({ period, isLoading, onClear, onClose }) {
  const [confirmation, setConfirmation] = useState('');
  if (!period) return null;
  const expected = `CLEAR ${period.year}-${String(period.month).padStart(2, '0')}`;
  return (
    <Modal isOpen onClose={() => !isLoading && onClose()} title={`Clear payroll · ${formatPeriodLabel(period.month, period.year)}`} size="md">
      <form onSubmit={event => {
        event.preventDefault();
        if (!isLoading && confirmation === expected) onClear({ ...period, confirmation });
      }}>
        <div className="space-y-4 px-6 py-5 text-sm">
          <p className="rounded-xl border border-destructive/20 bg-destructive/5 p-3">
            Clear all generated payslips for <strong>{formatPeriodLabel(period.month, period.year)}</strong>, for all employees and all statuses (including approved and paid), regardless of the current page or status filter.
          </p>
          <p className="text-muted-foreground">A recovery copy is archived before removal. Attendance, employee salaries, commissions and other months will not change. HR/Admin can generate this month again afterwards.</p>
          <label className="block space-y-2">
            <span>Type <strong>{expected}</strong> to confirm.</span>
            <input aria-label="Payroll clear confirmation" autoComplete="off" required disabled={isLoading}
              value={confirmation} onChange={event => setConfirmation(event.target.value)}
              className="w-full rounded-xl border border-border bg-background px-3 py-2.5 outline-none focus:border-destructive"
              placeholder={expected} />
          </label>
        </div>
        <ModalFooter>
          <Button type="button" variant="secondary" disabled={isLoading} onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" disabled={isLoading || confirmation !== expected}>
            <Trash2 className="h-4 w-4" /> {isLoading ? 'Clearing…' : 'Clear this month'}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────
export default function PayrollListPage() {
  const { user } = useSelector((s) => s.auth);
  const canGenerate = ['admin', 'super_admin', 'hr'].includes(user?.role);
  const canApprove = ['admin', 'super_admin', 'hr'].includes(user?.role);
  const canViewTeamPayroll = canGenerate || canApprove;
  const canClearPayroll = ['hr', 'admin'].includes(user?.role);
  const now = new Date();

  const [generateOpen, setGenerateOpen] = useState(false);
  const [detailPayslip, setDetailPayslip] = useState(null);
  const [livePayrollEmployee, setLivePayrollEmployee] = useState(null);
  const [printPayload, setPrintPayload] = useState(null);
  const [salaryVisible, setSalaryVisible] = useState(false);
  const [liveSearch, setLiveSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [filters, setFilters] = useState({ month: String(now.getMonth() + 1), year: String(now.getFullYear()), status: '' });
  const [clearTarget, setClearTarget] = useState(null);

  const { currentData: data, isLoading, isFetching, refetch } = useListPayrollQuery({ page, limit: pageSize, sort: '-year -month -createdAt -_id', ...filters });
  const { currentData: liveData, isFetching: liveFetching, refetch: refetchLive, error: liveError } = useGetLivePayrollQuery({
    month: Number(filters.month),
    year: Number(filters.year),
  });
  const liveLoading = !liveData && liveFetching;
  const { data: employeesData } = useListEmployeesQuery(
    { page: 1, limit: 100, status: 'active' },
    { skip: !canGenerate }
  );
  const [generatePayroll, { isLoading: generating }] = useGeneratePayrollMutation();
  const [bulkGeneratePayroll, { isLoading: bulkGenerating }] = useBulkGeneratePayrollMutation();
  const [approvePayroll,  { isLoading: approving }]   = useApprovePayrollMutation();
  const [markPaid,        { isLoading: paying }]      = useMarkPayrollPaidMutation();
  const [clearPayrollPeriod, { isLoading: clearing }] = useClearPayrollPeriodMutation();

  const isActioning = approving || paying;

  const [selectedDepartment, setSelectedDepartment] = useState('');

  function changePeriod(field, value) {
    setFilters(previous => ({ ...previous, [field]: value }));
    setPage(1);
    setLivePayrollEmployee(null);
    setDetailPayslip(null);
    setPrintPayload(null);
  }

  const payslips   = data?.items || [];
  const total      = data?.total || 0;
  const totalPages = data?.totalPages || 1;
  useEffect(() => {
    // Status changes can remove the last item from a filtered page.
    if (data && page > totalPages) setPage(totalPages);
  }, [data, page, totalPages]);
  const employees = employeesData?.items || [];
  const liveRows = liveData?.items || [];
  
  const uniqueDepartments = useMemo(() => {
    const deps = new Set(liveRows.map(r => r.department).filter(Boolean));
    return Array.from(deps).sort();
  }, [liveRows]);

  const normalizedLiveSearch = liveSearch.trim().toLowerCase();
  const visibleLiveRows = liveRows.filter(row => {
    if (selectedDepartment && row.department !== selectedDepartment) return false;
    if (!normalizedLiveSearch) return true;
    return [
      row.employeeName,
      row.employeeCode,
      row.designation,
      row.department,
    ].some(value => String(value || '').toLowerCase().includes(normalizedLiveSearch));
  });

  function exportLiveCsv() {
    if (!liveRows.length) return toast.error('No live payroll data to export');
    const headers = ['Employee','Code','Monthly Salary','Period Basic Pay','Salary Days (30-day basis)','Daily Salary','Earned Salary (incl. commission and allowance)','Commission','Allowance','Present','Absent','Half Days','Paid Leave','Sandwich Leave','Late','Deductions','Net Payable'];
    const rows = liveRows.map(row => [
      row.employeeName, row.employeeCode, row.monthlySalary, periodBasicFor(row), row.salaryProration?.salaryDays ?? 30, row.dailySalary, row.earnedSalary, commissionTotalFor(row), allowanceTotalFor(row), row.present,
      Number(row.absent || 0) + Number(row.unpaidLeave || 0), row.halfDay, row.paidLeave, row.sandwichLeave, row.late, row.deductions, row.netPayable,
    ]);
    const csv = [headers, ...rows].map(row => row.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `payroll-${liveData.month}-${liveData.year}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  // Stats
  const stats = {
    draft:    payslips.filter(p => ['draft', 'pending_approval'].includes(p.status)).length,
    approved: payslips.filter(p => p.status === 'approved').length,
    paid:     payslips.filter(p => ['paid', 'locked'].includes(p.status)).length,
  };

  async function handleClearPayroll(payload) {
    if (!canClearPayroll || clearing) return;
    try {
      const response = await clearPayrollPeriod(payload).unwrap();
      const result = response.data;
      toast.success(result.clearedCount
        ? `${result.clearedCount} payslip(s) cleared for ${formatPeriodLabel(result.month, result.year)}. You can generate this month again.`
        : 'No saved payslips found for this month.');
      setClearTarget(null);
      setDetailPayslip(null);
      setLivePayrollEmployee(null);
      setPrintPayload(null);
      setFilters(previous => ({ ...previous, status: '' }));
      setPage(1);
    } catch (error) {
      toast.error(error?.data?.error?.message || 'Could not clear payroll. Please refresh and try again.');
    }
  }

  async function handleGenerate(payload) {
    if (String(payload.employeeId) === 'ALL' || String(payload.employeeId).startsWith('BULK_')) {
      try {
        const bulkPayload = { month: payload.month, year: payload.year, approveImmediately: payload.approveImmediately };
        if (String(payload.employeeId).startsWith('BULK_')) {
          bulkPayload.department = payload.employeeId.replace('BULK_', '');
        }
        const res = await bulkGeneratePayroll(bulkPayload).unwrap();
        const result = res.data || {};
        const message = `${result.generatedCount || 0} ${payload.approveImmediately ? 'generated & approved' : 'drafts saved'} · ${result.skippedCount || 0} already exist · ${result.failedCount || 0} failed`;
        if (result.failedCount) toast.error(`${message}. ${result.failures?.map(item => `${item.name}: ${item.reason}`).join('; ') || ''}`);
        else toast.success(message);
        if (result.notificationWarningCount) toast.error(`${result.notificationWarningCount} payslip(s) saved, but employee notifications could not be delivered.`);
        setFilters(previous => ({ ...previous, month: String(payload.month), year: String(payload.year), status: payload.approveImmediately ? 'approved' : 'draft' }));
        setPage(1);
        setGenerateOpen(false);
        return true;
      } catch (err) {
        toast.error(err?.data?.error?.message || 'Failed to bulk generate payslips');
        return false;
      }
    }

    try {
      const result = await generatePayroll(payload).unwrap();
      toast.success(payload.approveImmediately ? 'Payslip generated & approved. Mark Paid after payment.' : 'Draft saved');
      if (result.data?.notificationWarning) toast.error('Payslip saved, but the employee notification could not be delivered.');
      setFilters(previous => ({ ...previous, month: String(payload.month), year: String(payload.year), status: payload.approveImmediately ? 'approved' : 'draft' }));
      setPage(1);
      setGenerateOpen(false);
      return true;
    }
    catch (err) { toast.error(err?.data?.error?.message || 'Failed to generate payslip'); return false; }
  }

  async function handleAction(action, id) {
    const mutations = { approve: approvePayroll, paid: markPaid };
    const labels    = { approve: 'Approved', paid: 'Marked as Paid' };
    try {
      await mutations[action](id).unwrap();
      toast.success(`Payslip ${labels[action]}`);
      setDetailPayslip(null);
    } catch (err) { toast.error(err?.data?.error?.message || `Failed to ${action}`); }
  }

  function handlePrint(source) {
    if (!source) return;
    const isLive = Boolean(source.employeeName);
    const payload = isLive
      ? {
        type: 'live',
        employeeName: source.employeeName,
        employeeCode: source.employeeCode,
        designation: source.designation,
        department: source.department,
        joiningDate: source.joiningDate,
        location: source.location,
        period: formatPeriodLabel(source.month, source.year),
        month: source.month,
        year: source.year,
        payslipNumber: source.payslipNumber,
        bankName: source.bankName,
        accountNumber: source.accountNumber,
        accountTitle: source.accountTitle,
        paymentMode: source.paymentMode,
        monthlySalary: source.monthlySalary,
        salaryProration: source.salaryProration,
        dailySalary: source.dailySalary,
        earnedSalary: source.earnedSalary,
        grossSalary: periodBasicFor(source) + commissionTotalFor(source) + allowanceTotalFor(source),
        netPayable: source.netPayable,
        deductions: source.deductions,
        salaryRows: [
          { label: basicPayLabel(source), amount: periodBasicFor(source), group: 'earning' },
          ...(source.commissionItems || []).map((item) => ({ label: item.label || `${item.name} Commission`, amount: item.amount, group: 'earning' })),
          ...(!(source.commissionItems || []).length && commissionTotalFor(source) > 0 ? [{ label: 'Commission', amount: commissionTotalFor(source), group: 'earning' }] : []),
          ...(allowanceTotalFor(source) > 0 ? [{ label: 'Allowance (HR)', amount: allowanceTotalFor(source), group: 'earning' }] : []),
          ...((source.attendanceRows || []).map((row) => ({ ...row, group: 'deduction' }))),
        ],
        monthlyTargetHours: source.monthlyTargetHours,
        monthlyCompletedHours: source.monthlyCompletedHours,
        monthlyRemainingHours: source.monthlyRemainingHours,
        monthlyShortHours: source.monthlyShortHours,
        monthlyCompletionPercentage: source.monthlyCompletionPercentage,
        monthlyStatus: source.monthlyStatus,
        monthlyStatusLabel: source.monthlyStatus
          ? String(source.monthlyStatus).replaceAll('_', ' ')
            .replace(/\b\w/g, (char) => char.toUpperCase())
          : 'Processed',
        attendanceRows: [
          { label: 'Absence Deduction', amount: source.absenceDeduction, negative: true },
          { label: 'Half Day Deduction', amount: source.halfDayDeduction, negative: true },
          { label: 'Sandwich Leave Deduction', amount: source.unpaidLeaveDeduction, negative: true },
          { label: 'Late Deduction', amount: source.lateDeduction, negative: true },
        ],
        attendanceSummaryRows: [
          ['Present', source.present ?? 0, 'text-emerald-600'],
          ['Absent', source.absent ?? 0, 'text-red-500'],
          ['Late', source.late ?? 0, 'text-amber-500'],
          ['Half Days', source.halfDay ?? 0, 'text-orange-500'],
        ],
      }
      : {
        type: 'payslip',
        employeeName: source.employeeId?.fullName,
        employeeCode: source.employeeId?.employeeCode,
        designation: source.employeeId?.designation,
        department: source.employeeId?.department,
        joiningDate: source.employeeId?.joiningDate,
        location: source.employeeId?.location,
        period: formatPeriodLabel(source.month, source.year),
        month: source.month,
        year: source.year,
        payslipNumber: source.payslipNumber || source._id?.slice(-8)?.toUpperCase(),
        bankName: source.employeeId?.salaryBankName || source.employeeId?.bankName,
        accountNumber: source.employeeId?.salaryAccountNumber,
        accountTitle: source.employeeId?.salaryAccountTitle,
        paymentMode: source.employeeId?.salaryPaymentMethod,
        monthlySalary: source.basicSalary,
        salaryProration: source.salaryProration,
        dailySalary: source.perDaySalary,
        earnedSalary: source.grossSalary,
        netPayable: source.netSalary,
        deductions: Number(source.deductions || 0) + Number(source.taxDeduction || 0),
        salaryRows: [
          { label: basicPayLabel(source), amount: periodBasicFor(source), group: 'earning' },
          ...(source.allowanceItems || []).map((item) => ({ label: item.label, amount: item.amount, group: 'earning' })),
          ...(source.commissionItems || []).map((item) => ({ label: item.label || `${item.name} Commission`, amount: item.amount, group: 'earning' })),
          ...(source.bonus ? [{ label: 'Bonus', amount: source.bonus, group: 'earning' }] : []),
          ...(source.incentives ? [{ label: 'Incentives', amount: source.incentives, group: 'earning' }] : []),
          ...normalizeDeductionItems(source.deductionItems).map((item) => ({ label: item.label, amount: item.amount, group: 'deduction' })),
          ...(source.taxDeduction ? [{ label: 'Income Tax', amount: source.taxDeduction, group: 'deduction' }] : []),
        ],
        attendanceSummaryRows: [
          ['Working Days', source.workingDays ?? 0, 'text-slate-900'],
          ['Present', source.presentDays ?? 0, 'text-emerald-600'],
          ['Absent', Number(source.absentDays || 0) + Number(source.unpaidLeaveDays || 0), 'text-red-500'],
          ['Late', source.lateDays ?? 0, 'text-amber-500'],
        ],
      };

    setPrintPayload(payload);
  }

  useEffect(() => {
    if (!printPayload) return undefined;
    let cancelled = false;
    const printWhenReady = async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.querySelectorAll('.payroll-print-root img')).map(
        (img) => img.decode().catch(() => undefined)
      ));
      if (!cancelled) window.print();
    };
    const frame = requestAnimationFrame(printWhenReady);
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [printPayload]);

  useEffect(() => {
    const handleAfterPrint = () => setPrintPayload(null);
    window.addEventListener('afterprint', handleAfterPrint);
    return () => window.removeEventListener('afterprint', handleAfterPrint);
  }, []);

  return (
    <>
      <div className="space-y-6 print:hidden">
        {/* Header */}
        <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}
          className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Payroll</h1>
            <p className="text-sm text-muted-foreground mt-0.5">Manage salary, payslips and disbursements</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" className="gap-1.5"
              onClick={() => { refetch(); refetchLive(); }} disabled={isFetching || liveFetching}>
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching || liveFetching ? 'animate-spin' : ''}`} />
            </Button>
            <Button variant="secondary" size="sm" className="gap-1.5" onClick={exportLiveCsv} disabled={!liveData || liveFetching}>
              <Download className="h-3.5 w-3.5" /> Excel
            </Button>
            <Button variant="secondary" size="sm" className="gap-1.5" disabled={isFetching || liveFetching} onClick={() => {
              if (detailPayslip) return handlePrint(detailPayslip);
              if (livePayrollEmployee) return handlePrint(liveRows.find(row => row.employeeId === livePayrollEmployee.employeeId) || livePayrollEmployee);
              if (visibleLiveRows.length > 0) return handlePrint(visibleLiveRows[0]);
              if (payslips.length > 0) return handlePrint(payslips[0]);
              toast.info('No payroll record available to print.');
            }}>
              <Printer className="h-3.5 w-3.5" /> PDF / Print
            </Button>
            {canGenerate && (
              <Button variant="primary" size="sm" className="gap-1.5" onClick={() => setGenerateOpen(true)}>
                <Plus className="h-4 w-4" /> Generate Payslip
              </Button>
            )}
            {canClearPayroll && (
              <Button variant="danger" size="sm" className="gap-1.5" disabled={generating || bulkGenerating || clearing}
                onClick={() => setClearTarget({ month: Number(filters.month), year: Number(filters.year) })}>
                <Trash2 className="h-4 w-4" /> Clear Payroll
              </Button>
            )}
          </div>
        </motion.div>

        <section aria-label="Payroll period" className="glass-card flex flex-col gap-4 px-5 py-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div>
            <h2 className="font-semibold">Payroll period · {formatPeriodLabel(filters.month, filters.year)}</h2>
            <p className="mt-1 text-xs text-muted-foreground">Choose a month and year to view employee payroll and saved payslips.</p>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:flex sm:items-end">
            <Select label="Month" aria-label="Payroll month" value={filters.month}
              onChange={event => changePeriod('month', event.target.value)} className="sm:w-36">
              {MONTHS.map((month, index) => <option key={month} value={index + 1}>{month}</option>)}
            </Select>
            <Select label="Year" aria-label="Payroll year" value={filters.year}
              onChange={event => changePeriod('year', event.target.value)} className="sm:w-28">
              {Array.from({ length: 101 }, (_, index) => 2000 + index).map(year => <option key={year} value={year}>{year}</option>)}
            </Select>
          </div>
        </section>

        <div className="glass-card overflow-hidden">
            <div className="flex flex-col gap-3 border-b border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-semibold">Live Salary Dashboard · {formatPeriodLabel(filters.month, filters.year)}</h2>
                <p className="text-xs text-muted-foreground">Earned salary and deductions update automatically when attendance or leave records change.</p>
              </div>
              <div className="flex flex-col gap-2 sm:items-end">
                <button
                  type="button"
                  onClick={() => setSalaryVisible((current) => !current)}
                  className="inline-flex items-center gap-2 rounded-xl border border-border bg-background px-3 py-2 text-sm font-medium text-foreground hover:bg-accent"
                  aria-label={salaryVisible ? 'Hide salary values' : 'Show salary values'}
                  title={salaryVisible ? 'Hide salary values' : 'Show salary values'}
                >
                  {salaryVisible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  {salaryVisible ? 'Hide salary' : 'Show salary'}
                </button>
                {user?.role === 'hr' && liveRows.length > 0 && (
                  <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto mt-2 sm:mt-0">
                    <select
                      value={selectedDepartment}
                      onChange={(e) => setSelectedDepartment(e.target.value)}
                      className="h-10 w-full sm:w-48 rounded-xl border border-border bg-background px-3 text-sm outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/15"
                    >
                      <option value="">All Departments</option>
                      {uniqueDepartments.map(dep => (
                        <option key={dep} value={dep}>{dep.charAt(0).toUpperCase() + dep.slice(1)}</option>
                      ))}
                    </select>
                    <label className="relative block w-full sm:w-64">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <input
                        type="search"
                        value={liveSearch}
                        onChange={(event) => setLiveSearch(event.target.value)}
                        placeholder="Search employee..."
                        aria-label="Search payroll employees"
                        className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-3 text-sm outline-none transition-colors placeholder:text-muted-foreground focus:border-primary focus:ring-2 focus:ring-primary/15"
                      />
                    </label>
                  </div>
                )}
              </div>
            </div>
          {liveLoading ? <div className="p-8 text-center text-sm text-muted-foreground">Calculating payroll for {formatPeriodLabel(filters.month, filters.year)}...</div> : liveError ? (
            <div role="alert" className="p-8 text-center text-sm text-destructive">Could not load payroll for {formatPeriodLabel(filters.month, filters.year)}. Please refresh and try again.</div>
          ) : liveRows.length === 0 ? (
            <div className="p-10 text-center"><p className="font-medium">No payroll employees available</p><p className="mt-1 text-sm text-muted-foreground">Your profile or reporting team must be active. If a monthly salary is missing, configure it in the Employees module.</p></div>
          ) : user?.role === 'hr' ? (
            visibleLiveRows.length === 0 ? (
              <div className="p-10 text-center">
                <Search className="mx-auto mb-3 h-9 w-9 text-muted-foreground" />
                <p className="font-medium">No matching employee found</p>
                <p className="mt-1 text-sm text-muted-foreground">Try a different name, code, designation or department.</p>
              </div>
            ) : (
            <div className="grid gap-4 p-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {visibleLiveRows.map((row, index) => (
                <motion.button
                  key={row.employeeId}
                  type="button"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: index * 0.02 }}
                  onClick={() => setLivePayrollEmployee(row)}
                  className={`group overflow-hidden rounded-2xl border-2 bg-background px-4 pb-4 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-primary/40 ${row.savedPayrollStatus ? 'border-emerald-600' : row.savedPayrollStatus === null ? 'border-amber-500' : 'border-border'}`}
                >
                  <div className={`mb-4 -mx-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2.5 ${row.savedPayrollStatus ? 'bg-emerald-700 text-white' : row.savedPayrollStatus === null ? 'bg-amber-400 text-amber-950' : 'bg-muted text-muted-foreground'}`}>
                    <span className="flex items-center gap-2 text-sm font-bold">
                      {row.savedPayrollStatus ? <CheckCircle2 aria-hidden="true" className="h-5 w-5" /> : <span aria-hidden="true" className="h-3 w-3 rounded-full border-2 border-current" />}
                      {row.savedPayrollStatus ? 'Payroll generated' : row.savedPayrollStatus === null ? 'Payroll not generated' : 'Payroll status unavailable'}
                    </span>
                    {row.savedPayrollStatus && (
                      <span className="rounded-full border border-white/50 px-2 py-0.5 text-xs font-semibold">
                        {{ draft: 'Draft', pending_approval: 'Pending approval', approved: 'Approved', paid: 'Paid', locked: 'Locked' }[row.savedPayrollStatus] || row.savedPayrollStatus}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <Avatar name={row.employeeName} size="md" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{row.employeeName}</p>
                      <p className="truncate text-xs text-muted-foreground">{row.employeeCode} · {row.designation}</p>
                      {row.monthlyTargetHours != null && (
                        <p className="mt-1 text-[11px] text-primary">
                          {row.monthlyTargetHours}-hour target: {row.monthlyCompletedHours ?? 0}h completed
                          {row.monthlyRemainingHours != null ? ` · ${row.monthlyRemainingHours}h remaining` : ''}
                        </p>
                      )}
                    </div>
                    <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                  </div>
                  <div className="mt-4 grid grid-cols-3 gap-2 border-t border-border pt-3 text-center">
                    <div><p className="font-bold text-emerald-600">{row.present ?? 0}</p><p className="text-[11px] text-muted-foreground">Present</p></div>
                    <div><p className="font-bold text-red-500">{row.absent ?? 0}</p><p className="text-[11px] text-muted-foreground">Absent</p></div>
                    <div>
                      <p className="font-bold text-amber-500">
                        {row.late ?? 0}
                        {row.waivedLate > 0 && <span className="text-[10px] text-emerald-600 font-medium ml-1">({row.waivedLate} waived)</span>}
                      </p>
                      <p className="text-[11px] text-muted-foreground">Late</p>
                    </div>
                  </div>
                  <LivePayrollCardSalary employee={row} visible={salaryVisible} />
                  <p className="mt-3 text-center text-xs font-medium text-primary">Click to view complete payroll</p>
                </motion.button>
              ))}
            </div>
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1150px] text-sm">
                <thead className="bg-muted/30 text-xs uppercase text-muted-foreground"><tr>
                  {['Employee','Monthly','Daily','Earned','Commission','Allowance','Present','Absent','Half Day','Paid Leave','Sandwich','Late','Attendance Deduction','Fines','Net Payable'].map(label => <th key={label} className="px-4 py-3 text-left">{label}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-border">{liveRows.map(row => (
                  <tr key={row.employeeId} className="hover:bg-accent/30">
                    <td className="px-4 py-3"><p className="font-medium">{row.employeeName}</p><p className="text-xs text-muted-foreground">{row.employeeCode} · {row.designation}</p></td>
                    <td className="px-4 py-3"><SensitiveValue value={row.monthlySalary} formatter={fmtPKR} visible={salaryVisible} showToggle={false} /></td>
                    <td className="px-4 py-3"><SensitiveValue value={row.dailySalary} formatter={fmtPKR} visible={salaryVisible} showToggle={false} /></td>
                    <td className="px-4 py-3 font-medium text-emerald-600"><SensitiveValue value={row.earnedSalary} formatter={fmtPKR} visible={salaryVisible} showToggle={false} /></td>
                    <td className="px-4 py-3 text-emerald-600"><SensitiveValue value={row.commissionTotal || 0} formatter={fmtPKR} visible={salaryVisible} showToggle={false} /></td>
                    <td className="px-4 py-3 text-emerald-600"><SensitiveValue value={allowanceTotalFor(row)} formatter={fmtPKR} visible={salaryVisible} showToggle={false} /></td>
                    <td className="px-4 py-3 text-emerald-600">{row.present}</td>
                    <td className="px-4 py-3 text-red-500">{Number(row.absent || 0) + Number(row.unpaidLeave || 0)}</td>
                    <td className="px-4 py-3 text-orange-500">{row.halfDay}</td>
                    <td className="px-4 py-3">{row.paidLeave}</td>
                    <td className="px-4 py-3 text-red-600">{row.sandwichLeave}</td>
                    <td className="px-4 py-3 text-amber-500">
                      {row.late}
                      {row.waivedLate > 0 && (
                        <span className="block text-[11px] text-emerald-600 font-medium">({row.waivedLate} waived)</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-red-500"><SensitiveValue value={row.deductions} formatter={(value) => `− ${fmtPKR(value)}`} visible={salaryVisible} showToggle={false} /></td>
                    <td className="px-4 py-3 text-red-500"><SensitiveValue value={row.totalFines || 0} formatter={(value) => `− ${fmtPKR(value)}`} visible={salaryVisible} showToggle={false} /></td>
                    <td className="px-4 py-3 font-bold text-primary"><SensitiveValue value={row.netPayable} formatter={fmtPKR} visible={salaryVisible} showToggle={false} /></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>

        {/* Stats */}
        {canViewTeamPayroll && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard title="Draft (this page)" value={stats.draft} icon={FileText}
              trend={{ label: 'Needs approval', positive: false }} />
            <StatCard title="Approved (this page)" value={stats.approved} icon={CheckCircle2}
              trend={{ label: 'Ready to disburse', positive: true }} />
            <StatCard title="Paid (this page)" value={stats.paid} icon={CreditCard}
              trend={{ label: 'Disbursed', positive: true }} />
          </div>
        )}

        {/* Filters + Table */}
        <div className="glass-card overflow-hidden">
          {/* Toolbar */}
          <div className="flex items-center flex-wrap gap-3 px-5 py-3 border-b border-border">
            <h2 className="text-sm font-semibold">Saved payslips · {formatPeriodLabel(filters.month, filters.year)}</h2>
            <select className="rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
              value={filters.status} onChange={(e) => { setFilters(p => ({ ...p, status: e.target.value })); setPage(1); }}>
              <option value="">All Status</option>
              {Object.entries(STATUS_STYLES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
            <span className="text-xs text-muted-foreground ml-auto">{total} payslips</span>
          </div>

          {/* Table */}
          {isLoading || (!data && isFetching) ? (
            <div className="p-4 space-y-2">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="flex gap-4 items-center py-2">
                  <Skeleton className="h-9 w-9 rounded-full" />
                  <Skeleton className="h-4 flex-1" />
                  <Skeleton className="h-5 w-20 rounded-full" />
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-8 w-8 rounded-lg" />
                </div>
              ))}
            </div>
          ) : payslips.length === 0 ? (
            <div className="py-16 text-center">
              <Wallet className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
              <p className="font-medium">No payslips found</p>
              <p className="text-sm text-muted-foreground mt-1">
                {canGenerate ? 'Generate payslips using the button above.' : 'No payslips available for your account yet.'}
              </p>
            </div>
          ) : (
            <>
              {/* Header row */}
              <div className="hidden md:grid grid-cols-[2fr_1fr_1fr_1fr_1fr_1fr_1fr_130px] gap-3 px-5 py-2.5 border-b border-border bg-muted/30">
                {['Employee','Period','Gross','Deductions','Net Salary','Status','Generated','Actions'].map(h => (
                  <span key={h} className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{h}</span>
                ))}
              </div>

              <div className="divide-y divide-border">
                {payslips.map((p, i) => {
                  const st = getStatusStyle(p.status);
                  return (
                    <motion.div key={p._id} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: i * 0.025 }}
                      className="grid grid-cols-1 md:grid-cols-[2fr_1fr_1fr_1fr_1fr_1fr_1fr_130px] gap-3 px-5 py-3.5 hover:bg-accent/30 transition-colors cursor-pointer group"
                      onClick={() => setDetailPayslip(p)}>
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar name={p.employeeId?.fullName} size="sm" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium truncate">{p.employeeId?.fullName}</p>
                          <p className="text-xs text-muted-foreground truncate">{p.employeeId?.department}</p>
                        </div>
                      </div>
                      <div className="flex items-center">
                        <span className="text-sm">{MONTHS[p.month - 1]} {p.year}</span>
                      </div>
                      <div className="flex items-center">
                        <SensitiveValue className="text-sm" value={p.grossSalary} formatter={fmtPKR} visible={salaryVisible} showToggle={false} />
                      </div>
                      <div className="flex items-center">
                        <SensitiveValue className="text-sm text-red-500" value={Number(p.deductions || 0) + Number(p.taxDeduction || 0)} formatter={(value) => `− ${fmtPKR(value)}`} visible={salaryVisible} showToggle={false} />
                      </div>
                      <div className="flex items-center">
                        <SensitiveValue className="text-sm font-semibold text-primary" value={p.netSalary} formatter={fmtPKR} visible={salaryVisible} showToggle={false} />
                      </div>
                      <div className="flex items-center">
                        <Badge variant={st.variant}>{st.label}</Badge>
                      </div>
                      <div className="flex items-center">
                        <span className="text-xs text-muted-foreground">{fmtDate(p.createdAt)}</span>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                        {canApprove && ['draft', 'pending_approval'].includes(p.status) && <Button size="sm" variant="secondary" disabled={isActioning} onClick={() => handleAction('approve', p._id)}>Approve</Button>}
                        {canGenerate && p.status === 'approved' && <Button size="sm" disabled={isActioning} onClick={() => handleAction('paid', p._id)}>Mark Paid</Button>}
                        <button aria-label={`View payslip for ${p.employeeId?.fullName || 'employee'}`} className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground"
                          onClick={(e) => { e.stopPropagation(); setDetailPayslip(p); }}>
                          <FileText className="h-4 w-4" />
                        </button>
                      </div>
                    </motion.div>
                  );
                })}
              </div>
            </>
          )}

          {/* Pagination */}
          <Pagination page={page} pageSize={pageSize} total={total} totalPages={totalPages}
            isLoading={isLoading || isFetching} onPageChange={setPage}
            onPageSizeChange={size => { setPageSize(size); setPage(1); }} />
        </div>

        <ClearPayrollDialog key={clearTarget ? `${clearTarget.year}-${clearTarget.month}` : 'closed'}
          period={clearTarget} isLoading={clearing} onClear={handleClearPayroll} onClose={() => !clearing && setClearTarget(null)} />

        {/* Generate Modal */}
        <Modal isOpen={generateOpen} onClose={() => setGenerateOpen(false)} title="Generate Payslip" size="lg">
          <GenerateForm onSubmit={handleGenerate} onClose={() => setGenerateOpen(false)} isLoading={generating || bulkGenerating}
            key={`${filters.year}-${filters.month}`}
            employees={employees}
            period={filters}
            draftKey={`hrms:draft:payroll:create:${user?.id || 'user'}:${filters.year}-${filters.month}`} />
        </Modal>

        {/* Detail Modal */}
        <PayslipDetailModal
          payslip={detailPayslip}
          isOpen={!!detailPayslip}
          onClose={() => setDetailPayslip(null)}
          onAction={handleAction}
          onPrint={handlePrint}
          canGenerate={canGenerate}
          canApprove={canApprove}
          isActioning={isActioning}
          revealSensitive={salaryVisible}
          onToggleSensitive={() => setSalaryVisible(v => !v)}
        />

        <LivePayrollDetailModal
          employee={liveRows.find(row => row.employeeId === livePayrollEmployee?.employeeId) || livePayrollEmployee}
          isOpen={Boolean(livePayrollEmployee)}
          canEditAllowance={user?.role === 'hr'}
          onClose={() => setLivePayrollEmployee(null)}
          onPrint={handlePrint}
        />
      </div>

      <PayrollPrintView payload={printPayload} />
    </>
  );
}
