const crypto = require('crypto');

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// Validate Telegram Mini App initData per https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
// The user id is taken ONLY from the signed payload — never from client params.
function validateInitData(initData, botToken, options = {}) {
  const maxAgeSeconds = options.maxAgeSeconds ?? 24 * 60 * 60;
  const nowSeconds =
    options.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (!initData || typeof initData !== 'string') {
    throw fail('Missing Telegram init data.', 401);
  }
  if (!botToken) {
    throw fail('Mini app authentication is not configured.', 401);
  }

  const params = new URLSearchParams(initData);
  const entries = [...params.entries()];
  const hash = params.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
    throw fail('Invalid Telegram init data.', 401);
  }
  const authDate = Number.parseInt(params.get('auth_date') || '', 10);
  if (!Number.isInteger(authDate)) {
    throw fail('Invalid Telegram init data.', 401);
  }
  if (authDate < nowSeconds - maxAgeSeconds || authDate > nowSeconds + 300) {
    throw fail('Telegram session expired. Reopen the mini app.', 401);
  }

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();
  const dataCheckString = entries
    .filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const expected = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'hex');
  const actualBuf = Buffer.from(hash, 'hex');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    throw fail('Invalid Telegram init data.', 401);
  }

  let user = null;
  try {
    user = JSON.parse(params.get('user') || 'null');
  } catch {
    throw fail('Invalid Telegram init data.', 401);
  }
  if (!user || !Number.isInteger(user.id) || user.id <= 0) {
    throw fail('Invalid Telegram init data.', 401);
  }

  return { userId: user.id, user, authDate };
}

const PRESET_UNITS = ['daily', 'weekly', 'monthly', 'yearly'];
const CUSTOM_UNITS = ['hours', 'days', 'weeks', 'months', 'years'];
const UNIT_ALIASES = {
  hour: 'hours',
  hours: 'hours',
  day: 'days',
  days: 'days',
  daily: 'days',
  week: 'weeks',
  weeks: 'weeks',
  weekly: 'weeks',
  month: 'months',
  months: 'months',
  monthly: 'months',
  year: 'years',
  years: 'years',
  yearly: 'years',
};

function requireIntInRange(value, min, max, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw fail(`${label} must be a whole number between ${min} and ${max}.`);
  }
  return n;
}

// Structured repeat from the mini app -> stored recurring string (or null).
//   {kind:'none'}
//   {kind:'preset', unit:'daily'|'weekly'|'monthly'|'yearly'}
//   {kind:'custom', unit:'hours'|'days'|..., value:3}
//   {kind:'dow', days:[1..7,...]}
//   {kind:'mdow', week:1..5, dow:1..7}
// A stored-format string is also accepted, but only after parseRepeat
// validates and re-canonicalizes it.
function normalizeRepeat(repeat) {
  if (repeat === undefined || repeat === null) return null;
  if (typeof repeat === 'string') {
    if (repeat === '' || repeat === 'none') return null;
    const parsed = parseRepeat(repeat);
    return repeatFromParsed(parsed);
  }
  if (typeof repeat !== 'object') throw fail('Invalid repeat options.');

  switch (repeat.kind) {
    case 'none':
      return null;
    case 'preset': {
      if (!PRESET_UNITS.includes(repeat.unit)) {
        throw fail('Invalid repeat preset.');
      }
      return `${repeat.unit}:1`;
    }
    case 'custom': {
      const unit = UNIT_ALIASES[repeat.unit];
      if (!CUSTOM_UNITS.includes(unit)) {
        throw fail('Invalid repeat interval unit.');
      }
      const value = requireIntInRange(
        repeat.value ?? 1,
        1,
        100000,
        'Repeat interval'
      );
      return `${unit}:${value}`;
    }
    case 'dow': {
      if (!Array.isArray(repeat.days) || repeat.days.length === 0) {
        throw fail('Pick at least one day.');
      }
      const days = [...new Set(repeat.days.map((d) => Number(d)))];
      for (const d of days) {
        if (!Number.isInteger(d) || d < 1 || d > 7) {
          throw fail('Invalid weekday.');
        }
      }
      days.sort((a, b) => a - b);
      return `dow:${days.join(',')}`;
    }
    case 'mdow': {
      const week = requireIntInRange(repeat.week, 1, 5, 'Week of month');
      const dow = requireIntInRange(repeat.dow, 1, 7, 'Weekday');
      return `mdow:${week}:${dow}`;
    }
    default:
      throw fail('Invalid repeat options.');
  }
}

// Stored recurring string -> structured repeat (for edit prefill).
function parseRepeat(recurring) {
  if (!recurring) return { kind: 'none' };
  const parts = String(recurring).split(':');
  const [type, first, second] = parts;

  if (type === 'dow') {
    const days = (first || '')
      .split(',')
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 7)
      .sort((a, b) => a - b);
    return days.length ? { kind: 'dow', days } : { kind: 'none' };
  }
  if (type === 'mdow') {
    const week = Number(first);
    const dow = Number(second);
    if (
      Number.isInteger(week) &&
      week >= 1 &&
      week <= 5 &&
      Number.isInteger(dow) &&
      dow >= 1 &&
      dow <= 7
    ) {
      return { kind: 'mdow', week, dow };
    }
    throw fail('Invalid stored monthly-weekday repeat.');
  }
  if (PRESET_UNITS.includes(type)) {
    const value = Number(first || '1');
    if (!Number.isInteger(value) || value < 1) throw fail('Invalid repeat.');
    return value === 1
      ? { kind: 'preset', unit: type }
      : { kind: 'custom', unit: UNIT_ALIASES[type], value };
  }
  if (CUSTOM_UNITS.includes(type)) {
    const value = Number(first || '1');
    if (!Number.isInteger(value) || value < 1) throw fail('Invalid repeat.');
    return { kind: 'custom', unit: type, value };
  }
  throw fail('Invalid repeat.');
}

function repeatFromParsed(parsed) {
  return normalizeRepeat(parsed);
}

function normalizeTotalOccurrences(value, recurring) {
  if (!recurring) return null;
  if (value === undefined || value === null || value === '') return null;
  return requireIntInRange(value, 1, 2147483647, 'Repeat count');
}

function normalizeEarlyWarning(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1000000) {
    throw fail('Early warning must be a whole number of minutes.');
  }
  return n === 0 ? null : n;
}

function normalizeTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title) throw fail('Please enter a reminder title.');
  if (title.length > 500) {
    throw fail('Reminder text is too long. Please keep it under 500 characters.');
  }
  return title;
}

// Mini-app edit titles arrive link-stripped (display text only). If
// the submitted title still equals the stored text's display text,
// keep the stored markdown untouched so hyperlinks survive edits
// that only change time/repeat/etc. A genuinely edited title is
// stored as typed (no link syntax is parsed from it).
function resolveStoredTitle(submittedTitle, storedText) {
  const title = normalizeTitle(submittedTitle);
  const stored = String(storedText || '');
  const display = stored.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    (_, text) => text.replace(/\\\]/g, ']')
  );
  return title === display.trim() ? stored : title;
}

module.exports = {
  validateInitData,
  normalizeRepeat,
  parseRepeat,
  normalizeTotalOccurrences,
  normalizeEarlyWarning,
  normalizeTitle,
  resolveStoredTitle,
};
