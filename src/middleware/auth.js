'use strict';

const Employee = require('../models/Employee');
const { verifySupabaseToken } = require('../utils/supabaseJwt');
const { unauthorized, forbidden } = require('./errorHandler');
const { isLeadershipMember } = require('../utils/leadershipAccess');
const { rememberCaller } = require('../services/callerCache');

/**
 * Verify the Supabase access token (asymmetric ES256/RS256 against the project
 * JWKS; issuer/audience/exp enforced in verifySupabaseToken) and attach the
 * caller to req.user = { id, email, role, name }.
 *
 * The employees row is the source for status, role, and name, including when
 * the token carries an app_role claim. A matching active caller is remembered
 * for a minute (see callerCache) so a screen's parallel requests share one
 * lookup. Inactive and unknown accounts are never remembered.
 *
 * Errors: 401 UNAUTHENTICATED (missing/invalid/expired token),
 *         403 NOT_PROVISIONED (valid Supabase user with no employees row).
 */
function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) !== name) continue;
    try {
      return decodeURIComponent(trimmed.slice(eq + 1));
    } catch {
      return trimmed.slice(eq + 1);
    }
  }
  return null;
}

const SESSION_COOKIE = 'alms_session';

function sessionCookieOptions(maxAge) {
  const { isProduction } = require('../config/env');
  const opts = {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax',
    path: '/',
  };
  if (maxAge != null) opts.maxAge = maxAge;
  return opts;
}

function setSessionCookie(res, token) {
  if (!token) return;
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions(60 * 60 * 1000));
}

function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, sessionCookieOptions());
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  const [scheme, headerToken] = header.split(' ');
  return scheme === 'Bearer' && headerToken ? headerToken : null;
}

/**
 * Cookie-only authentication is limited to safe reads. A SameSite=None session
 * cookie is sent on a cross-site form POST, and a file upload is that kind of
 * request. JSON calls are preflighted; writes must also present the bearer
 * token the app already sends, which a foreign page cannot attach.
 */
async function authenticate(req, res, next) {
  const method = String(req.method || 'GET').toUpperCase();
  const safe = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const bearer = bearerToken(req);
  const cookieToken = readCookie(req, SESSION_COOKIE);
  if (!safe && !bearer && cookieToken) {
    return next(unauthorized('Sign-in token required for this request', 'UNAUTHENTICATED'));
  }
  const token = bearer || (safe ? cookieToken : null);
  if (!token) {
    return next(unauthorized('Missing or malformed Authorization header', 'UNAUTHENTICATED'));
  }

  let payload;
  try {
    payload = await verifySupabaseToken(token);
  } catch (err) {
    return next(unauthorized('Invalid or expired token', 'UNAUTHENTICATED'));
  }

  try {
    const loaded = await rememberCaller(payload.sub, async () => {
      const employee = await Employee.get(payload.sub);
      if (!employee) return { skipCache: true, missing: true };
      // Do not cache a deactivated row: the next request must see the database
      // again until a write invalidates a previously active entry.
      if (employee.fields.Status === 'Inactive') return { skipCache: true, inactive: true };
      const isLeadership = await isLeadershipMember(employee.id);
      return {
        id: employee.id,
        email: employee.fields.Email,
        role: employee.fields.Role,
        name: employee.fields.Name,
        isLeadership,
        employee,
      };
    });
    if (loaded.missing) {
      return next(forbidden('Your account is not set up. Contact your administrator.', 'NOT_PROVISIONED'));
    }
    if (loaded.inactive) {
      return next(unauthorized('Account is inactive', 'ACCOUNT_INACTIVE'));
    }
    req.user = {
      id: loaded.id,
      email: loaded.email,
      role: loaded.role,
      name: loaded.name,
      isLeadership: loaded.isLeadership,
    };
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Attach req.user when a bearer token or session cookie is present, and
 * continue without a user when it is absent or the cookie is stale. A bad
 * bearer token still fails the request. Used by file serving, where profile
 * photos are reachable without a session and CNIC scans are not.
 */
function authenticateOptional(req, res, next) {
  const bearer = bearerToken(req);
  const cookieToken = readCookie(req, SESSION_COOKIE);
  if (!bearer && !cookieToken) return next();
  return authenticate(req, res, (err) => {
    if (err && !bearer) return next();
    return next(err);
  });
}

/** Role guard factory. Must run after authenticate(). */
function requireRole(...allowed) {
  return (req, res, next) => {
    if (!req.user) return next(unauthorized());
    if (!allowed.includes(req.user.role)) {
      return next(forbidden(`Requires role: ${allowed.join(' or ')}`));
    }
    return next();
  };
}

/**
 * Like requireRole, but Leadership team members also pass (CEO company-wide access).
 * Must run after authenticate() so req.user.isLeadership is set.
 */
function requireRoleOrLeadership(...allowed) {
  return (req, res, next) => {
    if (!req.user) return next(unauthorized());
    if (req.user.isLeadership || allowed.includes(req.user.role)) return next();
    return next(forbidden(`Requires role: ${allowed.join(' or ')} (or Leadership team)`));
  };
}

const ROLES = { EMPLOYEE: 'Employee', MANAGER: 'Manager', HR_ADMIN: 'HR Admin' };

module.exports = {
  authenticate,
  authenticateOptional,
  requireRole,
  requireRoleOrLeadership,
  ROLES,
  setSessionCookie,
  clearSessionCookie,
};
