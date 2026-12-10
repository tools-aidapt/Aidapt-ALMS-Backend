'use strict';

const { makeModel } = require('./_base');
const { COVERING_LEAVE_STATUS_SQL } = require('../utils/sickLeaveEvidence');

const LeaveRequest = makeModel({
  table: 'leave_requests',
  columns: {
    Employee: { col: 'employee_id', link: true },
    LeaveType: { col: 'leave_type' },
    FromDate: { col: 'from_date' },
    ToDate: { col: 'to_date' },
    Days: { col: 'days' },
    HalfDaySession: { col: 'half_day_session' },
    Reason: { col: 'reason' },
    Status: { col: 'status' },
    Manager: { col: 'manager_id', link: true },
    FinalApprover: { col: 'final_approver_id', link: true },
    AppliedAt: { col: 'applied_at' },
    ManagerApprovedAt: { col: 'manager_approved_at' },
    ManagerApprovedBy: { col: 'manager_approved_by', link: true },
    DecidedAt: { col: 'decided_at' },
    DecidedBy: { col: 'decided_by', link: true },
    DecisionToken: { col: 'decision_token' },
    EvidenceUrl: { col: 'evidence_url' },
    // Days are already off the balance, waiting to be confirmed or returned.
    BalanceHeld: { col: 'balance_held' },
  },
});

/** Find a leave request carrying a specific (single-use) decision token. */
LeaveRequest.findByDecisionToken = async function findByDecisionToken(token) {
  const rows = await this.selectWhere('decision_token = $1', [token], 'LIMIT 1');
  return rows[0] || null;
};

/**
 * Map of date -> 'First Half' | 'Second Half' for half day leave that covers
 * attendance (approved, or sick leave still in the prescription flow).
 */
LeaveRequest.halfDaySessionsFor = async function halfDaySessionsFor(employeeId, fromDate, toDate) {
  const rows = await this.selectWhere(
    `employee_id = $1 AND half_day_session IS NOT NULL
       AND ${COVERING_LEAVE_STATUS_SQL}
       AND from_date <= $3 AND to_date >= $2`,
    [employeeId, fromDate, toDate]
  );
  const map = new Map();
  for (const r of rows) map.set(String(r.fields.FromDate).slice(0, 10), r.fields.HalfDaySession);
  return map;
};

/** employeeId -> session for everyone on half-day leave that date. */
LeaveRequest.halfDaySessionsForEmployeesOnDate = async function halfDaySessionsForEmployeesOnDate(
  employeeIds,
  dateStr
) {
  if (!employeeIds || !employeeIds.length) return new Map();
  const rows = await this.selectWhere(
    `employee_id = ANY($1::uuid[]) AND half_day_session IS NOT NULL
       AND ${COVERING_LEAVE_STATUS_SQL}
       AND from_date <= $2 AND to_date >= $2`,
    [employeeIds, dateStr]
  );
  const map = new Map();
  for (const row of rows) {
    const eid = (row.fields.Employee || [])[0];
    if (eid) map.set(eid, row.fields.HalfDaySession);
  }
  return map;
};

/** Half day session on one date, or null when there is none. */
LeaveRequest.halfDaySessionOn = async function halfDaySessionOn(employeeId, dateStr) {
  const map = await this.halfDaySessionsFor(employeeId, dateStr, dateStr);
  return map.get(dateStr) || null;
};

/** Filtered list for the leave list and approver-queue endpoints. */
LeaveRequest.query = function query({
  employeeId,
  managerId,
  finalApproverId,
  approverId,
  status,
  excludeEmployeeId,
} = {}) {
  const where = [];
  const params = [];
  if (employeeId) where.push(`employee_id = $${params.push(employeeId)}`);
  if (managerId) where.push(`manager_id = $${params.push(managerId)}`);
  if (finalApproverId) where.push(`final_approver_id = $${params.push(finalApproverId)}`);
  if (status) where.push(`status = $${params.push(status)}`);
  // Action queue: manager stage, Hitesh's final stage, and a prescription
  // waiting on the same manager. Hitesh does not review the file.
  if (approverId) {
    const i = params.push(approverId);
    where.push(`(
      (status = 'Pending' AND manager_id = $${i})
      OR (status = 'Manager Approved' AND final_approver_id = $${i})
      OR (status = 'Prescription Submitted' AND manager_id = $${i})
    )`);
  }
  if (excludeEmployeeId) {
    where.push(`employee_id <> $${params.push(excludeEmployeeId)}`);
  }
  return this.selectWhere(where.join(' AND '), params, 'ORDER BY applied_at DESC');
};

module.exports = LeaveRequest;
