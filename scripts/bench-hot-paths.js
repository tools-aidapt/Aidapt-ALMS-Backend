'use strict';

/**
 * Read-only timing of the team directory and a second pass through the
 * per-team member query the list used to run. Prints counts and milliseconds
 * only — no names, emails, or salaries.
 *
 * Usage: node scripts/bench-hot-paths.js
 */

const db = require('../src/config/db');
let queries = 0;
const original = db.query;
db.query = function countedQuery(...args) {
  queries += 1;
  return original.apply(this, args);
};

const Team = require('../src/models/Team');
const Employee = require('../src/models/Employee');
const { isLeadershipMember } = require('../src/utils/leadershipAccess');
const { rememberCaller, invalidateAllCallers } = require('../src/services/callerCache');
const { todayPktDateStr } = require('../src/utils/dateUtils');

function ms(start) {
  return Date.now() - start;
}

async function main() {
  const today = todayPktDateStr();

  queries = 0;
  const started = Date.now();
  const directory = await Team.loadDirectory(today);
  const directoryMs = ms(started);
  const directoryQueries = queries;
  const members = directory.reduce((sum, team) => sum + team.members.length, 0);

  queries = 0;
  const legacyStarted = Date.now();
  for (const team of directory) {
    await Team.findMembers(team.id);
  }
  const legacyMs = ms(legacyStarted);
  const legacyQueries = queries;

  const idRow = await original(`SELECT id FROM employees WHERE status = 'Active' LIMIT 1`);
  const sampleId = idRow.rows[0] && idRow.rows[0].id;
  let auth = null;
  if (sampleId) {
    invalidateAllCallers();
    const load = async () => {
      const employee = await Employee.get(sampleId);
      const leadership = await isLeadershipMember(sampleId);
      return { id: sampleId, isLeadership: leadership, employee };
    };
    queries = 0;
    const coldStart = Date.now();
    await Promise.all([
      rememberCaller(sampleId, load),
      rememberCaller(sampleId, load),
      rememberCaller(sampleId, load),
    ]);
    const cold = { queries, ms: ms(coldStart), parallelCalls: 3 };
    queries = 0;
    const warmStart = Date.now();
    for (let i = 0; i < 4; i += 1) await rememberCaller(sampleId, load);
    auth = { cold, warm: { queries, ms: ms(warmStart), calls: 4 } };
  }

  console.log(
    JSON.stringify({
      teams: directory.length,
      members,
      directory: { queries: directoryQueries, ms: directoryMs },
      perTeamMembersOnly: { queries: legacyQueries, ms: legacyMs },
      auth,
    })
  );
  await db.pool.end();
}

main().catch(async (err) => {
  console.error(err.message);
  try {
    await db.pool.end();
  } catch {
    /* already closed */
  }
  process.exit(1);
});
