'use strict';

const AttendancePunch = require('../models/AttendancePunch');
const Employee = require('../models/Employee');
const Shift = require('../models/Shift');
const OfficeConfig = require('../models/OfficeConfig');
const Holiday = require('../models/Holiday');
const LeaveRequest = require('../models/LeaveRequest');
const env = require('../config/env');
const { query } = require('../config/db');
const { haversineDistanceMeters } = require('../utils/geo');
const {
  nowUtcIso,
  todayPktDateStr,
  formatHoursMinutes,
  pktTimeLabel,
  pktHm,
  dateRangeInclusive,
  dowForDateStr,
  round2,
} = require('../utils/dateUtils');
const {
  modeForDistance,
  computeLateness,
  shiftWithResolvedGrace,
  shiftLengthHours,
  computeWorked,
  lateStrikeHalfDayDates,
  halfDayDatesFromStrikeItems,
  statusForCheckIn,
} = require('../utils/attendanceCalc');
const { workingHalfShift } = require('../utils/halfDayLeave');
const strikeService = require('./strikeService');
const remoteWorkService = require('./remoteWorkService');
const { conflict, notFound } = require('../middleware/errorHandler');

/** Shape a punch record for API responses. */
function serialize(rec) {
  const f = rec.fields;
  const workedMinutes = f.WorkedMinutes ?? null;
  const employee = f.Employee || [];
  return {
    id: rec.id,
    employee,
    // Scalar owner id for client defence-in-depth (alongside `employee` link array).
    employeeId: employee[0] || null,
    date: f.Date || null,
    checkInTime: f.CheckInTime || null,
    checkOutTime: f.CheckOutTime || null,
    // PKT wall-clock labels so the exact hour:minute is readable without
    // converting the UTC timestamp on the client.
    checkInTimePkt: pktTimeLabel(f.CheckInTime),
    checkOutTimePkt: pktTimeLabel(f.CheckOutTime),
    checkInLat: f.CheckInLat ?? null,
    checkInLng: f.CheckInLng ?? null,
    checkInAccuracy: f.CheckInAccuracy ?? null,
    distanceMeters: f.DistanceMeters ?? null,
    mode: f.Mode || null,
    isLate: Boolean(f.IsLate),
    lateByMinutes: f.LateByMinutes ?? null,
    workedHours: f.WorkedHours ?? null,
    workedMinutes,
    // Prefer this for UI: "9 hours 30 mins" (not decimal 9.5).
    workedDuration: workedMinutes === null ? null : formatHoursMinutes(workedMinutes),
    overtimeHours: f.OvertimeHours ?? null,
    overtimeDuration:
      f.OvertimeHours == null
        ? null
        : formatHoursMinutes(Math.round(Number(f.OvertimeHours) * 60)),
    status: f.Status || null,
    // null for office punches. false when a remote check-in is counted Absent.
    remoteApproved: f.Mode === 'Remote In' ? f.Status !== 'Absent' : null,
  };
}

async function loadEmployeeShift(employeeId) {
  const employee = await Employee.get(employeeId);
  if (!employee) throw notFound('Employee not found');
  const shiftId = (employee.fields.AssignedShift || [])[0];
  const shift = shiftId ? await Shift.get(shiftId) : null;
  return { employee, shift };
}

/**
 * Compute geofence mode + distance for a check-in coordinate.
 * Falls back to treating it as Remote if OfficeConfig is unset.
 */
async function evaluateGeofence(lat, lng) {
  const office = await OfficeConfig.getSingleton();
  if (!office) {
    return { distanceMeters: null, mode: 'Remote In', radius: null };
  }
  const { Latitude, Longitude, RadiusMeters } = office.fields;
  const radius = Number.isFinite(RadiusMeters)
    ? RadiusMeters
    : env.geofence.defaultRadiusMeters;
  const distanceMeters = haversineDistanceMeters(lat, lng, Latitude, Longitude);
  return { distanceMeters, mode: modeForDistance(distanceMeters, radius), radius };
}

/**
 * CHECK-IN — creates today's punch. One per employee per PKT day.
 */
async function checkIn(employeeId, { lat, lng, accuracy }) {
  const dateStr = todayPktDateStr();
  const existing = await AttendancePunch.findForEmployeeOnDate(employeeId, dateStr);
  // A real check-in already exists -> reject. A placeholder row (e.g. an Absent
  // marker with no CheckInTime) must NOT block a genuine check-in: upgrade it.
  if (existing && existing.fields.CheckInTime) {
    throw conflict('Already checked in today', 'ALREADY_CHECKED_IN');
  }

  const { employee, shift } = await loadEmployeeShift(employeeId);
  const now = nowUtcIso();
  const geo = await evaluateGeofence(lat, lng);
  const remoteApproved =
    geo.mode === 'Remote In'
      ? await remoteWorkService.isApprovedForDate(employeeId, dateStr)
      : true;
  if (geo.mode === 'Remote In' && !remoteApproved) {
    throw conflict(
      'You cannot check in remotely until your remote work request is approved.',
      'REMOTE_NOT_APPROVED'
    );
  }

  // On a first half leave, lateness is measured from the shift midpoint.
  const workShift = workingHalfShift(shift, await LeaveRequest.halfDaySessionOn(employeeId, dateStr));
  const lateness = computeLateness(shiftWithResolvedGrace(workShift, employee), now);

  const fields = {
    Employee: [employeeId],
    Date: dateStr,
    CheckInTime: now,
    CheckInLat: lat,
    CheckInLng: lng,
    CheckInAccuracy: accuracy ?? null,
    DistanceMeters: geo.distanceMeters,
    Mode: geo.mode,
    IsLate: lateness.isLate,
    LateByMinutes: lateness.lateByMinutes,
    Status: statusForCheckIn(geo.mode, remoteApproved),
  };

  const rec = existing
    ? await AttendancePunch.update(existing.id, fields)
    : await AttendancePunch.create(fields);

  // Persist monthly strike snapshot (3rd late + immediate after start+30).
  await strikeService.recomputeForEmployeeMonth(employeeId, dateStr);

  return serialize(rec);
}

/**
 * CHECK-OUT — closes today's punch; computes worked hours + overtime.
 */
async function checkOut(employeeId) {
  const dateStr = todayPktDateStr();
  const punch = await AttendancePunch.findForEmployeeOnDate(employeeId, dateStr);
  // Must have an actual check-in — never compute worked time from a missing one.
  if (!punch || !punch.fields.CheckInTime) {
    throw conflict('No check-in found for today', 'NOT_CHECKED_IN');
  }
  if (punch.fields.CheckOutTime) {
    throw conflict('Already checked out today', 'ALREADY_CHECKED_OUT');
  }

  const { shift } = await loadEmployeeShift(employeeId);
  const now = nowUtcIso();
  // Half day leave: overtime starts after the half that is worked.
  const workShift = workingHalfShift(shift, await LeaveRequest.halfDaySessionOn(employeeId, dateStr));

  const { workedMinutes, workedHours, overtimeHours } = computeWorked(
    punch.fields.CheckInTime,
    now,
    shiftLengthHours(workShift)
  );

  const rec = await AttendancePunch.update(punch.id, {
    CheckOutTime: now,
    WorkedHours: workedHours,
    WorkedMinutes: workedMinutes,
    OvertimeHours: overtimeHours,
  });
  return serialize(rec);
}

/**
 * List punches with optional filters. Scoping is enforced in the controller;
 * this delegates filtering to the data layer.
 */
async function list({ employeeId, from, to, status } = {}) {
  const rows = await AttendancePunch.query({ employeeId, from, to, status });
  return rows.map(serialize);
}

async function getById(id) {
  const rec = await AttendancePunch.get(id);
  if (!rec) throw notFound('Punch not found');
  return serialize(rec);
}

/** Current-status label from today's punch. */
function statusFromPunch(punch) {
  if (!punch) return 'Not checked in';
  const f = punch.fields;
  if (f.Status === 'On Leave') return 'On leave';
  if (f.Status === 'Holiday') return 'Holiday';
  if (f.Status === 'Absent') return 'Absent';
  if (f.CheckOutTime) return 'Checked out';
  if (f.Mode === 'Remote In') return 'Working remotely';
  return 'In office';
}

/** Last day-of-month date string ("YYYY-MM-DD") for the month of `dateStr`. */
function endOfMonth(dateStr) {
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7)); // 1-12
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate(); // day 0 of next month
  return `${dateStr.slice(0, 8)}${String(last).padStart(2, '0')}`;
}

const DEFAULT_WORKING_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

/**
 * Day-type for the calendar cell (NOT location/lateness — those are separate
 * dimensions). Priority: Holiday > Weekend > On Leave > (Half Day Leave >
 * Half Day > Present) > Future > Absent. A half day leave date still needs the
 * other half worked, so no check-in there is Absent.
 * @returns {'Present'|'Half Day'|'Half Day Leave'|'On Leave'|'Absent'|'Holiday'|'Weekend'|'Future'}
 */
function cellStatus(dateStr, punch, ctx) {
  if (ctx.holidaySet.has(dateStr)) return 'Holiday';
  if (!ctx.workingDays.has(dowForDateStr(dateStr))) return 'Weekend';
  if (ctx.leaveSet.has(dateStr)) return 'On Leave';
  const halfDayLeave = ctx.halfDayLeave && ctx.halfDayLeave.has(dateStr);

  if (punch) {
    const f = punch.fields;
    if (f.Status === 'On Leave') return 'On Leave';
    if (f.Status === 'Absent') return 'Absent';
    if (halfDayLeave) return 'Half Day Leave';
    if (
      f.CheckOutTime &&
      ctx.shiftLength &&
      f.WorkedHours != null &&
      f.WorkedHours > 0 &&
      f.WorkedHours < ctx.shiftLength / 2
    ) {
      return 'Half Day';
    }
    // Late-strike penalty: Half Day only after every 3rd strike (not each strike day).
    if (ctx.strikeHalfDaySet && ctx.strikeHalfDaySet.has(dateStr)) {
      return 'Half Day';
    }
    return 'Present'; // attended — location & lateness carried separately
  }

  if (dateStr > ctx.today) return halfDayLeave ? 'Half Day Leave' : 'Future';
  return 'Absent'; // past/today working day with no punch
}

/** Location dimension (geofence): "Office" | "Remote" | null. */
function locationOf(punch) {
  if (!punch) return null;
  const m = punch.fields.Mode;
  if (m === 'Office') return 'Office';
  if (m === 'Remote In') return 'Remote';
  return null;
}

/** Human display label combining day-type + location + lateness. */
function cellLabel(status, location, isLate) {
  if (status === 'Present' || status === 'Half Day' || status === 'Half Day Leave') {
    const base =
      status === 'Half Day' || status === 'Half Day Leave'
        ? status
        : location === 'Office'
          ? 'In Office'
          : location === 'Remote'
            ? 'Remote'
            : 'Present';
    return isLate ? `${base} (Late)` : base;
  }
  return status; // Holiday | Weekend | On Leave | Absent | Future
}

/** Shape one calendar day for the month breakdown (punch may be absent). */
function dayEntry(dateStr, punch, ctx) {
  const f = punch ? punch.fields : null;
  const status = cellStatus(dateStr, punch, ctx);
  const location = locationOf(punch); // Office | Remote | null
  const isLate = f ? Boolean(f.IsLate) : false;
  return {
    date: dateStr,
    dayOfWeek: dowForDateStr(dateStr),
    status, // day-type
    location, // "Office" | "Remote" | null  (independent of status)
    isLate, // time dimension, independent of location
    lateByMinutes: f ? f.LateByMinutes ?? 0 : 0,
    halfDaySession: (ctx.halfDayLeave && ctx.halfDayLeave.get(dateStr)) || null,
    label: cellLabel(status, location, isLate), // e.g. "In Office (Late)"
    mode: f ? f.Mode || null : null,
    // null unless the geofence was remote. false means the day counts as Absent.
    remoteApproved: location === 'Remote' ? Boolean(f && f.Status !== 'Absent') : null,
    checkInTime: f ? pktHm(f.CheckInTime) : null,
    checkOutTime: f ? pktHm(f.CheckOutTime) : null,
    workedHours: f ? f.WorkedHours ?? null : null,
    workedDuration: f && f.WorkedMinutes != null ? formatHoursMinutes(f.WorkedMinutes) : null,
    overtimeHours: f ? f.OvertimeHours ?? null : null,
    overtimeDuration:
      f && f.OvertimeHours != null
        ? formatHoursMinutes(Math.round(Number(f.OvertimeHours) * 60))
        : null,
  };
}

/**
 * Attendance overview for one employee over a month: a day-by-day breakdown
 * (check-in/out for every calendar day) plus period counts, hours, and today's
 * status. Defaults to the full current PKT month (1st → last day).
 */
async function overview({ employeeId, from, to } = {}) {
  const today = todayPktDateStr();
  const fromDate = from || `${today.slice(0, 8)}01`; // 1st of the month
  const toDate = to || endOfMonth(fromDate); // last day of that month

  // Gather everything the per-day cell status needs, in parallel.
  const [employee, holidaySet, leaveResult, rows] = await Promise.all([
    Employee.get(employeeId),
    Holiday.dateSet(fromDate, toDate),
    query(
      `SELECT from_date, to_date, half_day_session FROM leave_requests
       WHERE employee_id = $1
         AND status IN ('Approved', 'Awaiting Prescription', 'Prescription Submitted')
         AND from_date <= $3 AND to_date >= $2`,
      [employeeId, fromDate, toDate]
    ),
    AttendancePunch.query({ employeeId, from: fromDate, to: toDate }),
  ]);

  const shiftId = employee ? (employee.fields.AssignedShift || [])[0] : null;
  const shift = shiftId ? await Shift.get(shiftId) : null;
  const workingDaysList =
    shift && shift.fields.WorkingDays && shift.fields.WorkingDays.length
      ? shift.fields.WorkingDays
      : DEFAULT_WORKING_DAYS;

  // Expand approved leave ranges to a set of covered dates. A half day leave
  // is kept apart, since the employee still works the other half.
  const leaveSet = new Set();
  const halfDayLeave = new Map();
  for (const lr of leaveResult.rows) {
    if (lr.half_day_session) {
      halfDayLeave.set(String(lr.from_date).slice(0, 10), lr.half_day_session);
      continue;
    }
    for (const d of dateRangeInclusive(
      String(lr.from_date).slice(0, 10),
      String(lr.to_date).slice(0, 10)
    )) {
      leaveSet.add(d);
    }
  }

  // Strikes: recompute + persist for the overview's primary month.
  // Half Day status uses every 3rd strike only — not every strike day.
  const primaryMonth = fromDate.slice(0, 7);
  const storedStrike = await strikeService.recomputeForEmployeeMonth(employeeId, primaryMonth);
  const storedStrikeItems = Array.isArray(storedStrike.fields.StrikeItems)
    ? storedStrike.fields.StrikeItems
    : [];
  const strikeHalfDaySet = halfDayDatesFromStrikeItems(storedStrikeItems);
  const dayInfos = rows.filter((r) => r.fields.Status !== 'Absent').map((r) => {
    const date = String(r.fields.Date).slice(0, 10);
    if (r.fields.CheckInTime && shift) {
      const workShift = workingHalfShift(shift, halfDayLeave.get(date));
      const lateness = computeLateness(shiftWithResolvedGrace(workShift, employee), r.fields.CheckInTime);
      return {
        date,
        isLate: lateness.isLate,
        isImmediateStrike: lateness.isImmediateStrike,
      };
    }
    return {
      date,
      isLate: Boolean(r.fields.IsLate),
      isImmediateStrike: false,
    };
  });
  for (const d of lateStrikeHalfDayDates(dayInfos)) {
    if (d.slice(0, 7) !== primaryMonth) strikeHalfDaySet.add(d);
  }

  const ctx = {
    today,
    workingDays: new Set(workingDaysList),
    holidaySet,
    leaveSet,
    halfDayLeave,
    shiftLength: shiftLengthHours(shift),
    strikeHalfDaySet,
  };

  // Index punches by their date for the per-day walk.
  const byDate = new Map();
  for (const r of rows) byDate.set(String(r.fields.Date).slice(0, 10), r);

  const counts = {
    present: 0, absent: 0, onLeave: 0, holiday: 0,
    late: 0, office: 0, remoteIn: 0, recordedDays: rows.length,
    lateStrikeHalfDays: strikeHalfDaySet.size,
    lateCount: storedStrike.fields.LateCount ?? 0,
    strikeCount: storedStrike.fields.StrikeCount ?? 0,
  };
  let totalWorkedMinutes = 0;
  let totalOvertimeHours = 0;
  let totalLateMinutes = 0;

  for (const r of rows) {
    const f = r.fields;
    const absent = f.Status === 'Absent';
    if (f.Status === 'Present') counts.present += 1;
    else if (absent) counts.absent += 1;
    else if (f.Status === 'On Leave') counts.onLeave += 1;
    else if (f.Status === 'Holiday') counts.holiday += 1;
    // Unapproved remote check-ins stay on the punch but do not count as work.
    if (!absent && f.IsLate) { counts.late += 1; totalLateMinutes += Number(f.LateByMinutes || 0); }
    if (!absent && f.Mode === 'Office') counts.office += 1;
    else if (!absent && f.Mode === 'Remote In') counts.remoteIn += 1;
    if (!absent) {
      totalWorkedMinutes += Number(f.WorkedMinutes || 0);
      totalOvertimeHours += Number(f.OvertimeHours || 0);
    }
  }

  // One entry per calendar day in the range, each with a derived cell status.
  const days = dateRangeInclusive(fromDate, toDate).map((d) => dayEntry(d, byDate.get(d) || null, ctx));

  const todayPunch = byDate.get(today) || null;

  return {
    employeeId,
    employeeName: employee ? employee.fields.Name || null : null,
    period: { from: fromDate, to: toDate },
    counts,
    strikes: {
      yearMonth: primaryMonth,
      lateCount: storedStrike.fields.LateCount ?? 0,
      strikeCount: storedStrike.fields.StrikeCount ?? 0,
      items: storedStrikeItems.map((item) => ({
        date: item && item.date ? String(item.date).slice(0, 10) : null,
        reason: item && item.reason ? String(item.reason) : null,
        checkInTime: item && item.checkInTime ? item.checkInTime : null,
        checkInTimePkt: item && item.checkInTimePkt ? item.checkInTimePkt : null,
      })),
    },
    hours: {
      totalWorkedMinutes,
      totalWorkedHours: round2(totalWorkedMinutes / 60),
      totalWorkedDuration: formatHoursMinutes(totalWorkedMinutes),
      totalOvertimeHours: round2(totalOvertimeHours),
      totalLateMinutes,
    },
    today: {
      status: statusFromPunch(todayPunch),
      checkInTime: todayPunch ? pktHm(todayPunch.fields.CheckInTime) : null,
      checkOutTime: todayPunch ? pktHm(todayPunch.fields.CheckOutTime) : null,
      mode: todayPunch ? todayPunch.fields.Mode || null : null,
    },
    days,
  };
}

module.exports = {
  checkIn,
  checkOut,
  list,
  getById,
  overview,
  serialize,
  // exported for unit testing of the pure pieces
  evaluateGeofence,
  computeLateness,
  shiftLengthHours,
  cellStatus,
};
