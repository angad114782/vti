import { z, ZodSchema } from 'zod';
import { Request, Response, NextFunction } from 'express';
import { AppError } from '../core/AppError';
import { PERMISSIONS } from '../config/access';

/** Rejects non-ObjectId strings before they reach Mongoose. */
export const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID format');

export function validateId(id: string): void {
  const result = objectIdSchema.safeParse(id);
  if (!result.success) throw new AppError('VALIDATION_ERROR', 'Invalid ID format', 400);
}

/** Middleware factory — parses req.body against a zod schema, rejects with 400 on failure. */
export function validateBody<T extends ZodSchema>(schema: T) {
  return (req: Request, res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ message: 'Validation error', errors: result.error.flatten().fieldErrors });
      return;
    }
    req.body = result.data;
    next();
  };
}

/** Middleware factory for route parameters such as resource IDs. */
export function validateParams<T extends ZodSchema>(schema: T) {
  return (req: Request, res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.params);
    if (!result.success) {
      res.status(400).json({ message: 'Validation error', errors: result.error.flatten().fieldErrors });
      return;
    }
    req.params = result.data as typeof req.params;
    next();
  };
}

/** Express router.param handler for any MongoDB resource identifier. */
export function validateObjectIdParam(_req: Request, _res: Response, next: NextFunction, value: string): void {
  try {
    validateId(value);
    next();
  } catch (error) {
    next(error);
  }
}

// ── Auth ────────────────────────────────────────────────────────────────────
export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(32, 'Invalid or expired reset link'),
  newPassword: z.string().min(8, 'Password must be at least 8 characters'),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, 'Password must be at least 8 characters'),
});

export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1),
});

// ── Employee Profile ─────────────────────────────────────────────────────────
export const updateProfileSchema = z.object({
  name:  z.string().min(1, 'Name is required').optional(),
  email: z.string().email('Invalid email').optional(),
});

// ── Companies ────────────────────────────────────────────────────────────────
const planEnum = z.string().min(1);
const companyStatusEnum = z.enum(['ACTIVE', 'TRIAL', 'EXPIRED', 'SUSPENDED']);

export const createCompanySchema = z.object({
  name: z.string().min(1),
  industry: z.string().optional(),
  email: z.string().email().optional().or(z.literal('')),
  phone: z.string().optional(),
  address: z.string().optional(),
  timezone: z.string().min(1).optional(),
  plan: planEnum.optional(),
  status: companyStatusEnum.optional(),
  planExpiry: z.string().datetime({ offset: true }).optional().or(z.string().regex(/^\d{4}-\d{2}-\d{2}/)).optional(),
  adminName: z.string().min(1, 'Admin name is required'),
  adminEmail: z.string().email('Admin email must be valid'),
  adminPassword: z.string().min(8).optional(),
  paymentStatus: z.enum(['PENDING', 'PAID']).optional(),
  paymentReference: z.string().max(200).optional(),
  paymentNotes: z.string().max(2000).optional(),
  paymentDate: z.string().optional(),
});

export const updateCompanySchema = createCompanySchema.partial();

// ── Employees ────────────────────────────────────────────────────────────────
export const createEmployeeSchema = z.object({
  name: z.string().min(1),
  email: z.string().email().optional().or(z.literal('')),
  departmentId: objectIdSchema,
  designation: z.string().optional(),
  shiftType: z.string().optional(),
  shiftTiming: z.string().optional(),
  joiningDate: z.string().optional(),
  annualCtc: z.coerce.number().min(0).optional(),
  employmentType: z.string().optional(),
  bankName: z.string().optional(),
  branchName: z.string().optional(),
  accountHolder: z.string().optional(),
  managerId: objectIdSchema.optional(),
  createAccess: z.boolean().optional(),
  role: z.enum(['COMPANY_ADMIN', 'HR', 'SUPERVISOR', 'MANAGER', 'FINANCE', 'EMPLOYEE']).optional(),
});

export const updateEmployeeSchema = z.object({
  departmentId: objectIdSchema.optional(),
  department: z.string().optional(),
  designation: z.string().optional(),
  shiftType: z.string().optional(),
  shiftTiming: z.string().optional(),
  annualCtc: z.coerce.number().min(0).optional(),
  status: z.enum(['Invited', 'Onboarding', 'Active', 'Inactive', 'NoticePeriod', 'Terminated', 'Archived']).optional(),
  bankName: z.string().optional(),
  branchName: z.string().optional(),
  accountHolder: z.string().optional(),
  managerId: objectIdSchema.optional(),
  version: z.coerce.number().int().nonnegative().optional(),
});

// ── Leaves / Approvals ───────────────────────────────────────────────────────
const leaveStatusEnum = z.enum(['Pending', 'Approved', 'Rejected']);
const approvalStatusEnum = z.enum(['Pending', 'Approved', 'Rejected']);

export const applyLeaveSchema = z.object({
  leaveType: z.string().min(1),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'startDate must be YYYY-MM-DD'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'endDate must be YYYY-MM-DD'),
  reason: z.string().optional(),
  isHalfDay: z.boolean().optional(),
});

export const updateLeaveStatusSchema = z.object({
  status: leaveStatusEnum,
  version: z.coerce.number().int().nonnegative().optional(),
});

export const updateApprovalSchema = z.object({
  status: approvalStatusEnum,
  version: z.coerce.number().int().nonnegative().optional(),
});

// ── Expenses ─────────────────────────────────────────────────────────────────
export const submitExpenseSchema = z.object({
  category: z.string().min(1),
  amount: z.coerce.number().positive(),
  description: z.string().optional(),
  receiptUrl: z.string().optional(),
});

export const updateExpenseSchema = z.object({
  status: z.enum(['Pending', 'Approved', 'Rejected']),
  version: z.coerce.number().int().nonnegative().optional(),
});

// ── Documents ────────────────────────────────────────────────────────────────
export const createDocumentSchema = z.object({
  name: z.string().min(1),
  category: z.string().min(1),
  visibility: z.string().optional(),
  version: z.string().optional(),
  fileSize: z.string().optional(),
  fileUrl: z.string().optional(),
});

// ── Attendance ───────────────────────────────────────────────────────────────
export const createAttendanceSchema = z.object({
  employeeId: z.string().min(1),
  date:       z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'date must be YYYY-MM-DD'),
  checkIn:    z.string().regex(/^\d{2}:\d{2}$/, 'checkIn must be HH:MM').optional(),
  checkOut:   z.string().regex(/^\d{2}:\d{2}$/, 'checkOut must be HH:MM').optional(),
  status:     z.enum(['Present', 'Late', 'Absent', 'Leave', 'Holiday']),
  notes:      z.string().optional(),
});

export const createAttendanceCorrectionSchema = z.object({
  attendanceId: objectIdSchema,
  checkIn: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  checkOut: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  status: z.enum(['Present', 'Late', 'Absent', 'Leave', 'Holiday']).optional(),
  reason: z.string().trim().min(3).max(1000),
});

export const reviewAttendanceCorrectionSchema = z.object({
  status: z.enum(['Approved', 'Rejected']),
  reviewerNote: z.string().max(1000).optional(),
});

// ── Company-Admin Users ──────────────────────────────────────────────────────
const userRoleEnum = z.enum(['COMPANY_ADMIN', 'HR', 'SUPERVISOR', 'MANAGER', 'FINANCE', 'EMPLOYEE']);

export const createUserSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  role: userRoleEnum,
  password: z.string().min(8).optional(),
});

export const updateUserSchema = z.object({
  role: userRoleEnum.optional(),
  isActive: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, { message: 'At least one user field is required' });

// ── Subscriptions / Plans ────────────────────────────────────────────────────
export const createPlanSchema = z.object({
  name: z.string().min(1),
  type: planEnum,
  price: z.coerce.number().min(0),
  maxUsers: z.coerce.number().int().min(1),
  features: z.array(z.string()).optional(),
});

export const updatePlanSchema = z.object({
  name: z.string().optional(),
  price: z.coerce.number().min(0).optional(),
  maxUsers: z.coerce.number().int().min(1).optional(),
  features: z.array(z.string()).optional(),
  isActive: z.boolean().optional(),
});

export const assignPlanSchema = z.object({
  companyId: z.string().min(1),
  plan: planEnum,
  billingCycle: z.enum(['Monthly', 'Quarterly', 'Annual']).optional(),
  months: z.coerce.number().int().min(1).max(36).optional(),
});

export const updateSubscriptionSchema = z.object({
  billingCycle: z.enum(['Monthly', 'Quarterly', 'Annual']).optional(),
  isActive: z.boolean().optional(),
  endDate: z.string().datetime({ offset: true }).optional().or(z.string().regex(/^\d{4}-\d{2}-\d{2}/)).optional(),
});

export const createOfflinePaymentSchema = z.object({
  companyId: objectIdSchema,
  subscriptionId: objectIdSchema.optional(),
  plan: z.string().min(1).optional(),
  billingCycle: z.enum(['Monthly', 'Quarterly', 'Annual']).optional(),
  amount: z.coerce.number().min(0).optional(),
  status: z.enum(['PENDING', 'PAID', 'FAILED', 'CANCELLED', 'REFUNDED']).optional(),
  paidAt: z.string().optional(), reference: z.string().max(200).optional(), notes: z.string().max(2000).optional(),
});
export const updatePaymentSchema = z.object({ status: z.enum(['PENDING', 'PAID', 'FAILED', 'CANCELLED', 'REFUNDED']).optional(), paidAt: z.string().optional(), reference: z.string().max(200).optional(), notes: z.string().max(2000).optional() });
export const checkoutSchema = z.object({
  company: z.object({ name: z.string().min(1), industry: z.string().optional(), email: z.string().email().optional().or(z.literal('')), phone: z.string().optional(), address: z.string().optional(), timezone: z.string().optional() }),
  admin: z.object({ name: z.string().min(1), email: z.string().email(), password: z.string().min(8) }), plan: z.string().min(1),
});
export const verifyEmailSchema = z.object({ token: z.string().min(32) });

// Support and notifications
const supportStatusEnum = z.enum(['PENDING', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']);
const supportPriorityEnum = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
export const idParamsSchema = z.object({ id: objectIdSchema });
export const createSupportTicketSchema = z.object({
  companyId: objectIdSchema.optional(),
  category: z.string().trim().min(1).max(100),
  subject: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(5000),
  priority: supportPriorityEnum.optional(),
});
export const updateSupportTicketSchema = z.object({
  status: supportStatusEnum.optional(),
  priority: supportPriorityEnum.optional(),
  assignedTo: objectIdSchema.nullable().optional(),
}).refine((value) => Object.keys(value).length > 0, { message: 'At least one update is required' });
export const addSupportCommentSchema = z.object({
  body: z.string().trim().min(1).max(5000),
  clientMessageId: z.string().uuid().optional(),
  isInternal: z.boolean().optional(),
});
export const markNotificationsReadSchema = z.object({ ids: z.array(objectIdSchema).min(1).max(100) });
export const updateNotificationPreferencesSchema = z.object({
  preferences: z.record(z.string().min(1).max(120), z.boolean()).refine((value) => Object.keys(value).length <= 100, 'Too many preferences'),
});

// Office masters, attendance policy, and platform administration
const timeOfDaySchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Time must use HH:MM format');
export const createOfficeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().min(1).max(20),
  address: z.string().trim().max(500).optional(),
  timezone: z.string().trim().min(1).max(100).optional(),
});
export const createDepartmentSchema = z.object({
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().min(1).max(20).optional(),
});
export const createHolidaySchema = z.object({
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dateKey must be YYYY-MM-DD'),
  name: z.string().trim().min(1).max(120),
  type: z.string().trim().min(1).max(50).optional(),
  isOptional: z.boolean().optional(),
});
export const updateAttendancePolicySchema = z.object({
  standardStart: timeOfDaySchema.optional(),
  standardEnd: timeOfDaySchema.optional(),
  graceMinutes: z.coerce.number().int().min(0).max(240).optional(),
  overtimeAfterMinutes: z.coerce.number().int().min(0).max(1440).optional(),
  breakMinutes: z.coerce.number().int().min(0).max(720).optional(),
  weeklyOffs: z.array(z.coerce.number().int().min(0).max(6)).min(1).max(7).optional(),
}).refine((value) => Object.keys(value).length > 0, { message: 'At least one policy setting is required' });

const platformSettingsSectionSchema = z.record(z.string().trim().min(1).max(100), z.unknown())
  .refine((value) => Object.keys(value).length <= 100, 'Too many settings in a section');
export const updatePlatformSettingsSchema = z.object({
  general: platformSettingsSectionSchema.optional(),
  security: platformSettingsSectionSchema.optional(),
  notifications: platformSettingsSectionSchema.optional(),
  system: platformSettingsSectionSchema.optional(),
}).refine((value) => Object.keys(value).length > 0, { message: 'At least one settings section is required' });

// Super-admin module and role-permission administration
const companyRoleSchema = z.enum(['COMPANY_ADMIN', 'HR', 'SUPERVISOR', 'MANAGER', 'FINANCE', 'EMPLOYEE']);
const modulePlanSchema = z.enum(['BASIC', 'PRO', 'ENTERPRISE']);
const permissionValues = Object.values(PERMISSIONS) as [string, ...string[]];
const permissionSchema = z.enum(permissionValues);
export const toggleModuleSchema = z.object({
  companyId: objectIdSchema,
  moduleId: objectIdSchema,
  isEnabled: z.boolean(),
});
export const createModuleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).optional(),
  availableFor: z.array(modulePlanSchema).max(3).optional(),
});
export const updateModuleSchema = createModuleSchema.partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'At least one module field is required' });
export const updateRolePermissionSchema = z.object({
  role: companyRoleSchema,
  permission: permissionSchema,
  isGranted: z.boolean(),
});
export const createCompanyDepartmentSchema = z.object({
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().min(1).max(20),
});
export const updateCompanyDepartmentSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  isActive: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, { message: 'At least one department field is required' });
export const provisionEmployeeAccountSchema = z.object({
  email: z.string().trim().email().optional(),
  role: companyRoleSchema.optional(),
});
export const updateCompanySettingsSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  industry: z.string().trim().max(120).optional(),
  email: z.string().trim().email().optional().or(z.literal('')),
  phone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(500).optional(),
  timezone: z.string().trim().min(1).max(100).optional(),
}).refine((value) => Object.keys(value).length > 0, { message: 'At least one company field is required' });
export const toggleCompanyModuleSchema = z.object({ isEnabled: z.boolean() });
export const updateCompanyRolePermissionsSchema = z.object({
  role: companyRoleSchema,
  permissions: z.record(permissionSchema, z.boolean())
    .refine((value) => Object.keys(value).length > 0, 'At least one permission is required'),
});

const workflowTypeSchema = z.enum(['leave', 'expense', 'correction']);
const workflowStepSchema = z.object({
  order: z.coerce.number().int().min(1).max(10),
  role: z.enum(['SUPERVISOR', 'MANAGER', 'HR', 'COMPANY_ADMIN']),
  action: z.enum(['Review & Approve', 'Final Approval', 'Acknowledge', 'Notify Only']),
  escalateAfter: z.coerce.number().int().min(0).max(720),
});
export const workflowTypeParamsSchema = z.object({ type: workflowTypeSchema });
export const saveWorkflowSchema = z.object({
  steps: z.array(workflowStepSchema).min(1).max(10),
  autoEscalate: z.boolean(),
  escalateHours: z.coerce.number().int().min(1).max(720),
}).refine(
  (value) => value.steps.every((step, index) => step.order === index + 1),
  { message: 'Workflow steps must have sequential order values' },
);
export const delegateWorkflowSchema = z.object({ userId: objectIdSchema });

// ── Payroll ──────────────────────────────────────────────────────────────────
export const runPayrollSchema = z.object({
  month: z.coerce.number().int().min(1).max(12),
  year: z.coerce.number().int().min(2000).max(2100),
  employeeIds: z.array(z.string()).optional(),
});

export const upsertSalaryStructureSchema = z.object({
  employeeId: z.string().min(1),
  annualCtc: z.coerce.number().finite().positive(),
  basicAnnual: z.coerce.number().finite().min(0).optional(),
  allowancesAnnual: z.coerce.number().finite().min(0).optional(),
  deductionsAnnual: z.coerce.number().finite().min(0).optional(),
  effectiveFrom: z.string().datetime().optional(),
});

// ── Shifts ───────────────────────────────────────────────────────────────────
export const createShiftSchema = z.object({
  employeeId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'date must be YYYY-MM-DD'),
  shiftName: z.enum(['Morning', 'Evening', 'Night']),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  endTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  notes: z.string().optional(),
});

export const updateShiftSchema = z.object({
  shiftName: z.enum(['Morning', 'Evening', 'Night']).optional(),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  endTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  status: z.enum(['Assigned', 'Completed', 'Cancelled']).optional(),
  notes: z.string().optional(),
  version: z.coerce.number().int().nonnegative().optional(),
});

export const workflowActionSchema = z.object({
  action: z.enum(['approve', 'reject', 'cancel']),
  version: z.coerce.number().int().nonnegative().optional(),
  reason: z.string().max(1000).optional(),
});

export const employeeActionSchema = z.object({
  action: z.enum(['activate', 'start_onboarding', 'start_notice', 'terminate', 'archive']),
  version: z.coerce.number().int().nonnegative().optional(),
});
