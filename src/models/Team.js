'use strict';

const { makeModel } = require('./_base');
const { query } = require('../config/db');

const Team = makeModel({
  table: 'teams',
  createdColumn: 'created_at',
  columns: {
    Name: { col: 'name' },
    Lead: { col: 'lead_id', link: true },
  },
});

/**
 * Active members of a team: join table membership, plus the team lead if active
 * (lead may not be listed in employee_teams yet).
 */
Team.findMembers = async function findMembers(teamId) {
  const Employee = require('./Employee');
  const { rows } = await query(
    `SELECT DISTINCT e.*
       FROM employees e
      WHERE e.status = 'Active'
        AND (
          e.id IN (SELECT employee_id FROM employee_teams WHERE team_id = $1)
          OR e.id = (SELECT lead_id FROM teams WHERE id = $1)
        )
      ORDER BY e.name ASC`,
    [teamId]
  );
  const records = rows.map((r) => Employee.rowToRecord(r));
  await Employee.hydrateTeams(records);
  return records;
};

/** Lookup by exact name (case-insensitive). */
Team.findByName = async function findByName(name) {
  const rows = await this.selectWhere('LOWER(name) = LOWER($1)', [String(name).trim()], 'LIMIT 1');
  return rows[0] || null;
};

/**
 * Every team and its active members in one statement.
 *
 * The previous list walked each team, then each member's shift, balances,
 * punch, and leave. Eight teams were dozens of round trips. Live detail is
 * still stripped per caller after this returns; the SQL only selects the
 * columns the team card is allowed to show.
 */
const DIRECTORY_SQL = `
SELECT
  t.id,
  t.name,
  t.lead_id,
  t.created_at,
  COALESCE(
    json_agg(
      json_build_object(
        'id', e.id,
        'name', e.name,
        'photoUrl', e.photo_url,
        'role', e.role,
        'employmentStatus', e.employment_status,
        'dateOfJoining', e.date_of_joining,
        'shiftName', e.shift_name,
        'annual', e.annual,
        'sick', e.sick,
        'casual', e.casual,
        'checkInTime', e.check_in_time,
        'checkOutTime', e.check_out_time,
        'mode', e.mode,
        'isLate', e.is_late,
        'lateByMinutes', e.late_by_minutes,
        'workedMinutes', e.worked_minutes,
        'workedHours', e.worked_hours,
        'punchStatus', e.punch_status,
        'leaveType', e.leave_type,
        'halfDaySession', e.half_day_session
      )
    ) FILTER (WHERE e.id IS NOT NULL),
    '[]'::json
  ) AS members
FROM teams t
LEFT JOIN LATERAL (
  SELECT
    emp.id,
    emp.name,
    emp.photo_url,
    emp.role,
    emp.employment_status,
    emp.date_of_joining,
    s.shift_name,
    lb.annual,
    lb.sick,
    lb.casual,
    p.check_in_time,
    p.check_out_time,
    p.mode,
    p.is_late,
    p.late_by_minutes,
    p.worked_minutes,
    p.worked_hours,
    p.status AS punch_status,
    lv.leave_type,
    lv.half_day_session
  FROM employees emp
  LEFT JOIN shifts s ON s.id = emp.assigned_shift_id
  LEFT JOIN leave_balances lb ON lb.employee_id = emp.id
  LEFT JOIN attendance_punches p
    ON p.employee_id = emp.id AND p.date = $1::date
  LEFT JOIN LATERAL (
    SELECT
      MAX(leave_type) FILTER (WHERE half_day_session IS NULL) AS leave_type,
      MAX(half_day_session) FILTER (WHERE half_day_session IS NOT NULL) AS half_day_session
    FROM leave_requests lr
    WHERE lr.employee_id = emp.id
      AND lr.status IN ('Approved', 'Awaiting Prescription', 'Prescription Submitted')
      AND lr.from_date <= $1::date
      AND lr.to_date >= $1::date
  ) lv ON true
  WHERE emp.status = 'Active'
    AND (
      emp.id = t.lead_id
      OR EXISTS (
        SELECT 1 FROM employee_teams et
         WHERE et.team_id = t.id AND et.employee_id = emp.id
      )
    )
) e ON true
GROUP BY t.id, t.name, t.lead_id, t.created_at
ORDER BY t.name ASC
`;

Team.loadDirectory = async function loadDirectory(today, deps = {}) {
  const run = deps.queryFn || query;
  const { rows } = await run(DIRECTORY_SQL, [today]);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    leadId: row.lead_id || null,
    createdAt: row.created_at,
    members: Array.isArray(row.members) ? row.members.filter(Boolean) : [],
  }));
};

/** Resolve many teams by id. */
Team.findByIds = async function findByIds(ids) {
  if (!ids || !ids.length) return [];
  const { rows } = await query(
    `SELECT * FROM teams WHERE id = ANY($1::uuid[]) ORDER BY name ASC`,
    [ids]
  );
  return rows.map((r) => this.rowToRecord(r));
};

module.exports = Team;
