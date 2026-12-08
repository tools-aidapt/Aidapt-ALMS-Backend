'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  birthdayOn,
  birthdaySentence,
  birthdaySubject,
  formatDisplayDate,
  isLeapYear,
} = require('../src/utils/birthday');

describe('birthdayOn', () => {
  test('matches month and day in a later year', () => {
    assert.equal(birthdayOn('1990-12-08', '2026-12-08'), true);
  });

  test('does not match a different day', () => {
    assert.equal(birthdayOn('1990-12-08', '2026-12-09'), false);
  });

  test('ignores a missing date', () => {
    assert.equal(birthdayOn(null, '2026-12-08'), false);
    assert.equal(birthdayOn('1990-12-08', null), false);
  });

  test('observes 29 February on 28 February in a non-leap year', () => {
    assert.equal(isLeapYear(2026), false);
    assert.equal(birthdayOn('2000-02-29', '2026-02-28'), true);
    assert.equal(birthdayOn('2000-02-29', '2026-03-01'), false);
  });

  test('keeps 29 February on the 29th in a leap year', () => {
    assert.equal(isLeapYear(2024), true);
    assert.equal(birthdayOn('2000-02-29', '2024-02-29'), true);
    assert.equal(birthdayOn('2000-02-29', '2024-02-28'), false);
  });
});

describe('birthday copy', () => {
  test('names one person', () => {
    assert.equal(birthdaySentence(['Maria Khan']), 'We have the birthday of Maria Khan today.');
    assert.equal(birthdaySubject(['Maria Khan']), 'Birthday today: Maria Khan');
  });

  test('names several people', () => {
    assert.equal(
      birthdaySentence(['Maria Khan', 'Ali Raza']),
      'We have the birthdays of Maria Khan and Ali Raza today.'
    );
    assert.equal(
      birthdaySentence(['Maria Khan', 'Ali Raza', 'Sara Ahmed']),
      'We have the birthdays of Maria Khan, Ali Raza and Sara Ahmed today.'
    );
  });

  test('formats the calendar day without a birth year', () => {
    assert.equal(formatDisplayDate('2026-12-08'), '8 December 2026');
  });
});
