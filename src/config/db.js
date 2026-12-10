'use strict';

const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');
const env = require('./env');

/**
 * Postgres connection pool (Supabase). Replaces the old Airtable REST client.
 *
 * Type parsers:
 *  - DATE (1082)   -> keep as "YYYY-MM-DD" string (avoid JS Date timezone drift;
 *                     the rest of the code treats Date fields as day strings).
 *  - NUMERIC (1700)-> parse to JS number (pg returns numeric as string by default).
 */
types.setTypeParser(1082, (v) => v);
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));

function sslOptions() {
  if (!env.db.sslRejectUnauthorized) return { rejectUnauthorized: false };
  const caPath = path.join(__dirname, 'supabase-ca.crt');
  if (fs.existsSync(caPath)) {
    return { rejectUnauthorized: true, ca: fs.readFileSync(caPath) };
  }
  return { rejectUnauthorized: true };
}

const pool = new Pool({
  connectionString: env.db.connectionString,
  ssl: sslOptions(),
  // Today fires several requests at once, and each request runs several queries.
  max: 20,
});

pool.on('error', (err) => {
  // eslint-disable-next-line no-console
  console.error('[db] idle client error:', err.message);
});

/** Run a parameterised query. Returns the pg result. */
function query(text, params) {
  return pool.query(text, params);
}

/**
 * Run `fn` inside a transaction. `fn` receives a client with a .query method;
 * on throw the transaction rolls back, otherwise it commits.
 * Use for multi-step invariants (e.g. deduct balance + mark leave approved).
 */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore rollback failure */
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Run `fn` only if this process wins the lock. A second web process or an n8n
 * trigger that overlaps the in-process cron gets `{ skipped: true }` and does
 * not double-send or double-checkout.
 *
 * The lock is transaction-scoped and held on a dedicated connection until `fn`
 * finishes. A session lock does not survive Supabase's transaction pooler
 * (port 6543): the server session is handed back between statements, so two
 * callers can both "win". An open transaction pins that server session.
 */
async function withAdvisoryLock(key, fn) {
  const client = await pool.connect();
  let open = false;
  try {
    await client.query('BEGIN');
    open = true;
    const { rows } = await client.query(
      'SELECT pg_try_advisory_xact_lock($1::bigint) AS locked',
      [key]
    );
    if (!(rows[0] && rows[0].locked)) {
      await client.query('ROLLBACK');
      open = false;
      return { skipped: true, reason: 'already_running' };
    }
    const result = await fn();
    await client.query('COMMIT');
    open = false;
    return result;
  } catch (err) {
    if (open) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* connection is about to be released */
      }
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, withTransaction, withAdvisoryLock };
