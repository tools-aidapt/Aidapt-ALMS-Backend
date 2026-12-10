'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { EventEmitter } = require('events');
const { spawnSync } = require('child_process');
const path = require('path');

const app = require('../src/app');
const { AppError } = require('../src/middleware/errorHandler');
const { setSessionCookie } = require('../src/middleware/auth');
const { requestLogger, redact } = require('../src/middleware/requestLogger');
const leaveCtrl = require('../src/controllers/leaveController');
const remoteCtrl = require('../src/controllers/remoteWorkController');
const leaveService = require('../src/services/leaveService');
const remoteWorkService = require('../src/services/remoteWorkService');
const Employee = require('../src/models/Employee');
const LeaveRequest = require('../src/models/LeaveRequest');
const holidayService = require('../src/services/holidayService');
const emailService = require('../src/services/emailService');
const db = require('../src/config/db');
const AttendancePunch = require('../src/models/AttendancePunch');
const EmployeeMonthlyStrike = require('../src/models/EmployeeMonthlyStrike');
const strikeService = require('../src/services/strikeService');
const {
  buildEmployeeMonthlyInsight,
  toMonthEndReport,
} = require('../src/services/reportService');

const EMP = '11111111-1111-1111-1111-111111111111';
const MGR = '22222222-2222-2222-2222-222222222222';

function request(method, urlPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      const req = http.request(
        { port, method, path: urlPath, headers },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            server.close();
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
            resolve({ status: res.statusCode, headers: res.headers, text, json });
          });
        }
      );
      req.on('error', (err) => {
        server.close();
        reject(err);
      });
      if (body) req.write(body);
      req.end();
    });
  });
}

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    contentType: null,
    type(value) {
      this.contentType = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

const EMP_RECORD = {
  id: 'e1',
  fields: {
    Name: 'Alice',
    Team: ['t1'],
    AssignedShift: ['s1'],
    EmploymentStatus: 'Full-time',
    DateOfJoining: '2024-01-15',
    MonthlySalary: 22000,
  },
};

const shift9to18 = {
  id: 's1',
  fields: { StartTime: '09:00', EndTime: '18:00', WorkingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] },
};

function punch(partial) {
  return {
    employeeId: 'e1',
    employeeName: 'Alice',
    teamName: 'Ops',
    lateByMinutes: 0,
    overtimeHours: null,
    isLate: false,
    mode: 'Office',
    workedMinutes: 540,
    checkInTime: '09:05',
    checkOutTime: '18:05',
    ...partial,
  };
}

describe('public signup is closed', () => {
  test('POST /api/auth/register returns 403 and does not create an account', async () => {
    const res = await request('POST', '/api/auth/register', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'New Person',
        email: 'new.person@example.com',
        password: 'long-enough-password',
      }),
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.error.code, 'REGISTRATION_DISABLED');
  });
});

describe('email links confirm before they record a decision', () => {
  test('GET leave decide returns a confirm form and does not call the service', async (t) => {
    const decide = t.mock.method(leaveService, 'decideByToken', async () => {
      throw new Error('GET must not record a decision');
    });
    const res = await request(
      'GET',
      '/api/leave/requests/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/decide?token=secret-token&action=approve',
      { headers: { accept: 'text/html' } }
    );
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.match(res.text, /Nothing is recorded until you confirm/);
    assert.match(res.text, /method="post"/);
    assert.equal(decide.mock.calls.length, 0);
    assert.equal(res.text.includes('secret-token'), true);
  });

  test('GET without an HTML accept does not record a decision', async (t) => {
    const decide = t.mock.method(leaveService, 'decideByToken', async () => {
      throw new Error('GET must not record a decision');
    });
    const res = await request(
      'GET',
      '/api/leave/requests/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/decide?token=secret-token&action=reject',
      { headers: { accept: 'application/json' } }
    );
    assert.equal(res.status, 405);
    assert.equal(res.json.error.code, 'CONFIRM_REQUIRED');
    assert.equal(decide.mock.calls.length, 0);
  });

  test('POST leave decide is what records the decision', async (t) => {
    t.mock.method(leaveService, 'decideByToken', async () => ({ status: 'Approved' }));
    const res = mockRes();
    await leaveCtrl.decide(
      {
        params: { id: 'req-1' },
        body: { token: 'tok', action: 'approve' },
        headers: { accept: 'application/json' },
        accepts: () => 'json',
      },
      res
    );
    assert.equal(leaveService.decideByToken.mock.calls.length, 1);
    assert.deepEqual(leaveService.decideByToken.mock.calls[0].arguments, ['req-1', 'tok', 'approve']);
    assert.equal(res.body.data.status, 'Approved');
  });

  test('GET prescription decide shows a confirm form', async () => {
    const res = await request(
      'GET',
      '/api/leave/requests/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/evidence/decide?token=secret-token&action=accept',
      { headers: { accept: 'text/html' } }
    );
    assert.equal(res.status, 200);
    assert.match(res.text, /Nothing is recorded until you confirm/);
    assert.match(res.text, /evidence\/decide/);
  });

  test('POST prescription decide is what records it', async (t) => {
    t.mock.method(leaveService, 'decideEvidenceByToken', async () => ({ status: 'Approved' }));
    const res = mockRes();
    await leaveCtrl.decideEvidence(
      {
        params: { id: 'req-1' },
        body: { token: 'tok', action: 'accept' },
        headers: { accept: 'application/json' },
        accepts: () => 'json',
      },
      res
    );
    assert.equal(leaveService.decideEvidenceByToken.mock.calls.length, 1);
    assert.equal(res.body.data.status, 'Approved');
  });

  test('GET remote-work decide shows a confirm form and POST records it', async (t) => {
    const res = await request(
      'GET',
      '/api/remote-work/requests/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/decide?token=secret-token&action=approve',
      { headers: { accept: 'text/html' } }
    );
    assert.equal(res.status, 200);
    assert.match(res.text, /Nothing is recorded until you confirm/);

    t.mock.method(remoteWorkService, 'decideByToken', async () => ({ status: 'Approved' }));
    const posted = mockRes();
    await remoteCtrl.decide(
      {
        params: { id: 'remote-1' },
        body: { token: 'tok', action: 'approve' },
        headers: { accept: 'application/json' },
        accepts: () => 'json',
      },
      posted
    );
    assert.equal(remoteWorkService.decideByToken.mock.calls.length, 1);
    assert.equal(posted.body.data.status, 'Approved');
  });
});

describe('overlapping leave is rejected inside the balance lock', () => {
  const employee = {
    id: EMP,
    fields: {
      Name: 'Ada',
      Email: 'ada@example.com',
      Status: 'Active',
      Role: 'Employee',
      Manager: [MGR],
      AssignedShift: [],
    },
  };

  test('a second request on the same dates is rejected before a row is created', async (t) => {
    const sql = [];
    t.mock.method(Employee, 'get', async (id) => ({ ...employee, id }));
    t.mock.method(Employee, 'selectWhere', async () => [
      { id: 'hitesh', fields: { Status: 'Active', Email: 'hitesh@aidapt.co', Name: 'Hitesh' } },
    ]);
    t.mock.method(holidayService, 'holidayDateSet', async () => new Set());
    t.mock.method(emailService, 'sendLeaveApprovalRequest', async () => {});
    const create = t.mock.method(LeaveRequest, 'create', async () => {
      throw new Error('overlap must not insert a request');
    });
    t.mock.method(db, 'withTransaction', async (fn) => {
      const client = {
        query: async (text) => {
          sql.push(text);
          if (text.includes('FROM leave_requests') && text.includes('from_date')) {
            return { rows: [{ id: 'already-open' }] };
          }
          if (text.includes('leave_balances')) return { rows: [{ bal: 10 }] };
          return { rows: [] };
        },
      };
      return fn(client);
    });

    await assert.rejects(
      () =>
        leaveService.submit(EMP, {
          leaveType: 'Annual',
          fromDate: '2026-12-14',
          toDate: '2026-12-14',
          reason: 'overlap',
        }),
      (err) => err instanceof AppError && err.code === 'LEAVE_OVERLAP'
    );
    assert.equal(create.mock.calls.length, 0);
    const overlapAt = sql.findIndex((q) => q.includes('FROM leave_requests') && q.includes('from_date'));
    const lockAt = sql.findIndex((q) => q.includes('FOR UPDATE'));
    assert.ok(lockAt >= 0, 'balance row was not locked');
    assert.ok(overlapAt > lockAt, 'overlap check did not run after the balance lock');
  });
});

describe('deactivated employees are rejected on every request', () => {
  test('authenticate returns ACCOUNT_INACTIVE even when the token carries a role', () => {
    const script = `
      const jwtPath = require.resolve('./src/utils/supabaseJwt.js');
      const employeePath = require.resolve('./src/models/Employee.js');
      require.cache[jwtPath] = {
        id: jwtPath,
        filename: jwtPath,
        loaded: true,
        exports: {
          verifySupabaseToken: async () => ({ sub: '${EMP}', app_role: 'HR Admin' }),
        },
      };
      require.cache[employeePath] = {
        id: employeePath,
        filename: employeePath,
        loaded: true,
        exports: {
          get: async () => ({
            id: '${EMP}',
            fields: { Status: 'Inactive', Email: 'gone@example.com', Role: 'HR Admin', Name: 'Gone' },
          }),
        },
      };
      const { authenticate } = require('./src/middleware/auth');
      const timer = setTimeout(() => {
        console.log('RESULT timeout');
        process.exit(0);
      }, 4000);
      authenticate(
        { headers: { authorization: 'Bearer fake-token' } },
        {},
        (err) => {
          clearTimeout(timer);
          if (!err) {
            console.log('RESULT no-error');
            process.exit(0);
          }
          console.log('RESULT ' + err.status + ' ' + err.code);
          process.exit(0);
        }
      ).catch((err) => {
        console.log('RESULT throw ' + (err && err.message));
        process.exit(0);
      });
    `;
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      timeout: 8000,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.match(output, /RESULT 401 ACCOUNT_INACTIVE/);
  });
});

describe('session cookie', () => {
  test('password login cookie is HttpOnly', async () => {
    const express = require('express');
    const mini = express();
    mini.get('/session', (req, res) => {
      setSessionCookie(res, 'session-token');
      res.json({ ok: true });
    });
    const res = await new Promise((resolve, reject) => {
      const server = mini.listen(0, () => {
        const { port } = server.address();
        http
          .get({ port, path: '/session' }, (response) => {
            response.resume();
            response.on('end', () => {
              server.close();
              resolve(response.headers['set-cookie'] || []);
            });
          })
          .on('error', reject);
      });
    });
    const cookie = res.join(';');
    assert.match(cookie, /alms_session=/);
    assert.match(cookie, /HttpOnly/i);
  });
});

describe('logs drop secrets', () => {
  test('redacts salary, IBAN, account numbers, and tokens', () => {
    const out = redact({
      password: 'secret',
      monthlySalary: 90000,
      iban: 'PK00TEST',
      bankAccountNo: '123456',
      token: 'decision-token',
      note: 'visible',
    });
    assert.equal(out.password, '[REDACTED]');
    assert.equal(out.monthlySalary, '[REDACTED]');
    assert.equal(out.iban, '[REDACTED]');
    assert.equal(out.bankAccountNo, '[REDACTED]');
    assert.equal(out.token, '[REDACTED]');
    assert.equal(out.note, 'visible');
  });

  test('request log drops the query string and redacts the token', () => {
    const lines = [];
    const original = console.log;
    console.log = (line) => lines.push(String(line));
    const res = new EventEmitter();
    res.locals = {};
    res.statusCode = 200;
    res.json = (payload) => {
      res.locals.__responseBody = payload;
      return payload;
    };
    const req = {
      method: 'GET',
      originalUrl: '/api/leave/requests/1/decide?token=super-secret&action=approve',
      ip: '127.0.0.1',
      query: { token: 'super-secret', action: 'approve' },
      body: { otp: '123456', note: 'ok' },
    };
    requestLogger(req, res, () => {});
    res.json({ data: { token: 'access-token', name: 'Ada' } });
    res.emit('finish');
    console.log = original;

    const joined = lines.join('\n');
    assert.equal(joined.includes('super-secret'), false);
    assert.equal(joined.includes('123456'), false);
    assert.equal(joined.includes('access-token'), false);
    assert.match(joined, /\/api\/leave\/requests\/1\/decide"/);
    assert.equal(joined.includes('?token='), false);
  });

  test('unconfigured mail logs the event and recipient, not the reset code', () => {
    const script = `
      const email = require('./src/services/emailService');
      email.sendPasswordResetOtp({ email: 'ada@example.com', name: 'Ada', otp: '654321' })
        .then(() => {})
        .catch((err) => console.error('FAIL ' + err.message));
    `;
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      env: {
        ...process.env,
        N8N_EMAIL_WEBHOOK_URL: '',
        N8N_PASSWORD_RESET_WEBHOOK_URL: '',
        N8N_ATTENDANCE_REMINDER_WEBHOOK_URL: '',
        N8N_WEBHOOK_TOKEN: '',
      },
    });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.match(output, /event=auth\.password_reset_otp/);
    assert.match(output, /to=ada@example.com/);
    assert.equal(output.includes('654321'), false);
  });
});

describe('half-day pay matches the calendar', () => {
  test('late-strike, short day, and half-day leave each count as 0.5', () => {
    const insight = buildEmployeeMonthlyInsight(EMP_RECORD, [
      punch({ date: '2026-07-06', status: 'Present' }),
      punch({ date: '2026-07-07', status: 'Present', workedMinutes: 120, checkOutTime: '11:00' }),
      punch({ date: '2026-07-08', status: 'Present', workedMinutes: 240, checkOutTime: '13:00' }),
    ], {
      holidaySet: new Set(),
      leaveSet: new Set(),
      halfDayLeaveSet: new Set(['2026-07-08']),
      shift: shift9to18,
      strikeInfo: {
        items: [
          { date: '2026-07-01' },
          { date: '2026-07-02' },
          { date: '2026-07-06' },
        ],
      },
      today: '2026-07-31',
      leaveBalances: { annual: 0, sick: 0, casual: 0 },
    });

    assert.equal(insight.workedDays, 1.5);
    assert.equal(insight.leaveDays, 0.5);
    assert.equal(insight.halfDays, 3);

    const report = toMonthEndReport(insight, [], { monthlySalary: 22000 });
    assert.equal(report.payableDays, 2);
    assert.equal(report.unpaidDays, 0);
  });

  test('half-day leave with no check-in is half paid leave and half absence', () => {
    const insight = buildEmployeeMonthlyInsight(EMP_RECORD, [
      punch({
        date: '2026-07-01',
        status: 'Absent',
        mode: null,
        workedMinutes: null,
        checkInTime: null,
        checkOutTime: null,
      }),
    ], {
      holidaySet: new Set(),
      leaveSet: new Set(),
      halfDayLeaveSet: new Set(['2026-07-01']),
      shift: shift9to18,
      today: '2026-07-31',
      leaveBalances: { annual: 0, sick: 0, casual: 0 },
    });
    assert.equal(insight.leaveDays, 0.5);
    assert.equal(insight.absentDays, 0.5);
    assert.equal(insight.workedDays, 0);
    const report = toMonthEndReport(insight, [], { monthlySalary: 20000 });
    assert.equal(report.payableDays, 0.5);
    assert.equal(report.unpaidDays, 0.5);
    assert.equal(report.payableAmount, 10000);
  });
});

describe('strike reads use the stored row', () => {
  test('a stored month is returned without recomputing punches', async (t) => {
    const stored = { id: 'strike-1', fields: { LateCount: 2, StrikeCount: 0, StrikeItems: [] } };
    t.mock.method(EmployeeMonthlyStrike, 'findForEmployeeMonth', async () => stored);
    const punches = t.mock.method(AttendancePunch, 'query', async () => {
      throw new Error('stored strike must not reload punches');
    });
    const upsert = t.mock.method(EmployeeMonthlyStrike, 'upsertForEmployeeMonth', async () => {
      throw new Error('stored strike must not be rewritten');
    });
    const result = await strikeService.storedOrRecompute(EMP, '2026-07-15');
    assert.equal(result, stored);
    assert.equal(punches.mock.calls.length, 0);
    assert.equal(upsert.mock.calls.length, 0);
  });

  test('a missing month is recomputed and saved', async (t) => {
    t.mock.method(EmployeeMonthlyStrike, 'findForEmployeeMonth', async () => null);
    t.mock.method(AttendancePunch, 'query', async () => []);
    t.mock.method(Employee, 'get', async () => ({ id: EMP, fields: { AssignedShift: [] } }));
    t.mock.method(LeaveRequest, 'halfDaySessionsFor', async () => new Map());
    const upsert = t.mock.method(EmployeeMonthlyStrike, 'upsertForEmployeeMonth', async (row) => ({
      id: 'new',
      fields: row,
    }));
    const result = await strikeService.storedOrRecompute(EMP, '2026-08');
    assert.equal(upsert.mock.calls.length, 1);
    assert.equal(result.id, 'new');
  });
});

describe('job lock', () => {
  test('a second runner is skipped while the first still holds the lock', async () => {
    let release;
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    const first = db.withAdvisoryLock(990011229901, async () => {
      await hold;
      return 'first';
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const second = await db.withAdvisoryLock(990011229901, async () => 'second');
      assert.deepEqual(second, { skipped: true, reason: 'already_running' });
    } finally {
      release();
    }
    assert.equal(await first, 'first');
  });
});
