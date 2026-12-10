'use strict';

const express = require('express');
const ctrl = require('../controllers/leaveController');
const { authenticate, requireRole, requireRoleOrLeadership, ROLES } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();

// Public, token-gated email-link decision — MUST precede the auth guard below.
router.get(
  '/requests/:id/decide',
  validate(ctrl.schemas.decideQuery, 'query'),
  ctrl.previewDecide
);
router.post(
  '/requests/:id/decide',
  validate(ctrl.schemas.decideQuery),
  ctrl.decide
);
router.get(
  '/requests/:id/evidence/decide',
  validate(ctrl.schemas.evidenceDecideQuery, 'query'),
  ctrl.previewDecideEvidence
);
router.post(
  '/requests/:id/evidence/decide',
  validate(ctrl.schemas.evidenceDecideQuery),
  ctrl.decideEvidence
);

router.use(authenticate);

router.post('/requests', validate(ctrl.schemas.submit), ctrl.submit);
router.get('/requests', validate(ctrl.schemas.listQuery, 'query'), ctrl.list);
// Approver queue — exact path the client polls; additive if client still uses /requests.
router.get('/pending-for-approver', ctrl.listPendingForApprover);
router.get('/requests/:id', ctrl.getOne);
router.patch('/requests/:id', validate(ctrl.schemas.update), ctrl.update);
router.delete('/requests/:id', ctrl.remove);
router.patch(
  '/requests/:id/approve',
  requireRoleOrLeadership(ROLES.MANAGER, ROLES.HR_ADMIN),
  ctrl.approve
);
router.patch(
  '/requests/:id/reject',
  requireRoleOrLeadership(ROLES.MANAGER, ROLES.HR_ADMIN),
  ctrl.reject
);
router.post('/requests/:id/evidence', validate(ctrl.schemas.evidence), ctrl.submitEvidence);
router.patch(
  '/requests/:id/evidence/accept',
  requireRoleOrLeadership(ROLES.MANAGER, ROLES.HR_ADMIN),
  ctrl.acceptEvidence
);
router.patch(
  '/requests/:id/evidence/reject',
  requireRoleOrLeadership(ROLES.MANAGER, ROLES.HR_ADMIN),
  ctrl.rejectEvidence
);
router.get('/balances/:employeeId', ctrl.balances);
router.patch(
  '/balances/:employeeId',
  requireRole(ROLES.HR_ADMIN),
  validate(ctrl.schemas.setBalance),
  ctrl.setBalance
);

module.exports = router;
