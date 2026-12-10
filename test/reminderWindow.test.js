'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { minutesSinceClock } = require('../src/utils/dateUtils');

test('minutesSinceClock is 0 when the clocks match', () => {
  assert.equal(minutesSinceClock('10:00', '10:00'), 0);
  assert.equal(minutesSinceClock('19:00', '19:00'), 0);
});

test('minutesSinceClock counts forward and wraps past midnight', () => {
  assert.equal(minutesSinceClock('10:12', '10:00'), 12);
  assert.equal(minutesSinceClock('00:02', '23:50'), 12);
  assert.equal(minutesSinceClock('09:59', '10:00'), 24 * 60 - 1);
});

test('minutesSinceClock rejects bad times', () => {
  assert.equal(minutesSinceClock('10', '10:00'), null);
  assert.equal(minutesSinceClock('10:00', ''), null);
});
