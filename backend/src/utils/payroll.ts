export interface PayrollInputs {
  annualCtc: number;
  absentDays: number;
  monthDays?: number;
  payableDays?: number;
  basicAnnual?: number;
  allowancesAnnual?: number;
  deductionsAnnual?: number;
  overtimeMinutes?: number;
  reimbursementAmount?: number;
  overtimeMultiplier?: number;
}

export interface PayrollResult {
  grossSalary: number;
  totalDeductions: number;
  netPay: number;
}

export interface PayrollBreakdown extends PayrollResult {
  annualCtc: number;
  monthDays: number;
  payableDays: number;
  absentDays: number;
  basicSalary: number;
  allowances: number;
  overtimeMinutes: number;
  overtimePay: number;
  reimbursementAmount: number;
  configuredDeductions: number;
  absenceDeduction: number;
}

/** Deterministic v1 payroll calculation. Keep business rules out of controllers. */
export function calculatePayrollBreakdown({ annualCtc, absentDays, monthDays: configuredMonthDays, payableDays: configuredPayableDays, basicAnnual, allowancesAnnual, deductionsAnnual, overtimeMinutes = 0, reimbursementAmount = 0, overtimeMultiplier = 1.5 }: PayrollInputs): PayrollBreakdown {
  const monthDays = Math.max(1, monthDaysOrDefault(configuredMonthDays));
  const payableDays = Math.max(0, Math.min(monthDays, payableDaysOrDefault(configuredPayableDays, monthDays)));
  const baseMonthly = Math.round((basicAnnual ?? annualCtc / 12) * (payableDays / monthDays));
  const basicSalary = basicAnnual === undefined ? baseMonthly : Math.round(basicAnnual / 12 * (payableDays / monthDays));
  const allowances = allowancesAnnual === undefined ? Math.round(baseMonthly * 0.15) : Math.round(allowancesAnnual / 12 * (payableDays / monthDays));
  const overtimeRate = (basicSalary / Math.max(1, monthDays) / 8) * Math.max(0, overtimeMultiplier);
  const normalizedOvertimeMinutes = Math.max(0, overtimeMinutes);
  const normalizedReimbursementAmount = Math.max(0, reimbursementAmount);
  const overtimePay = Math.round(normalizedOvertimeMinutes / 60 * overtimeRate);
  const grossWithAllowance = basicSalary + allowances + overtimePay + normalizedReimbursementAmount;
  const configuredDeductions = Math.round((deductionsAnnual ?? 0) / 12 * (payableDays / monthDays));
  const normalizedAbsentDays = Math.max(0, absentDays);
  const absenceDeduction = Math.round(normalizedAbsentDays * (grossWithAllowance / 26));
  const totalDeductions = configuredDeductions + absenceDeduction;
  return {
    annualCtc,
    monthDays,
    payableDays,
    absentDays: normalizedAbsentDays,
    basicSalary,
    allowances,
    overtimeMinutes: normalizedOvertimeMinutes,
    overtimePay,
    reimbursementAmount: normalizedReimbursementAmount,
    configuredDeductions,
    absenceDeduction,
    grossSalary: grossWithAllowance,
    totalDeductions,
    netPay: Math.max(0, grossWithAllowance - totalDeductions),
  };
}

/** Backwards-compatible summary API used by existing callers and tests. */
export function calculatePayroll(input: PayrollInputs): PayrollResult {
  const { grossSalary, totalDeductions, netPay } = calculatePayrollBreakdown(input);
  return { grossSalary, totalDeductions, netPay };
}

function monthDaysOrDefault(value: unknown): number { return Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 30; }
function payableDaysOrDefault(value: unknown, fallback: number): number { return Number.isFinite(Number(value)) ? Number(value) : fallback; }
