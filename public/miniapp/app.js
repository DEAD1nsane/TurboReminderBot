'use strict';

const tg =
  typeof window !== 'undefined' && window.Telegram?.WebApp
    ? window.Telegram.WebApp
    : null;
const initData = tg?.initData || '';
// Inline-mode launches carry no signed initData; the button URL has a
// single-use launch token instead, exchanged below for a session token.
const launchParams = new URLSearchParams(window.location.search);
const launchToken = launchParams.get('launch_token') || '';
// Landing page: Calendar by default; ?view=create (typed `create` DM
// launcher) opens straight onto the Create form.
const initialView = launchParams.get('view') === 'create' ? 'form' : 'calendar';
let sessionToken = '';
try {
  sessionToken = sessionStorage.getItem('miniapp_session') || '';
} catch {
  /* storage unavailable — exchange still works per-load */
}

const $ = (id) => document.getElementById(id);
const els = {
  tzLabel: $('tzLabel'),
  demoNotice: $('demoNotice'),
  errorBanner: $('errorBanner'),
  tabCalendar: $('tabCalendar'),
  tabNew: $('tabNew'),
  calendarView: $('calendarView'),
  formView: $('formView'),
  monthLabel: $('monthLabel'),
  calendarGrid: $('calendarGrid'),
  agenda: $('agenda'),
  formHeading: $('formHeading'),
  form: $('reminderForm'),
  title: $('titleInput'),
  linkBtn: $('linkBtn'),
  linkRow: $('linkRow'),
  linkUrl: $('linkUrlInput'),
  linkApplyBtn: $('linkApplyBtn'),
  linkCancelBtn: $('linkCancelBtn'),
  plus24Btn: $('plus24Btn'),
  natural: $('naturalInput'),
  picker: $('pickerInput'),
  customRow: $('customRow'),
  customValue: $('customValue'),
  customUnit: $('customUnit'),
  dowRow: $('dowRow'),
  mdowRow: $('mdowRow'),
  mdowWeek: $('mdowWeek'),
  mdowDow: $('mdowDow'),
  countValue: $('countValue'),
  earlyValue: $('earlyValue'),
  countFieldset: $('countFieldset'),
  review: $('reviewSummary'),
  submitBtn: $('submitBtn'),
  cancelEditBtn: $('cancelEditBtn'),
  detailSheet: $('detailSheet'),
  detailTitle: $('detailTitle'),
  detailMeta: $('detailMeta'),
  detailEditBtn: $('detailEditBtn'),
  detailDeleteBtn: $('detailDeleteBtn'),
  detailCloseBtn: $('detailCloseBtn'),
  toast: $('toast'),
};

const state = {
  timezone: 'America/Chicago',
  year: null,
  month: null,
  calendar: null,
  selectedDate: null,
  view: 'calendar',
  editingId: null,
  detail: null,
  submitting: false,
};

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function haptic(kind) {
  try {
    if (!tg?.HapticFeedback) return;
    if (kind === 'error') tg.HapticFeedback.notificationOccurred('error');
    else if (kind === 'success')
      tg.HapticFeedback.notificationOccurred('success');
    else tg.HapticFeedback.selectionChanged();
  } catch {
    /* haptics are best-effort */
  }
}

function showError(message) {
  if (!message) {
    els.errorBanner.hidden = true;
    els.errorBanner.textContent = '';
    return;
  }
  els.errorBanner.textContent = message;
  els.errorBanner.hidden = false;
}

let toastTimer = null;
function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2600);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (initData) headers['X-Telegram-InitData'] = initData;
  else if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  if (options.body) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status}).`);
  }
  return data;
}

// ── Timezone-aware "now" helpers ─────────────────────────────────────────
function tzParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: state.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  const hour = Number(get('hour'));
  const minute = Number(get('minute'));
  const pad = (n) => String(n).padStart(2, '0');
  const key = `${year}-${pad(month)}-${pad(day)}`;
  return { year, month, day, hour, minute, key, local: `${key}T${pad(hour)}:${pad(minute)}` };
}

function addDaysToKey(key, days) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function formatDateKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

// ── View switching + Telegram chrome ─────────────────────────────────────
function updateChrome() {
  els.tabCalendar.classList.toggle('active', state.view === 'calendar');
  els.tabNew.classList.toggle('active', state.view === 'form');
  // No bottom MainButton by design: the Create tab is the single
  // create entry (agenda/MainButton duplicates removed as redundant).
  try {
    tg?.MainButton?.hide();
  } catch {
    /* ignore */
  }
  if (!tg?.BackButton) return;
  try {
    // Calendar is the landing page; Back appears over the detail
    // sheet and on the form (returning to the calendar).
    const canGoBack = !!state.detail || state.view === 'form';
    if (canGoBack) tg.BackButton.show();
    else tg.BackButton.hide();
  } catch {
    /* chrome is best-effort outside Telegram */
  }
}

function showView(view) {
  state.view = view;
  els.calendarView.hidden = view !== 'calendar';
  els.formView.hidden = view !== 'form';
  updateChrome();
}

// ── Calendar ─────────────────────────────────────────────────────────────
async function loadCalendar(year, month) {
  try {
    const data = await api(`/api/miniapp/calendar?year=${year}&month=${month}`);
    state.calendar = data;
    state.year = data.year;
    state.month = data.month;
    renderCalendar();
    renderAgenda();
  } catch (err) {
    showError(err.message);
    haptic('error');
  }
}

function shiftMonth(delta) {
  let { year, month } = state;
  month += delta;
  if (month < 1) {
    month = 12;
    year -= 1;
  } else if (month > 12) {
    month = 1;
    year += 1;
  }
  haptic();
  loadCalendar(year, month);
}

function renderCalendar() {
  const data = state.calendar;
  if (!data) return;
  els.monthLabel.textContent = data.monthName;
  const grid = els.calendarGrid;
  grid.textContent = '';

  // Monday-first offset for the 1st (JS weekday: Sun=0..Sat=6).
  const firstWeekday = new Date(
    Date.UTC(data.year, data.month - 1, 1)
  ).getUTCDay();
  const offset = (firstWeekday + 6) % 7;
  for (let i = 0; i < offset; i++) {
    const blank = document.createElement('span');
    blank.className = 'day-cell empty';
    grid.appendChild(blank);
  }

  for (let day = 1; day <= data.daysInMonth; day++) {
    const key = `${data.year}-${pad2(data.month)}-${pad2(day)}`;
    const count = (data.byDay[key] || []).length;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'day-cell';
    if (key === data.today) btn.classList.add('today');
    if (key === state.selectedDate) btn.classList.add('selected');
    btn.setAttribute('aria-label', `${formatDateKey(key)}${count ? `, ${count} reminder(s)` : ''}`);
    const num = document.createElement('span');
    num.textContent = String(day);
    btn.appendChild(num);
    if (count) {
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.textContent = '🔹';
      btn.appendChild(dot);
    }
    btn.addEventListener('click', () => {
      haptic();
      state.selectedDate = key;
      renderCalendar();
      renderAgenda();
    });
    grid.appendChild(btn);
  }
}

function renderAgenda() {
  const agenda = els.agenda;
  if (!state.selectedDate) {
    agenda.innerHTML = '<p class="muted">Tap a day to see reminders.</p>';
    return;
  }
  const items = state.calendar?.byDay?.[state.selectedDate] || [];
  const parts = [
    `<h3>${esc(formatDateKey(state.selectedDate))}</h3>`,
  ];
  if (!items.length) {
    parts.push('<p class="muted">No reminders scheduled for this day.</p>');
  } else {
    for (const item of items) {
      parts.push(
        `<button type="button" class="agenda-item" data-reminder-id="${item.id}">` +
          `<span class="time">${esc(item.timeLabel)}</span>` +
          `<span class="title">${esc(item.title)}</span>` +
          (item.recurring
            ? `<span class="repeat">🔄 ${esc(item.repeatLabel)}</span>`
            : '') +
          `</button>`
      );
    }
  }
  agenda.innerHTML = parts.join('');

  agenda.querySelectorAll('[data-reminder-id]').forEach((btn) => {
    btn.addEventListener('click', () => openDetail(Number(btn.dataset.reminderId)));
  });
}

// ── Detail sheet ─────────────────────────────────────────────────────────
async function openDetail(id) {
  try {
    const reminder = await api(`/api/miniapp/reminders/${id}`);
    state.detail = reminder;
    els.detailTitle.textContent = reminder.title;
    const count =
      reminder.recurring && reminder.totalOccurrences
        ? ` (${reminder.currentOccurrence || 0}/${reminder.totalOccurrences})`
        : '';
    const lines = [
      `🕒 ${reminder.timeLabel}`,
      reminder.recurring ? `🔄 Repeat: ${reminder.repeatLabel}${count}` : null,
      reminder.earlyOffset ? `⏳ Early warning: ${reminder.earlyOffset}m` : null,
    ].filter(Boolean);
    els.detailMeta.innerHTML = lines.map(esc).join('<br>');
    els.detailSheet.hidden = false;
    updateChrome();
  } catch (err) {
    showError(err.message);
    haptic('error');
  }
}

function closeDetail() {
  state.detail = null;
  els.detailSheet.hidden = true;
  updateChrome();
}

// Native confirm() is suppressed in some Telegram WebViews; prefer
// Telegram's own popup, fall back to confirm() outside Telegram.
function confirmAction(message) {
  if (tg?.showConfirm) {
    return new Promise((resolve) => {
      try {
        tg.showConfirm(message, (ok) => resolve(!!ok));
      } catch {
        resolve(window.confirm(message));
      }
    });
  }
  return Promise.resolve(window.confirm(message));
}

// ── Form (create wizard / edit) ──────────────────────────────────────────
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEK_LABELS = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: 'Last' };

function repeatKind() {
  return document.querySelector('input[name="repeatKind"]:checked')?.value || 'none';
}

function repeatLabelFromForm() {
  const kind = repeatKind();
  if (kind === 'none') return 'None';
  if (kind === 'custom') {
    return `Every ${els.customValue.value || '?'} ${els.customUnit.value}`;
  }
  if (kind === 'dow') {
    const days = [...document.querySelectorAll('.dow-day:checked')].map(
      (c) => WEEKDAYS[Number(c.value) - 1]
    );
    return days.length ? `On ${days.join(', ')}` : 'Pick days…';
  }
  if (kind === 'mdow') {
    return `${WEEK_LABELS[els.mdowWeek.value]} ${WEEKDAYS[Number(els.mdowDow.value) - 1]} Monthly`;
  }
  return kind[0].toUpperCase() + kind.slice(1);
}

function updateFormVisibility() {
  const kind = repeatKind();
  els.customRow.hidden = kind !== 'custom';
  els.dowRow.hidden = kind !== 'dow';
  els.mdowRow.hidden = kind !== 'mdow';
  const hasRepeat = kind !== 'none';
  els.countFieldset.disabled = !hasRepeat;
  els.countValue.disabled =
    !hasRepeat ||
    document.querySelector('input[name="countMode"]:checked')?.value !== 'custom';
  els.earlyValue.disabled =
    document.querySelector('input[name="earlyMode"]:checked')?.value !== 'custom';
  updateReview();
}

function updateReview() {
  const kind = repeatKind();
  const countMode = document.querySelector(
    'input[name="countMode"]:checked'
  )?.value;
  const earlyMode = document.querySelector(
    'input[name="earlyMode"]:checked'
  )?.value;
  const when =
    els.natural.value.trim() ||
    (els.picker.value ? els.picker.value.replace('T', ' at ') : '— pick a time');
  const lines = [
    `📝 ${els.title.value.trim() || '(untitled)'}`,
    `🕒 ${when}`,
    `🔄 ${repeatLabelFromForm()}${kind !== 'none' && countMode === 'custom' ? ` (${els.countValue.value || '?'}x)` : ''}`,
    `⏳ Early warning: ${earlyMode === 'off' ? 'Off' : earlyMode === 'custom' ? `${els.earlyValue.value || '?'}m` : `${earlyMode}m`}`,
  ];
  els.review.textContent = lines.join('\n');
}

// 🔗 helper: wrap the selected title text as [word](url) — the same
// stored format chat text_link entities use, so it renders tappable
// when the reminder fires. The selection is remembered across the
// URL prompt (tapping 🔗 may collapse it on some WebViews).
let pendingLinkSelection = null;

function rememberTitleSelection() {
  const start = els.title.selectionStart;
  const end = els.title.selectionEnd;
  if (
    typeof start === 'number' &&
    typeof end === 'number' &&
    end > start &&
    els.title.value.slice(start, end).trim()
  ) {
    pendingLinkSelection = { start, end, text: els.title.value.slice(start, end) };
  } else {
    pendingLinkSelection = null;
  }
}

function openLinkRow() {
  rememberTitleSelection();
  if (!pendingLinkSelection) {
    showError('Select a word in the title first, then tap 🔗 Link.');
    haptic('error');
    return;
  }
  showError(null);
  els.linkRow.hidden = false;
  els.linkUrl.focus({ preventScroll: true });
}

function closeLinkRow() {
  els.linkRow.hidden = true;
  els.linkUrl.value = '';
  pendingLinkSelection = null;
}

function applyTitleLink() {
  const selection = pendingLinkSelection;
  if (!selection) {
    closeLinkRow();
    showError('Select a word in the title first, then tap 🔗 Link.');
    haptic('error');
    return;
  }
  let url = els.linkUrl.value.trim();
  if (!/^https?:\/\//i.test(url)) {
    showError('Link URL must start with http:// or https://');
    haptic('error');
    els.linkUrl.focus({ preventScroll: true });
    return;
  }
  if (/\s/.test(url)) {
    showError('Link URL cannot contain spaces.');
    haptic('error');
    els.linkUrl.focus({ preventScroll: true });
    return;
  }
  if (!selection.text || selection.text.includes('\n')) {
    closeLinkRow();
    showError('Select a word in the title first, then tap 🔗 Link.');
    haptic('error');
    return;
  }
  const value = els.title.value;
  const currentSelection = value.slice(selection.start, selection.end);
  if (currentSelection !== selection.text) {
    closeLinkRow();
    showError('The selected title text changed. Select it again and tap 🔗 Link.');
    haptic('error');
    return;
  }
  const display = selection.text.replace(/\]/g, '\\]');
  const linked = `[${display}](${url})`;
  els.title.value =
    value.slice(0, selection.start) + linked + value.slice(selection.end);
  if (els.title.value.length > 500) {
    els.title.value = value;
    showError('With the link, the title would exceed 500 characters.');
    haptic('error');
    els.linkUrl.focus({ preventScroll: true });
    return;
  }
  updateReview();
  closeLinkRow();
  toast('🔗 Link added');
  haptic('success');
  els.title.focus({ preventScroll: true });
}

function collectForm() {
  const title = els.title.value.trim();
  if (!title) throw new Error('Please enter a title.');
  const naturalTime = els.natural.value.trim();
  const dateTimeLocal = els.picker.value;
  if (!naturalTime && !dateTimeLocal) {
    throw new Error('Pick a time or type one like "tomorrow 5pm".');
  }
  const kind = repeatKind();
  let repeat;
  if (kind === 'none') repeat = { kind: 'none' };
  else if (kind === 'custom') {
    const value = Number.parseInt(els.customValue.value, 10);
    if (!Number.isInteger(value) || value < 1) {
      throw new Error('Custom interval must be a whole number of at least 1.');
    }
    repeat = { kind: 'custom', unit: els.customUnit.value, value };
  } else if (kind === 'dow') {
    const days = [...document.querySelectorAll('.dow-day:checked')].map((c) =>
      Number(c.value)
    );
    if (!days.length) throw new Error('Pick at least one day.');
    repeat = { kind: 'dow', days };
  } else if (kind === 'mdow') {
    repeat = {
      kind: 'mdow',
      week: Number(els.mdowWeek.value),
      dow: Number(els.mdowDow.value),
    };
  } else {
    repeat = { kind: 'preset', unit: kind };
  }

  let totalOccurrences = null;
  if (kind !== 'none') {
    const countMode = document.querySelector(
      'input[name="countMode"]:checked'
    )?.value;
    if (countMode === 'custom') {
      totalOccurrences = Number.parseInt(els.countValue.value, 10);
      if (!Number.isInteger(totalOccurrences) || totalOccurrences < 1) {
        throw new Error('Repeat count must be at least 1.');
      }
    }
  }

  const earlyMode = document.querySelector(
    'input[name="earlyMode"]:checked'
  )?.value;
  let earlyWarning = null;
  if (earlyMode === '5' || earlyMode === '10') earlyWarning = Number(earlyMode);
  else if (earlyMode === 'custom') {
    earlyWarning = Number.parseInt(els.earlyValue.value, 10);
    if (!Number.isInteger(earlyWarning) || earlyWarning < 1) {
      throw new Error('Early warning must be at least 1 minute.');
    }
  }

  return {
    title,
    naturalTime: naturalTime || undefined,
    dateTimeLocal: naturalTime ? undefined : dateTimeLocal,
    repeat,
    totalOccurrences,
    earlyWarning,
  };
}

function setRadio(name, value) {
  const radio = document.querySelector(
    `input[name="${name}"][value="${value}"]`
  );
  if (radio) radio.checked = true;
}

function populateForm(reminder) {
  state.editingId = reminder.id;
  els.formHeading.textContent = '✏️ Edit Reminder';
  els.submitBtn.textContent = '💾 Save Reminder';
  els.cancelEditBtn.hidden = false;
  els.title.value = reminder.title;
  els.natural.value = '';
  els.picker.value = reminder.remindAtLocal || '';

  const repeat = reminder.repeat || { kind: 'none' };
  if (repeat.kind === 'preset') setRadio('repeatKind', repeat.unit);
  else if (repeat.kind === 'custom') {
    setRadio('repeatKind', 'custom');
    els.customValue.value = repeat.value;
    els.customUnit.value = repeat.unit;
  } else if (repeat.kind === 'dow') {
    setRadio('repeatKind', 'dow');
    document.querySelectorAll('.dow-day').forEach((chip) => {
      chip.checked = (repeat.days || []).includes(Number(chip.value));
    });
  } else if (repeat.kind === 'mdow') {
    setRadio('repeatKind', 'mdow');
    els.mdowWeek.value = String(repeat.week);
    els.mdowDow.value = String(repeat.dow);
  } else {
    setRadio('repeatKind', 'none');
  }

  if (reminder.totalOccurrences) {
    setRadio('countMode', 'custom');
    els.countValue.value = reminder.totalOccurrences;
  } else {
    setRadio('countMode', 'forever');
  }

  if (!reminder.earlyOffset) setRadio('earlyMode', 'off');
  else if (reminder.earlyOffset === 5 || reminder.earlyOffset === 10) {
    setRadio('earlyMode', String(reminder.earlyOffset));
  } else {
    setRadio('earlyMode', 'custom');
    els.earlyValue.value = reminder.earlyOffset;
  }
  updateFormVisibility();
}

function defaultPickerValue(dateKey) {
  const now = tzParts();
  const dayKey = dateKey || now.key;
  let candidate = `${dayKey}T09:00`;
  if (candidate <= now.local) {
    candidate = `${addDaysToKey(dayKey, 1)}T09:00`;
  }
  return candidate;
}

function resetForm() {
  state.editingId = null;
  els.form.reset();
  setRadio('repeatKind', 'none');
  setRadio('countMode', 'forever');
  setRadio('earlyMode', 'off');
  els.mdowWeek.value = '2';
  els.mdowDow.value = '4';
  els.customValue.value = '3';
  els.countValue.value = '10';
  els.earlyValue.value = '15';
  els.picker.value = defaultPickerValue();
  els.formHeading.textContent = '➕ Create Reminder';
  els.submitBtn.textContent = '✅ Create Reminder';
  els.cancelEditBtn.hidden = true;
  closeLinkRow();
  updateFormVisibility();
}

async function submitForm(event) {
  event?.preventDefault();
  if (state.submitting) return;
  let body;
  try {
    body = collectForm();
  } catch (err) {
    showError(err.message);
    haptic('error');
    return;
  }
  state.submitting = true;
  els.submitBtn.disabled = true;
  try {
    const saved = state.editingId
      ? await api(`/api/miniapp/reminders/${state.editingId}`, {
          method: 'PATCH',
          body,
        })
      : await api('/api/miniapp/reminders', { method: 'POST', body });
    showError(null);
    toast(state.editingId ? '💾 Reminder saved' : '✅ Reminder created');
    haptic('success');
    const editing = state.editingId;
    resetForm();
    closeDetail();
    showView('calendar');
    const local = saved.remindAtLocal || '';
    if (local.length >= 7) {
      state.year = Number(local.slice(0, 4));
      state.month = Number(local.slice(5, 7));
      state.selectedDate = local.slice(0, 10);
    }
    if (!editing) {
      window.scrollTo({ top: 0 });
    }
    await loadCalendar(state.year, state.month);
  } catch (err) {
    showError(err.message);
    haptic('error');
  } finally {
    state.submitting = false;
    els.submitBtn.disabled = false;
  }
}

// ── Wiring ───────────────────────────────────────────────────────────────
els.tabCalendar.addEventListener('click', () => {
  haptic();
  showView('calendar');
});
// Switching to Create preserves any in-progress form (jump to Calendar
// to check a date, come back, carry on). The form resets after a
// successful save or cancelling an edit.
els.tabNew.addEventListener('click', () => {
  haptic();
  showView('form');
});
$('prevMonth').addEventListener('click', () => shiftMonth(-1));
$('nextMonth').addEventListener('click', () => shiftMonth(1));
$('todayBtn').addEventListener('click', () => {
  const now = tzParts();
  haptic();
  state.selectedDate = now.key;
  loadCalendar(now.year, now.month);
});
els.detailCloseBtn.addEventListener('click', closeDetail);
els.detailSheet.addEventListener('click', (event) => {
  if (event.target === els.detailSheet) closeDetail();
});
els.detailEditBtn.addEventListener('click', () => {
  if (!state.detail) return;
  const reminder = state.detail;
  closeDetail();
  populateForm(reminder);
  showView('form');
  window.scrollTo({ top: 0 });
});
els.detailDeleteBtn.addEventListener('click', async () => {
  if (!state.detail) return;
  if (!(await confirmAction('Delete this reminder?'))) return;
  try {
    await api(`/api/miniapp/reminders/${state.detail.id}`, { method: 'DELETE' });
    closeDetail();
    toast('🗑️ Reminder deleted');
    haptic('success');
    await loadCalendar(state.year, state.month);
  } catch (err) {
    showError(err.message);
    haptic('error');
  }
});
els.cancelEditBtn.addEventListener('click', () => {
  resetForm();
  showView('calendar');
});
els.linkBtn.addEventListener('click', openLinkRow);
els.linkApplyBtn.addEventListener('click', applyTitleLink);
els.linkCancelBtn.addEventListener('click', closeLinkRow);
els.linkUrl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    applyTitleLink();
  } else if (event.key === 'Escape') {
    closeLinkRow();
  }
});
els.plus24Btn.addEventListener('click', () => {
  haptic();
  els.natural.value = '';
  els.picker.value = tzParts(new Date(Date.now() + 24 * 60 * 60 * 1000)).local;
  updateReview();
  toast('⏩ Set to +24h from now');
});
els.form.addEventListener('submit', submitForm);

document.querySelectorAll('input[name="repeatKind"]').forEach((radio) => {
  radio.addEventListener('change', updateFormVisibility);
});
document.querySelectorAll('input[name="countMode"]').forEach((radio) => {
  radio.addEventListener('change', updateFormVisibility);
});
document.querySelectorAll('input[name="earlyMode"]').forEach((radio) => {
  radio.addEventListener('change', updateFormVisibility);
});
els.form.addEventListener('input', updateReview);

// Swipe between months on the calendar grid.
let touchStartX = null;
els.calendarGrid.addEventListener('touchstart', (event) => {
  touchStartX = event.changedTouches[0].clientX;
});
els.calendarGrid.addEventListener('touchend', (event) => {
  if (touchStartX === null) return;
  const dx = event.changedTouches[0].clientX - touchStartX;
  touchStartX = null;
  if (Math.abs(dx) < 60) return;
  shiftMonth(dx < 0 ? 1 : -1);
});

if (tg) {
  try {
    tg.ready();
    tg.expand();
    tg.MainButton?.hide();
    tg.BackButton.onClick(() => {
      if (state.detail) closeDetail();
      else if (state.view === 'form') {
        if (state.editingId) resetForm();
        showView('calendar');
      }
    });
  } catch {
    /* Telegram chrome is optional */
  }
} else {
  els.demoNotice.hidden = false;
}

async function exchangeLaunchToken() {
  const res = await fetch('/api/miniapp/exchange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: launchToken }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.sessionToken) {
    throw new Error(data.error || 'Sign-in failed. Reopen the mini app.');
  }
  sessionToken = data.sessionToken;
  try {
    sessionStorage.setItem('miniapp_session', sessionToken);
  } catch {
    /* ignore */
  }
  // Scrub the single-use token from the URL so it can't be reused/shared.
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('launch_token');
    window.history.replaceState(null, '', url);
  } catch {
    /* ignore */
  }
}

// ── Init ─────────────────────────────────────────────────────────────────
(async function init() {
  if (initialView === 'form') showView('form');
  try {
    if (!initData && launchToken && !sessionToken) {
      await exchangeLaunchToken();
    }
    const me = await api('/api/miniapp/me');
    state.timezone = me.timezone || state.timezone;
    els.tzLabel.textContent = `${me.firstName ? `${me.firstName} · ` : ''}${state.timezone}`;
    const now = tzParts();
    state.year = now.year;
    state.month = now.month;
    state.selectedDate = now.key;
    resetForm();
    // Calendar is page 1 (today selected) unless launched with ?view=create.
    showView(initialView);
    await loadCalendar(now.year, now.month);
  } catch (err) {
    resetForm();
    showView(initialView);
    els.monthLabel.textContent = 'Reminders';
    els.agenda.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
    showError(err.message);
  }
})();
