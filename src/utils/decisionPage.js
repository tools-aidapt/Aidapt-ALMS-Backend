'use strict';

/**
 * Email Approve / Reject links are opened in a browser. Those GET /decide
 * routes stay JSON for API clients and return a short page for browsers.
 */

function wantsHtml(req) {
  const accept = String((req.headers && req.headers.accept) || '');
  if (!accept.includes('text/html')) return false;
  return req.accepts(['html', 'json']) === 'html';
}

function isEmailDecision(req) {
  const path = String(req.originalUrl || req.url || '').split('?')[0];
  return (req.method === 'GET' || req.method === 'POST') && /\/decide$/.test(path);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function page({ title, message }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;font-family:Arial,Helvetica,sans-serif;background:#f4f7f7;color:#1c2b2b">
  <main style="max-width:420px;margin:12vh auto;padding:32px 28px;background:#fff;border-radius:16px;text-align:center">
    <p style="margin:0 0 8px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#0f766e">Aidapt</p>
    <h1 style="margin:0 0 12px;font-size:22px">${escapeHtml(title)}</h1>
    <p style="margin:0;font-size:15px;line-height:1.5;color:#3d4f4f">${escapeHtml(message)}</p>
  </main>
</body>
</html>`;
}

function sendDecisionPage(res, status, { title, message }) {
  res.status(status).type('html').send(page({ title, message }));
}

/**
 * GET /decide shows this and stops. The decision is recorded only when the
 * form is posted, so a mail scanner that prefetches the link cannot approve it.
 */
function confirmPage({ title, message, actionLabel, token, action, postPath }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;font-family:Arial,Helvetica,sans-serif;background:#f4f7f7;color:#1c2b2b">
  <main style="max-width:420px;margin:12vh auto;padding:32px 28px;background:#fff;border-radius:16px;text-align:center">
    <p style="margin:0 0 8px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#0f766e">Aidapt</p>
    <h1 style="margin:0 0 12px;font-size:22px">${escapeHtml(title)}</h1>
    <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#3d4f4f">${escapeHtml(message)}</p>
    <form method="post" action="${escapeHtml(postPath)}">
      <input type="hidden" name="token" value="${escapeHtml(token)}">
      <input type="hidden" name="action" value="${escapeHtml(action)}">
      <button type="submit" style="appearance:none;border:0;border-radius:999px;background:#0f766e;color:#fff;font-size:15px;padding:12px 22px;cursor:pointer">${escapeHtml(actionLabel)}</button>
    </form>
  </main>
</body>
</html>`;
}

function sendConfirmPage(res, opts) {
  res.status(200).type('html').send(confirmPage(opts));
}

function outcomeFromStatus(status) {
  switch (status) {
    case 'Rejected':
      return { title: 'Rejected', message: 'This request has been rejected.' };
    case 'Manager Approved':
      return {
        title: 'Approved',
        message: 'Approved. It now goes to the final approver.',
      };
    case 'Awaiting Prescription':
      return {
        title: 'Approved',
        message: 'Approved. The days stay off the balance unless the prescription is not accepted.',
      };
    case 'Approved':
      return { title: 'Approved', message: 'This request has been approved.' };
    default:
      return { title: 'Recorded', message: 'Your decision was recorded.' };
  }
}

module.exports = {
  wantsHtml,
  isEmailDecision,
  sendDecisionPage,
  sendConfirmPage,
  outcomeFromStatus,
};
