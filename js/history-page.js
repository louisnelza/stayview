// ── history-page.js ───────────────────────────────────────────
// The dashboard's History page: one block per month, latest first, with a
// strip of booked nights and a plain list of stays.
// Loaded before js/dashboard.js, which holds the bookings and calls in here
// once it is ready. Depends on: js/shared.js

let historyYear = null; // year on show; null = the latest one with anything in it

// #history shows the History page, anything else the Today page
function showPage() {
  const history = location.hash === '#history';
  document.getElementById('page-today').hidden   = history;
  document.getElementById('page-history').hidden = !history;
  document.querySelectorAll('.page-nav a').forEach(a => {
    if ((a.getAttribute('href') === '#history') === history) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  hideTip();
}
window.addEventListener('hashchange', () => { showPage(); window.scrollTo(0, 0); });

function fmtStayDates(b) {
  const dayMonth = d => `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;
  const sameMonth = b.start.getMonth() === b.end.getMonth() && b.start.getFullYear() === b.end.getFullYear();
  return `${sameMonth ? b.start.getDate() : dayMonth(b.start)} – ${dayMonth(b.end)}`;
}

// "Airbnb Guest" and the like say nothing the platform name doesn't
function realGuestName(b) {
  const label = SOURCE_LABELS[b.source] || b.source;
  return !b.summary || [`${label} Guest`, `${label} Booking`, 'Guest'].includes(b.summary) ? '' : b.summary;
}

function historyRow(b, multi) {
  const label = SOURCE_LABELS[b.source] || b.source;
  const extra = [realGuestName(b), multi ? propertyName(b.propertyId) : ''].filter(Boolean).join(' · ');
  return `<li class="hs-row src-${escHtml(b.source)}">
    <span class="hs-dates">${fmtStayDates(b)}</span>
    <span class="hs-src"><i class="legend-dot"></i>${escHtml(label)}${extra ? `<span class="hs-extra">${escHtml(extra)}</span>` : ''}</span>
    <span class="hs-nights">${plural(b.nights, 'night')}</span>
  </li>`;
}

// What the month's count means: a share is only shown when StayView was
// keeping history for the whole month and the month is over.
function monthFigure(m, propertyCount) {
  if (m.state === 'current') return `${plural(m.nights, 'night')} so far`;
  if (m.state === 'partial') return `${plural(m.nights, 'night')} on record`;
  const available = m.days * propertyCount;
  return `${m.nights} of ${available} nights · <b>${Math.round(m.nights / available * 100)}% full</b>`;
}

function historyStrip(strip, m, multi) {
  const now = today();
  const cells = strip.nights.map(({ date, entry }) => {
    const src  = entry && (entry.isBlocked ? 'blocked' : entry.source);
    const what = entry ? `${entry.isBlocked ? 'Blocked' : SOURCE_LABELS[entry.source] || entry.source}, ${fmtStayDates(entry)}`
      : date >= now ? 'Not over yet'
      : historySince && date >= historySince ? 'Empty night' : 'No record';
    const cls = src ? `on src-${escHtml(src)}${entry.isBlocked ? ' is-blocked' : ''}` : what === 'Empty night' ? 'is-empty' : '';
    return `<i class="hs-night ${cls}" data-tip="${escHtml(`<b>${fmtDay(date)}</b>${escHtml(what)}`)}"></i>`;
  }).join('');
  const name = multi ? `<div class="hs-strip-name">${escHtml(propertyName(strip.propertyId) || 'Other')}</div>` : '';
  return `${name}<div class="hs-strip" style="--n:${m.days}" aria-hidden="true">${cells}</div>`;
}

function setHistoryYear(y) {
  historyYear = y;
  renderHistory();
}

function renderHistory() {
  const mine   = b => currentProperty === 'all' || b.propertyId === currentProperty;
  const shown  = visibleBookings();
  const ids    = currentProperty === 'all'
    ? [...new Set([...properties.map(p => p.id), ...shown.map(b => b.propertyId)])]
    : [currentProperty];
  const multi  = ids.length > 1;
  const months = historyMonths(shown, ids, historySince, today());
  const years  = [...new Set(months.map(m => m.year))];
  const year   = years.includes(historyYear) ? historyYear : latestHistoryYear(months);
  const inYear = months.filter(m => m.year === year);
  const stays  = inYear.flatMap(m => m.stays);
  const nights = inYear.reduce((n, m) => n + m.nights, 0);
  const avg    = stays.length ? stays.reduce((n, b) => n + b.nights, 0) / stays.length : 0;

  document.getElementById('hs-years').innerHTML = years.length > 1
    ? years.map(y => `<button class="view-btn${y === year ? ' active' : ''}" aria-pressed="${y === year}" onclick="setHistoryYear(${y})">${y}</button>`).join('')
    : '';
  document.getElementById('hs-years').hidden = years.length < 2;
  document.getElementById('hs-title').innerHTML = `Past stays${year ? ` <em>${year}</em>` : ''}`;
  document.getElementById('hs-note').textContent = historyError ||
    (historySince ? `Recorded since ${fmtFull(historySince)}. Earlier stays may be missing.` : '');
  document.getElementById('hs-note').classList.toggle('is-error', !!historyError);

  const figure = (value, label) => `<div><b>${value}</b><span>${label}</span></div>`;
  document.getElementById('hs-figures').innerHTML = stays.length
    ? figure(nights, nights === 1 ? 'night booked' : 'nights booked')
      + figure(stays.length, stays.length === 1 ? 'stay' : 'stays')
      + figure(avg.toFixed(1).replace(/\.0$/, ''), 'nights per stay')
    : '';

  const monthsHtml = inYear.map(m => `
    <section class="panel hs-month">
      <div class="hs-head">
        <h2 class="section-title">${MONTHS[m.month]}</h2>
        <span class="hs-figure">${monthFigure(m, ids.length)}</span>
      </div>
      ${m.strips.map(s => historyStrip(s, m, multi)).join('')}
      ${m.stays.length
        ? `<ul class="hs-list">${m.stays.map(b => historyRow(b, multi)).join('')}</ul>`
        : `<p class="hs-none">${m.nights ? 'No new arrivals' : m.state === 'current' ? 'No finished stays yet' : 'No stays'}</p>`}
    </section>`).join('');

  const cancelled = cancelledStays.filter(mine).sort((a, b) => b.start - a.start);
  const cancelledHtml = cancelled.length ? `
    <details class="hs-cancelled">
      <summary>Cancelled stays <span class="count">${cancelled.length}</span></summary>
      <ul class="hs-list">${cancelled.map(b => historyRow(b, multi)).join('')}</ul>
    </details>` : '';

  document.getElementById('hs-months').innerHTML = (stays.length || nights ? monthsHtml
    : `<div class="empty"><b>No past stays yet</b>Stays appear here once the guests have checked out.</div>`) + cancelledHtml;
}
