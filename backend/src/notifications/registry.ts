export type NotificationSeverity = 'INFO' | 'SUCCESS' | 'WARNING' | 'CRITICAL';

export type NotificationEventType =
  | 'support.ticket.created'
  | 'support.ticket.reply'
  | 'support.ticket.status'
  | 'workflow.approval.required'
  | 'workflow.approval.escalated'
  | (string & {});

export type NotificationIntent = {
  eventType: NotificationEventType;
  category: string;
  severity?: NotificationSeverity;
  title: string;
  message: string;
  recipientIds: string[];
  eventKey: string;
  groupKey?: string;
  entityType?: string;
  entityId?: unknown;
  commentId?: unknown;
  action?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  companyId?: unknown;
};

export const notificationDefaults: Record<string, { enabled: boolean; severity: NotificationSeverity }> = {
  'support.ticket.created': { enabled: true, severity: 'INFO' },
  'support.ticket.reply': { enabled: true, severity: 'INFO' },
  'support.ticket.status': { enabled: true, severity: 'INFO' },
  'workflow.approval.required': { enabled: true, severity: 'WARNING' },
  'workflow.approval.escalated': { enabled: true, severity: 'WARNING' },
};

export function isMandatory(intent: NotificationIntent): boolean {
  return (intent.severity ?? notificationDefaults[intent.eventType]?.severity ?? 'INFO') === 'CRITICAL';
}
