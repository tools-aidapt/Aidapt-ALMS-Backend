'use strict';

const express = require('express');
const ctrl = require('../controllers/uploadController');
const { authenticate, authenticateOptional } = require('../middleware/auth');

const router = express.Router();

// Photos stay reachable by id. A bearer token or session cookie, when present,
// is attached so CNIC and prescriptions can be authorised. A stale cookie does
// not block a photo.
router.get('/:id', authenticateOptional, ctrl.serve);

router.post('/', authenticate, ctrl.uploadMiddleware, ctrl.create);

module.exports = router;
