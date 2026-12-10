'use strict';

const AttendancePunch = require('../models/AttendancePunch');
const Employee = require('../models/Employee');
const Shift = require('../models/Shift');
const EmployeeMonthlyStrike = require('../models/EmployeeMonthlyStrike');
const LeaveRequest = require('../models/LeaveRequest');
const {
  computeLateness,
  shiftWithResolvedGrace,
  buildStrikeItems,
} = require('../utils/attendanceCalc');
const { workingHalfShift } = require('../utils/halfDayLeave');
const { pktTimeLabel } = require('../utils/dateUtils');

/** YYYY-MM from a date string (YYYY-MM-DD or ISO). */
function yearMonthOf(dateStr) {
  return String(dateStr).slice(0, 7);
}

/** Last day-of-month date string ("YYYY-MM-DD") for the month of `dateStr`. */
function endOfMonth(dateStr) {
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${dateStr.slice(0, 8)}${String(last).padStart(2, '0')}`;
}

/**
 * Rebuild the persisted monthly strike row from current punches.
 * Merges monthly every-3rd-late strikes with immediate (+30 min after start) strikes.
 *
 * @param {string} employeeId
 * @param {string} yearMonthOrDate YYYY-MM or any date in that month
 * @returns {Promise<object>} EmployeeMonthlyStrike record
 */
async function recomputeForEmployeeMonth(employeeId, yearMonthOrDate) {
  const yearMonth = yearMonthOf(yearMonthOrDate);
  const from = `${yearMonth}-01`;
  const to = endOfMonth(from);

  const [punches, employee, halfDayLeave] = await Promise.all([
    AttendancePunch.query({ employeeId, from, to }),
    Employee.get(employeeId),
    LeaveRequest.halfDaySessionsFor(employeeId, from, to),
  ]);
  const shiftId = employee && (employee.fields.AssignedShift || [])[0];
  const shift = shiftId ? await Shift.get(shiftId) : null;

  // Absent punches (including unapproved remote check-ins) are not worked days,
  // so they do not add late strikes. Approval flips those punches to Present
  // and this recompute then counts them.
  const dayInfos = punches.filter((r) => r.fields.Status !== 'Absent').map((r) => {
    const date = String(r.fields.Date).slice(0, 10);
    const checkIn = r.fields.CheckInTime || null;
    const checkInMeta = {
      checkInTime: checkIn,
      checkInTimePkt: pktTimeLabel(checkIn),
    };
    // Prefer live evaluation from check-in + shift so immediate strikes stay
    // accurate even when IsLate was edited independently.
    if (checkIn && shift) {
      const workShift = workingHalfShift(shift, halfDayLeave.get(date));
      const lateness = computeLateness(shiftWithResolvedGrace(workShift, employee), checkIn);
      return {
        date,
        isLate: lateness.isLate,
        isImmediateStrike: lateness.isImmediateStrike,
        ...checkInMeta,
      };
    }
    return {
      date,
      isLate: Boolean(r.fields.IsLate),
      isImmediateStrike: false,
      ...checkInMeta,
    };
  });

  const lateCount = dayInfos.filter((d) => d.isLate).length;
  const strikeItems = buildStrikeItems(dayInfos);

  return EmployeeMonthlyStrike.upsertForEmployeeMonth({
    employeeId,
    yearMonth,
    lateCount,
    strikeCount: strikeItems.length,
    strikeItems,
  });
}

/** Calendar and dashboard reads use the stored month. Recompute only when it is missing. */
async function storedOrRecompute(employeeId, yearMonthOrDate) {
  const yearMonth = yearMonthOf(yearMonthOrDate);
  const stored = await EmployeeMonthlyStrike.findForEmployeeMonth(employeeId, yearMonth);
  if (stored) return stored;
  return recomputeForEmployeeMonth(employeeId, yearMonthOrDate);
}

module.exports = {
  yearMonthOf,
  recomputeForEmployeeMonth,
  storedOrRecompute,
};
