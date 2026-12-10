'use strict';

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/db');
const LeaveRequest = require('../src/models/LeaveRequest');
const Employee = require('../src/models/Employee');
const holidayService = require('../src/services/holidayService');
const emailService = require('../src/services/emailService');
const leaveService = require('../src/services/leaveService');
const { AppError } = require('../src/middleware/errorHandler');

const EMP = '11111111-1111-1111-1111-111111111111';
const MGR = '22222222-2222-2222-2222-222222222222';
const HITESH = '44444444-4444-4444-4444-444444444444';
const REQ = '33333333-3333-3333-3333-333333333333';
const TUESDAY = '2026-10-27';

const originals = [];

function remember(obj, key) {
  originals.push({ obj, key, value: obj[key] });
}

describe('leave balance is reserved on apply', () => {
  let queries;
  let created;
  let balance;

  beforeEach(() => {
    for (const [obj, key] of [
      [db, 'query'],
      [db, 'withTransaction'],
      [LeaveRequest, 'create'],
      [LeaveRequest, 'get'],
      [LeaveRequest, 'update'],
      [Employee, 'get'],
      [Employee, 'selectWhere'],
      [holidayService, 'holidayDateSet'],
      [emailService, 'sendLeaveApprovalRequest'],
      [emailService, 'sendLeaveDecisionNotice'],
    ]) {
      remember(obj, key);
    }
    queries = [];
    created = null;
    balance = 6;
    db.withTransaction = async (fn) => fn({
      async query(sql, params) {
        queries.push({ sql, params });
        if (String(sql).includes('AS bal')) return { rows: [{ bal: balance }] };
        if (String(sql).includes('leave_balances') && String(sql).startsWith('UPDATE')) {
          balance += Number(params[0]);
          return { rows: [] };
        }
        if (String(sql).includes('status = ANY')) return { rows: [] };
        if (String(sql).includes('FROM leave_requests')) {
          return {
            rows: [{
              status: 'Pending',
              balance_held: true,
              leave_type: 'Annual',
              days: 2,
              employee_id: EMP,
            }],
          };
        }
        return { rows: [] };
      },
    });
    LeaveRequest.create = async (fields) => {
      created = { id: REQ, fields };
      return created;
    };
    LeaveRequest.get = async () => created || {
      id: REQ,
      fields: {
        Employee: [EMP],
        LeaveType: 'Annual',
        Days: 2,
        Status: 'Rejected',
        BalanceHeld: false,
      },
    };
    LeaveRequest.update = async (id, fields) => {
      created = { id, fields: { ...(created && created.fields), ...fields } };
      return created;
    };
    Employee.get = async (id) => ({
      id,
      fields: {
        Name: id,
        Email: `${id}@example.com`,
        Status: 'Active',
        AssignedShift: [],
        Manager: id === EMP ? [MGR] : [],
      },
    });
    Employee.selectWhere = async () => [{ id: HITESH, fields: { Status: 'Active', Email: 'hitesh@aidapt.co', Name: 'Hitesh' } }];
    holidayService.holidayDateSet = async () => new Set();
    emailService.sendLeaveApprovalRequest = async () => {};
    emailService.sendLeaveDecisionNotice = async () => {};
  });

  afterEach(() => {
    for (const slot of originals) slot.obj[slot.key] = slot.value;
    originals.length = 0;
  });

  test('applying takes the days off immediately', async () => {
    await leaveService.submit(EMP, {
      leaveType: 'Annual',
      fromDate: TUESDAY,
      toDate: '2026-10-28',
    });
    assert.equal(created.fields.BalanceHeld, true);
    assert.equal(created.fields.Days, 2);
    assert.equal(balance, 4);
    const deduct = queries.find((q) => String(q.sql).includes('leave_balances') && String(q.sql).startsWith('UPDATE'));
    assert.deepEqual(deduct.params, [-2, EMP]);
  });

  test('applying more days than the balance does not create a request', async () => {
    balance = 1;
    await assert.rejects(
      () => leaveService.submit(EMP, {
        leaveType: 'Annual',
        fromDate: TUESDAY,
        toDate: '2026-10-28',
      }),
      (err) => err instanceof AppError && err.code === 'INSUFFICIENT_BALANCE'
    );
    assert.equal(created, null);
    assert.equal(balance, 1);
  });

  test('rejection puts the reserved days back', async () => {
    LeaveRequest.get = async () => ({
      id: REQ,
      fields: {
        Employee: [EMP],
        Manager: [MGR],
        LeaveType: 'Annual',
        Days: 2,
        Status: 'Pending',
        BalanceHeld: true,
        FromDate: TUESDAY,
        ToDate: '2026-10-28',
      },
    });
    balance = 4;
    await leaveService.decideInApp(REQ, 'reject', { id: MGR, role: 'Manager' });
    assert.equal(balance, 6);
    const refund = queries.find((q) => String(q.sql).includes('leave_balances') && String(q.sql).startsWith('UPDATE'));
    assert.deepEqual(refund.params, [2, EMP]);
  });

  test('approval of a reserved request does not deduct again', async () => {
    const client = {
      async query(sql, params) {
        queries.push({ sql, params });
        if (String(sql).includes('status = ANY')) return { rows: [] };
        if (String(sql).includes('FROM leave_requests')) {
          return {
            rows: [{
              status: 'Manager Approved',
              balance_held: true,
              leave_type: 'Annual',
              days: 2,
              employee_id: EMP,
            }],
          };
        }
        if (String(sql).includes('leave_balances')) throw new Error('balance should stay as it is');
        return { rows: [] };
      },
    };
    const request = {
      id: REQ,
      fields: { Employee: [EMP], LeaveType: 'Annual', Days: 2, Status: 'Manager Approved' },
    };
    const outcome = await leaveService.deductBalanceAndApprove(client, request, HITESH);
    assert.equal(outcome.alreadyHeld, true);
    assert.equal(queries.some((q) => String(q.sql).includes('leave_balances')), false);
    const approved = queries.find((q) => String(q.sql).includes('UPDATE leave_requests'));
    assert.equal(approved.params[0], 'Approved');
  });

  test('already-applied requests are reserved in applied order', async () => {
    const seen = [];
    db.query = async (sql) => {
      if (String(sql).includes('balance_held = false')) {
        return { rows: [{ id: REQ, employee_name: 'Fiza Sheikh' }] };
      }
      return { rows: [] };
    };
    db.withTransaction = async (fn) => fn({
      async query(sql, params) {
        seen.push({ sql: String(sql), params });
        if (String(sql).includes('status = ANY')) return { rows: [] };
        if (String(sql).includes('FROM leave_requests')) {
          return {
            rows: [{
              status: 'Pending',
              balance_held: false,
              leave_type: 'Annual',
              days: 2,
              employee_id: EMP,
            }],
          };
        }
        if (String(sql).includes('AS bal')) return { rows: [{ bal: 6 }] };
        return { rows: [] };
      },
    });
    const result = await leaveService.reserveOutstandingHolds();
    assert.equal(result.reserved.length, 1);
    assert.equal(result.reserved[0].name, 'Fiza Sheikh');
    assert.equal(result.reserved[0].days, 2);
    assert.deepEqual(result.skipped, []);
    const deduct = seen.find((q) => q.sql.startsWith('UPDATE leave_balances'));
    assert.deepEqual(deduct.params, [-2, EMP]);
    assert.ok(seen.some((q) => q.sql.includes('balance_held = true')));
  });

  test('a request that no longer fits is left unreserved', async () => {
    db.query = async (sql) => {
      if (String(sql).includes('balance_held = false')) {
        return { rows: [{ id: REQ, employee_name: 'Ali Bilal Siddiqui' }] };
      }
      return { rows: [] };
    };
    db.withTransaction = async (fn) => fn({
      async query(sql) {
        if (String(sql).includes('status = ANY')) return { rows: [] };
        if (String(sql).includes('FROM leave_requests')) {
          return {
            rows: [{
              status: 'Pending',
              balance_held: false,
              leave_type: 'Casual',
              days: 3,
              employee_id: EMP,
            }],
          };
        }
        if (String(sql).includes('AS bal')) return { rows: [{ bal: 1 }] };
        return { rows: [] };
      },
    });
    const result = await leaveService.reserveOutstandingHolds();
    assert.deepEqual(result.reserved, []);
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0].name, 'Ali Bilal Siddiqui');
    assert.match(result.skipped[0].message, /Insufficient Casual balance/);
  });

  test('deleting a reserved request puts the days back', async () => {
    balance = 4;
    LeaveRequest.get = async () => ({
      id: REQ,
      fields: {
        Employee: [EMP],
        LeaveType: 'Annual',
        Days: 2,
        Status: 'Pending',
        BalanceHeld: true,
      },
    });
    await leaveService.deleteRequest(REQ, EMP);
    assert.equal(balance, 6);
    assert.ok(queries.some((q) => String(q.sql).startsWith('DELETE FROM leave_requests')));
  });
});
