import nodemailer from 'nodemailer';

function emailConfigurationReady(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM && process.env.CLIENT_URL);
}

function createTransport() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

export async function sendPasswordResetEmail(to: string, name: string, token: string): Promise<void> {
  if (!emailConfigurationReady()) throw new Error('Password reset email is not configured');

  const clientUrl = String(process.env.PUBLIC_APP_URL || process.env.CLIENT_URL?.split(',')[0]).replace(/\/$/, '');
  const resetUrl = `${clientUrl}/reset-password?token=${encodeURIComponent(token)}`;
  await createTransport().sendMail({
    from: process.env.SMTP_FROM,
    to,
    subject: 'Reset your Vook password',
    text: `Hello ${name},\n\nUse this link to reset your Vook password: ${resetUrl}\n\nThis link expires in 60 minutes and can be used only once. If you did not request this, you can ignore this email.`,
    html: `<p>Hello ${name},</p><p>Use the button below to reset your Vook password. This link expires in 60 minutes and can be used only once.</p><p><a href="${resetUrl}" style="display:inline-block;padding:10px 16px;background:#2563eb;color:#fff;border-radius:6px;text-decoration:none">Reset password</a></p><p>If you did not request this, you can ignore this email.</p>`,
  });
}
