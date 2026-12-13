// Pure helpers shared by the bot and its tests. Nothing in here touches
// Telegram, Postgres, or the HTTP server, so it can be imported directly.

const chrono = require('chrono-node');
const { DateTime } = require('luxon');

// ── Bounded caches with TTL ────────────────────────────────────────────────
const MAX_CACHE_SIZE = 5000;
const CACHE_TTL_MS = 10 * 60 * 1000;

function boundedMap(ttlMs = CACHE_TTL_MS, maxSize = MAX_CACHE_SIZE) {
  const map = new Map();
  return {
    get(key) {
      const entry = map.get(key);
      if (!entry) return undefined;
      if (Date.now() > entry.expires) {
        map.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      if (map.size >= maxSize) {
        const oldest = map.keys().next().value;
        map.delete(oldest);
      }
      map.set(key, { value, expires: Date.now() + ttlMs });
    },
    delete(key) {
      map.delete(key);
    },
    has(key) {
      return this.get(key) !== undefined;
    },
    get size() {
      return map.size;
    },
  };
}

function messageIdsEqual(left, right) {
  return left != null && right != null && String(left) === String(right);
}

function parseReminderId(data, prefix) {
  const raw = data.split(':')[1];
  const id = parseInt(raw, 10);
  if (isNaN(id) || id <= 0) return null;
  return id;
}

// ── Hyperlink preservation ─────────────────────────────────────────────────
// Telegram sends hyperlinked text as plain display text + entities
// (type "text_link" with a url field). These helpers convert text_link
// entities to [display](url) markdown on input; the output side lives in
// index.js (richTextFromStored) and renders stored markdown as URL nodes.
function messageTextWithLinks(message) {
  const raw = message?.text ?? message?.caption ?? '';
  const entities = message?.entities ?? message?.caption_entities ?? [];
  if (!raw || !entities.length) return raw;
  const links = entities
    .filter((e) => e && e.type === 'text_link' && e.url)
    .sort((a, b) => a.offset - b.offset);
  if (!links.length) return raw;
  let result = '';
  let cursor = 0;
  for (const e of links) {
    const start = e.offset;
    const end = e.offset + e.length;
    if (start < cursor || start >= raw.length) continue;
    const display = raw.substring(start, Math.min(end, raw.length));
    if (!display) continue;
    result += raw.substring(cursor, start);
    const safeDisplay = display.replace(/\]/g, '\\]');
    result += `[${safeDisplay}](${e.url})`;
    cursor = Math.min(end, raw.length);
  }
  result += raw.substring(cursor);
  return result;
}

function stripMarkdownLinks(stored) {
  return String(stored || '').replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    (_, display) => display.replace(/\\\]/g, ']')
  );
}

function formatRepeatCount(totalOccurrences) {
  if (!totalOccurrences) return 'Forever';
  return `${totalOccurrences} time${totalOccurrences === 1 ? '' : 's'}`;
}

function parseRepeatCount(value) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 && count <= 2147483647
    ? count
    : null;
}

function calculateNextOccurrence(currentDate, recurringStr, timeZone) {
  let dt = DateTime.fromJSDate(currentDate).setZone(timeZone);
  const parts = recurringStr.split(':');
  const type = parts[0];
  const interval = parseInt(parts[1] || '1', 10);

  if (type === 'daily' || type === 'days') dt = dt.plus({ days: interval });
  else if (type === 'weekly' || type === 'weeks')
    dt = dt.plus({ weeks: interval });
  else if (type === 'monthly' || type === 'months')
    dt = dt.plus({ months: interval });
  else if (type === 'yearly' || type === 'years')
    dt = dt.plus({ years: interval });
  else if (type === 'hourly' || type === 'hours')
    dt = dt.plus({ hours: interval });
  else if (type === 'dow') {
    const selectedDays = parts[1].split(',').map(Number).sort();
    const currentDay = dt.weekday;
    let daysToAdd = -1;
    for (const day of selectedDays) {
      if (day > currentDay) {
        daysToAdd = day - currentDay;
        break;
      }
    }
    if (daysToAdd === -1) {
      daysToAdd = 7 - currentDay + selectedDays[0];
    }
    dt = dt.plus({ days: daysToAdd });
  } else if (type === 'mdow') {
    // Monthly weekday-of-month, e.g. mdow:2:4 = every 2nd Thursday.
    // Week 5 means the last such weekday of the month. The next occurrence
    // is this month's candidate when it is still ahead (covers picking the
    // pattern before this month's date, or right after a firing whose
    // remind_at was off-pattern); otherwise next month's candidate.
    const week = interval;
    const dow = parseInt(parts[2] || '', 10);
    if (
      Number.isInteger(week) &&
      week >= 1 &&
      week <= 5 &&
      Number.isInteger(dow) &&
      dow >= 1 &&
      dow <= 7
    ) {
      const nthInMonth = (base) => {
        const first = base.startOf('month');
        const offset = (dow - first.weekday + 7) % 7;
        let day = 1 + offset;
        if (week === 5) {
          while (day + 7 <= first.daysInMonth) day += 7;
        } else {
          day += (week - 1) * 7;
        }
        return first.set({
          day,
          hour: base.hour,
          minute: base.minute,
          second: base.second,
          millisecond: base.millisecond,
        });
      };
      let candidate = nthInMonth(dt);
      if (candidate <= dt) candidate = nthInMonth(dt.plus({ months: 1 }));
      dt = candidate;
    }
  }

  return dt.toJSDate();
}

// Expand a reminder's stored (next unfired) occurrence into every
// occurrence date inside [windowStart, windowEnd]. The stored remind_at is
// occurrence index `currentOccurrence`; a totalOccurrences cap stops after
// that many firings in total, matching the executor in index.js. Stepping
// only moves forward from the stored date — fired past occurrences are
// gone by design. Guarded against non-advancing recurrence strings.
const MAX_EXPANSION_STEPS = 20000;

function expandReminderOccurrences(reminder, windowStart, windowEnd, timeZone) {
  const results = [];
  let current =
    reminder.remindAt instanceof Date
      ? reminder.remindAt
      : new Date(reminder.remindAt);
  if (isNaN(current.getTime())) return results;
  const start = new Date(windowStart).getTime();
  const end = new Date(windowEnd).getTime();
  const total = reminder.totalOccurrences || null;
  const currentOccurrence = reminder.currentOccurrence || 0;

  for (let step = 0; step < MAX_EXPANSION_STEPS; step++) {
    if (current.getTime() > end) break;
    if (total !== null && currentOccurrence + step >= total) break;
    if (current.getTime() >= start) results.push(current);
    if (!reminder.recurring) break;
    const nextDate = calculateNextOccurrence(current, reminder.recurring, timeZone);
    if (!nextDate || nextDate.getTime() <= current.getTime()) break;
    current = nextDate;
  }
  return results;
}

function parseFlexibleDate(text, timeZone) {
  let clean = text.trim().replace(/^reminder\s*/i, '');
  const cleanNoEmoji = clean
    .replace(
      /^(?:(?:\p{Extended_Pictographic})(?:\uFE0F|\u200D(?:\p{Extended_Pictographic}))*(?:\s|$))+/u,
      ''
    )
    .replace(/^(?:[\p{Extended_Pictographic}\uFE0F\u200D]+\s*)+/u, '')
    .trim();
  let dateInput = cleanNoEmoji || clean;
  const nowInZone = DateTime.now().setZone(timeZone);

  let wantRepeatMenu = false;
  if (/\brepeat\b$/i.test(clean)) {
    wantRepeatMenu = true;
    clean = clean.replace(/\brepeat\b$/i, '').trim();
    dateInput =
      clean
        .replace(
          /^(?:(?:\p{Extended_Pictographic})(?:\uFE0F|\u200D(?:\p{Extended_Pictographic}))*(?:\s|$))+/u,
          ''
        )
        .replace(/^(?:[\p{Extended_Pictographic}\uFE0F\u200D]+\s*)+/u, '')
        .trim() || clean;
  }

  const compoundRegex =
    /^((?:\d+d)?\s*(?:\d+h)?\s*(?:\d+m)?\s*(?:\d+s)?)\s+(.+)$/i;
  const match = dateInput.match(compoundRegex);

  if (match && match[1].trim().length > 0) {
    const timePart = match[1];
    const dMatch = timePart.match(/(\d+)d/i);
    const hMatch = timePart.match(/(\d+)h/i);
    const mMatch = timePart.match(/(\d+)m/i);
    const sMatch = timePart.match(/(\d+)s/i);
    const days = dMatch ? parseInt(dMatch[1], 10) : 0;
    const hours = hMatch ? parseInt(hMatch[1], 10) : 0;
    const minutes = mMatch ? parseInt(mMatch[1], 10) : 0;
    const seconds = sMatch ? parseInt(sMatch[1], 10) : 0;

    if (days > 0 || hours > 0 || minutes > 0 || seconds > 0) {
      let dt = nowInZone;
      if (days) dt = dt.plus({ days });
      if (hours) dt = dt.plus({ hours });
      if (minutes) dt = dt.plus({ minutes });
      if (seconds) dt = dt.plus({ seconds });

      if (dt <= nowInZone.plus({ seconds: 59 })) return null;
      const leadingEmoji = (clean.match(
        /^(?:[\p{Extended_Pictographic}\uFE0F\u200D]+\s*)+/u
      ) || [''])[0];
      const reminderText =
        match[2] && match[2].trim()
          ? `${leadingEmoji}${match[2].trim()}`.trim()
          : clean;
      return {
        dt,
        date: dt.toJSDate(),
        text: reminderText,
        reminderText,
        wantRepeatMenu,
      };
    }
  }

  const referenceDate = new Date(
    nowInZone.year,
    nowInZone.month - 1,
    nowInZone.day,
    nowInZone.hour,
    nowInZone.minute,
    nowInZone.second
  );
  const parsed = chrono.parse(dateInput, referenceDate, { forwardDate: true });
  if (parsed.length > 0) {
    const parsedResult = parsed[0];
    const parsedComp = parsedResult.start;

    let dt = nowInZone.set({
      hour:
        parsedComp.get('hour') !== null
          ? parsedComp.get('hour')
          : nowInZone.hour,
      minute: parsedComp.get('minute') !== null ? parsedComp.get('minute') : 0,
      second: 0,
      millisecond: 0,
    });

    if (parsedComp.get('day') !== null) {
      dt = dt.set({
        year: parsedComp.get('year') || nowInZone.year,
        month: parsedComp.get('month'),
        day: parsedComp.get('day'),
      });
    }

    if (dt <= nowInZone) {
      if (parsedComp.get('day') === null && parsedComp.get('month') === null) {
        dt = dt.plus({ days: 1 });
      } else {
        return null;
      }
    }

    let reminderText = clean;
    if (parsedResult.text) {
      const dateText = parsedResult.text.trim();
      const idx = dateInput.toLowerCase().indexOf(dateText.toLowerCase());
      if (idx >= 0) {
        const originalIdx = clean.toLowerCase().indexOf(dateText.toLowerCase());
        if (originalIdx >= 0) {
          reminderText =
            `${clean.slice(0, originalIdx)} ${clean.slice(originalIdx + dateText.length)}`.trim();
        } else {
          reminderText = clean.replace(dateText, '').trim();
        }
      }
    }
    if (!reminderText) reminderText = 'Reminder';

    return {
      dt,
      date: dt.toJSDate(),
      text: reminderText,
      reminderText,
      wantRepeatMenu,
    };
  }
  return null;
}

// ── Compact reminder list layout ───────────────────────────────────────────
// The list packs up to three reminders per row so a busy day doesn't turn
// into one row per reminder. Labels are sized for the space they get: full
// text when a button owns its row, and clipped only when a half-width
// button can't hold the text plus its recurrence icon.
const LIST_BUDGET_THREE = 14;
const LIST_BUDGET_TWO = 30;

function ellipsize(text, max) {
  if (text.length <= max) return text;
  if (max <= 1) return '…';
  let cut = text.slice(0, max - 1);
  // Never split an emoji (surrogate pair) across the cut.
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}

function listFitsBudget(text, icon, budget) {
  return `${text}${icon}`.length <= budget;
}

function listButtonLabel(text, icon, budget) {
  const core = `${text}${icon}`;
  if (budget == null) return core;
  if (core.length <= budget) return core;
  return `${ellipsize(text, budget - icon.length)}${icon}`;
}

// Greedy row packing: three across when every label fits the narrow budget,
// otherwise two across (and never truncate a lone button, it owns the row).
function packListRows(entries) {
  const rows = [];
  let row = [];
  let threeWide = true;

  for (const entry of entries) {
    const fitsThree = listFitsBudget(entry.text, entry.icon, LIST_BUDGET_THREE);
    if (row.length === 0) {
      row = [entry];
      threeWide = fitsThree;
      continue;
    }
    if (threeWide && fitsThree && row.length < 3) {
      row.push(entry);
      continue;
    }
    if (threeWide && row.length === 1) {
      threeWide = false;
      row.push(entry);
      continue;
    }
    if (!threeWide && row.length < 2) {
      row.push(entry);
      continue;
    }
    rows.push(row);
    row = [entry];
    threeWide = fitsThree;
  }
  if (row.length > 0) rows.push(row);

  // 3 + 1 → 2 + 2, so a day never ends on a lonely full-width button.
  if (rows.length >= 2) {
    const last = rows[rows.length - 1];
    const prev = rows[rows.length - 2];
    if (last.length === 1 && prev.length === 3) {
      last.unshift(prev.pop());
    }
  }

  return rows;
}

function listRowBudget(row) {
  if (row.length >= 3) return LIST_BUDGET_THREE;
  if (row.length === 2) return LIST_BUDGET_TWO;
  return null;
}

module.exports = {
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
};
