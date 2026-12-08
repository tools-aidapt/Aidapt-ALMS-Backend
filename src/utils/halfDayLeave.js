'use strict';

/**
 * Half day leave. One working date, either the first or the second half of the
 * employee's shift. The shift is split at its midpoint, and the employee works
 * the other half: lateness, overtime and the Half Day rule all run against that
 * working half. Pure, no I/O.
 */

const { parseHhMm } = require('./dateUtils');

const HALF_DAY_SESSION = {
  FIRST: 'First Half',
  SECOND: 'Second Half',
};
const HALF_DAY_SESSIONS = [HALF_DAY_SESSION.FIRST, HALF_DAY_SESSION.SECOND];
const HALF_DAY_DAYS = 0.5;

function isHalfDaySession(session) {
  return HALF_DAY_SESSIONS.includes(session);
}

function formatHhMm(totalMinutes) {
  const m = ((totalMinutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Shift midpoint as HH:MM. Handles shifts that cross midnight. Null if times are missing. */
function shiftMidpoint(shift) {
  if (!shift || !shift.fields) return null;
  const start = parseHhMm(shift.fields.StartTime);
  const end = parseHhMm(shift.fields.EndTime);
  if (start === null || end === null) return null;
  const span = end >= start ? end - start : end + 24 * 60 - start;
  return formatHhMm(start + Math.floor(span / 2));
}

/**
 * The part of the shift the employee still works on a half day leave date.
 * First Half off: the day starts at the midpoint, so lateness is measured from
 * there. Second Half off: the day ends at the midpoint. Any other session
 * returns the shift unchanged.
 */
function workingHalfShift(shift, session) {
  if (!shift || !isHalfDaySession(session)) return shift;
  const mid = shiftMidpoint(shift);
  if (!mid) return shift;
  const fields =
    session === HALF_DAY_SESSION.FIRST
      ? { ...shift.fields, StartTime: mid }
      : { ...shift.fields, EndTime: mid };
  return { ...shift, fields };
}

module.exports = {
  HALF_DAY_SESSION,
  HALF_DAY_SESSIONS,
  HALF_DAY_DAYS,
  isHalfDaySession,
  shiftMidpoint,
  workingHalfShift,
};
