const { DateTime } = require('luxon');

function formatRepeatText(rec) {
    if (!rec) return 'None';
    const [type, num, extra] = rec.split(':');
    if (type === 'daily' || type === 'days') return num === '1' ? 'Daily' : `Every ${num} Days`;
    if (type === 'weekly' || type === 'weeks') return num === '1' ? 'Weekly' : `Every ${num} Weeks`;
    if (type === 'monthly' || type === 'months') return num === '1' ? 'Monthly' : `Every ${num} Months`;
    if (type === 'yearly' || type === 'years') return num === '1' ? 'Yearly' : `Every ${num} Years`;
    if (type === 'hourly' || type === 'hours') return num === '1' ? 'Hourly' : `Every ${num} Hours`;
    if (type === 'dow') { const map = {1:'Mon', 2:'Tue', 3:'Wed', 4:'Thu', 5:'Fri', 6:'Sat', 7:'Sun'}; return num.split(',').map(n => map[n]).join(', '); }
    if (type === 'mdow') { const weekMap = {1:'1st', 2:'2nd', 3:'3rd', 4:'4th', 5:'Last'}; const dayMap = {1:'Mon', 2:'Tue', 3:'Wed', 4:'Thu', 5:'Fri', 6:'Sat', 7:'Sun'}; return `${weekMap[num] || num} ${dayMap[extra] || extra} Monthly`; }
    return `${type} ${num}`;
}

function getTimezonePickerKeyboard() {
    return {
        inline_keyboard: [
            [{ text: '📍 Auto-detect from location', callback_data: 'tz_detect' }],
            [{ text: '🇺🇸 Eastern (EST/EDT)', callback_data: 'settz:America/New_York' }, { text: '🇺🇸 Central (CST/CDT)', callback_data: 'settz:America/Chicago' }],
            [{ text: '🇺🇸 Mountain (MST/MDT)', callback_data: 'settz:America/Denver' }, { text: '🇺🇸 Pacific (PST/PDT)', callback_data: 'settz:America/Los_Angeles' }],
            [{ text: '🇬🇧 London (GMT/BST)', callback_data: 'settz:Europe/London' }, { text: '🇪🇺 Central Europe (CET)', callback_data: 'settz:Europe/Paris' }],
            [{ text: '🌐 UTC', callback_data: 'settz:UTC' }]
        ]
    };
}

// `now` is passed in so "today" reflects the user's timezone rather than the
// server's (Railway runs UTC, which is already tomorrow for evening users).
function buildCalendar(
    year,
    month,
    remindersOnDay = {},
    now = DateTime.local()
) {
    const firstDay = DateTime.local(year, month, 1);
    const daysInMonth = firstDay.daysInMonth;
    const startWeekday = firstDay.weekday % 7;

    const monthName = firstDay.toFormat('MMMM yyyy');

    const prevMonth = month === 1 ? 12 : month - 1;
    const prevYear = month === 1 ? year - 1 : year;
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;

    const rows = [];

    rows.push([
        { text: `◀️ ${DateTime.local(prevYear, prevMonth, 1).toFormat('MMMM')}`, callback_data: `calprev:${prevYear}:${prevMonth}` },
        { text: '🗓️ Today', callback_data: `calprev:${now.year}:${now.month}` },
        { text: `${DateTime.local(nextYear, nextMonth, 1).toFormat('MMMM')} ▶️`, callback_data: `calnext:${nextYear}:${nextMonth}` },
    ]);

    rows.push([
        { text: 'M', callback_data: 'noop' },
        { text: 'T', callback_data: 'noop' },
        { text: 'W', callback_data: 'noop' },
        { text: 'T', callback_data: 'noop' },
        { text: 'F', callback_data: 'noop' },
        { text: 'S', callback_data: 'noop' },
        { text: 'S', callback_data: 'noop' },
    ]);

    let row = [];
    for (let i = 0; i < startWeekday; i++) {
        row.push({ text: ' ', callback_data: 'noop' });
    }

    for (let day = 1; day <= daysInMonth; day++) {
        const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const hasReminders = remindersOnDay[day];
        const label = hasReminders ? `🖍️${day}` : `${day}`;
        const isToday = year === now.year && month === now.month && day === now.day;
        const btn = { text: label, callback_data: `calday:${dateKey}` };
        if (isToday) btn.style = 'primary';
        row.push(btn);
        if (row.length === 7) {
            rows.push(row);
            row = [];
        }
    }

    if (row.length > 0) {
        while (row.length < 7) {
            row.push({ text: ' ', callback_data: 'noop' });
        }
        rows.push(row);
    }

    rows.push([
        { text: '📋 List View', callback_data: 'menu:list' },
        { text: '✖️ Close', callback_data: 'surface_close' },
    ]);

    return {
        monthName,
        richBlocks: (() => {
            const blocks = [];
            blocks.push({ type: "buttons", buttons: rows[0].map(b => ({ text: b.text, callback_data: b.callback_data, ...(b.style && { style: b.style }) })), align: "center" });
            blocks.push({ type: "buttons", buttons: rows[1].map(b => ({ text: b.text, callback_data: b.callback_data, ...(b.style && { style: b.style }) })), align: "center" });
            for (let i = 2; i < rows.length - 1; i++) {
                blocks.push({ type: "buttons", buttons: rows[i].map(b => ({ text: b.text, callback_data: b.callback_data, ...(b.style && { style: b.style }) })), align: "center" });
            }
            blocks.push({ type: "divider" });
            blocks.push({ type: "buttons", buttons: rows[rows.length - 1].map(b => ({ text: b.text, callback_data: b.callback_data })), align: "center" });
            return blocks;
        })(),
    };
}

function getEditMenuKeyboard(reminderId, currentRecurring, totalOccurrences, earlyOffset) {
    const recType = formatRepeatText(currentRecurring);
    const limitLabel = totalOccurrences ? `${totalOccurrences}x` : 'Forever';
    const earlyLabel = earlyOffset ? `${earlyOffset}m` : 'Off';

    const rows = [
        [{ text: '📝 Edit Note/Text', callback_data: `prompt_edit_text:${reminderId}` }, { text: '🕒 Edit Time/Date', callback_data: `prompt_edit_time:${reminderId}` }],
        [{ text: currentRecurring === null ? ' ✅ None' : 'None', callback_data: `setrec:${reminderId}:none` }, { text: currentRecurring === 'daily:1' ? '✅ Daily' : 'Daily', callback_data: `setrec:${reminderId}:daily:1` }],
        [{ text: currentRecurring === 'weekly:1' ? '✅ Weekly' : 'Weekly', callback_data: `setrec:${reminderId}:weekly:1` }, { text: currentRecurring === 'monthly:1' ? '✅ Monthly' : 'Monthly', callback_data: `setrec:${reminderId}:monthly:1` }],
        [{ text: `⚙️ Interval (${recType})`, callback_data: `unitmenu:${reminderId}` }, { text: `📅 Pick Days`, callback_data: `dowmenu:${reminderId}` }],
        [{ text: currentRecurring && currentRecurring.startsWith('mdow:') ? `✅ ${recType}` : '🗓️ Monthly Weekday', callback_data: `mdowmenu:${reminderId}` }],
        [{ text: `🔁 Repeat Limit (${limitLabel})`, callback_data: `limitmenu:${reminderId}` }],
        [{ text: earlyOffset === 5 ? '✅ 5m ⏳' : '5m ⏳', callback_data: `setearly:${reminderId}:5` }, { text: earlyOffset === 10 ? '✅ 10m ⏳' : '10m ⏳', callback_data: `setearly:${reminderId}:10` }, { text: (earlyOffset && earlyOffset !== 5 && earlyOffset !== 10) ? `✅ ${earlyOffset}m ⏳` : 'Custom ⏳', callback_data: `prompt_early:${reminderId}` }, { text: !earlyOffset ? '✅ Off' : 'Off ❌', callback_data: `setearly:${reminderId}:0` }],
        [{ text: '⬅️ Back to Reminders', callback_data: 'menu:list' }]
    ];

    const richBlocks = [
        { type: 'buttons', buttons: rows[0].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'buttons', buttons: rows[1].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'buttons', buttons: rows[2].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'buttons', buttons: rows[3].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'buttons', buttons: rows[4].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'buttons', buttons: rows[5].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'buttons', buttons: rows[6].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'divider' },
        { type: 'buttons', buttons: rows[7].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
    ];

    return {
        inline_keyboard: rows,
        richBlocks,
    };
}

function getUnitMenuKeyboard(reminderId) {
    const rows = [
        [{ text: '⏱️ Hours', callback_data: `nummenu:${reminderId}:hours` }, { text: '📅 Days', callback_data: `nummenu:${reminderId}:days` }],
        [{ text: '🗓️ Weeks', callback_data: `nummenu:${reminderId}:weeks` }, { text: '📆 Months', callback_data: `nummenu:${reminderId}:months` }],
        [{ text: '🎂 Years', callback_data: `nummenu:${reminderId}:years` }],
        [{ text: '⬅️ Back to Edit', callback_data: `edit:${reminderId}` }]
    ];

    const richBlocks = [
        { type: 'buttons', buttons: rows[0].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'buttons', buttons: rows[1].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'buttons', buttons: rows[2].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'divider' },
        { type: 'buttons', buttons: rows[3].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
    ];

    return { inline_keyboard: rows, richBlocks };
}

function getNumberMenuKeyboard(reminderId, unit) {
    const nums = [2, 3, 4, 5, 6, 8, 10, 12, 14, 21, 30];
    let buttons = [], row = [];
    nums.forEach((n, idx) => {
        row.push({ text: `${n}`, callback_data: `setrec:${reminderId}:${unit}:${n}` });
        if (row.length === 4 || idx === nums.length - 1) { buttons.push(row); row = []; }
    });
    buttons.push([{ text: '✍️ Custom Number...', callback_data: `prompt_rec:${reminderId}:${unit}` }]);
    buttons.push([{ text: '⬅️ Back to Units', callback_data: `unitmenu:${reminderId}` }]);

    const richBlocks = [
        ...buttons.slice(0, -2).map(r => ({ type: 'buttons', buttons: r.map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' })),
        { type: 'divider' },
        { type: 'buttons', buttons: buttons[buttons.length - 2].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'buttons', buttons: buttons[buttons.length - 1].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
    ];

    return { inline_keyboard: buttons, richBlocks };
}

function getLimitMenuKeyboard(reminderId, totalOccurrences) {
    const current = totalOccurrences || 0;
    const limits = [0, 2, 3, 5, 10, 15, 20, 30, 50, 100];
    let buttons = [], row = [];
    limits.forEach((val, idx) => {
        const label = val === 0 ? 'Forever' : `${val}x`;
        row.push({ text: current === val ? `✅ ${label}` : label, callback_data: `setlimit:${reminderId}:${val}` });
        if (row.length === 3 || idx === limits.length - 1) { buttons.push(row); row = []; }
    });
    buttons.push([{ text: '✍️ Custom Count...', callback_data: `prompt_limit:${reminderId}` }]);
    buttons.push([{ text: '⬅️ Back to Edit', callback_data: `edit:${reminderId}` }]);

    const richBlocks = [
        ...buttons.slice(0, -1).map(r => ({ type: 'buttons', buttons: r.map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' })),
        { type: 'divider' },
        { type: 'buttons', buttons: buttons[buttons.length - 1].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
    ];

    return { inline_keyboard: buttons, richBlocks };
}

function getDowMenuKeyboard(reminderId, currentRecurring) {
    const selected = (currentRecurring && currentRecurring.startsWith('dow:')) ? currentRecurring.split(':')[1].split(',').map(Number) : [];
    const d = (n, label) => ({ text: selected.includes(n) ? `✅ ${label}` : label, callback_data: `toggledow:${reminderId}:${n}` });

    const rows = [
        [d(1, 'Mon'), d(2, 'Tue'), d(3, 'Wed'), d(4, 'Thu')],
        [d(5, 'Fri'), d(6, 'Sat'), d(7, 'Sun')],
        [{ text: '💾 Save / Back', callback_data: `edit:${reminderId}` }]
    ];

    const richBlocks = [
        { type: 'buttons', buttons: rows[0].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'buttons', buttons: rows[1].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
        { type: 'divider' },
        { type: 'buttons', buttons: rows[2].map(b => ({ text: b.text, callback_data: b.callback_data })), align: 'center' },
    ];

    return { inline_keyboard: rows, richBlocks };
}
module.exports = { formatRepeatText, getTimezonePickerKeyboard, getEditMenuKeyboard, getUnitMenuKeyboard, getNumberMenuKeyboard, getLimitMenuKeyboard, getDowMenuKeyboard, buildCalendar };
