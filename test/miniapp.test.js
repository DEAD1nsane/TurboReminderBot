const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  validateInitData,
  normalizeRepeat,
  parseRepeat,
  normalizeTotalOccurrences,
  normalizeEarlyWarning,
  resolveStoredTitle,
} = require('../lib/miniapp');

const TOKEN = 'test-bot-token';
const NOW = 1736500000;

function signInitData(fields) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) params.set(k, String(v));
  const secret = crypto
    .createHmac('sha256', 'WebAppData')
    .update(TOKEN)
    .digest();
  const check = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const hash = crypto.createHmac('sha256', secret).update(check).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

function validInitData(overrides = {}) {
  return signInitData({
    auth_date: NOW,
    query_id: 'AAE',
    user: JSON.stringify({ id: 424242, first_name: 'Ada' }),
    ...overrides,
  });
}

test('validateInitData accepts correctly signed data and extracts the user', () => {
  const { userId, user } = validateInitData(validInitData(), TOKEN, {
    nowSeconds: NOW,
  });
  assert.equal(userId, 424242);
  assert.equal(user.first_name, 'Ada');
});

test('validateInitData rejects tampered, expired, and unsigned data', () => {
  const good = validInitData();
  // Change the claimed user after signing.
  const tampered = good.replace('424242', '999999');
  assert.throws(
    () => validateInitData(tampered, TOKEN, { nowSeconds: NOW }),
    /Invalid Telegram init data/
  );
  // Expired session.
  const old = validInitData({ auth_date: NOW - 90000 });
  assert.throws(
    () => validateInitData(old, TOKEN, { nowSeconds: NOW }),
    /expired/
  );
  // No hash at all.
  assert.throws(
    () => validateInitData('user=%7B%22id%22%3A1%7D', TOKEN, { nowSeconds: NOW }),
    /Invalid Telegram init data/
  );
  // Wrong bot token.
  assert.throws(
    () => validateInitData(good, 'other-token', { nowSeconds: NOW }),
    /Invalid Telegram init data/
  );
});

test('normalizeRepeat builds stored strings from structured input', () => {
  assert.equal(normalizeRepeat(null), null);
  assert.equal(normalizeRepeat({ kind: 'none' }), null);
  assert.equal(normalizeRepeat({ kind: 'preset', unit: 'weekly' }), 'weekly:1');
  assert.equal(
    normalizeRepeat({ kind: 'custom', unit: 'hours', value: 56 }),
    'hours:56'
  );
  assert.equal(
    normalizeRepeat({ kind: 'dow', days: [5, 1, 1, 3] }),
    'dow:1,3,5'
  );
  assert.equal(
    normalizeRepeat({ kind: 'mdow', week: 2, dow: 4 }),
    'mdow:2:4'
  );
  // Stored strings are validated and canonicalized, not trusted blindly.
  assert.equal(normalizeRepeat('mdow:5:7'), 'mdow:5:7');
  assert.throws(() => normalizeRepeat('mdow:9:9'));
  assert.throws(() => normalizeRepeat({ kind: 'dow', days: [] }));
  assert.throws(() => normalizeRepeat({ kind: 'custom', unit: 'fortnights', value: 2 }));
});

test('parseRepeat round-trips normalizeRepeat', () => {
  const cases = [
    { kind: 'none' },
    { kind: 'preset', unit: 'daily' },
    { kind: 'preset', unit: 'monthly' },
    { kind: 'custom', unit: 'hours', value: 56 },
    { kind: 'custom', unit: 'days', value: 3 },
    { kind: 'dow', days: [1, 3, 5] },
    { kind: 'mdow', week: 2, dow: 4 },
    { kind: 'mdow', week: 5, dow: 7 },
  ];
  for (const structured of cases) {
    assert.deepEqual(parseRepeat(normalizeRepeat(structured)), structured);
  }
  assert.deepEqual(parseRepeat('weekly:2'), {
    kind: 'custom',
    unit: 'weeks',
    value: 2,
  });
  assert.deepEqual(parseRepeat(null), { kind: 'none' });
});

test('resolveStoredTitle keeps stored hyperlinks when title is unchanged', () => {
  const stored = 'see [docs](https://example.com) now';
  // Mini app submits display text only; unchanged title must not
  // overwrite the stored markdown (editing other fields).
  assert.equal(resolveStoredTitle('see docs now', stored), stored);
  assert.equal(resolveStoredTitle('  see docs now  ', stored), stored);
  // Genuinely edited title is stored as typed.
  assert.equal(resolveStoredTitle('see guide now', stored), 'see guide now');
  assert.equal(resolveStoredTitle('docs', '[docs](https://example.com)'), '[docs](https://example.com)');
  assert.equal(resolveStoredTitle('plain title', 'plain title'), 'plain title');
  assert.equal(resolveStoredTitle('new title', 'old title'), 'new title');
  assert.throws(() => resolveStoredTitle('', stored));
});

test('resolveStoredTitle merges new 🔗 links without dropping old ones', () => {
  const stored = 'see [docs](https://example.com) and [api](https://api.example.com) now';
  // Adding a third link via the helper keeps the two stored links.
  assert.equal(
    resolveStoredTitle(
      'see docs and api [now](https://now.example.com)',
      stored
    ),
    'see [docs](https://example.com) and [api](https://api.example.com) [now](https://now.example.com)'
  );
  // Time-only edit (display text resubmitted) keeps everything.
  assert.equal(resolveStoredTitle('see docs and api now', stored), stored);
  // Malformed link markdown is rejected, not stored.
  assert.throws(() => resolveStoredTitle('[x](ftp://bad)', 'plain'));
  assert.throws(() => resolveStoredTitle('[x](https://has space)', 'plain'));
});

test('count and early-warning normalization', () => {
  assert.equal(normalizeTotalOccurrences(null, 'daily:1'), null);
  assert.equal(normalizeTotalOccurrences(5, 'daily:1'), 5);
  assert.equal(normalizeTotalOccurrences(5, null), null);
  assert.throws(() => normalizeTotalOccurrences(0, 'daily:1'));
  assert.equal(normalizeEarlyWarning(0), null);
  assert.equal(normalizeEarlyWarning('15'), 15);
  assert.throws(() => normalizeEarlyWarning(-5));
});
