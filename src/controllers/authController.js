'use strict';

const { z } = require('zod');
const { asyncHandler } = require('../utils/asyncHandler');
const authService = require('../services/authService');
const Employee = require('../models/Employee');
const Shift = require('../models/Shift');
const { forbidden } = require('../middleware/errorHandler');
const { setSessionCookie, clearSessionCookie } = require('../middleware/auth');

const DEFAULT_WORKING_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

const schemas = {
  login: z.object({
    email: z.string().email(),
    password: z.string().min(1),
  }),
  register: z.object({
    name: z.string().min(1),
    email: z.string().email(),
    password: z.string().min(8),
    dateOfJoining: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
      .optional(),
    phoneNo: z.string().optional(),
    emergencyPhoneNo: z.string().optional(),
    address: z.string().optional(),
    bankName: z.string().optional(),
    bankAccountNo: z.string().optional(),
    monthlySalary: z.union([z.string(), z.number()]).optional(),
  }),
  forgotPassword: z.object({
    email: z.string().email(),
  }),
  verifyOtp: z.object({
    email: z.string().email(),
    otp: z.string().regex(/^\d{6}$/, 'expected a 6-digit code'),
  }),
  resetPassword: z.object({
    email: z.string().email(),
    resetToken: z.string().min(1),
    password: z.string().min(8),
  }),
};

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const result = await authService.login(email, password);
  setSessionCookie(res, result.token);
  res.json({ data: result });
});

/**
 * Public self-registration is closed. HR creates the employee, which is the
 * only path that sets role, shift, and manager before the person can sign in.
 */
const register = asyncHandler(async (req, res) => {
  throw forbidden(
    'Accounts are created by HR. Ask your administrator to add you.',
    'REGISTRATION_DISABLED'
  );
});

const logout = asyncHandler(async (req, res) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (token) await authService.logout(token);
  clearSessionCookie(res);
  res.json({ data: { loggedOut: true } });
});

const me = asyncHandler(async (req, res) => {
  const employee = await Employee.get(req.user.id);
  if (!employee) {
    throw forbidden('Your account is not set up. Contact your administrator.', 'NOT_PROVISIONED');
  }
  const shiftId = (employee.fields.AssignedShift || [])[0] || null;
  const shift = shiftId ? await Shift.get(shiftId) : null;
  const workingDays =
    shift && shift.fields.WorkingDays && shift.fields.WorkingDays.length
      ? shift.fields.WorkingDays
      : DEFAULT_WORKING_DAYS;
  res.json({
    data: {
      ...authService.publicProfile(employee),
      isLeadership: Boolean(req.user.isLeadership),
      workingDays,
    },
  });
});

// Public. Always 200 with a generic message so it can't be used to probe which
// emails have accounts.
const forgotPassword = asyncHandler(async (req, res) => {
  await authService.requestPasswordReset(req.body.email);
  res.json({
    data: { message: 'If that email has an account, a reset link has been sent.' },
  });
});

// Public. Step 2: verify the OTP and receive a single-use reset token.
const verifyOtp = asyncHandler(async (req, res) => {
  const result = await authService.verifyOtp(req.body.email, req.body.otp);
  res.json({ data: result });
});

// Public. Step 3: complete the reset using the reset token from verify-otp.
const resetPassword = asyncHandler(async (req, res) => {
  await authService.resetPassword(req.body.email, req.body.resetToken, req.body.password);
  res.json({ data: { reset: true } });
});

module.exports = {
  login,
  register,
  logout,
  me,
  forgotPassword,
  verifyOtp,
  resetPassword,
  schemas,
};
