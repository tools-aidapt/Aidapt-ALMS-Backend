'use strict';

const birthdayService = require('../services/birthdayService');

async function runBirthdayNotices(dateStr, opts) {
  return birthdayService.notifyBirthdays(dateStr, opts);
}

function schedule() {
  // The attendance workflow in n8n owns 08:00. Claiming the day here would
  // leave n8n with an empty email list, so this process does not schedule it.
}

module.exports = { runBirthdayNotices, schedule };
