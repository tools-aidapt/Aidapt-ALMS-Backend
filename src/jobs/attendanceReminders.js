'use strict';

const cron = require('node-cron');
const Employee = require('../models/Employee');
const Shift = require('../models/Shift');
const AttendancePunch = require('../models/AttendancePunch');
const Holiday = require('../models/Holiday');
const {
  claimReminder,
  releaseReminder,
} = require('../models/AttendanceNotificationLog');
const emailService = require('../services/emailService');
const { withAdvisoryLock } = require('../config/db');
const {
  toPkt,
  dowForDateStr,
  parseHhMm,
  minutesSinceClock,
} = require('../utils/dateUtils');

const DEFAULT_WORKING_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

// n8n wakes Render, and a cold start can land a minute or two late.
// The first successful run inside this window sends; the claim blocks repeats.
const REMINDER_CATCHUP_MINUTES = 15;

function hmFromMinutes(total) {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function isDue(nowHm, targetHm) {
  const since = minutesSinceClock(nowHm, targetHm);
  return since !== null && since < REMINDER_CATCHUP_MINUTES;
}

async function sendClaimedReminder(claim, mail) {
  try {
    await emailService.sendAttendanceReminder(mail);
    return true;
  } catch (err) {
    try {
      await releaseReminder(claim);
    } catch (releaseErr) {
      // eslint-disable-next-line no-console
      console.error('[attendanceReminders] could not release claim:', releaseErr.message);
    }
    // eslint-disable-next-line no-console
    console.error(
      `[attendanceReminders] send failed ${claim.kind} ${mail.to}: ${err.message}`
    );
    return false;
  }
}

/**
 * Send check-in / check-out reminders for employees whose shift StartTime /
 * EndTime is the current PKT minute, or up to REMINDER_CATCHUP_MINUTES later.
 *
 * Check-in reminder: working day, not holiday, no check-in yet.
 * Check-out reminder: has check-in, no check-out yet.
 */
async function runShiftReminders(now = new Date()) {
  const result = await withAdvisoryLock(41021002, () => runShiftRemindersUnlocked(now));
  if (result && result.skipped && result.checkInSent == null) {
    const pkt = toPkt(now);
    return {
      skipped: true,
      reason: result.reason,
      date: pkt.dateStr,
      checkInSent: 0,
      checkOutSent: 0,
      failed: 0,
      skippedCount: 0,
    };
  }
  return result;
}

async function runShiftRemindersUnlocked(now = new Date()) {
  const pkt = toPkt(now);
  const dateStr = pkt.dateStr;
  const nowHm = `${String(pkt.hours).padStart(2, '0')}:${String(pkt.minutes).padStart(2, '0')}`;
  const dow = dowForDateStr(dateStr);

  const holidaySet = await Holiday.dateSet(dateStr, dateStr);
  const isHoliday = holidaySet.has(dateStr);

  const employees = await Employee.selectWhere(
    "status = 'Active' AND email IS NOT NULL AND email <> ''",
    [],
    'ORDER BY name ASC'
  );
  const employeeIds = employees.map((emp) => emp.id);
  const shiftIds = [
    ...new Set(employees.map((emp) => (emp.fields.AssignedShift || [])[0]).filter(Boolean)),
  ];
  const [punches, shifts] = await Promise.all([
    AttendancePunch.forEmployeesOnDate(employeeIds, dateStr),
    shiftIds.length ? Shift.selectWhere('id = ANY($1::uuid[])', [shiftIds]) : Promise.resolve([]),
  ]);
  const punchByEmployee = new Map();
  for (const punch of punches) {
    const eid = (punch.fields.Employee || [])[0];
    if (eid) punchByEmployee.set(eid, punch);
  }
  const shiftCache = new Map(shifts.map((shift) => [shift.id, shift]));
  const result = {
    date: dateStr,
    nowHm,
    checkInSent: 0,
    checkOutSent: 0,
    failed: 0,
    skipped: 0,
  };

  for (const emp of employees) {
    const shiftId = (emp.fields.AssignedShift || [])[0];
    if (!shiftId) {
      result.skipped += 1;
      continue;
    }
    const shift = shiftCache.get(shiftId);
    if (!shift) {
      result.skipped += 1;
      continue;
    }

    const workingDays =
      shift.fields.WorkingDays && shift.fields.WorkingDays.length
        ? shift.fields.WorkingDays
        : DEFAULT_WORKING_DAYS;
    const startMin = parseHhMm(shift.fields.StartTime);
    const endMin = parseHhMm(shift.fields.EndTime);
    if (startMin === null || endMin === null) {
      result.skipped += 1;
      continue;
    }

    const startHm = hmFromMinutes(startMin);
    const endHm = hmFromMinutes(endMin);
    const punch = punchByEmployee.get(emp.id) || null;
    const email = emp.fields.Email;

    // Check-in reminder at shift start (and a few minutes after, once only).
    if (isDue(nowHm, startHm)) {
      if (isHoliday || !workingDays.includes(dow)) {
        result.skipped += 1;
      } else if (punch && punch.fields.CheckInTime) {
        result.skipped += 1;
      } else {
        const claim = {
          employeeId: emp.id,
          kind: 'checkin_reminder',
          forDate: dateStr,
        };
        const claimed = await claimReminder(claim);
        if (claimed) {
          const sent = await sendClaimedReminder(claim, {
            to: email,
            employeeName: emp.fields.Name,
            type: 'checkin',
            date: dateStr,
            shiftTime: startHm,
          });
          if (sent) result.checkInSent += 1;
          else result.failed += 1;
        } else {
          result.skipped += 1;
        }
      }
    }

    // Check-out reminder at shift end (and a few minutes after, once only).
    if (isDue(nowHm, endHm)) {
      if (!punch || !punch.fields.CheckInTime || punch.fields.CheckOutTime) {
        result.skipped += 1;
      } else {
        const claim = {
          employeeId: emp.id,
          kind: 'checkout_reminder',
          forDate: dateStr,
        };
        const claimed = await claimReminder(claim);
        if (claimed) {
          const sent = await sendClaimedReminder(claim, {
            to: email,
            employeeName: emp.fields.Name,
            type: 'checkout',
            date: dateStr,
            shiftTime: endHm,
            checkInTime: punch.fields.CheckInTime,
          });
          if (sent) result.checkOutSent += 1;
          else result.failed += 1;
        } else {
          result.skipped += 1;
        }
      }
    }
  }

  return result;
}

function schedule() {
  // Every minute in PKT — matches shift StartTime/EndTime wall-clock.
  cron.schedule(
    '* * * * *',
    async () => {
      try {
        const result = await runShiftReminders();
        if (result.checkInSent || result.checkOutSent) {
          // eslint-disable-next-line no-console
          console.log('[cron:attendanceReminders]', result);
        }
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('[cron:attendanceReminders] failed:', err.message);
      }
    },
    { timezone: 'Asia/Karachi' }
  );
}

module.exports = { runShiftReminders, schedule };
