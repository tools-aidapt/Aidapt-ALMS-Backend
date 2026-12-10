'use strict';

const rateLimit = require('express-rate-limit');
const { AppError } = require('./errorHandler');

/**
 * Per-IP rate limit for ordinary API traffic: 300 requests per minute.
 * Login and password reset use authRateLimiter (10 per minute) instead of
 * sharing this budget. The health check is exempt so uptime monitors don't
 * consume it.
 *
 * Store is in-memory (fine for a single instance). Behind a proxy/load balancer,
 * set TRUST_PROXY so req.ip reflects the real client (see app.js).
 */
const limited = (message) => (req, res, next) =>
  next(new AppError(429, 'RATE_LIMITED', message));

// A normal screen fires several calls, and a retry used to spend the same
// 60/minute budget as a password guess. Reads get room to breathe. Sign-in
// and reset stay on their own, much smaller, budget below.
const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: true, // RateLimit-* headers
  legacyHeaders: false,
  skip: (req) => req.path === '/api/health' || req.path === '/health',
  handler: limited('Too many requests — please try again in a minute.'),
});

const authRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: limited('Too many attempts — please try again in a minute.'),
});

module.exports = { apiRateLimiter, authRateLimiter };
