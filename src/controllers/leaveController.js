'use strict';

const { z } = require('zod');
const { asyncHandler } = require('../utils/asyncHandler');
const leaveService = require('../services/leaveService');
const Employee = require('../models/Employee');
const { ROLES } = require('../middleware/auth');
const { resolveEmployeeRecordScope } = require('../utils/employeeRecordScope');
const { forbidden, notFound } = require('../middleware/errorHandler');
const { wantsHtml, sendDecisionPage, outcomeFromStatus } = require('../utils/decisionPage');
const { HALF_DAY_SESSIONS } = require('../utils/halfDayLeave');

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
// Set for a half day leave on one date. Null or omitted means full days.
const halfDaySession = z.enum(HALF_DAY_SESSIONS).nullable().optional();

const schemas = {
  submit: z.object({
    leaveType: z.enum(['Annual', 'Sick', 'Casual']),
    fromDate: dateStr,
    toDate: dateStr,
    halfDaySession,
    reason: z.string().optional(),
    evidenceUrl: z.string().trim().max(2048).nullable().optional(),
  }),
  update: z
    .object({
      leaveType: z.enum(['Annual', 'Sick', 'Casual']).optional(),
      fromDate: dateStr.optional(),
      toDate: dateStr.optional(),
      halfDaySession,
      reason: z.string().optional(),
      evidenceUrl: z.string().trim().max(2048).nullable().optional(),
    })
    .refine((obj) => Object.keys(obj).length > 0, {
      message: 'Provide at least one field to update',
    }),
  listQuery: z.object({
    employeeId: z.string().optional(),
    status: z
      .enum([
        'Pending',
        'Manager Approved',
        'Approved',
        'Rejected',
        'Awaiting Prescription',
        'Prescription Submitted',
        'Prescription Missing',
      ])
      .optional(),
  }),
  evidence: z.object({
    evidenceUrl: z.string().trim().min(1).max(2048),
  }),
  evidenceDecideQuery: z.object({
    token: z.string().min(1),
    action: z.enum(['accept', 'reject']),
  }),
  decideQuery: z.object({
    token: z.string().min(1),
    action: z.enum(['approve', 'reject']),
  }),
  setBalance: z
    .object({
      annual: z.number().nonnegative().optional(),
      sick: z.number().nonnegative().optional(),
      casual: z.number().nonnegative().optional(),
    })
    .refine((o) => Object.keys(o).length > 0, {
      message: 'Provide at least one of annual, sick, casual',
    }),
};

const submit = asyncHandler(async (req, res) => {
  const request = await leaveService.submit(req.user.id, req.body);
  res.status(201).json({ data: request });
});

const list = asyncHandler(async (req, res) => {
  // Same single-employee matrix as attendance / regularizations.
  const employeeId = await resolveEmployeeRecordScope(req.user, req.query.employeeId);
  const rows = await leaveService.list({
    employeeId,
    status: req.query.status,
  });
  res.json({ data: rows });
});

/**
 * Approver queue. Manager → reports still waiting on them. Final approver →
 * requests the manager has already approved. Never includes the caller's own
 * requests. Employee → 403.
 */
const listPendingForApprover = asyncHandler(async (req, res) => {
  const rows = await leaveService.listPendingForApprover(req.user);
  res.json({ data: rows });
});

const getOne = asyncHandler(async (req, res) => {
  const request = await leaveService.getById(req.params.id);
  const isOwner = request.employee.includes(req.user.id);
  const isApprover = request.manager.includes(req.user.id);
  const isFinalApprover = (request.finalApprover || []).includes(req.user.id);
  const isHrAdmin = req.user.role === ROLES.HR_ADMIN || req.user.isLeadership;
  if (!isOwner && !isApprover && !isFinalApprover && !isHrAdmin) throw forbidden();
  res.json({ data: request });
});

const update = asyncHandler(async (req, res) => {
  const request = await leaveService.updateRequest(req.params.id, req.user.id, req.body);
  res.json({ data: request });
});

const remove = asyncHandler(async (req, res) => {
  const result = await leaveService.deleteRequest(req.params.id, req.user.id);
  res.json({ data: result });
});

const approve = asyncHandler(async (req, res) => {
  const request = await leaveService.decideInApp(req.params.id, 'approve', req.user);
  res.json({ data: request });
});

const reject = asyncHandler(async (req, res) => {
  const request = await leaveService.decideInApp(req.params.id, 'reject', req.user);
  res.json({ data: request });
});

// Public, token-gated endpoint hit from the approval email.
const decide = asyncHandler(async (req, res) => {
  const { token, action } = req.query;
  const request = await leaveService.decideByToken(req.params.id, token, action);
  if (wantsHtml(req)) {
    sendDecisionPage(res, 200, outcomeFromStatus(request.status));
    return;
  }
  res.json({ data: request });
});

const submitEvidence = asyncHandler(async (req, res) => {
  const request = await leaveService.submitEvidence(req.params.id, req.user.id, req.body);
  res.json({ data: request });
});

const acceptEvidence = asyncHandler(async (req, res) => {
  const request = await leaveService.acceptEvidence(req.params.id, req.user);
  res.json({ data: request });
});

const rejectEvidence = asyncHandler(async (req, res) => {
  const request = await leaveService.rejectEvidence(req.params.id, req.user);
  res.json({ data: request });
});

// Public, token-gated endpoint hit from the prescription review email.
const decideEvidence = asyncHandler(async (req, res) => {
  const { token, action } = req.query;
  const request = await leaveService.decideEvidenceByToken(req.params.id, token, action);
  if (wantsHtml(req)) {
    sendDecisionPage(res, 200, outcomeFromStatus(request.status));
    return;
  }
  res.json({ data: request });
});

const balances = asyncHandler(async (req, res) => {
  const targetId = req.params.employeeId;
  const isSelf = req.user.id === targetId;
  const { hasCompanyWideDataAccess } = require('../utils/leadershipAccess');
  const companyWide = hasCompanyWideDataAccess(req.user);
  const isManager = req.user.role === ROLES.MANAGER;

  if (!isSelf && !companyWide && !isManager) throw forbidden();
  if (isManager && !isSelf && !companyWide) {
    const target = await Employee.get(targetId);
    if (!target) throw notFound('Employee not found');
    if (!(target.fields.Manager || []).includes(req.user.id)) {
      throw forbidden('Not one of your reports');
    }
  }

  const data = await leaveService.balancesFor(targetId);
  res.json({ data });
});
// HR Admin sets an employee's leave balance (absolute values).
const setBalance = asyncHandler(async (req, res) => {
  const data = await leaveService.setBalance(req.params.employeeId, req.body);
  res.json({ data });
});

module.exports = {
  submit,
  list,
  listPendingForApprover,
  getOne,
  update,
  remove,
  approve,
  reject,
  decide,
  submitEvidence,
  acceptEvidence,
  rejectEvidence,
  decideEvidence,
  balances,
  setBalance,
  schemas,
};
