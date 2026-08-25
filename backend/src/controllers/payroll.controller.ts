import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Employee from '../models/Employee';
import SalaryStructure from '../models/SalaryStructure';
import Payslip from '../models/Payslip';
import Attendance from '../models/Attendance';
import Expense from '../models/Expense';
import User from '../models/User';
import { escapeRegex, parsePagination, paginationMeta } from '../utils/query';
import { logActivity } from '../utils/activity';
import { getCompanyId } from '../utils/authContext';
import { getCached, invalidate, invalidatePrefix } from '../utils/cache';
import PayrollRun from '../models/PayrollRun';
import { requireCompanyId } from '../utils/scope';
import { withTransaction } from '../utils/transaction';
import { calculatePayrollBreakdown } from '../utils/payroll';
import { AuthRequest } from '../middleware/auth.middleware';
import PDFDocument from 'pdfkit';

type PayrollInputIssue = { employeeId: string; name: string; reason: string };

class PayrollInputError extends Error {
  readonly code = 'PAYROLL_INPUT_INVALID';
  constructor(readonly issues: PayrollInputIssue[]) {
    super('Payroll cannot be generated until every selected employee has a valid salary setup.');
    this.name = 'PayrollInputError';
  }
}

const numberOrZero = (value: unknown): number => Number.isFinite(Number(value)) ? Number(value) : 0;

const periodBounds = (month: number, year: number) => ({
  monthDays: new Date(year, month, 0).getDate(),
  monthStart: new Date(year, month - 1, 1),
  monthEnd: new Date(year, month, 0, 23, 59, 59, 999),
});

export const getSalaryStructures = async (req: Request, res: Response) => {
  const companyId = getCompanyId(req);
  const { search, department, employmentType } = req.query as Record<string, string>;
  const { page, limit, skip } = parsePagination(req.query as Record<string, string>);

  const cacheKey = `payroll:salaries:${companyId}:${JSON.stringify({ search, department, employmentType, page, limit })}`;

  const result = await getCached(cacheKey, async () => {
    const empWhere: Record<string, unknown> = { companyId };
    if (department && department !== 'ALL') empWhere.department = department;
    if (employmentType && employmentType !== 'ALL') empWhere.employmentType = employmentType;

    if (search) {
      const users = await User.find({ $or: [{ nameSearch: escapeRegex(search) }, { emailSearch: escapeRegex(search) }] }).select('_id').lean();
      empWhere.userId = { $in: users.map((u) => u._id) };
    }

    const [employees, filteredTotal] = await Promise.all([
      Employee.find(empWhere).populate('userId', 'name').sort({ createdAt: 1 }).skip(skip).limit(limit).lean(),
      Employee.countDocuments(empWhere),
    ]);

    const empIds = employees.map((e) => e._id);
    const latestSalaries = companyId
      ? await SalaryStructure.aggregate([
          { $match: { companyId: new mongoose.Types.ObjectId(companyId), employeeId: { $in: empIds } } },
          { $sort: { createdAt: -1 } },
          { $group: { _id: '$employeeId', annualCtc: { $first: '$annualCtc' }, basicAnnual: { $first: '$basicAnnual' }, allowancesAnnual: { $first: '$allowancesAnnual' }, deductionsAnnual: { $first: '$deductionsAnnual' }, effectiveFrom: { $first: '$effectiveFrom' }, lastRevised: { $first: '$lastRevised' } } },
        ])
      : [];

    const salaryMap: Record<string, { annualCtc?: number; basicAnnual?: number; allowancesAnnual?: number; deductionsAnnual?: number; effectiveFrom?: Date; lastRevised?: Date }> = {};
    latestSalaries.forEach((s) => { salaryMap[s._id.toString()] = { annualCtc: s.annualCtc, basicAnnual: s.basicAnnual, allowancesAnnual: s.allowancesAnnual, deductionsAnnual: s.deductionsAnnual, effectiveFrom: s.effectiveFrom, lastRevised: s.lastRevised }; });

    const results = employees.map((e) => {
      const user = e.userId as unknown as { name: string } | null;
      const sal = salaryMap[e._id.toString()];
      return {
        id: e._id.toString(),
        employeeId: e.employeeId,
        name: user?.name ?? '',
        department: e.department,
        designation: e.designation,
        employmentType: e.employmentType,
        annualCtc: sal?.annualCtc ?? e.annualCtc,
        basicAnnual: sal?.basicAnnual,
        allowancesAnnual: sal?.allowancesAnnual,
        deductionsAnnual: sal?.deductionsAnnual,
        effectiveFrom: sal?.effectiveFrom,
        lastRevised: sal?.lastRevised,
      };
    });

    return { results, pagination: paginationMeta(filteredTotal, page, limit) };
  }, 600);

  res.json(result);
};

/** Creates a new effective salary revision for an employee in this company. */
export const upsertSalaryStructure = async (req: Request, res: Response) => {
  const companyId = requireCompanyId(req);
  const { employeeId, annualCtc, basicAnnual, allowancesAnnual, deductionsAnnual, effectiveFrom } = req.body as {
    employeeId: string; annualCtc: number; basicAnnual?: number; allowancesAnnual?: number; deductionsAnnual?: number; effectiveFrom?: string;
  };
  const employee = await Employee.findOne({ _id: employeeId, companyId });
  if (!employee) { res.status(404).json({ message: 'Employee not found' }); return; }
  const revisedAt = effectiveFrom ? new Date(effectiveFrom) : new Date();
  if (Number.isNaN(revisedAt.getTime())) { res.status(400).json({ message: 'Invalid effective date' }); return; }
  // Persist the same defaults used by the payroll calculator when a user enters
  // only CTC. This keeps salary structures auditable and prevents a later
  // revision from accidentally losing its calculated components.
  const resolvedBasicAnnual = basicAnnual ?? annualCtc;
  const resolvedAllowancesAnnual = allowancesAnnual ?? Math.round(Number(annualCtc) * 0.15);
  const structure = await SalaryStructure.create({
    employeeId: employee._id, companyId, role: employee.designation ?? 'Employee', employmentType: employee.employmentType,
    annualCtc,
    basicAnnual: resolvedBasicAnnual,
    allowancesAnnual: resolvedAllowancesAnnual,
    deductionsAnnual: deductionsAnnual ?? 0,
    effectiveFrom: revisedAt, lastRevised: revisedAt,
  });
  employee.annualCtc = annualCtc;
  await employee.save();
  invalidatePrefix(`payroll:salaries:${companyId}`);
  logActivity(req, `Updated salary structure for ${employee.employeeId}`, 'Payroll');
  res.status(201).json(structure);
};

export const getPayslips = async (req: Request, res: Response) => {
  const companyId = getCompanyId(req);
  const { search, month, year, department, employmentType } = req.query as Record<string, string>;
  const { page, limit, skip } = parsePagination(req.query as Record<string, string>);

  const cacheKey = `payroll:payslips:${companyId}:${JSON.stringify({ search, month, year, department, employmentType, page, limit })}`;

  const result = await getCached(cacheKey, async () => {
    const where: Record<string, unknown> = { companyId };
    if (month && month !== 'ALL') where.month = parseInt(month);
    if (year && year !== 'ALL') where.year = parseInt(year);

    const employeeWhere: Record<string, unknown> = { companyId };
    if (department && department !== 'ALL' && department !== 'All Departments') employeeWhere.department = department;
    if (employmentType && employmentType !== 'ALL' && employmentType !== 'All Employees') employeeWhere.employmentType = employmentType;
    if (search) {
      const normalizedSearch = search.trim().toLowerCase();
      const users = await User.find({ $or: [{ nameSearch: escapeRegex(normalizedSearch) }, { emailSearch: escapeRegex(normalizedSearch) }] }).select('_id').lean();
      employeeWhere.$or = [
        { userId: { $in: users.map((u) => u._id) } },
        { employeeIdSearch: escapeRegex(normalizedSearch) },
      ];
    }
    if (search || (department && department !== 'ALL') || (employmentType && employmentType !== 'ALL')) {
      const emps = await Employee.find(employeeWhere).select('_id').lean();
      where.employeeId = { $in: emps.map((e) => e._id) };
    }

    const [payslips, total] = await Promise.all([
      Payslip.find(where)
        .populate({ path: 'employeeId', populate: { path: 'userId', select: 'name' } })
        .sort({ year: -1, month: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
      Payslip.countDocuments(where),
    ]);

    return {
      payslips: payslips.map((p: any) => ({
        ...p.toJSON(),
        employee: p.employeeId ? {
          id: p.employeeId._id?.toString() ?? p.employeeId.id,
          employeeId: p.employeeId.employeeId,
          user: { name: p.employeeId.userId?.name ?? 'Employee' },
        } : null,
      })),
      pagination: paginationMeta(total, page, limit),
    };
  }, 900);

  res.json(result);
};

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const runPayroll = async (req: Request, res: Response) => {
  try {
    const companyId = requireCompanyId(req);
    const { month, year, employeeIds } = req.body as { month: number; year: number; employeeIds?: string[] };
    if (!month || !year || month < 1 || month > 12) { res.status(400).json({ message: 'Valid month (1-12) and year are required' }); return; }
    const idempotencyKey = String(req.headers['idempotency-key'] ?? `${year}-${month}`);
    const result = await withTransaction(async (session) => {
      let run = await PayrollRun.findOne({ companyId, month, year }).session(session);
      if (run && run.status === 'Finalized') return { run, created: 0, skipped: 0, skippedEmployeeIds: [] as string[] };
      if (!run) run = await PayrollRun.create([{ companyId, month, year, status: 'Processing', idempotencyKey }], { session }).then(([createdRun]) => createdRun);
      if (!run) throw new Error('Unable to create payroll run');
      const payrollRun = run;
      const empWhere: Record<string, unknown> = { companyId, status: 'Active' };
      if (employeeIds?.length) {
        const selectedIds = [...new Set(employeeIds.map(String))];
        const validObjectIds = selectedIds.filter((id) => mongoose.isValidObjectId(id));
        if (validObjectIds.length !== selectedIds.length) throw new Error('Invalid employee selection');
        empWhere._id = { $in: validObjectIds };
      }
      const employees = await Employee.find(empWhere).session(session).lean();
      if (!employees.length) throw new Error('No active employees found for payroll run');
      if (employeeIds?.length && employees.length !== new Set(employeeIds.map(String)).size) {
        throw new Error('One or more selected employees are not active in this company');
      }
      const ids = employees.map((e) => e._id);
      const [latestSalaries, attendanceAgg, expenseAgg, existingPayslips] = await Promise.all([
        SalaryStructure.aggregate([
          { $match: { companyId: new mongoose.Types.ObjectId(companyId), employeeId: { $in: ids } } },
          { $match: { $or: [{ effectiveFrom: { $exists: false } }, { effectiveFrom: { $lte: new Date(year, month, 0, 23, 59, 59) } }], $and: [{ $or: [{ effectiveTo: { $exists: false } }, { effectiveTo: null }, { effectiveTo: { $gte: new Date(year, month - 1, 1) } }] }] } },
          { $sort: { effectiveFrom: -1, createdAt: -1 } }, { $group: { _id: '$employeeId', annualCtc: { $first: '$annualCtc' }, basicAnnual: { $first: '$basicAnnual' }, allowancesAnnual: { $first: '$allowancesAnnual' }, deductionsAnnual: { $first: '$deductionsAnnual' } } },
        ]).session(session),
        Attendance.aggregate([
          { $match: { companyId: new mongoose.Types.ObjectId(companyId), employeeId: { $in: ids }, date: { $gte: new Date(year, month - 1, 1), $lte: new Date(year, month, 0, 23, 59, 59) } } },
          { $group: { _id: '$employeeId', absentDays: { $sum: { $cond: [{ $in: ['$status', ['Absent', 'Leave']] }, 1, 0] } }, overtimeMinutes: { $sum: { $ifNull: ['$overtimeMinutes', 0] } } } },
        ]).session(session),
        Expense.aggregate([
          { $match: { companyId: new mongoose.Types.ObjectId(companyId), employeeId: { $in: ids }, status: 'Approved', createdAt: { $gte: new Date(year, month - 1, 1), $lte: new Date(year, month, 0, 23, 59, 59) } } },
          { $group: { _id: '$employeeId', reimbursementAmount: { $sum: '$amount' } } },
        ]).session(session),
        Payslip.find({ companyId, employeeId: { $in: ids }, month, year }).select('employeeId').session(session).lean(),
      ]);
      const salaryMap = new Map(latestSalaries.map((s) => [s._id.toString(), { annualCtc: Number(s.annualCtc ?? 0), basicAnnual: s.basicAnnual, allowancesAnnual: s.allowancesAnnual, deductionsAnnual: s.deductionsAnnual }]));
      const absentMap = new Map(attendanceAgg.map((a) => [a._id.toString(), Number(a.absentDays ?? 0)]));
      const overtimeMap = new Map(attendanceAgg.map((a) => [a._id.toString(), Number(a.overtimeMinutes ?? 0)]));
      const reimbursementMap = new Map(expenseAgg.map((e) => [e._id.toString(), Number(e.reimbursementAmount ?? 0)]));
      const existingSet = new Set(existingPayslips.map((p) => p.employeeId.toString()));
      const skippedEmployeeIds = employees.filter((e) => existingSet.has(e._id.toString())).map((e) => e.employeeId);
      const period = `${MONTH_NAMES[month - 1]} ${year}`;
      const { monthDays, monthStart, monthEnd } = periodBounds(month, year);
      const drafts = employees.filter((e) => !existingSet.has(e._id.toString())).map((emp) => {
        const salary = salaryMap.get(emp._id.toString());
        const annualCtc = numberOrZero(salary?.annualCtc ?? emp.annualCtc);
        const employmentStart = emp.joiningDate && new Date(emp.joiningDate) > monthStart ? new Date(emp.joiningDate) : monthStart;
        const employmentEnd = emp.terminatedAt && new Date(emp.terminatedAt) < monthEnd ? new Date(emp.terminatedAt) : monthEnd;
        const payableDays = employmentEnd < employmentStart ? 0 : Math.min(monthDays, Math.floor((employmentEnd.getTime() - employmentStart.getTime()) / 86400000) + 1);
        const overtimeMinutes = overtimeMap.get(emp._id.toString()) ?? 0;
        const reimbursementAmount = reimbursementMap.get(emp._id.toString()) ?? 0;
        const breakdown = calculatePayrollBreakdown({ annualCtc, absentDays: absentMap.get(emp._id.toString()) ?? 0, monthDays, payableDays, overtimeMinutes, reimbursementAmount, basicAnnual: salary?.basicAnnual, allowancesAnnual: salary?.allowancesAnnual, deductionsAnnual: salary?.deductionsAnnual });
        return { emp, salary, annualCtc, payableDays, breakdown };
      });
      const issues: PayrollInputIssue[] = drafts
        .filter(({ annualCtc, payableDays, breakdown }) => annualCtc <= 0 || payableDays <= 0 || breakdown.grossSalary <= 0)
        .map(({ emp, annualCtc, payableDays, breakdown }) => ({
          employeeId: emp.employeeId,
          name: emp.name,
          reason: annualCtc <= 0
            ? 'Annual CTC or an effective salary structure is missing.'
            : payableDays <= 0
              ? 'The employment dates produce no payable days for this period.'
              : `Salary components calculate to ${breakdown.grossSalary} for ${breakdown.payableDays} payable days (basic ${breakdown.basicSalary}, allowances ${breakdown.allowances}); review the salary structure.`,
        }));
      if (issues.length) throw new PayrollInputError(issues);
      const operations = drafts.map(({ emp, salary, annualCtc, breakdown }) => {
        const snapshot = {
          calculationVersion: 'v2-detailed',
          annualCtc,
          absentDays: breakdown.absentDays,
          overtimeMinutes: breakdown.overtimeMinutes,
          reimbursementAmount: breakdown.reimbursementAmount,
          payableDays: breakdown.payableDays,
          monthDays: breakdown.monthDays,
          basicSalary: breakdown.basicSalary,
          allowances: breakdown.allowances,
          overtimePay: breakdown.overtimePay,
          configuredDeductions: breakdown.configuredDeductions,
          absenceDeduction: breakdown.absenceDeduction,
          grossWithAllowance: breakdown.grossSalary,
          totalDeductions: breakdown.totalDeductions,
          netPay: breakdown.netPay,
          salaryComponents: {
            basicAnnual: salary?.basicAnnual ?? null,
            allowancesAnnual: salary?.allowancesAnnual ?? null,
            deductionsAnnual: salary?.deductionsAnnual ?? 0,
          },
        };
        return { updateOne: { filter: { companyId: new mongoose.Types.ObjectId(companyId), employeeId: emp._id, month, year }, update: { $setOnInsert: { payslipId: `PS-${companyId}-${year}${String(month).padStart(2, '0')}-${emp.employeeId}`, employeeId: emp._id, companyId: new mongoose.Types.ObjectId(companyId), period, month, year, grossSalary: breakdown.grossSalary, totalDeductions: breakdown.totalDeductions, netPay: breakdown.netPay, status: 'Calculated' as const, paymentStatus: 'UNPAID' as const, payrollRunId: payrollRun._id, snapshot } }, upsert: true } };
      });
      if (operations.length) await Payslip.bulkWrite(operations, { session, ordered: true });
      payrollRun.status = 'Approved'; payrollRun.employeeCount = employees.length; await payrollRun.save({ session });
      return { run: payrollRun, created: operations.length, skipped: skippedEmployeeIds.length, skippedEmployeeIds };
    });
    invalidatePrefix(`payroll:payslips:${companyId}`); invalidatePrefix(`payroll:salaries:${companyId}`); invalidate(`ca:dashboard:${companyId}`);
    logActivity(req, `Ran payroll for ${MONTH_NAMES[month - 1]} ${year}: ${result.created} payslips created`, 'Payroll');
    res.status(201).json({ message: `Payroll processed for ${MONTH_NAMES[month - 1]} ${year}`, period: `${MONTH_NAMES[month - 1]} ${year}`, month, year, created: result.created, skipped: result.skipped, skippedEmployeeIds: result.skippedEmployeeIds, runId: result.run._id });
  } catch (err) {
    if (err instanceof PayrollInputError) {
      res.status(422).json({ message: err.message, code: err.code, issues: err.issues });
      return;
    }
    if (err instanceof Error && err.message === 'No active employees found for payroll run') { res.status(404).json({ message: err.message }); return; }
    if (err instanceof Error && (err.message === 'Invalid employee selection' || err.message === 'One or more selected employees are not active in this company')) { res.status(400).json({ message: err.message, code: 'INVALID_EMPLOYEE_SELECTION' }); return; }
    if ((err as { code?: number })?.code === 11000) { res.status(409).json({ message: 'Payroll for this period is already being processed', code: 'DUPLICATE_PAYROLL_RUN' }); return; }
    throw err;
  }
};

/** Marks one finalized payslip as paid. Payment is deliberately separate from payroll finalization. */
export const markPayslipPaid = async (req: AuthRequest, res: Response) => {
  const companyId = requireCompanyId(req);
  const payslip = await Payslip.findOneAndUpdate(
    { _id: req.params.id, companyId, status: 'Finalized', paymentStatus: { $in: ['UNPAID', 'FAILED'] }, $or: [{ grossSalary: { $ne: 0 } }, { totalDeductions: { $ne: 0 } }, { netPay: { $ne: 0 } }] },
    { $set: { status: 'Paid', paymentStatus: 'PAID', paidAt: new Date() } },
    { new: true },
  );
  if (!payslip) {
    const existing = await Payslip.findOne({ _id: req.params.id, companyId }).select('status paymentStatus grossSalary totalDeductions netPay').lean();
    if (!existing) { res.status(404).json({ message: 'Payslip not found' }); return; }
    if (numberOrZero(existing.grossSalary) === 0 && numberOrZero(existing.totalDeductions) === 0 && numberOrZero(existing.netPay) === 0) {
      res.status(409).json({ message: 'Zero-value payslips must be corrected before payment', code: 'PAYSLIP_ZERO_VALUE_REQUIRES_CORRECTION' }); return;
    }
    res.status(409).json({ message: 'Only finalized unpaid payslips can be marked as paid', code: 'INVALID_PAYMENT_TRANSITION' }); return;
  }
  invalidatePrefix(`payroll:payslips:${companyId}`);
  invalidate(`ca:dashboard:${companyId}`);
  logActivity(req, `Marked payslip ${payslip.payslipId} as paid`, 'Payroll');
  res.json(payslip);
};

/** Rebuilds a zero-value payslip after salary setup has been corrected. */
export const recalculatePayslip = async (req: AuthRequest, res: Response) => {
  const companyId = requireCompanyId(req);
  const payslip = await Payslip.findOne({ _id: req.params.id, companyId });
  if (!payslip) { res.status(404).json({ message: 'Payslip not found' }); return; }

  const currentGross = numberOrZero(payslip.get('grossSalary'));
  const currentDeductions = numberOrZero(payslip.get('totalDeductions'));
  const currentNet = numberOrZero(payslip.get('netPay'));
  if (currentGross !== 0 || currentDeductions !== 0 || currentNet !== 0) {
    res.status(409).json({ message: 'Only zero-value payslips can be recalculated safely', code: 'PAYSLIP_NOT_ZERO_VALUE' });
    return;
  }

  const employee = await Employee.findOne({ _id: payslip.get('employeeId'), companyId }).lean() as any;
  if (!employee) { res.status(404).json({ message: 'Employee not found for payslip' }); return; }
  const month = numberOrZero(payslip.get('month'));
  const year = numberOrZero(payslip.get('year'));
  const { monthDays, monthStart, monthEnd } = periodBounds(month, year);
  const salary = await SalaryStructure.findOne({
    companyId,
    employeeId: employee._id,
    $and: [
      { $or: [{ effectiveFrom: { $exists: false } }, { effectiveFrom: { $lte: monthEnd } }] },
      { $or: [{ effectiveTo: { $exists: false } }, { effectiveTo: null }, { effectiveTo: { $gte: monthStart } }] },
    ],
  }).sort({ effectiveFrom: -1, createdAt: -1 }).lean() as any;

  const [attendanceRows, expenseRows] = await Promise.all([
    Attendance.aggregate([
      { $match: { companyId: new mongoose.Types.ObjectId(companyId), employeeId: employee._id, date: { $gte: monthStart, $lte: monthEnd } } },
      { $group: { _id: null, absentDays: { $sum: { $cond: [{ $in: ['$status', ['Absent', 'Leave']] }, 1, 0] } }, overtimeMinutes: { $sum: { $ifNull: ['$overtimeMinutes', 0] } } } },
    ]),
    Expense.aggregate([
      { $match: { companyId: new mongoose.Types.ObjectId(companyId), employeeId: employee._id, status: 'Approved', createdAt: { $gte: monthStart, $lte: monthEnd } } },
      { $group: { _id: null, reimbursementAmount: { $sum: '$amount' } } },
    ]),
  ]);

  const attendance = attendanceRows[0] ?? {};
  const annualCtc = numberOrZero(salary?.annualCtc ?? employee.annualCtc);
  const employmentStart = employee.joiningDate && new Date(employee.joiningDate) > monthStart ? new Date(employee.joiningDate) : monthStart;
  const employmentEnd = employee.terminatedAt && new Date(employee.terminatedAt) < monthEnd ? new Date(employee.terminatedAt) : monthEnd;
  const payableDays = employmentEnd < employmentStart ? 0 : Math.min(monthDays, Math.floor((employmentEnd.getTime() - employmentStart.getTime()) / 86400000) + 1);
  const breakdown = calculatePayrollBreakdown({
    annualCtc,
    absentDays: numberOrZero(attendance.absentDays),
    monthDays,
    payableDays,
    overtimeMinutes: numberOrZero(attendance.overtimeMinutes),
    reimbursementAmount: numberOrZero(expenseRows[0]?.reimbursementAmount),
    basicAnnual: salary?.basicAnnual,
    allowancesAnnual: salary?.allowancesAnnual,
    deductionsAnnual: salary?.deductionsAnnual,
  });
  if (annualCtc <= 0 || payableDays <= 0 || breakdown.grossSalary <= 0) {
    res.status(422).json({
      message: annualCtc <= 0
        ? 'Add a positive annual CTC or effective salary structure before recalculating this payslip.'
        : 'The salary setup still calculates to zero for this period.',
      code: 'PAYROLL_INPUT_INVALID',
      issues: [{ employeeId: employee.employeeId, name: employee.name, reason: 'Salary setup must produce a positive gross salary.' }],
    });
    return;
  }

  const priorStatus = String(payslip.get('status') ?? 'Calculated');
  const nextStatus = ['Paid', 'Finalized'].includes(priorStatus) ? 'Finalized' : priorStatus === 'Approved' ? 'Approved' : 'Calculated';
  const existingSnapshot = payslip.get('snapshot');
  const baseSnapshot = existingSnapshot && typeof existingSnapshot === 'object' ? existingSnapshot as Record<string, unknown> : {};
  payslip.set({
    grossSalary: breakdown.grossSalary,
    totalDeductions: breakdown.totalDeductions,
    netPay: breakdown.netPay,
    status: nextStatus,
    paymentStatus: 'UNPAID',
    paidAt: undefined,
    snapshot: {
      ...baseSnapshot,
      calculationVersion: 'v2-detailed',
      annualCtc,
      absentDays: breakdown.absentDays,
      overtimeMinutes: breakdown.overtimeMinutes,
      reimbursementAmount: breakdown.reimbursementAmount,
      payableDays: breakdown.payableDays,
      monthDays: breakdown.monthDays,
      basicSalary: breakdown.basicSalary,
      allowances: breakdown.allowances,
      overtimePay: breakdown.overtimePay,
      configuredDeductions: breakdown.configuredDeductions,
      absenceDeduction: breakdown.absenceDeduction,
      grossWithAllowance: breakdown.grossSalary,
      totalDeductions: breakdown.totalDeductions,
      netPay: breakdown.netPay,
      salaryComponents: {
        basicAnnual: salary?.basicAnnual ?? null,
        allowancesAnnual: salary?.allowancesAnnual ?? null,
        deductionsAnnual: salary?.deductionsAnnual ?? 0,
      },
      correction: { correctedAt: new Date(), correctedBy: req.user?.userId ?? null },
    },
  });
  await payslip.save();
  invalidatePrefix(`payroll:payslips:${companyId}`);
  invalidate(`ca:dashboard:${companyId}`);
  logActivity(req, `Recalculated zero-value payslip ${payslip.get('payslipId')}`, 'Payroll');
  res.json(payslip);
};

export const finalizePayroll = async (req: Request, res: Response) => {
  const companyId = requireCompanyId(req);
  const run = await PayrollRun.findOne({ _id: req.params.id, companyId });
  if (!run) { res.status(404).json({ message: 'Payroll run not found' }); return; }
  if (run.status === 'Finalized') { res.status(409).json({ message: 'Payroll run is already finalized', code: 'INVALID_TRANSITION' }); return; }
  if (run.status !== 'Approved' && run.status !== 'Processing') { res.status(409).json({ message: `Cannot finalize payroll in ${run.status} state`, code: 'INVALID_TRANSITION' }); return; }
  run.status = 'Finalized';
  await withTransaction(async (session) => {
    run!.status = 'Finalized';
    await run!.save({ session });
    await Payslip.updateMany({ companyId, payrollRunId: run!._id, status: { $in: ['Calculated', 'Approved'] } }, { $set: { status: 'Finalized' } }, { session });
  });
  res.json(run);
};

/** Streams a tenant-safe, detailed finalized payslip PDF. */
export const downloadPayslip = async (req: AuthRequest, res: Response) => {
  const companyId = requireCompanyId(req);
  const payslip = await Payslip.findOne({ _id: req.params.id, companyId }).populate({ path: 'employeeId', populate: { path: 'userId', select: 'name email' } }).lean() as any;
  if (!payslip) { res.status(404).json({ message: 'Payslip not found' }); return; }
  const employee = payslip.employeeId;
  if (req.user?.role === 'EMPLOYEE' && employee?.userId?._id?.toString() !== req.user.userId) {
    res.status(403).json({ message: 'You cannot access this payslip' }); return;
  }
  if (!['Finalized', 'Paid'].includes(payslip.status)) {
    res.status(409).json({ message: 'Payslip is not finalized yet', code: 'PAYSLIP_NOT_FINALIZED' }); return;
  }

  const snapshot = (payslip.snapshot && typeof payslip.snapshot === 'object' ? payslip.snapshot : {}) as Record<string, unknown>;
  const grossSalary = numberOrZero(payslip.grossSalary);
  const totalDeductions = numberOrZero(payslip.totalDeductions);
  const netPay = numberOrZero(payslip.netPay);
  const detailed = snapshot.calculationVersion === 'v2-detailed';
  const amount = (key: string, fallback = 0) => numberOrZero(snapshot[key] ?? fallback);
  const money = (value: number) => `INR ${Math.round(value).toLocaleString('en-IN')}`;
  const employeeName = employee?.userId?.name ?? employee?.name ?? 'Employee';
  const employeeEmail = employee?.userId?.email ?? employee?.email ?? '-';
  const department = employee?.department ?? '-';
  const status = String(payslip.status ?? 'Calculated');

  const basicSalary = detailed ? amount('basicSalary') : grossSalary;
  const allowances = detailed ? amount('allowances') : 0;
  const overtimePay = detailed ? amount('overtimePay') : 0;
  const reimbursementAmount = detailed ? amount('reimbursementAmount') : 0;
  const configuredDeductions = detailed ? amount('configuredDeductions') : totalDeductions;
  const absenceDeduction = detailed ? amount('absenceDeduction') : 0;
  const monthDays = detailed ? amount('monthDays') : new Date(payslip.year, payslip.month, 0).getDate();
  const payableDays = detailed ? amount('payableDays') : monthDays;
  const absentDays = detailed ? amount('absentDays') : 0;
  const overtimeMinutes = detailed ? amount('overtimeMinutes') : 0;

  const pdf = new PDFDocument({
    size: 'A4',
    margin: 42,
    info: { Title: `Payslip ${payslip.payslipId}`, Author: 'Vook HRMS', Subject: `${payslip.period} salary statement` },
  });
  const pageWidth = 595.28;
  const left = 42;
  const contentWidth = pageWidth - left * 2;
  const colors = {
    navy: '#0F172A',
    cobalt: '#2563EB',
    slate: '#64748B',
    text: '#0F172A',
    border: '#E2E8F0',
    surface: '#FFFFFF',
    muted: '#F8FAFC',
    softBlue: '#EFF6FF',
    green: '#16A34A',
    red: '#DC2626',
  };
  const roundedCard = (x: number, y: number, width: number, height: number, fill = colors.surface) => {
    pdf.roundedRect(x, y, width, height, 9).fillAndStroke(fill, colors.border);
  };
  const label = (value: string, x: number, y: number, width: number) => {
    pdf.font('Helvetica-Bold').fontSize(7.5).fillColor(colors.slate).text(value.toUpperCase(), x, y, { width, characterSpacing: 0.4 });
  };
  const value = (text: string, x: number, y: number, width: number, color = colors.text) => {
    pdf.font('Helvetica').fontSize(10).fillColor(color).text(text, x, y, { width, ellipsis: true });
  };
  const statusColor = status === 'Paid' ? colors.green : colors.cobalt;

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${payslip.payslipId}.pdf"`);
  pdf.pipe(res);

  // Branded header
  pdf.roundedRect(left, 42, contentWidth, 86, 10).fill(colors.navy);
  pdf.roundedRect(left + 18, 61, 42, 42, 8).fill(colors.cobalt);
  pdf.font('Helvetica-Bold').fontSize(18).fillColor(colors.surface).text('V', left + 31, 72);
  pdf.font('Helvetica-Bold').fontSize(16).fillColor(colors.surface).text('Vook HRMS', left + 76, 61);
  pdf.font('Helvetica').fontSize(9).fillColor('#CBD5E1').text('Employee salary statement', left + 77, 82);
  pdf.font('Helvetica-Bold').fontSize(8).fillColor('#CBD5E1').text('PAYSLIP', left + contentWidth - 138, 62, { width: 110, align: 'right', characterSpacing: 1.2 });
  pdf.font('Helvetica-Bold').fontSize(13).fillColor(colors.surface).text(payslip.period, left + contentWidth - 138, 78, { width: 110, align: 'right' });
  pdf.roundedRect(left + contentWidth - 138, 103, 110, 17, 8).fill(statusColor);
  pdf.font('Helvetica-Bold').fontSize(7.5).fillColor(colors.surface).text(status.toUpperCase(), left + contentWidth - 138, 108, { width: 110, align: 'center', characterSpacing: 0.6 });

  // Employee and document metadata
  roundedCard(left, 146, contentWidth, 92, colors.surface);
  label('Employee', left + 18, 162, 150); value(employeeName, left + 18, 176, 190);
  label('Employee ID', left + 18, 204, 150); value(employee?.employeeId ?? '-', left + 18, 218, 190);
  label('Email', left + 220, 162, 140); value(employeeEmail, left + 220, 176, 145);
  label('Department', left + 220, 204, 140); value(department, left + 220, 218, 145);
  label('Payslip ID', left + 385, 162, 110); value(payslip.payslipId, left + 385, 176, 108);
  label('Generated', left + 385, 204, 110); value(new Date(payslip.createdAt ?? Date.now()).toLocaleDateString('en-IN'), left + 385, 218, 108);

  // At-a-glance totals
  const metricWidth = (contentWidth - 20) / 3;
  const metric = (x: number, heading: string, amountText: string, note: string, accent: string) => {
    roundedCard(x, 256, metricWidth, 68, colors.surface);
    pdf.rect(x, 256, 3, 68).fill(accent);
    label(heading, x + 16, 270, metricWidth - 28);
    pdf.font('Helvetica-Bold').fontSize(16).fillColor(colors.text).text(amountText, x + 16, 284, { width: metricWidth - 28, ellipsis: true });
    pdf.font('Helvetica').fontSize(8).fillColor(colors.slate).text(note, x + 16, 306, { width: metricWidth - 28 });
  };
  metric(left, 'Gross earnings', money(grossSalary), 'Before deductions', colors.cobalt);
  metric(left + metricWidth + 10, 'Total deductions', money(totalDeductions), 'Leave and configured deductions', colors.red);
  metric(left + (metricWidth + 10) * 2, 'Net pay', money(netPay), 'Amount payable', colors.green);

  // Earnings and deductions tables
  const tableTop = 346;
  const tableGap = 12;
  const tableWidth = (contentWidth - tableGap) / 2;
  const drawTable = (x: number, title: string, rows: Array<{ name: string; detail: string; amount: number }>, totalLabel: string, totalAmount: number, accent: string) => {
    const tableHeight = 156;
    roundedCard(x, tableTop, tableWidth, tableHeight, colors.surface);
    pdf.rect(x, tableTop, tableWidth, 30).fill(colors.muted);
    pdf.font('Helvetica-Bold').fontSize(10).fillColor(colors.text).text(title, x + 14, tableTop + 10);
    rows.forEach((row, index) => {
      const rowY = tableTop + 42 + index * 22;
      pdf.font('Helvetica').fontSize(8.5).fillColor(colors.text).text(row.name, x + 14, rowY, { width: tableWidth - 100, ellipsis: true });
      pdf.font('Helvetica').fontSize(7.5).fillColor(colors.slate).text(row.detail, x + 14, rowY + 10, { width: tableWidth - 100, ellipsis: true });
      pdf.font('Helvetica').fontSize(9).fillColor(colors.text).text(money(row.amount), x + tableWidth - 90, rowY + 2, { width: 76, align: 'right' });
    });
    pdf.moveTo(x + 14, tableTop + tableHeight - 31).lineTo(x + tableWidth - 14, tableTop + tableHeight - 31).lineWidth(0.7).strokeColor(colors.border).stroke();
    pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(accent).text(totalLabel, x + 14, tableTop + tableHeight - 20);
    pdf.font('Helvetica-Bold').fontSize(10).fillColor(accent).text(money(totalAmount), x + tableWidth - 90, tableTop + tableHeight - 22, { width: 76, align: 'right' });
  };
  drawTable(left, 'Earnings', [
    { name: 'Basic salary', detail: `${payableDays}/${monthDays} payable days`, amount: basicSalary },
    { name: 'Allowances', detail: 'Monthly salary components', amount: allowances },
    { name: 'Overtime pay', detail: `${Math.round(overtimeMinutes / 60 * 100) / 100} overtime hours`, amount: overtimePay },
    { name: 'Reimbursements', detail: 'Approved expenses', amount: reimbursementAmount },
  ], 'Total earnings', grossSalary, colors.cobalt);
  drawTable(left + tableWidth + tableGap, 'Deductions', [
    { name: 'Configured deductions', detail: 'Salary structure deductions', amount: configuredDeductions },
    { name: 'Absence / leave deduction', detail: `${absentDays} absent or leave days`, amount: absenceDeduction },
    { name: 'Other deductions', detail: 'No additional deductions', amount: Math.max(0, totalDeductions - configuredDeductions - absenceDeduction) },
    { name: 'Additional deductions', detail: 'Not configured', amount: 0 },
  ], 'Total deductions', totalDeductions, colors.red);

  // Net pay callout
  roundedCard(left, 520, contentWidth, 74, colors.softBlue);
  pdf.font('Helvetica-Bold').fontSize(9).fillColor(colors.cobalt).text('NET PAYABLE', left + 20, 538, { characterSpacing: 0.8 });
  pdf.font('Helvetica-Bold').fontSize(22).fillColor(colors.navy).text(money(netPay), left + 20, 553);
  pdf.font('Helvetica').fontSize(8).fillColor(colors.slate).text(`Gross earnings ${money(grossSalary)} less deductions ${money(totalDeductions)}`, left + 230, 551, { width: contentWidth - 250, align: 'right' });
  pdf.font('Helvetica').fontSize(8).fillColor(colors.slate).text(status === 'Paid' && payslip.paidAt ? `Paid on ${new Date(payslip.paidAt).toLocaleDateString('en-IN')}` : 'Payable after payroll approval', left + 230, 566, { width: contentWidth - 250, align: 'right' });

  // Attendance and calculation inputs
  roundedCard(left, 612, contentWidth, 88, colors.surface);
  pdf.font('Helvetica-Bold').fontSize(10).fillColor(colors.text).text('Payroll inputs', left + 18, 628);
  const inputItems = [
    ['Calendar days', String(monthDays)],
    ['Payable days', String(payableDays)],
    ['Absent / leave', String(absentDays)],
    ['Overtime hours', `${Math.round(overtimeMinutes / 60 * 100) / 100}`],
  ];
  inputItems.forEach(([heading, item], index) => {
    const x = left + 18 + index * 118;
    label(heading, x, 650, 104);
    pdf.font('Helvetica-Bold').fontSize(12).fillColor(colors.text).text(item, x, 665);
  });
  pdf.font('Helvetica').fontSize(7.5).fillColor(colors.slate).text('This statement is generated from the approved salary structure, attendance records, overtime, and approved reimbursements for the period.', left + 18, 686, { width: contentWidth - 36 });

  // Footer
  pdf.moveTo(left, 742).lineTo(left + contentWidth, 742).lineWidth(0.7).strokeColor(colors.border).stroke();
  pdf.font('Helvetica').fontSize(7.5).fillColor(colors.slate).text('Vook HRMS - Confidential employee document', left, 754);
  pdf.font('Helvetica').fontSize(7.5).fillColor(colors.slate).text(`Document ${payslip.payslipId}`, left + contentWidth - 150, 754, { width: 150, align: 'right' });
  pdf.end();
};
