'use strict';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** "YYYY-MM-DD" from a date column, or "" when it isn't one. */
function asDateStr(value) {
  if (!value) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, '0');
    const d = String(value.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

/**
 * True when `dob` falls on the calendar day `today` ("YYYY-MM-DD").
 * 29 February is observed on 28 February in a non-leap year.
 */
function birthdayOn(dob, today) {
  const dobStr = asDateStr(dob);
  const todayStr = asDateStr(today);
  if (!dobStr || !todayStr) return false;
  const dobMonth = dobStr.slice(5, 7);
  const dobDay = dobStr.slice(8, 10);
  const todayMonth = todayStr.slice(5, 7);
  const todayDay = todayStr.slice(8, 10);
  if (dobMonth === todayMonth && dobDay === todayDay) return true;
  const todayYear = Number(todayStr.slice(0, 4));
  return (
    dobMonth === '02' &&
    dobDay === '29' &&
    todayMonth === '02' &&
    todayDay === '28' &&
    !isLeapYear(todayYear)
  );
}

function joinNames(names) {
  const list = (names || []).map((n) => String(n || '').trim()).filter(Boolean);
  if (list.length <= 1) return list[0] || '';
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** The line the birthday email and the dashboard both use. */
function birthdaySentence(names) {
  const list = joinNames(names);
  if (!list) return '';
  const who = Array.isArray(names) ? names.filter((n) => String(n || '').trim()) : [];
  if (who.length === 1) return `We have the birthday of ${list} today.`;
  return `We have the birthdays of ${list} today.`;
}

function formatDisplayDate(dateStr) {
  const s = asDateStr(dateStr);
  if (!s) return '';
  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(5, 7));
  const day = Number(s.slice(8, 10));
  const name = MONTHS[month - 1];
  if (!name) return s;
  return `${day} ${name} ${year}`;
}

function birthdaySubject(names) {
  const list = joinNames(names);
  const who = (names || []).map((n) => String(n || '').trim()).filter(Boolean);
  if (who.length === 1) return `Birthday today: ${list}`;
  return `Birthdays today: ${list}`;
}

module.exports = {
  isLeapYear,
  asDateStr,
  birthdayOn,
  joinNames,
  birthdaySentence,
  formatDisplayDate,
  birthdaySubject,
};
