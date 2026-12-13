const test = require('node:test');
const assert = require('node:assert/strict');
const { DateTime } = require('luxon');

const {
  boundedMap,
  messageIdsEqual,
  parseReminderId,
  messageTextWithLinks,
  stripMarkdownLinks,
  formatRepeatCount,
  parseRepeatCount,
  calculateNextOccurrence,
  expandReminderOccurrences,
  parseFlexibleDate,
  ellipsize,
  listFitsBudget,
  listButtonLabel,
  packListRows,
  listRowBudget,
} = require('../lib/logic');

test('boundedMap expires entries once the TTL has passed', () => {
  const cache = boundedMap(-1, 5);
  cache.set('k', 'v');
  assert.equal(cache.get('k'), undefined);
  assert.equal(cache.has('k'), false);
});

test('boundedMap evicts the oldest entry when full', () => {
  const cache = boundedMap(60_000, 2);
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('c', 3);
  assert.equal(cache.has('a'), false);
  assert.equal(cache.get('b'), 2);
  assert.equal(cache.get('c'), 3);
  assert.equal(cache.size, 2);
  cache.delete('b');
  assert.equal(cache.get('b'), undefined);
});

test('messageIdsEqual compares ids as strings and ignores nullish values', () => {
  assert.equal(messageIdsEqual(123, '123'), true);
  assert.equal(messageIdsEqual(1, 2), false);
  assert.equal(messageIdsEqual(null, 1), false);
  assert.equal(messageIdsEqual(undefined, undefined), false);
});

test('parseReminderId accepts positive ids only', () => {
  assert.equal(parseReminderId('del:42', 'del:'), 42);
  assert.equal(parseReminderId('view:7', 'view:'), 7);
  assert.equal(parseReminderId('del:0', 'del:'), null);
  assert.equal(parseReminderId('del:abc', 'del:'), null);
  assert.equal(parseReminderId('del:', 'del:'), null);
});

test('messageTextWithLinks converts text_link entities to markdown', () => {
  const msg = {
    text: 'see docs now',
    entities: [
      { type: 'text_link', offset: 4, length: 4, url: 'https://example.com' },
    ],
  };
  assert.equal(
    messageTextWithLinks(msg),
    'see [docs](https://example.com) now'
  );
  assert.equal(messageTextWithLinks({ text: 'plain text' }), 'plain text');
  assert.equal(
    messageTextWithLinks({
      caption: 'read more',
      caption_entities: [
        { type: 'text_link', offset: 5, length: 4, url: 'https://x.com' },
      ],
    }),
    'read [more](https://x.com)'
  );
});

test('stripMarkdownLinks keeps the display text and leaves raw URLs alone', () => {
  assert.equal(
    stripMarkdownLinks('[docs](https://example.com) tomorrow'),
    'docs tomorrow'
  );
  assert.equal(stripMarkdownLinks('https://x.com plain'), 'https://x.com plain');
  assert.equal(stripMarkdownLinks(null), '');
});

test('repeat counts are parsed within the agreed range', () => {
  assert.equal(parseRepeatCount('5'), 5);
  assert.equal(parseRepeatCount(1), 1);
  assert.equal(parseRepeatCount('2147483647'), 2147483647);
  assert.equal(parseRepeatCount('0'), null);
  assert.equal(parseRepeatCount('-1'), null);
  assert.equal(parseRepeatCount('2147483648'), null);
  assert.equal(parseRepeatCount('3.5'), null);
  assert.equal(parseRepeatCount('abc'), null);
  assert.equal(formatRepeatCount(null), 'Forever');
  assert.equal(formatRepeatCount(1), '1 time');
  assert.equal(formatRepeatCount(3), '3 times');
});

const next = (iso, recurrence, zone = 'UTC') =>
  calculateNextOccurrence(new Date(iso), recurrence, zone);

test('simple recurrence intervals advance from the current time', () => {
  assert.equal(
    next('2026-12-11T12:00:00Z', 'daily:1').toISOString(),
    '2026-12-12T12:00:00.000Z'
  );
  assert.equal(
    next('2026-12-11T12:00:00Z', 'days:3').toISOString(),
    '2026-12-14T12:00:00.000Z'
  );
  assert.equal(
    next('2026-12-11T12:00:00Z', 'weekly:1').toISOString(),
    '2026-12-18T12:00:00.000Z'
  );
  assert.equal(
    next('2026-12-11T12:00:00Z', 'hours:2').toISOString(),
    '2026-12-11T14:00:00.000Z'
  );
});

test('month and year intervals clamp to the last valid day', () => {
  assert.equal(
    next('2026-01-31T12:00:00Z', 'monthly:1').toISOString(),
    '2026-02-28T12:00:00.000Z'
  );
  assert.equal(
    next('2024-02-29T12:00:00Z', 'yearly:1').toISOString(),
    '2025-02-28T12:00:00.000Z'
  );
});

test('dow recurrence uses ISO weekdays (Mon=1..Sun=7) and wraps around', () => {
  // 2026-12-11 is a Friday (weekday 5).
  assert.equal(
    next('2026-12-11T12:00:00Z', 'dow:1,3,5').toISOString(),
    '2026-12-14T12:00:00.000Z'
  );
  // 2026-12-09 is a Wednesday (weekday 3): the next selected day is Friday.
  assert.equal(
    next('2026-12-09T12:00:00Z', 'dow:1,3,5').toISOString(),
    '2026-12-11T12:00:00.000Z'
  );
  assert.equal(
    next('2026-12-13T12:00:00Z', 'dow:7').toISOString(),
    '2026-12-20T12:00:00.000Z'
  );
  assert.equal(
    next('2026-12-11T12:00:00Z', 'dow:5,1,3').toISOString(),
    '2026-12-14T12:00:00.000Z'
  );
});

test('mdow recurrence lands on the nth weekday of each month', () => {
  // 2026-12-10 is the 2nd Thursday of December 2026 (Thu 3, 10, 17, 24, 31);
  // January 2027's 2nd Thursday is the 14th (Thu 7, 14, 21, 28).
  assert.equal(
    next('2026-12-10T09:00:00Z', 'mdow:2:4').toISOString(),
    '2027-01-14T09:00:00.000Z'
  );
  // Starting before this month's occurrence uses this month's, not next's.
  assert.equal(
    next('2026-12-01T09:00:00Z', 'mdow:2:4').toISOString(),
    '2026-12-10T09:00:00.000Z'
  );
  // Starting after it (off-pattern remind_at) rolls to next month.
  assert.equal(
    next('2026-12-11T09:00:00Z', 'mdow:2:4').toISOString(),
    '2027-01-14T09:00:00.000Z'
  );
  // Week 5 means last: Feb 2026's last Thursday is the 26th, March's too.
  assert.equal(
    next('2026-02-26T09:00:00Z', 'mdow:5:4').toISOString(),
    '2026-03-26T09:00:00.000Z'
  );
  // 1st Monday: Dec 7 2026 → Jan 4 2027.
  assert.equal(
    next('2026-12-07T09:00:00Z', 'mdow:1:1').toISOString(),
    '2027-01-04T09:00:00.000Z'
  );
});

test('mdow recurrence preserves local time across a DST change', () => {
  // Oct 8 2026 is the 2nd Thursday (9am CDT = 14:00Z); Nov 12 is the 2nd
  // Thursday of November (9am CST = 15:00Z, after DST ends Nov 1).
  const result = next('2026-10-08T14:00:00Z', 'mdow:2:4', 'America/Chicago');
  assert.equal(result.toISOString(), '2026-11-12T15:00:00.000Z');
});

test('expansion lands a weekly reminder on every matching weekday of the month', () => {
  // Stored remind_at is the next Thursday (Dec 10 2026); the calendar month
  // must dot Dec 17/24/31 as well, and January's Thursdays when looking ahead.
  const dec = expandReminderOccurrences(
    { remindAt: new Date('2026-12-10T09:00:00Z'), recurring: 'weekly:1' },
    new Date('2026-12-01T00:00:00Z'),
    new Date('2026-12-31T23:59:59.999Z'),
    'UTC'
  ).map((d) => d.toISOString());
  assert.deepEqual(dec, [
    '2026-12-10T09:00:00.000Z',
    '2026-12-17T09:00:00.000Z',
    '2026-12-24T09:00:00.000Z',
    '2026-12-31T09:00:00.000Z',
  ]);

  const jan = expandReminderOccurrences(
    { remindAt: new Date('2026-12-10T09:00:00Z'), recurring: 'weekly:1' },
    new Date('2027-01-01T00:00:00Z'),
    new Date('2027-01-31T23:59:59.999Z'),
    'UTC'
  ).map((d) => d.toISOString());
  assert.deepEqual(jan, [
    '2027-01-07T09:00:00.000Z',
    '2027-01-14T09:00:00.000Z',
    '2027-01-21T09:00:00.000Z',
    '2027-01-28T09:00:00.000Z',
  ]);
});

test('expansion respects dow, mdow, hourly, and the total-occurrences cap', () => {
  const mdow = expandReminderOccurrences(
    { remindAt: new Date('2026-12-10T09:00:00Z'), recurring: 'mdow:2:4' },
    new Date('2027-01-01T00:00:00Z'),
    new Date('2027-03-31T23:59:59.999Z'),
    'UTC'
  ).map((d) => d.toISOString());
  assert.deepEqual(mdow, [
    '2027-01-14T09:00:00.000Z',
    '2027-02-11T09:00:00.000Z',
    '2027-03-11T09:00:00.000Z',
  ]);

  const hourly = expandReminderOccurrences(
    { remindAt: new Date('2026-12-10T09:00:00Z'), recurring: 'hours:6' },
    new Date('2026-12-10T00:00:00Z'),
    new Date('2026-12-10T23:59:59.999Z'),
    'UTC'
  ).map((d) => d.toISOString());
  assert.deepEqual(hourly, [
    '2026-12-10T09:00:00.000Z',
    '2026-12-10T15:00:00.000Z',
    '2026-12-10T21:00:00.000Z',
  ]);

  // total=2 with one already fired (current=1): only the stored date remains.
  const capped = expandReminderOccurrences(
    {
      remindAt: new Date('2026-12-17T09:00:00Z'),
      recurring: 'weekly:1',
      totalOccurrences: 2,
      currentOccurrence: 1,
    },
    new Date('2026-12-01T00:00:00Z'),
    new Date('2027-02-28T23:59:59.999Z'),
    'UTC'
  ).map((d) => d.toISOString());
  assert.deepEqual(capped, ['2026-12-17T09:00:00.000Z']);
});

test('expansion handles one-offs and non-advancing recurrences without hanging', () => {
  const once = expandReminderOccurrences(
    { remindAt: new Date('2026-12-10T09:00:00Z'), recurring: null },
    new Date('2026-01-01T00:00:00Z'),
    new Date('2027-12-31T23:59:59.999Z'),
    'UTC'
  ).map((d) => d.toISOString());
  assert.deepEqual(once, ['2026-12-10T09:00:00.000Z']);

  const invalid = expandReminderOccurrences(
    { remindAt: new Date('2026-12-10T09:00:00Z'), recurring: 'mdow:9:9' },
    new Date('2026-12-01T00:00:00Z'),
    new Date('2026-12-31T23:59:59.999Z'),
    'UTC'
  ).map((d) => d.toISOString());
  assert.deepEqual(invalid, ['2026-12-10T09:00:00.000Z']);
});

test('daily recurrence preserves local time across a DST change', () => {
  const result = next('2026-03-07T18:00:00Z', 'daily:1', 'America/Chicago');
  assert.equal(result.toISOString(), '2026-03-08T17:00:00.000Z');
  assert.equal(
    DateTime.fromJSDate(result).setZone('America/Chicago').hour,
    12
  );
});

test('compound offsets parse the reminder text and the relative time', () => {
  const before = Date.now();
  const r = parseFlexibleDate('2h 30m call mom', 'UTC');
  assert.ok(r);
  assert.equal(r.text, 'call mom');
  assert.equal(r.reminderText, 'call mom');
  const delta = r.date.getTime() - before;
  assert.ok(delta > 150 * 60_000 - 2000 && delta < 150 * 60_000 + 5000);

  const d = parseFlexibleDate('1d 2h call dad', 'UTC');
  assert.ok(d);
  assert.equal(d.text, 'call dad');
  assert.ok(d.date.getTime() - before > 26 * 60 * 60_000 - 2000);
});

test('natural language times parse with their time of day and strip the date', () => {
  const tomorrow = parseFlexibleDate('tomorrow 5pm standup', 'UTC');
  assert.ok(tomorrow);
  assert.equal(tomorrow.dt.hour, 17);
  assert.equal(tomorrow.text, 'standup');
  assert.ok(tomorrow.date > new Date());

  const explicit = parseFlexibleDate('Jan 5 2027 8am taxes', 'UTC');
  assert.ok(explicit);
  assert.equal(explicit.date.toISOString(), '2027-01-05T08:00:00.000Z');
  assert.equal(explicit.text, 'taxes');

  const prefixed = parseFlexibleDate('Reminder call mom in 15 minutes', 'UTC');
  assert.ok(prefixed);
  assert.equal(prefixed.text, 'call mom');
});

test('a trailing "repeat" requests the repeat menu', () => {
  const r = parseFlexibleDate('tomorrow 5pm standup repeat', 'UTC');
  assert.ok(r);
  assert.equal(r.wantRepeatMenu, true);
  assert.match(r.text, /standup/);

  const plain = parseFlexibleDate('tomorrow 5pm standup', 'UTC');
  assert.equal(plain.wantRepeatMenu, false);
});

test('text without a time cannot become a reminder', () => {
  assert.equal(parseFlexibleDate('buy milk', 'UTC'), null);
  assert.equal(parseFlexibleDate('call mom repeat', 'UTC'), null);
});

test('list labels never split an emoji surrogate pair', () => {
  assert.equal(ellipsize('abcdef', 4), 'abc…');
  assert.equal(ellipsize('abc', 4), 'abc');
  assert.equal(ellipsize('😀😀😀', 2), '…');
  assert.equal(ellipsize('😀😀😀', 3), '😀…');
  assert.equal(listFitsBudget('a', ' 🔁', 14), true);
  assert.equal(listFitsBudget('abcdefghijkl', ' 🔁', 14), false);
  assert.equal(listButtonLabel('short', ' 🔁', 14), 'short 🔁');
  assert.equal(listButtonLabel('abcdefghijklmno', ' 🔁', 14), 'abcdefghij… 🔁');
  assert.equal(listButtonLabel('anything', ' 🔁', null), 'anything 🔁');
});

test('list rows pack three-across, two-across, and rebalance 3+1 to 2+2', () => {
  const short = (n) => ({ text: n, icon: ' 🔁' });
  assert.deepEqual(packListRows([short('a'), short('b'), short('c')]), [
    [short('a'), short('b'), short('c')],
  ]);
  assert.deepEqual(packListRows([short('a'), short('b'), short('c'), short('d')]), [
    [short('a'), short('b')],
    [short('c'), short('d')],
  ]);

  const long = { text: 'a very long reminder title', icon: ' 🔁' };
  const rows = packListRows([short('a'), long, short('b')]);
  assert.deepEqual(rows.map((row) => row.length), [2, 1]);

  assert.equal(listRowBudget([short('a'), short('b'), short('c')]), 14);
  assert.equal(listRowBudget([short('a'), short('b')]), 30);
  assert.equal(listRowBudget([short('a')]), null);
});
