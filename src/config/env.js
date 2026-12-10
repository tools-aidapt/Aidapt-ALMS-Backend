'use strict';

const dotenv = require('dotenv');
dotenv.config();

/**
 * Centralised env loading + validation.
 * Throws on startup if required variables are missing, so the process
 * never boots into a half-configured state.
 */

function required(name) {
  const value = process.env[name];
  if (value === undefined || value === null || value === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optional(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

function toInt(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

const env = {
  port: toInt(optional('PORT', '4000'), 4000),
  nodeEnv: optional('NODE_ENV', 'development'),

  db: {
    connectionString: required('DATABASE_URL'),
    // Set DATABASE_SSL_REJECT_UNAUTHORIZED=false only if a proxy presents a
    // certificate this process cannot verify. The default checks the Supabase CA.
    sslRejectUnauthorized: optional('DATABASE_SSL_REJECT_UNAUTHORIZED', 'true') !== 'false',
  },

  supabase: {
    url: required('SUPABASE_URL'),
    anonKey: required('SUPABASE_ANON_KEY'),
    serviceRoleKey: required('SUPABASE_SERVICE_ROLE_KEY'),
    // Access tokens are verified via the project JWKS (asymmetric keys), derived
    // from SUPABASE_URL — so no shared secret is required. Kept optional for
    // legacy HS256 projects.
    jwtSecret: optional('SUPABASE_JWT_SECRET', ''),
    // Private bucket. Created on first upload when the service role can.
    // Files stay in the database when storage is unreachable.
    storageBucket: optional('SUPABASE_STORAGE_BUCKET', 'employee-uploads'),
  },

  geofence: {
    defaultRadiusMeters: toInt(optional('OFFICE_GEOFENCE_DEFAULT_RADIUS_M', '50'), 50),
  },

  email: {
    from: optional('EMAIL_FROM', 'alms@aidapt.co'),
    n8nWebhookUrl: optional('N8N_EMAIL_WEBHOOK_URL', ''),
    n8nWebhookToken: optional('N8N_WEBHOOK_TOKEN', ''),
    // Dedicated webhook for the password-reset OTP; falls back to the general one.
    passwordResetWebhookUrl:
      optional('N8N_PASSWORD_RESET_WEBHOOK_URL', '') ||
      optional('N8N_EMAIL_WEBHOOK_URL', ''),
    // Check-in / check-out reminders. The leave-email webhook ignores
    // attendance.reminder, so an empty dedicated URL must not fall back to it.
    attendanceReminderWebhookUrl:
      optional('N8N_ATTENDANCE_REMINDER_WEBHOOK_URL', '') ||
      'https://aidapt.app.n8n.cloud/webhook/aims-email',
    // Who is told when an employee has a birthday. Comma-separated.
    birthdayNotifyEmails: optional(
      'BIRTHDAY_NOTIFY_EMAILS',
      'hitesh@aidapt.co,komal@aidapt.co,m.ateeb@aidapt.co'
    ),
  },

  appBaseUrl: optional('APP_BASE_URL', 'http://localhost:4000'),

  // Second step of leave approval. Every request is emailed to the employee's
  // manager first; after they approve, this person gets the final decision.
  leave: {
    finalApproverEmail: optional('LEAVE_FINAL_APPROVER_EMAIL', 'hitesh@aidapt.co'),
  },

  // Express "trust proxy" setting — needed for correct client IPs (rate limiting)
  // behind a proxy/load balancer. e.g. "1" (first hop) or "true". Empty = off.
  trustProxy: optional('TRUST_PROXY', ''),

  // Browsers that may call the API with credentials. Comma-separated, no trailing slash.
  webOrigins: optional(
    'WEB_ORIGINS',
    'http://localhost:5173,http://localhost:4173,https://alms.aidaptnow.com,https://www.alms.aidaptnow.com'
  ),

  // Shared secret for the machine-triggered job endpoints (e.g. n8n / pg_cron
  // calling POST /api/jobs/mark-absent). Distinct from user auth. Empty = the
  // job endpoints are disabled (503) so they're never left open.
  jobsSecret: optional('JOBS_SECRET', ''),

  // ClickUp finance mirror. The API key is optional so the rest of ALMS still
  // boots when it is unset; finance sync returns 503 until it is set.
  clickup: {
    apiKey: optional('CLICKUP_API_KEY', ''),
    financeListId: optional('CLICKUP_FINANCE_LIST_ID', '901217808335'),
    workspaceId: optional('CLICKUP_WORKSPACE_ID', '9012897228'),
  },
};

env.isProduction = env.nodeEnv === 'production';

module.exports = env;
