import test from 'node:test';
import assert from 'node:assert/strict';
import { errorEnvelope, successEnvelope } from '../dist/core/apiResponse.js';
import {
  addSupportCommentSchema,
  createHolidaySchema,
  createModuleSchema,
  createOfficeSchema,
  createSupportTicketSchema,
  saveWorkflowSchema,
  updateCompanyRolePermissionsSchema,
  updateAttendancePolicySchema,
  updatePlatformSettingsSchema,
  updateRolePermissionSchema,
  updateSupportTicketSchema,
} from '../dist/utils/validate.js';

test('success envelopes retain data and the request correlation id', () => {
  assert.deepEqual(successEnvelope({ employeeId: 'emp_1' }, 'req_123'), {
    success: true,
    data: { employeeId: 'emp_1' },
    requestId: 'req_123',
  });
});

test('support mutations reject oversized, malformed, and empty updates', () => {
  assert.equal(createSupportTicketSchema.safeParse({ category: 'Payroll', subject: 'x', description: 'x'.repeat(5001) }).success, false);
  assert.equal(addSupportCommentSchema.safeParse({ body: 'hello', clientMessageId: 'not-a-uuid' }).success, false);
  assert.equal(updateSupportTicketSchema.safeParse({}).success, false);
});

test('administrative mutations constrain master data, policies, settings, and permissions', () => {
  assert.equal(createOfficeSchema.safeParse({ name: 'Head Office', code: 'H'.repeat(21) }).success, false);
  assert.equal(createHolidaySchema.safeParse({ dateKey: '2026-8-23', name: 'Holiday' }).success, false);
  assert.equal(updateAttendancePolicySchema.safeParse({ weeklyOffs: [7] }).success, false);
  assert.equal(updateAttendancePolicySchema.safeParse({}).success, false);
  assert.equal(createModuleSchema.safeParse({ name: 'Payroll', availableFor: ['UNLIMITED'] }).success, false);
  assert.equal(updateRolePermissionSchema.safeParse({ role: 'ROOT', permission: 'Dashboard', isGranted: true }).success, false);
  assert.equal(updatePlatformSettingsSchema.safeParse({ unapproved: { enabled: true } }).success, false);
  assert.equal(updatePlatformSettingsSchema.safeParse({ security: { sessionTimeout: 30 } }).success, true);
});

test('company administration workflows and permissions accept only bounded, supported values', () => {
  assert.equal(updateCompanyRolePermissionsSchema.safeParse({
    role: 'HR',
    permissions: { 'Workforce â€” View': true, unrecognized: true },
  }).success, false);
  assert.equal(saveWorkflowSchema.safeParse({
    steps: [{ order: 2, role: 'HR', action: 'Review & Approve', escalateAfter: 24 }],
    autoEscalate: true,
    escalateHours: 24,
  }).success, false);
  assert.equal(saveWorkflowSchema.safeParse({
    steps: [{ order: 1, role: 'HR', action: 'Review & Approve', escalateAfter: 24 }],
    autoEscalate: true,
    escalateHours: 24,
  }).success, true);
});

test('legacy controller errors normalize into the API error contract', () => {
  assert.deepEqual(errorEnvelope(409, { message: 'Payroll already finalized', errors: { period: ['duplicate'] } }, 'req_456'), {
    success: false,
    message: 'Payroll already finalized',
    error: {
      code: 'CONFLICT',
      message: 'Payroll already finalized',
      details: { period: ['duplicate'] },
      requestId: 'req_456',
    },
  });
});
