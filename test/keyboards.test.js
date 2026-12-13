const test = require('node:test');
const assert = require('node:assert/strict');
const { DateTime } = require('luxon');

const {
  formatRepeatText,
  getDowMenuKeyboard,
  getEditMenuKeyboard,
  buildCalendar,
} = require('../keyboards');

test('formatRepeatText covers every recurrence type', () => {
  assert.equal(formatRepeatText(null), 'None');
  assert.equal(formatRepeatText('daily:1'), 'Daily');
  assert.equal(formatRepeatText('days:3'), 'Every 3 Days');
  assert.equal(formatRepeatText('weekly:1'), 'Weekly');
  assert.equal(formatRepeatText('weeks:2'), 'Every 2 Weeks');
  assert.equal(formatRepeatText('monthly:1'), 'Monthly');
  assert.equal(formatRepeatText('yearly:1'), 'Yearly');
  assert.equal(formatRepeatText('hours:2'), 'Every 2 Hours');
  assert.equal(formatRepeatText('dow:1,3,5'), 'Mon, Wed, Fri');
  assert.equal(formatRepeatText('mdow:2:4'), '2nd Thu Monthly');
  assert.equal(formatRepeatText('mdow:5:4'), 'Last Thu Monthly');
  assert.equal(formatRepeatText('mdow:1:1'), '1st Mon Monthly');
});

test('the edit menu keeps recurrence behind a single Repeat button', () => {
  const keyboard = getEditMenuKeyboard(7, null, null, null);
  const buttons = keyboard.inline_keyboard.flat();
  const repeat = buttons.find((b) => b.callback_data === 'recmenu:7');
  assert.ok(repeat);
  assert.match(repeat.text, /Repeat \(None\)/);
  // No direct recurrence controls on the main edit screen anymore.
  assert.ok(
    !buttons.some(
      (b) =>
        b.callback_data.startsWith('setrec:') ||
        b.callback_data.startsWith('mdowmenu:') ||
        b.callback_data.startsWith('unitmenu:') ||
        b.callback_data.startsWith('dowmenu:')
    )
  );
  const richButtonsList = keyboard.richBlocks.flatMap(
    (block) => block.buttons || []
  );
  assert.ok(richButtonsList.some((b) => b.callback_data === 'recmenu:7'));
  // The current recurrence is shown on the Repeat button itself.
  const active = getEditMenuKeyboard(7, 'mdow:2:4', null, null);
  const activeBtn = active.inline_keyboard
    .flat()
    .find((b) => b.callback_data === 'recmenu:7');
  assert.match(activeBtn.text, /2nd Thu Monthly/);
});

test('the weekday picker marks only the selected days', () => {
  const keyboard = getDowMenuKeyboard(7, 'dow:1,5');
  const rows = keyboard.inline_keyboard;
  assert.deepEqual(
    rows[0].map((b) => b.text),
    ['✅ Mon', 'Tue', 'Wed', 'Thu']
  );
  assert.deepEqual(
    rows[1].map((b) => b.text),
    ['✅ Fri', 'Sat', 'Sun']
  );
  assert.equal(rows[0][0].callback_data, 'toggledow:7:1');
  assert.equal(rows[2][0].callback_data, 'recmenu:7');
});

test('the calendar marks reminder days and the current day', () => {
  const now = DateTime.fromObject(
    { year: 2026, month: 12, day: 11 },
    { zone: 'UTC' }
  );
  const cal = buildCalendar(2026, 12, { 11: 2 }, now);
  assert.equal(cal.monthName, 'December 2026');

  const buttons = cal.richBlocks.flatMap((block) => block.buttons || []);
  const day11 = buttons.find((b) => b.callback_data === 'calday:2026-12-11');
  assert.equal(day11.text, '🔹11');
  assert.equal(day11.style, 'primary');
  const day12 = buttons.find((b) => b.callback_data === 'calday:2026-12-12');
  assert.equal(day12.text, '12');
  assert.equal(buttons.filter((b) => b.callback_data === 'calday:2026-12-11').length, 1);
});

test('calendar navigation rolls over at the year boundary', () => {
  const cal = buildCalendar(2027, 1, {}, DateTime.fromObject({ year: 2027, month: 1, day: 5 }));
  const buttons = cal.richBlocks.flatMap((block) => block.buttons || []);
  assert.ok(buttons.some((b) => b.callback_data === 'calprev:2026:12'));
  assert.ok(buttons.some((b) => b.callback_data === 'calnext:2027:2'));
  assert.equal(cal.monthName, 'January 2027');
});
