'use strict';

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { verifySupabaseToken } = require('../src/utils/supabaseJwt');
const { authenticate } = require('../src/middleware/auth');
const { redact } = require('../src/middleware/requestLogger');
const {
  rememberCaller,
  invalidateCaller,
  invalidateAllCallers,
} = require('../src/services/callerCache');
const Team = require('../src/models/Team');
const { rosterPlan } = require('../src/services/dashboardService');
const { memberFromRow } = require('../src/controllers/teamController');
const { ROLES } = require('../src/middleware/auth');

describe('session cookie cannot authorise a write', () => {
  test('POST with only the session cookie is rejected before the token is checked', async () => {
    const err = await new Promise((resolve) => {
      authenticate(
        { method: 'POST', headers: { cookie: 'alms_session=abc' }, body: {} },
        {},
        (error) => resolve(error)
      );
    });
    assert.equal(err.status, 401);
    assert.equal(err.code, 'UNAUTHENTICATED');
  });
});

describe('token algorithms', () => {
  test('HS256 is rejected before any key lookup', async () => {
    const token = jwt.sign({ sub: 'user' }, 'secret', { algorithm: 'HS256' });
    await assert.rejects(() => verifySupabaseToken(token), /unsupported algorithm/);
  });
});

describe('caller cache', () => {
  beforeEach(() => invalidateAllCallers());

  test('a repeated id does not call the loader again', async () => {
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return { id: 'emp', role: 'Employee' };
    };
    await rememberCaller('emp', loader);
    await rememberCaller('emp', loader);
    assert.equal(calls, 1);
    invalidateCaller('emp');
    await rememberCaller('emp', loader);
    assert.equal(calls, 2);
  });

  test('parallel callers share one in-flight lookup', async () => {
    let calls = 0;
    const loader = () =>
      new Promise((resolve) => {
        calls += 1;
        setTimeout(() => resolve({ id: 'emp' }), 20);
      });
    const [a, b, c] = await Promise.all([
      rememberCaller('emp', loader),
      rememberCaller('emp', loader),
      rememberCaller('emp', loader),
    ]);
    assert.equal(calls, 1);
    assert.equal(a, b);
    assert.equal(b, c);
  });

  test('inactive results are not remembered', async () => {
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return { skipCache: true, inactive: true };
    };
    await rememberCaller('gone', loader);
    await rememberCaller('gone', loader);
    assert.equal(calls, 2);
  });
});

describe('team directory', () => {
  test('the whole directory is one SQL statement', async () => {
    const calls = [];
    const rows = await Team.loadDirectory('2026-12-10', {
      queryFn: async (sql, params) => {
        calls.push({ sql, params });
        return {
          rows: [
            {
              id: 'team-1',
              name: 'Ops',
              lead_id: null,
              created_at: '2026-01-01',
              members: [{ id: 'emp-1', name: 'Ada', annual: 4, sick: 2, casual: 1, checkInTime: null }],
            },
          ],
        };
      },
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0].sql, /FROM teams t/);
    assert.deepEqual(calls[0].params, ['2026-12-10']);
    assert.equal(rows[0].members.length, 1);
  });

  test('live detail is removed for a team the caller cannot see', () => {
    const row = memberFromRow(
      { id: 'emp-1', name: 'Ada', annual: 4, checkInTime: '2026-12-10T05:00:00Z', punchStatus: 'Present' },
      false
    );
    assert.equal(row.name, 'Ada');
    assert.equal(row.balances, null);
    assert.equal(row.todayPunch, null);
    assert.equal(row.onLeave, null);
  });
});

describe('dashboard roster', () => {
  test('HR and Leadership get a headcount plan, not a full directory flag', () => {
    const hr = rosterPlan(ROLES.HR_ADMIN, false);
    assert.equal(hr.companyWide, true);
    assert.equal(hr.includeDirectReports, true);
    const lead = rosterPlan(ROLES.EMPLOYEE, true);
    assert.equal(lead.companyWide, true);
    const employee = rosterPlan(ROLES.EMPLOYEE, false);
    assert.equal(employee.companyWide, false);
    assert.equal(employee.includeDirectReports, false);
  });
});

describe('profile fields in logs', () => {
  test('medical notes, phone, and date of birth are redacted', () => {
    const out = redact({
      medicalNotes: 'asthma',
      phoneNo: '03001234567',
      dateOfBirth: '1990-01-01',
      emergencyContacts: [{ name: 'Sam' }],
      name: 'Ada',
    });
    assert.equal(out.medicalNotes, '[REDACTED]');
    assert.equal(out.phoneNo, '[REDACTED]');
    assert.equal(out.dateOfBirth, '[REDACTED]');
    assert.equal(out.emergencyContacts, '[REDACTED]');
    assert.equal(out.name, 'Ada');
  });
});
