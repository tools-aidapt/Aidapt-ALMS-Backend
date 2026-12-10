'use strict';

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/db');
const LeaveRequest = require('../src/models/LeaveRequest');
const Employee = require('../src/models/Employee');
const holidayService = require('../src/services/holidayService');
const emailService = require('../src/services/emailService');
const leaveService = require('../src/services/leaveService');
const { cellStatus } = require('../src/services/attendanceService');
const { computeLateness, shiftLengthHours } = require('../src/utils/attendanceCalc');
const { AppError } = require('../src/middleware/errorHandler');
const {
  shiftMidpoint,
  workingHalfShift,
  HALF_DAY_SESSION,
} = require('../src/utils/halfDayLeave');

const EMP = '11111111-1111-1111-1111-111111111111';
const MGR = '22222222-2222-2222-2222-222222222222';
const HITESH = '44444444-4444-4444-4444-444444444444';
const REQ = '33333333-3333-3333-3333-333333333333';

// 2026-10-27 is a Tuesday, 2026-10-31 a Saturday.
const TUESDAY = '2026-10-27';
const SATURDAY = '2026-10-31';

const SHIFT = { id: 'shift-1', fields: { StartTime: '09:00', EndTime: '18:00', GraceMinutes: 15 } };

/** PKT wall-clock time on a date, as a UTC instant. */
function pkt(dateStr, hhmm) {
  return new Date(`${dateStr}T${hhmm}:00+05:00`).toISOString();
}

describe('working half of the shift', () => {
  test('the midpoint splits a day shift', () => {
    assert.equal(shiftMidpoint(SHIFT), '13:30');
  });

  test('the midpoint handles a shift that crosses midnight', () => {
    assert.equal(shiftMidpoint({ fields: { StartTime: '22:00', EndTime: '06:00' } }), '02:00');
  });

  test('first half off starts the day at the midpoint', () => {
    const s = workingHalfShift(SHIFT, HALF_DAY_SESSION.FIRST);
    assert.equal(s.fields.StartTime, '13:30');
    assert.equal(s.fields.EndTime, '18:00');
    assert.equal(shiftLengthHours(s), 4.5);
  });

  test('second half off ends the day at the midpoint', () => {
    const s = workingHalfShift(SHIFT, HALF_DAY_SESSION.SECOND);
    assert.equal(s.fields.StartTime, '09:00');
    assert.equal(s.fields.EndTime, '13:30');
  });

  test('no session leaves the shift unchanged', () => {
    assert.equal(workingHalfShift(SHIFT, null), SHIFT);
  });

  test('first half off measures lateness from the midpoint', () => {
    const s = workingHalfShift(SHIFT, HALF_DAY_SESSION.FIRST);
    assert.equal(computeLateness(s, pkt(TUESDAY, '13:40')).isLate, false);
    const late = computeLateness(s, pkt(TUESDAY, '14:00'));
    assert.equal(late.isLate, true);
    assert.equal(late.lateByMinutes, 15);
  });

  test('second half off keeps lateness from the shift start', () => {
    const s = workingHalfShift(SHIFT, HALF_DAY_SESSION.SECOND);
    assert.equal(computeLateness(s, pkt(TUESDAY, '09:30')).lateByMinutes, 15);
  });
});

describe('calendar cell on a half day leave date', () => {
  const ctx = {
    today: '2026-10-28',
    workingDays: new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']),
    holidaySet: new Set(),
    leaveSet: new Set(),
    halfDayLeave: new Map([[TUESDAY, HALF_DAY_SESSION.FIRST], ['2026-10-30', HALF_DAY_SESSION.SECOND]]),
    shiftLength: 9,
    strikeHalfDaySet: new Set(),
  };

  test('worked half shows Half Day Leave, not the short-hours Half Day', () => {
    const punch = { fields: { Status: 'Present', CheckOutTime: 'x', WorkedHours: 4.5 } };
    assert.equal(cellStatus(TUESDAY, punch, ctx), 'Half Day Leave');
  });

  test('no check-in on a past half day leave date is Absent', () => {
    assert.equal(cellStatus(TUESDAY, null, ctx), 'Absent');
  });

  test('an Absent punch stays Absent', () => {
    assert.equal(cellStatus(TUESDAY, { fields: { Status: 'Absent' } }, ctx), 'Absent');
  });

  test('a future half day leave shows as planned', () => {
    assert.equal(cellStatus('2026-10-30', null, ctx), 'Half Day Leave');
  });
});

describe('half day leave request', () => {
  const originals = [];
  let created;

  function remember(obj, key) {
    originals.push({ obj, key, value: obj[key] });
  }

  beforeEach(() => {
    for (const [obj, key] of [
      [LeaveRequest, 'create'],
      [LeaveRequest, 'get'],
      [LeaveRequest, 'update'],
      [db, 'withTransaction'],
      [Employee, 'get'],
      [Employee, 'selectWhere'],
      [holidayService, 'holidayDateSet'],
      [emailService, 'sendLeaveApprovalRequest'],
    ]) {
      remember(obj, key);
    }
    created = null;
    db.withTransaction = async (fn) => fn({
      async query(sql) {
        const text = String(sql);
        if (text.includes('leave_balances')) return { rows: [{ bal: 10, employee_id: EMP }] };
        // Overlap check: this fixture has no other request on the dates.
        if (text.includes('status = ANY')) return { rows: [] };
        if (text.includes('FROM leave_requests')) {
          return {
            rows: [{
              status: 'Pending',
              balance_held: false,
              leave_type: 'Casual',
              days: 0.5,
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
    Employee.get = async (id) => ({
      id,
      fields: {
        Name: id,
        Email: `${id}@example.com`,
        AssignedShift: [],
        Manager: id === EMP ? [MGR] : [],
      },
    });
    Employee.selectWhere = async () => [{ id: HITESH, fields: { Status: 'Active' } }];
    holidayService.holidayDateSet = async () => new Set();
    emailService.sendLeaveApprovalRequest = async () => {};
  });

  afterEach(() => {
    for (const slot of originals) slot.obj[slot.key] = slot.value;
    originals.length = 0;
  });

  test('a half day counts 0.5 and stores the session', async () => {
    const out = await leaveService.submit(EMP, {
      leaveType: 'Casual',
      fromDate: TUESDAY,
      toDate: TUESDAY,
      halfDaySession: 'First Half',
    });
    assert.equal(created.fields.Days, 0.5);
    assert.equal(created.fields.HalfDaySession, 'First Half');
    assert.equal(out.days, 0.5);
    assert.equal(out.isHalfDay, true);
    assert.equal(out.halfDaySession, 'First Half');
  });

  test('a half sick day never needs a prescription', async () => {
    const out = await leaveService.submit(EMP, {
      leaveType: 'Sick',
      fromDate: TUESDAY,
      toDate: TUESDAY,
      halfDaySession: 'Second Half',
    });
    assert.equal(out.evidenceRequired, false);
    assert.equal(out.prescriptionStatus, 'not_required');
  });

  test('a half day across two dates is rejected', async () => {
    await assert.rejects(
      () =>
        leaveService.submit(EMP, {
          leaveType: 'Annual',
          fromDate: TUESDAY,
          toDate: '2026-10-28',
          halfDaySession: 'First Half',
        }),
      (err) => err instanceof AppError && err.code === 'HALF_DAY_SINGLE_DATE'
    );
    assert.equal(created, null);
  });

  test('a half day on a weekend is rejected', async () => {
    await assert.rejects(
      () =>
        leaveService.submit(EMP, {
          leaveType: 'Annual',
          fromDate: SATURDAY,
          toDate: SATURDAY,
          halfDaySession: 'First Half',
        }),
      (err) => err instanceof AppError && err.code === 'NO_WORKING_DAYS'
    );
  });

  test('a full day request is unchanged', async () => {
    const out = await leaveService.submit(EMP, {
      leaveType: 'Annual',
      fromDate: TUESDAY,
      toDate: '2026-10-28',
    });
    assert.equal(created.fields.Days, 2);
    assert.equal(created.fields.HalfDaySession, null);
    assert.equal(out.isHalfDay, false);
  });

  test('editing with a null session turns a half day back into a full day', async () => {
    let stored = {
      Employee: [EMP],
      Manager: [MGR],
      LeaveType: 'Casual',
      FromDate: TUESDAY,
      ToDate: TUESDAY,
      Days: 0.5,
      HalfDaySession: 'First Half',
      Status: 'Pending',
    };
    LeaveRequest.get = async () => ({ id: REQ, fields: stored });
    LeaveRequest.update = async (id, fields) => {
      stored = { ...stored, ...fields };
      return { id, fields: stored };
    };
    const out = await leaveService.updateRequest(REQ, EMP, { halfDaySession: null });
    assert.equal(out.days, 1);
    assert.equal(out.halfDaySession, null);
  });

  test('approval deducts half a day from the balance', async () => {
    const queries = [];
    const client = {
      async query(sql, params) {
        queries.push({ sql, params });
        if (sql.includes('FROM leave_requests')) return { rows: [{ status: 'Manager Approved' }] };
        if (sql.includes('FROM leave_balances')) return { rows: [{ bal: 3 }] };
        return { rows: [] };
      },
    };
    const request = {
      id: REQ,
      fields: { Employee: [EMP], LeaveType: 'Annual', Days: 0.5, HalfDaySession: 'First Half' },
    };
    await leaveService.deductBalanceAndApprove(client, request, HITESH);
    const deduct = queries.find((q) => q.sql.startsWith('UPDATE leave_balances'));
    assert.deepEqual(deduct.params, [0.5, EMP]);
  });
});
