'use strict';

const express = require('express');
const ctrl = require('../controllers/authController');
const { authenticate } = require('../middleware/auth');
const { authRateLimiter } = require('../middleware/rateLimiter');
const { validate } = require('../middleware/validate');

const router = express.Router();

router.post('/register', authRateLimiter, validate(ctrl.schemas.register), ctrl.register);
router.post('/login', authRateLimiter, validate(ctrl.schemas.login), ctrl.login);
router.post('/forgot-password', authRateLimiter, validate(ctrl.schemas.forgotPassword), ctrl.forgotPassword);
router.post('/verify-otp', authRateLimiter, validate(ctrl.schemas.verifyOtp), ctrl.verifyOtp);
router.post('/reset-password', authRateLimiter, validate(ctrl.schemas.resetPassword), ctrl.resetPassword);
router.post('/logout', authenticate, ctrl.logout);
router.get('/me', authenticate, ctrl.me);

module.exports = router;
