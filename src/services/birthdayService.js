'use strict';

const { query } = require('../config/db');
const env = require('../config/env');
const { todayPktDateStr } = require('../utils/dateUtils');
const {
  birthdayOn,
  birthdaySentence,
  birthdaySubject,
  formatDisplayDate,
} = require('../utils/birthday');

const LOG_TABLE = 'birthday_notification_log';

function notifyRecipients() {
  return String(env.email.birthdayNotifyEmails || '')
    .split(/[,;]/)
    .map((e) => e.trim().toLowerCase())
    .filter((e, i, arr) => e && arr.indexOf(e) === i);
}

async function ensureLogTable() {
  await query(
    `CREATE TABLE IF NOT EXISTS ${LOG_TABLE} (
       for_date     date PRIMARY KEY,
       employee_ids uuid[] NOT NULL,
       created_at   timestamptz NOT NULL DEFAULT now()
     )`
  );
}

/**
 * Active employees whose birthday is `dateStr` (PKT calendar day).
 * Names and photos only — the year of birth stays off this list.
 * @returns {Promise<Array<{id: string, name: string, photoUrl: string|null}>>}
 */
async function listBirthdaysOn(dateStr) {
  const { rows } = await query(
    `SELECT id, name, photo_url, date_of_birth
       FROM employees
      WHERE status = 'Active'
        AND date_of_birth IS NOT NULL
        AND name IS NOT NULL
        AND btrim(name) <> ''
      ORDER BY name ASC`
  );
  return rows
    .filter((row) => birthdayOn(row.date_of_birth, dateStr))
    .map((row) => ({
      id: row.id,
      name: String(row.name).trim(),
      photoUrl: row.photo_url || null,
    }));
}

async function claim(dateStr, employeeIds) {
  const insert = () =>
    query(
      `INSERT INTO ${LOG_TABLE} (for_date, employee_ids)
       VALUES ($1, $2::uuid[])
       ON CONFLICT (for_date) DO NOTHING
       RETURNING for_date`,
      [dateStr, employeeIds]
    );
  try {
    const { rows } = await insert();
    return rows.length > 0;
  } catch (err) {
    if (!err || err.code !== '42P01') throw err;
    await ensureLogTable();
    const { rows } = await insert();
    return rows.length > 0;
  }
}

async function release(dateStr) {
  try {
    await query(`DELETE FROM ${LOG_TABLE} WHERE for_date = $1`, [dateStr]);
  } catch (err) {
    if (!err || err.code !== '42P01') throw err;
  }
}

/**
 * Email Hitesh, Komal and Ateeb when anyone has a birthday on `dateStr`.
 * One notice per day. `force` clears that day's claim and sends again.
 */
async function notifyBirthdays(dateStr = todayPktDateStr(), opts = {}) {
  const date = dateStr || todayPktDateStr();
  const people = await listBirthdaysOn(date);
  const recipients = notifyRecipients();
  if (!people.length) {
    return { date, sent: false, reason: 'none', people: [], recipients, emails: [] };
  }
  if (!recipients.length) {
    return { date, sent: false, reason: 'no_recipients', people, recipients, emails: [] };
  }
  if (opts.force) await release(date);
  const claimed = await claim(
    date,
    people.map((p) => p.id)
  );
  if (!claimed) {
    return { date, sent: false, reason: 'already_sent', people, recipients, emails: [] };
  }

  const names = people.map((p) => p.name);
  const sentence = birthdaySentence(names);
  const subject = birthdaySubject(names);
  const dateLabel = formatDisplayDate(date);
  const html = buildBirthdayHtml({ sentence, dateLabel, names });
  // n8n sends these. One item per mailbox, same notice.
  const emails = recipients.map((to) => ({ to, subject, html }));

  return { date, sent: true, reason: 'sent', people, recipients, emails };
}

function buildBirthdayHtml({ sentence, dateLabel, names }) {
  const rows = names
    .map(
      (name) =>
        `<tr><td style="padding:14px 18px;border-bottom:1px solid #E6E9EF;font-size:14px;font-weight:600;color:#0B1220">${escapeHtml(name)}</td></tr>`
    )
    .join('');
  return `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:0;background:#F7F8FA;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F7F8FA;padding:24px 12px">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border:1px solid #E6E9EF;border-radius:12px;overflow:hidden">
          <tr>
            <td style="background:#07111F;padding:22px 28px">
              <div style="font-size:20px;font-weight:700;color:#FFFFFF;letter-spacing:-0.02em">Aidapt<span style="color:#14B8A6">.</span></div>
              <div style="margin-top:4px;font-size:12px;color:rgba(255,255,255,0.65);letter-spacing:0.06em;text-transform:uppercase">Attendance &amp; Leave · ALMS</div>
            </td>
          </tr>
          <tr><td style="height:3px;background:#14B8A6;font-size:0;line-height:0">&nbsp;</td></tr>
          <tr>
            <td style="padding:28px">
              <p style="margin:0 0 8px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#0F766E;font-weight:600">${escapeHtml(dateLabel)}</p>
              <h1 style="margin:0 0 18px;font-size:22px;line-height:1.35;color:#0B1220;font-weight:600">${escapeHtml(sentence)}</h1>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #E6E9EF;border-radius:8px;overflow:hidden">
                ${rows}
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;background:#F7F8FA;border-top:1px solid #E6E9EF">
              <p style="margin:0;font-size:11px;color:#5B6575">Sent by Aidapt ALMS</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

module.exports = {
  listBirthdaysOn,
  notifyBirthdays,
  ensureLogTable,
  notifyRecipients,
};
