// The insights page (lib/insights.js), drawn from /api/insights, in six tabs:
// Overview (what needs you first, lib/needs.js, then how it is going and what
// Closedhand runs on), People (everyone with an account), Emails (what
// each was sent, and writing to a group of them), Visitors (each
// one's steps on the site), Money (what came in and the uncensored LLM) and
// Inbox (messages, bug reports, notices). Each thing is in one of them only.
// People, visitors and the rest are one-line rows that open, and a long list
// shows its first ten (fold-list.js).
(() => {
  const $ = id => document.getElementById(id);
  const n = v => (v == null || Number.isNaN(Number(v)) ? 'n/a' : Number(v).toLocaleString('en-GB'));
  const pct = (part, whole) => (whole > 0 ? Math.round(part / whole * 100) : 0);
  const day = v => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const when = v => (v ? new Date(v).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const usd = v => (v == null || Number.isNaN(Number(v)) ? 'n/a' : '$' + Number(v).toFixed(2));
  const weekOf = v => new Date(v + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  // How far someone has got, said the same way everywhere on the page: a
  // computer runs their Closedhand, or they have only signed up on the website.
  const INSTALLED = 'Installed Closedhand', WAITING = 'Not installed yet', PARTWAY = 'Stopped partway through setup', REMOVED = 'Uninstalled';
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  // How long ago, in the largest whole unit that fits.
  function ago(v) {
    if (!v) return 'never';
    const s = (Date.now() - new Date(v)) / 1000;
    if (s < 3600) return 'within the hour';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    // Past a day, by the date: two nights back is never "yesterday".
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(v).setHours(0, 0, 0, 0)) / 864e5);
    return days === 1 ? 'yesterday' : days + ' days ago';
  }
  const shortDay = v => new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  // The day something happened, as it is said: today, yesterday, or its date.
  function onDay(v) {
    const back = b => new Date(Date.now() - b * 864e5).toDateString() === new Date(v).toDateString();
    return back(0) ? 'today' : back(1) ? 'yesterday' : Date.now() - new Date(v) < 300 * 864e5 ? shortDay(v) : day(v);
  }
  // The same four bands the personal URL squares use.
  function band(v) {
    if (!v) return 'never';
    const h = (Date.now() - new Date(v)) / 3600000;
    return h < 24 ? 'today' : h < 168 ? 'week' : h < 720 ? 'month' : 'quiet';
  }

  // A bar split into parts, each as wide as its share.
  function split(parts) {
    const bar = el('div', 'split');
    for (const [label, value, cls] of parts) {
      if (!value) continue;
      const part = el('span', cls);
      part.style.flexGrow = value;
      part.title = `${label}: ${n(value)}`;
      bar.append(part);
    }
    return bar;
  }
  function meter(part, whole, cls) {
    const bar = el('div', 'split');
    const fill = el('span', cls);
    fill.style.flex = `0 0 ${whole > 0 ? Math.min(100, part / whole * 100) : 0}%`;
    bar.append(fill);
    return bar;
  }
  // The maintainer's own share, beside a total that leaves it out: a small
  // neutral tag, so real people's numbers are the ones that stand out.
  const yours = text => el('span', 'chip', 'You ' + text);
  function tile({ label, value, chip, you, bar, sub, tone }) {
    const t = el('div', 'tile' + (tone ? ' ' + tone : ''));
    t.append(el('p', 'tile-label', label));
    const line = el('p', 'tile-value', value);
    if (chip) line.append(el('span', 'chip up', chip));
    if (you) line.append(yours(you));
    t.append(line);
    if (bar) t.append(bar);
    if (sub) t.append(el('p', 'tile-sub', sub));
    return t;
  }

  // What needs you now (lib/needs.js): each thing wrong, what to do under it.
  function drawNeeds(list) {
    $('needs').classList.toggle('clear', !list.length);
    $('needs-list').replaceChildren(...(list.length ? list : [{ what: 'Nothing needs you.', do: '' }]).map(x => {
      const li = el('li');
      li.append(el('p', 'need-what', x.what));
      if (x.tab) {
        const go = el('button', 'quiet-link', x.do);
        go.type = 'button';
        go.addEventListener('click', () => show(x.tab, true));
        li.append(go);
      } else if (x.do) li.append(el('p', 'need-do', x.do));
      return li;
    }));
  }

  // Money this month: what came in, by card and in crypto, and what the
  // uncensored LLM cost at the provider, everyone's together. Railway's bill
  // is not known here.
  let provider = 'The provider';
  function drawMoney(d) {
    const m = d.managed, money = d.money || {}, cards = money.cards, crypto = money.crypto || { payments: 0, usd: 0 };
    provider = m.provider || provider;
    const cardUsd = cards && !cards.error ? cards.usd : null;
    const came = (cardUsd || 0) + (crypto.usd || 0);
    const out = [m.spentThisMonth, m.spentYou, m.ownUse].some(v => v != null) ? (m.spentThisMonth || 0) + (m.spentYou || 0) + (m.ownUse || 0) : null;
    $('money-tiles').replaceChildren(
      tile({ label: 'Came in', value: usd(came),
        sub: `${cards ? (cards.error ? "Polar didn't answer" : `${usd(cards.usd)} by card from ${n(cards.payments)} ${cards.payments === 1 ? 'payment' : 'payments'}`) : 'Card payments are off'}, ${usd(crypto.usd)} in crypto from ${n(crypto.payments)}.` }),
      tile({ label: `Paid to ${provider}`, value: usd(out),
        sub: out == null ? `${provider} didn't answer.` : `${usd(m.spentThisMonth)} for everyone else, ${usd((m.spentYou || 0) + (m.ownUse || 0))} yours.` }),
      tile({ label: 'Difference', value: out == null ? 'n/a' : (came - out < 0 ? '-' : '') + usd(Math.abs(came - out)), tone: out != null && came - out < 0 ? 'warn' : '',
        sub: "Not counting Railway's bill." }),
    );
  }

  // The uncensored LLM: the credit every key draws on, who is on it, this
  // month's use and the sign-in that makes keys and renews fair use.
  function drawLlm(d) {
    const m = d.managed, c = m.credit, low = !!c && (c.left <= 0 || (c.days != null && c.days < 14)), near = d.health && d.health.near;
    const runsOut = c && c.days != null && c.left > 0 ? new Date(Date.now() + c.days * 86400000) : null;
    const lasts = !c ? `${provider} didn't answer.`
      : c.left <= 0 ? 'Used up, so the uncensored LLM has stopped for everyone.'
      : c.days == null ? 'Nothing used in the last 30 days.'
      : c.days > 365 ? "Over a year at the last 30 days' pace."
      : `About ${n(c.days)} ${c.days === 1 ? 'day' : 'days'} at the last 30 days' pace, to around ${day(runsOut)}.`;
    const y = m.you || {}, on = (m.running || 0) + ((m.plus && m.plus.active) || 0) + (m.ahead || 0);
    const how = y.maintainer ? "as Closedhand's creator" : y.running ? 'free trial' : (y.plus && y.plus.active) ? 'subscribed' : '';
    const tiles = [
      tile({ label: `${provider} credit left`, value: c ? usd(Math.max(0, c.left)) : 'n/a', tone: low ? 'warn' : '', sub: lasts }),
      tile({ label: 'With access now', value: n(on), you: how ? 'too, ' + how : '',
        sub: `${n(m.running)} free ${m.running === 1 ? 'period' : 'periods'} (${usd(m.allowance)} allowed), ${n((m.plus && m.plus.active) || 0)} ${((m.plus && m.plus.active) || 0) === 1 ? 'subscription' : 'subscriptions'}, ${n(m.ahead || 0)} paid ahead in crypto.` }),
      tile({ label: 'Used this month', value: usd(m.spentThisMonth), you: m.spentYou ? usd(m.spentYou) : '',
        sub: m.ownUse ? `Your own ${provider} use, not the uncensored LLM: ${usd(m.ownUse)}.` : 'Everyone else, at the provider\'s prices.' }),
    ];
    if (near) tiles.push(tile({ label: `${provider} sign-in`, value: near.signedIn ? 'Working' : 'Stopped', tone: near.signedIn ? 'good' : 'warn',
      sub: near.signedIn && near.until ? `Renews by itself each hour, good until ${day(near.until)}.` : 'Nobody new can start the uncensored LLM until you sign in again.' }));
    $('llm').replaceChildren(...tiles);
  }

  // What Closedhand runs on: backups, crypto payments being followed, the
  // checks on the latest push and the last Mac build.
  function drawRunning(d) {
    const h = d.health || {}, g = d.github, runs = (g && g.runs) || {}, latest = g && g.macLatest, out = [];
    // tone: '' where it can't be said.
    const line = (label, state, tone, sub) => {
      const li = el('li');
      const said = el('span', 'run-state' + (tone ? ' ' + tone : ''), state);
      li.append(el('span', 'run-what', label), said, el('span', 'run-sub', sub));
      out.push(li);
    };
    const b = h.backup;
    if (b) line('Backups', b.error ? "Can't tell" : b.newest ? 'Working' : 'None yet', b.error || !b.newest ? 'warn' : 'good',
      b.error ? "Couldn't list them." : b.newest ? `Newest ${when(b.newest)}, ${n(b.count)} kept.` : '');
    const c = h.crypto;
    if (c) line('Crypto payments', c.error ? 'Unreachable' : c.behind.length ? 'Behind' : 'Working', c.error || c.behind.length ? 'warn' : 'good',
      c.error ? "BTCPay didn't answer." : `USDT on ${c.networks.join(' and ')}${c.behind.length ? `, behind on ${c.behind.join(' and ')}` : ''}.`);
    const run = (label, r, what) => line(label, !r ? "Can't tell" : r.conclusion === 'success' ? 'Passed' : r.conclusion === 'skipped' ? 'Skipped' : ['cancelled', 'timed_out'].includes(r.conclusion) ? 'Stopped' : 'Failed',
      !r ? '' : r.conclusion === 'success' || r.conclusion === 'skipped' ? 'good' : 'warn',
      !r ? "GitHub didn't answer." : `${what} ${r.sha}, ${ago(r.at)}${r.running ? '. Another is running now.' : '.'}`);
    run('Checks', runs.checks, 'The latest push,');
    run('App build', runs.mac, 'Built from');
    line('Mac app', latest ? latest.version : "Can't tell", '', latest ? `Released ${day(latest.at)}, ${n(latest.downloads)} downloads of it.` : "GitHub didn't answer.");
    $('running').replaceChildren(...out);
  }

  function drawTiles(d) {
    // Everyone else's numbers, with the maintainer's beside them.
    const a = d.accounts, u = d.urls;
    const partway = a.total - a.set_up - a.on_phone;
    const ya = a.you || {}, yu = u.you || {}, gone = (d.people || []).filter(p => p.claimed && p.removed_at && !p.you).length;
    // What they signed up on, the most used first: "12 iPhones, 8 Android phones".
    const on = {}; for (const p of d.people || []) if (p.on_phone && !p.you && p.signed_up_on) on[p.signed_up_on] = (on[p.signed_up_on] || 0) + 1;
    const devices = Object.entries(on).sort((x, y) => y[1] - x[1]).map(([what, many]) => `${n(many)} ${what.replace(/^an? /, '')}${many === 1 ? '' : 's'}`).join(', ');
    $('tiles').replaceChildren(
      // Someone who has Closedhand, and someone who has only signed up on the website, are never one number.
      tile({ label: INSTALLED, value: n(a.set_up), chip: a.set_up_week ? `+${n(a.set_up_week)} this week` : '', you: ya.set_up ? n(ya.set_up) : '',
        bar: split([['Google', a.google, 'tone-a'], ['Microsoft', a.microsoft, 'tone-b'], ['Account number', a.anonymous, 'tone-quiet']]),
        sub: `${n(a.google)} Google, ${n(a.microsoft)} Microsoft, ${n(a.anonymous)} account number, not counting yours${gone ? `. ${n(gone)} uninstalled since.` : ''}` }),
      tile({ label: WAITING, value: n(a.on_phone), chip: a.on_phone_week ? `+${n(a.on_phone_week)} this week` : '', you: ya.on_phone ? n(ya.on_phone) : '',
        sub: 'Signed up' + (devices ? ' on ' + devices : '') + (partway ? `. ${n(partway)} more stopped partway through setup.` : '') }),
      tile({ label: 'Online today', value: n(u.day), you: yu.day ? n(yu.day) : '', bar: meter(u.day, u.working, 'tone-today'),
        sub: `of ${n(u.working)} personal ${u.working === 1 ? 'URL' : 'URLs'} working, not counting yours` }),
      tile({ label: 'Closedhand email', value: n(d.email.accounts), you: d.email.you && d.email.you.accounts ? n(d.email.you.accounts) : '',
        sub: `${d.email.accounts === 1 ? 'address' : 'addresses'} on, ${n(d.email.sent)} sent and ${n(d.email.received)} received this month` +
          (d.email.you && (d.email.you.sent || d.email.you.received) ? `, not counting your ${n(d.email.you.sent)} sent and ${n(d.email.you.received)} received` : '') }),
    );
  }

  function drawFunnel(d) {
    const g = d.github, downloads = (g ? g.macTotal : 0) + d.installs.windows + d.installs.total;
    const steps = [
      ['Downloads', downloads, 'downloads', 'Mac app, Windows app and install command together'],
      [INSTALLED, d.accounts.set_up, 'those', 'Not counting yours, or anyone who has signed up and not installed it yet'],
      ['Online this week', d.urls.week, '', 'Their computer connected in the last 7 days'],
    ];
    // Each bar's track ends where the step before ended, and its fill is the
    // share of that step that made it here, the same share the note states.
    const max = Math.max(1, ...steps.map(s => s[1] || 0));
    $('funnel').replaceChildren(...steps.map(([label, value, , note], i) => {
      const step = el('div', 'step');
      const head = el('div', 'step-head');
      head.append(el('span', 'step-label', label), el('span', 'step-value', n(value)));
      const before = steps[i - 1], from = before ? before[1] || 0 : max;
      const track = el('div', 'step-track'), fill = el('span');
      track.style.width = (from ? Math.max(from / max * 100, 3) : 3) + '%';
      fill.style.width = (from && value ? Math.min(100, value / from * 100) : 0) + '%';
      track.append(fill);
      step.append(head, track, el('p', 'step-note', before ? `${pct(value, before[1])}% of ${before[2]}. ${note}.` : `${note}.`));
      return step;
    }));
  }

  const SERIES = [
    ['installs', 'Install command', 'tone-b'],
    ['on_phone', WAITING, 'tone-new'],
    ['set_up', INSTALLED, 'tone-today'],
  ];
  function drawWeeks(weeks) {
    const max = Math.max(1, ...weeks.flatMap(w => SERIES.map(([k]) => w[k] || 0)));
    $('weeks-key').replaceChildren(...SERIES.map(([k, label, cls]) => {
      const li = el('li');
      const mine = weeks.reduce((s, w) => s + (w['you_' + k] || 0), 0);
      li.append(el('i', cls), `${label}, ${n(weeks.reduce((s, w) => s + (w[k] || 0), 0))} in ${weeks.length} weeks`);
      if (mine) li.append(' ', yours(n(mine)));
      return li;
    }));
    const chart = $('weeks');
    chart.replaceChildren(...weeks.map((w, i) => {
      const col = el('div', 'col'), bars = el('div', 'bars');
      for (const [k, label, cls] of SERIES) {
        const v = w[k] || 0, bar = el('span', 'bar ' + cls);
        bar.style.height = (v / max * 100) + '%';
        bar.title = `${label}, week of ${weekOf(w.week)}: ${n(v)}`;
        if (v) bar.append(el('b', '', n(v)));
        bars.append(bar);
      }
      col.append(bars, el('span', 'col-label', i === weeks.length - 1 ? 'Now' : weekOf(w.week)));
      return col;
    }));
    chart.setAttribute('aria-label', weeks.map(w => `Week of ${weekOf(w.week)}: ` + SERIES.map(([k, label]) => `${n(w[k] || 0)} ${label.toLowerCase()}`).join(', ')).join('. '));
  }

  // The squares are what closedhand.com can give out, so they count yours too.
  function drawGrid(only) {
    const y = only.you || {}, u = { ...only };
    for (const k of ['working', 'day', 'week', 'month', 'setting_up', 'used']) u[k] = (only[k] || 0) + (y[k] || 0);
    const limit = u.limit > 0 ? u.limit : 100, per = Math.max(1, Math.ceil(limit / 100)), cells = Math.ceil(limit / per);
    const at0 = v => Math.max(0, v || 0);
    const groups = [
      ['today', 'Online today', at0(u.day)],
      ['week', 'Online this week', at0(u.week - u.day)],
      ['month', 'Online this month', at0(u.month - u.week)],
      ['quiet', 'Quiet for over a month', at0(u.working - u.month)],
      ['starting', 'Still setting up', at0(u.used - u.working)],
    ];
    const grid = $('grid');
    grid.textContent = '';
    let drawn = 0;
    for (const [cls, label, count] of groups) {
      for (let i = 0; i < Math.ceil(count / per) && drawn < cells; i++, drawn++) {
        const cell = el('span', 'tone-' + cls);
        cell.title = label;
        grid.append(cell);
      }
    }
    for (; drawn < cells; drawn++) grid.append(el('span', 'tone-free'));
    const free = at0(limit - u.used);
    grid.setAttribute('aria-label', groups.map(([, label, count]) => `${n(count)} ${label.toLowerCase()}`).join(', ') + `, ${n(free)} free`);
    $('grid-note').textContent = (per === 1 ? `Each square is one of the ${n(limit)} personal URLs closedhand.com can give out.`
      : `Each square is ${n(per)} of the ${n(limit)} personal URLs closedhand.com can give out.`) +
      ' Online means the computer running Closedhand connected. Yours are among them.';
    const key = groups.filter(g => g[2]).map(([cls, label, count]) => {
      const li = el('li');
      li.append(el('i', 'tone-' + cls), `${n(count)} ${label.toLowerCase()}`);
      return li;
    });
    const room = el('li');
    room.append(el('i', 'tone-free'), `${n(free)} free`);
    key.push(room);
    $('grid-key').replaceChildren(...key);
  }

  // Everything held about one person, opened from their email. This
  // month's Managed Models use is read from the provider when it opens.
  function firstMonth(p) {
    if (p.first_month_usd == null) return 'None';
    const ended = p.first_month_stopped || (p.first_month_until && new Date(p.first_month_until) <= Date.now());
    return `${usd(p.first_month_usd)} allowance, ${when(p.first_month_from)} to ${when(p.first_month_until)}` +
      (p.first_month_stopped ? `, stopped ${when(p.first_month_stopped)}` : ended ? ', ended' : '');
  }
  function plusLine(p) {
    if (!p.plus_status) return p.ahead_until ? 'None' : 'No card yet';
    return `${p.plus_status}` + (p.plus_every > 1 ? `, every ${p.plus_every} months` : '') + (p.plus_since ? ` since ${when(p.plus_since)}` : '') +
      (p.plus_until ? `, ${p.plus_cancels ? 'ends' : 'renews'} ${when(p.plus_until)}` : '') +
      (p.plus_extended ? ', carried on past fair use this month' : '');
  }
  // Their steps on the site, for the last 14 days, all that is read here
  // (Visitors has every step): the browser, a phone and setup can each be one.
  const placeOf = v => [v.area, countryName(v.country)].filter(Boolean).join(', ');
  const visitsOf = p => {
    const same = v => (v || '').toLowerCase() === (p.email || '').toLowerCase();
    return visitors.filter(v => (p.email && (same(v.email) || same(v.setup && v.setup.email))) || (p.hostname && v.hostname === p.hostname))
      .sort((a, b) => !!b.area - !!a.area);
  };
  function computerLine(s) {
    const c = s.computer || {};
    return [c.model || c.kind, c.chip, c.memoryGb ? c.memoryGb + ' GB' + (s.desktop ? '' : ' for Docker') : null, c.os, c.freeDiskGb != null ? c.freeDiskGb + ' GB free' : null].filter(Boolean).join(', ');
  }
  function details(p) {
    const box = el('dl', 'person-details');
    const row = (label, value) => { const dd = el('dd'); dd.append(...[].concat(value)); box.append(el('dt', '', label), dd); return dd; };
    const link = (host, rest) => { const a = el('a', '', host); a.href = 'https://' + host; a.rel = 'noopener noreferrer'; a.target = '_blank'; return [a, rest]; };
    const signIns = p.provider === 'anonymous' ? ['Account number, no email'] : [`${p.provider === 'microsoft' ? 'Microsoft' : 'Google'} ${p.email || '(no email given)'}${p.email_verified ? '' : ' (unverified)'}`]
      .concat((p.more_sign_ins || []).map(s => `${s.provider === 'microsoft' ? 'Microsoft' : 'Google'} ${s.email || '(no email given)'}`));
    row('Signs in with', signIns.join(', '));
    row('Signed up', when(p.signed_up) + (p.signed_up_on ? ', on ' + p.signed_up_on : ''));
    const seen = visitsOf(p);
    if (seen.length) {
      row('Where', seen.map(placeOf).find(Boolean) || 'Not known');
      row('Came from', (seen.find(v => v.source) || {}).source || 'Directly');
      const using = [...new Set(seen.map(v => v.device).filter(Boolean))];
      if (using.length) row('Browser', using.join(', '));
      const setup = seen.map(v => v.setup).find(Boolean), pc = setup && computerLine(setup);
      if (pc) row('Computer', pc);
    }
    row('Personal URL', p.hostname ? link(p.hostname, ` (${p.state})${p.claimed ? `, claimed ${when(p.claimed)}` : ''}`) : p.held_name ? `${p.held_name}, held for when they install` : 'None');
    if (p.hostname) row('Last online', p.last_online ? `${when(p.last_online)} (${ago(p.last_online)})` : 'Never');
    if (p.removed_at) row(REMOVED, `${when(p.removed_at)}, from their PC`);
    if (p.chat) row('Chat on closedhand.com', `${n(p.chat.messages)} ${p.chat.messages === 1 ? 'message' : 'messages'} over ${n(p.chat.days)} ${p.chat.days === 1 ? 'day' : 'days'}${p.chat.pictures ? `, ${n(p.chat.pictures)} ${p.chat.pictures === 1 ? 'picture' : 'pictures'}` : ''}${p.chat.all && !p.plus_status ? ', all the free ones used' : ''}, last ${onDay(p.chat.last)}`);
    if (p.renames) row('Renamed', `${n(p.renames)} ${p.renames === 1 ? 'time' : 'times'}`);
    row('Closedhand email', p.assistant_email ? `${p.assistant_email}: ${n(p.email_sent)} sent, ${n(p.email_received)} received this month` : 'Off');
    row('Free trial', firstMonth(p));
    row('Subscription', plusLine(p));
    const pays = paying(p);
    if (p.first_month_usd != null || p.plus_status || pays) {
      const used = row('Uncensored LLM use', `Reading from ${provider}…`);
      const readUse = () => fetch('/api/insights/person/' + encodeURIComponent(p.id), { cache: 'no-store' })
        .then(r => (r.ok ? r.json() : Promise.reject()))
        .then(d => { used.textContent = d.usage ? `${usd(d.usage.used)} of ${usd(d.usage.limit)} (${pct(d.usage.used, d.usage.limit)}%)` : d.gone ? 'Account deleted since this page was opened' : d.unanswered ? `${provider} didn't answer` : `No key at ${provider}`; })
        .catch(() => { used.textContent = `${provider} didn't answer`; });
      readUse();
      // Someone paying can be given another month's fair use this month, once.
      if (pays) {
        const said = { given: "Given: another month's fair use until this month of theirs renews", already: 'Carried on past fair use this month', 'not paying': 'Not paying now, so there is no month to carry on' };
        const fair = row('Fair use', p.plus_extended ? said.already : '');
        if (!p.plus_extended) {
          const give = el('button', 'give-more', "Give another month's fair use");
          give.type = 'button';
          give.addEventListener('click', () => {
            give.disabled = true;
            fetch('/api/insights/person/' + encodeURIComponent(p.id) + '/carry-on', { method: 'POST' })
              .then(r => (r.ok ? r.json() : Promise.reject()))
              .then(d => { p.plus_extended = d.done !== 'not paying'; fair.textContent = said[d.done] || 'Done'; readUse(); })
              .catch(() => { give.disabled = false; give.textContent = "Didn't work. Try again"; });
          });
          fair.append(give);
        }
      }
    }
    row('Account id', p.id);
    return box;
  }

  // A row that opens: one line of what it is, the rest made when it is opened
  // and kept open when the list is drawn again.
  const opened = new Set();
  function row(id, parts, more) {
    const li = el('li', 'row'), head = el('button', 'row-head');
    head.type = 'button';
    head.append(...parts);
    let body = null;
    const set = on => {
      if (on && !body) { body = el('div', 'row-more'); body.append(...[].concat(more())); li.append(body); }
      else if (!on && body) { body.remove(); body = null; }
      opened[on ? 'add' : 'delete'](id);
      head.setAttribute('aria-expanded', String(on));
    };
    head.addEventListener('click', () => set(!body));
    set(opened.has(id));
    li.append(head);
    if (body) li.append(body);
    return li;
  }
  // The choices above a list, with how many each holds; one with none is left out.
  function filter(box, choices, list, chosen, choose) {
    $(box).replaceChildren(...choices.map(([key, label, test]) => [key, label, list.filter(test).length]).filter(([key, , count]) => count || key === 'all' || key === chosen).map(([key, label, count]) => {
      const b = el('button', '', label);
      b.type = 'button';
      b.append(' ', el('span', 'count', n(count)));
      b.setAttribute('aria-pressed', String(key === chosen));
      b.addEventListener('click', () => choose(key));
      return b;
    }));
  }

  let everyone = [], peopleShown = 'all';
  const paying = p => !p.maintainer && (['active', 'trialing', 'past_due'].includes(p.plus_status) || !!p.ahead_until);
  const onFreeDays = p => !paying(p) && !p.maintainer && p.first_month_usd != null && !p.first_month_stopped && new Date(p.first_month_until) > Date.now();
  const PEOPLE = [['all', 'Everyone', () => true], ['setup', INSTALLED, p => !!p.claimed && !p.removed_at], ['phone', WAITING, p => !!p.on_phone], ['partway', PARTWAY, p => !p.closed_at && !p.claimed && !p.on_phone && !p.removed_at], ['removed', REMOVED, p => !!p.removed_at],
    ['online', 'Online this week', p => ['today', 'week'].includes(band(p.last_online))], ['paying', 'Paying', paying], ['free', 'Free trial', onFreeDays], ['left', 'Deleted their account', p => !!p.closed_at]];
  function plan(p) {
    if (p.maintainer) return "Uncensored LLM free as Closedhand's creator";
    if (p.ahead_until) return 'Paid ahead to ' + day(p.ahead_until);
    if (p.plus_status) return { active: 'Subscribed', trialing: 'Subscribed, first days free', past_due: 'Payment late' }[p.plus_status] || 'Subscription ' + p.plus_status;
    return (onFreeDays(p) ? 'Free trial to ' + new Date(p.first_month_until).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' · ' : '') + 'No card yet';
  }
  // Someone who deleted their account: their row opens on how far they got,
  // what they said and every step they took.
  function stayed(p) {
    const mins = Math.max(1, Math.round((new Date(p.closed_at) - new Date(p.signed_up)) / 60000));
    const [count, unit] = mins < 90 ? [mins, 'minute'] : mins < 2880 ? [Math.round(mins / 60), 'hour'] : [Math.round(mins / 1440), 'day'];
    return `${n(count)} ${unit}${count === 1 ? '' : 's'}`;
  }
  // Each row ends on how far they have got, and under it the latest of that.
  function stage(said, latest, { dot, warn } = {}) {
    const side = el('span', 'row-side row-stage'), top = el('span', 'stage' + (warn ? ' warn' : ''));
    if (dot) top.append(el('i', 'dot tone-' + dot));
    top.append(said);
    side.append(top);
    if (latest) side.append(el('span', 'stage-sub', latest.charAt(0).toUpperCase() + latest.slice(1)));
    return side;
  }
  function stageOf(p) {
    if (p.removed_at) return stage(REMOVED, `${onDay(p.removed_at)}${p.last_online ? ', last online ' + onDay(p.last_online) : ''}`, { warn: true });
    if (p.claimed) return stage(INSTALLED, p.last_online ? 'Last online ' + ago(p.last_online) : 'Never online', { dot: band(p.last_online) });
    const e = p.last_email, lost = e && ['failed', 'bounced', 'complained'].includes(e.state);
    const mail = e && ({ 'sign-up': 'Sign-up email', trial: 'Free trial email', reminder: 'Reminder' }[e.kind] || 'Email') + (lost ? " didn't arrive" : ` sent ${onDay(e.at)}`);
    return stage(p.on_phone ? WAITING : PARTWAY, p.chat ? `Chatted ${onDay(p.chat.last)}` : mail);
  }
  const gotTo = p => p.last_online || p.connected_at ? 'Used Closedhand' : p.setup && p.setup.finished ? 'Finished setup' : p.setup ? 'Stopped at ' + (p.setup.next || 'setup') : 'Never set up';
  function closedRow(p) {
    const main = el('span', 'row-main'), name = el('span', 'row-name', p.email || p.name || placeOf(p) || 'Somewhere unknown');
    main.append(name, el('span', 'row-sub', ['Signed up ' + onDay(p.signed_up), (p.email || p.name) && placeOf(p), gotTo(p), p.reason && `“${p.reason}”`].filter(Boolean).join(' · ')));
    return row('p' + p.id, [el('span', 'avatar', (p.email || p.name || '–').charAt(0).toUpperCase()), main, stage('Deleted their account', `${onDay(p.closed_at)}, after ${stayed(p)}`, { warn: true })], () => {
      const box = el('dl', 'person-details'), s = p.setup;
      const line = (label, value) => { if (value) box.append(el('dt', '', label), el('dd', '', value)); };
      line('Why', p.reason || "They didn't say");
      line('Name', p.name);
      line('Email', p.email);
      line('Personal URL', p.hostname);
      line('Where', placeOf(p));
      line('Got to', gotTo(p));
      line('Signed up', when(p.signed_up));
      line('Deleted', `${when(p.closed_at)}, after ${stayed(p)}`);
      line('Came from', p.source || 'Directly');
      line('Browser', p.device);
      if (s) {
        line('Computer', computerLine(s));
        line('Closedhand', s.version ? s.version + (s.desktop ? '' : ', Docker') : '');
        line('LLM', s.llm);
      }
      line('Last online', p.last_online && when(p.last_online));
      line('Uncensored LLM use', p.used_usd != null && `${usd(p.used_usd)} of ${usd(p.limit_usd)}`);
      line('Subscription', p.subscribed && 'Had one');
      fetch('/api/insights/closed/' + encodeURIComponent(p.id) + '/steps', { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject()))
        .then(d => box.after(stepList(d.steps)), () => line('Steps', "Couldn't be read"));
      return [box];
    });
  }
  function drawPeople() {
    const q = $('search').value.trim().toLowerCase();
    const found = everyone.filter(p => !q || [p.email, p.name, p.hostname, p.held_name, p.assistant_email, p.closed_at && placeOf(p), p.reason, ...(p.more_sign_ins || []).map(s => s.email)].some(v => v && v.toLowerCase().includes(q)));
    filter('people-filter', PEOPLE, found, peopleShown, key => { peopleShown = key; drawPeople(); });
    const shown = found.filter(PEOPLE.find(f => f[0] === peopleShown)[2]);
    const rows = shown.map(p => {
      if (p.closed_at) return closedRow(p);
      const main = el('span', 'row-main'), name = el('span', 'row-name', p.email || (p.provider === 'anonymous' ? 'Account number' : '(no email given)'));
      if (p.you) name.append(el('span', 'chip', 'You'));
      if (!p.email_verified && p.provider !== 'anonymous') name.append(el('span', 'chip warn', 'Email unverified'));
      if (p.hostname && p.state !== 'active') name.append(el('span', 'chip warn', p.state));
      main.append(name, el('span', 'row-sub', [`Signed up ${onDay(p.signed_up)}${p.signed_up_on ? ' on ' + p.signed_up_on : ''}`, countryName((visitsOf(p)[0] || {}).country), plan(p)].filter(Boolean).join(' · ')));
      return row('p' + p.id, [el('span', 'avatar', (p.email || '#').charAt(0).toUpperCase()), main, stageOf(p)], () => details(p));
    });
    $('people-list').replaceChildren(...(rows.length ? rows : [el('li', 'empty', q ? 'Nobody matches that.' : 'Nobody yet.')]));
    foldList(rows, { name: 'people-' + peopleShown + q });
  }
  $('search').addEventListener('input', drawPeople);

  // Every email closedhand.com sent, by who it went to (lib/emails.js), and
  // writing to the people shown. Someone who deleted their account stays in
  // the list, marked, and like anyone who unsubscribed or whose address
  // doesn't work, can't be written to.
  let mail = null, mailShown = 'all', writing = null;
  const KIND = { 'sign-up': 'Sign-up email', trial: 'Free trial email', reminder: 'Reminder to set up', welcome: 'Welcome after setup', 'new-year': 'New Year thank you' };
  const BECAME = { sending: 'Sending', sent: 'Sent', delivered: 'Arrived', waiting: 'Waiting to go', failed: "Didn't arrive", bounced: "Address doesn't work", complained: 'Reported as spam', 'left-out': 'Not sent' };
  const named = e => e.subject || KIND[e.kind] || 'Email';
  let tongues = null;
  try { tongues = new Intl.DisplayNames(['en-GB'], { type: 'language' }); } catch (_) {}
  function tongue(lang) {
    try {
      const l = new Intl.Locale(lang).maximize(), code = l.language === 'zh' ? 'zh-' + l.script : l.language;
      return (tongues && tongues.of(code)) || code;
    } catch (_) { return null; }
  }
  const plural = (count, one, many = one + 's') => `${n(count)} ${count === 1 ? one : many}`;
  function addressees() {
    const by = new Map(), known = new Map(mail.people.map(p => [p.id, p])), ids = new Set(everyone.map(p => p.id));
    for (const e of mail.sent) by.set(e.owner_id, [...(by.get(e.owner_id) || []), e]);
    // An account let go unused left only its emails.
    const gone = [...by].filter(([id]) => !ids.has(id)).map(([id, list]) => ({ id, email: list[0].to_email, closed_at: true }));
    return [...everyone.filter(p => p.email), ...gone].map(p => {
      const k = known.get(p.id) || {}, sent = by.get(p.id) || [];
      return { p, sent, off: !!k.off || sent.some(e => e.off), ok: !!k.ok && !p.closed_at && !p.you, bad: (sent.find(e => ['bounced', 'complained'].includes(e.state)) || {}).state,
        country: countryName(k.country || p.country), lang: k.lang ? tongue(k.lang) : null };
    }).sort((a, b) => new Date((b.sent[0] || {}).sent_at || 0) - new Date((a.sent[0] || {}).sent_at || 0));
  }
  const MAILED = [...PEOPLE.map(([key, label, test]) => [key, label, a => test(a.p)]), ['off', 'Unsubscribed', a => a.off], ['bad', "Doesn't arrive", a => !!a.bad]];
  function pick(id, all, values) {
    const box = $(id), chosen = box.value, list = [...new Set(values.filter(Boolean))].sort();
    box.replaceChildren(...['', ...list].map(v => { const o = el('option', '', v || all); o.value = v; return o; }));
    box.value = list.includes(chosen) ? chosen : '';
    box.hidden = list.length < 2;
    return box.value;
  }
  function drawEmails() {
    if (!mail) return;
    const q = $('email-search').value.trim().toLowerCase(), all = addressees();
    const country = pick('email-country', 'Every country', all.map(a => a.country)), lang = pick('email-lang', 'Every language', all.map(a => a.lang));
    const found = all.filter(a => (!country || a.country === country) && (!lang || a.lang === lang)
      && (!q || [a.p.email, a.p.name, a.p.hostname, a.p.held_name, ...a.sent.map(named)].some(v => v && v.toLowerCase().includes(q))));
    filter('email-filter', MAILED, found, mailShown, key => { mailShown = key; drawEmails(); });
    const group = MAILED.find(f => f[0] === mailShown), shown = found.filter(group[2]), can = shown.filter(a => a.ok);
    const rows = shown.map(a => {
      const { p, sent } = a, main = el('span', 'row-main'), name = el('span', 'row-name', p.email), last = sent[0];
      if (p.you) name.append(el('span', 'chip', 'You'));
      if (p.closed_at) name.append(el('span', 'pill warn', 'Deleted their account'));
      if (a.off) name.append(el('span', 'pill', 'Unsubscribed'));
      if (a.bad) name.append(el('span', 'pill warn', BECAME[a.bad]));
      main.append(name, el('span', 'row-sub', [p.closed_at ? null : p.claimed ? INSTALLED : p.on_phone ? WAITING : PARTWAY, a.country, a.lang, p.closed_at ? null : plan(p)].filter(Boolean).join(' · ')));
      return row('e' + p.id, [el('span', 'avatar', p.email.charAt(0).toUpperCase()), main, el('span', 'row-side', last ? `${plural(sent.length, 'email')}, last ${shortDay(last.sent_at)}` : 'None sent')], () => {
        if (!sent.length) return [el('p', 'ins-note', 'Nothing sent yet, or sent before this list began.')];
        const list = el('ol', 'visit-steps mail-steps');
        list.append(...sent.map(e => { const li = el('li'); li.append(el('time', '', when(e.sent_at)), el('span', 'mail-what', named(e)), el('span', 'mail-state' + (['failed', 'bounced', 'complained'].includes(e.state) ? ' warn' : e.state === 'delivered' ? ' good' : ''), BECAME[e.state] || e.state)); return li; }));
        return [list];
      });
    });
    $('email-list').replaceChildren(...(rows.length ? rows : [el('li', 'empty', 'Nobody matches that.')]));
    foldList(rows, { name: 'emails-' + mailShown + country + lang + q });
    const write = $('email-write');
    write.disabled = !can.length || !mail.ready;
    write.textContent = can.length ? `Write to ${plural(can.length, 'person', 'people')}` : 'Nobody here to write to';
    write.onclick = () => startWriting(can, shown, [group[1], country, lang].filter(Boolean).join(', '));
    $('news-section').hidden = !mail.news.length;
    const news = mail.news.map(x => {
      const main = el('span', 'row-main'), name = el('span', 'row-name', x.subject);
      if (x.waiting) name.append(el('span', 'pill', `${n(x.waiting)} still to go`));
      if (x.failed) name.append(el('span', 'pill warn', `${n(x.failed)} didn't arrive`));
      main.append(name, el('span', 'row-sub', [plural(x.people, 'person', 'people'), x.sent_to, x.arrived && `${n(x.arrived)} arrived`].filter(Boolean).join(' · ')));
      return row('n' + x.id, [main, el('span', 'row-side', shortDay(x.created_at))], () => [el('p', 'wrote', x.message)]);
    });
    $('news-list').replaceChildren(...news);
    foldList(news, { name: 'news' });
  }
  async function loadEmails() {
    try {
      const response = await fetch('/api/insights/emails', { cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      mail = await response.json();
      drawEmails();
      // While a group is still being sent to, its counts move.
      if (mail.news.some(x => x.waiting)) setTimeout(loadEmails, 3000);
    } catch (_) { if (!mail) $('email-list').replaceChildren(el('li', 'empty', 'Could not load the emails. Reload to try again.')); }
  }
  for (const id of ['email-search', 'email-country', 'email-lang']) $(id).addEventListener('input', drawEmails);

  // Writing to them: who it goes to can be thinned out by name, and nothing is
  // sent before a second press that says how many it goes to.
  const DRAFT = 'ch-news-draft';
  const say = (text, tone) => { $('write-said').textContent = text; $('write-said').className = 'write-said' + (tone ? ' ' + tone : ''); };
  function startWriting(people, shown, who) {
    writing = { id: crypto.randomUUID(), people, ids: new Set(people.map(a => a.p.id)), who };
    const out = shown.filter(a => !a.ok), why = [['deleted their account', a => a.p.closed_at], ['unsubscribed', a => a.off && !a.p.closed_at], ["can't be reached", a => a.bad && !a.off && !a.p.closed_at], ['you', a => a.p.you && !a.off && !a.bad]]
      .map(([said, test]) => [said, out.filter(test).length]).filter(x => x[1]).map(([said, count]) => (said === 'you' ? 'you' : `${n(count)} who ${said}`));
    $('write-people').replaceChildren(...people.map(a => {
      const li = el('li'), label = el('label'), box = el('input');
      box.type = 'checkbox'; box.checked = true;
      box.addEventListener('change', () => { writing.ids[box.checked ? 'add' : 'delete'](a.p.id); counted(why); });
      label.append(box, a.p.email); li.append(label);
      return li;
    }));
    counted(why);
    try { const kept = JSON.parse(localStorage.getItem(DRAFT) || '{}'); $('write-subject').value = $('write-subject').value || kept.subject || ''; $('write-message').value = $('write-message').value || kept.message || ''; } catch (_) {}
    $('write').hidden = false; $('write-preview').hidden = true; sure(false); say('');
    $('write').scrollIntoView({ block: 'nearest' });
    $('write-subject').focus({ preventScroll: true });
  }
  function counted(why) {
    const count = writing.ids.size, them = plural(count, 'person', 'people');
    $('write-title').textContent = `Write to ${them}`;
    $('write-who').textContent = `${writing.who}${why.length ? `. Left out: ${why.join(', ')}` : ''}`;
    $('write-send').textContent = `Send to ${them}`;
    $('write-ask').textContent = `Send this to ${them} now? It can't be taken back.`;
    $('write-send').disabled = !count;
    sure(false);
  }
  function sure(on) { $('write-sure').hidden = !on; $('write-do').hidden = on; }
  async function ask(what, more) {
    const response = await fetch('/api/insights/emails/' + what, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subject: $('write-subject').value, message: $('write-message').value, ...more }) });
    const d = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(d.error || "That didn't work. Try again.");
    return d;
  }
  const press = (id, doing, fn) => $(id).addEventListener('click', async () => {
    const buttons = [...$('write').querySelectorAll('.write-do button')];
    buttons.forEach(b => { b.disabled = true; }); say(doing);
    try { await fn(); } catch (e) { say(e.message, 'warn'); }
    buttons.forEach(b => { b.disabled = b.id === 'write-send' && !writing.ids.size; });
  });
  const look = async () => { const d = await ask('preview'); $('write-preview').srcdoc = d.html; $('write-preview').hidden = false; };
  press('write-look', '', look);
  press('write-test', 'Sending you a test…', async () => say(`Test sent to ${(await ask('test')).to}.`));
  press('write-send', '', async () => { await look(); sure(true); });
  press('write-yes', 'Sending…', async () => {
    const d = await ask('send', { id: writing.id, ids: [...writing.ids], who: writing.who });
    $('write-subject').value = $('write-message').value = '';
    localStorage.removeItem(DRAFT);
    $('write-preview').hidden = true; sure(false); writing.id = crypto.randomUUID();
    say(d.people == null ? 'Already sent.' : `On its way to ${plural(d.people, 'person', 'people')}.`, 'good');
    loadEmails();
  });
  $('write-no').addEventListener('click', () => sure(false));
  $('write-close').addEventListener('click', () => { $('write').hidden = true; });
  for (const id of ['write-subject', 'write-message']) $(id).addEventListener('input', () => {
    sure(false); $('write-preview').hidden = true;
    try { localStorage.setItem(DRAFT, JSON.stringify({ subject: $('write-subject').value, message: $('write-message').value })); } catch (_) {}
  });

  // Where the report was sent from.
  const PLATFORMS = { web: 'web chat', dashboard: 'dashboard', telegram: 'Telegram', whatsapp_linked: 'WhatsApp', email: 'email', own_email: 'email' };
  // Words someone wrote, whole: a long one shows its first lines, then the rest.
  function wrote(text) {
    const p = el('p', 'wrote', text);
    if (String(text).length < 320) return [p];
    const more = el('button', 'quiet-link', 'Show all');
    more.type = 'button';
    p.classList.add('cut');
    more.addEventListener('click', () => { more.textContent = p.classList.toggle('cut') ? 'Show all' : 'Show less'; });
    return [p, more];
  }
  function note(head, text) {
    const li = el('li', 'note'), line = el('p', 'note-head');
    line.append(...head);
    li.append(line, ...wrote(text));
    return li;
  }
  function fill(id, rows, none) {
    $(id).replaceChildren(...(rows.length ? rows : [el('li', 'empty', none)]));
    foldList(rows, { name: id });
  }
  function drawReports(d) {
    $('reports-title').textContent = d.bugs.open ? `Bug reports (${n(d.bugs.open)} open)` : 'Bug reports';
    fill('reports', (d.reports || []).map(r => note([
      el('span', 'pill ' + (r.status === 'open' ? 'warn' : r.status === 'resolved' ? 'good' : ''), r.status.charAt(0).toUpperCase() + r.status.slice(1)),
      el('span', 'note-when', [day(r.created_at), r.platform && (PLATFORMS[r.platform] || r.platform), r.app_version, r.resolved_at && 'resolved ' + day(r.resolved_at)].filter(Boolean).join(' · ')),
    ], r.comment || '(no comment)')), 'None yet.');
  }

  // Messages from the site, quoted as sent with the email to reply to, and
  // the maintainer notices closedhand.com sent lately.
  function drawMessages(d) {
    const list = d.messages || [];
    $('messages-title').textContent = list.length ? `Messages (${n(list.length)})` : 'Messages';
    fill('messages', list.map(m => {
      const who = el('span', 'note-who', m.reply_to || 'No email left');
      return note([who, el('span', 'note-when', [when(m.created_at), m.page].filter(Boolean).join(' · '))], m.message);
    }), 'None waiting.');
    fill('notices', (d.notices || []).map(x => note([el('span', 'note-when', when(x.created_at))], x.text)), 'None in the last 14 days.');
    const waiting = list.length + (d.bugs.open || 0);
    $('inbox-count').hidden = !waiting;
    $('inbox-count').textContent = n(waiting);
  }

  // Each visitor lately: where they are, their device and where they came
  // from, what they reached (download, sign-up), then every step in order.
  const STEP = { page: 'Opened', click: 'Pressed', leave: 'Left', install: 'Fetched the install command',
    ask: 'Asked the question box', message: 'Sent a message', 'signin-start': 'Started signing in', signin: 'Signed in', signup: 'Claimed a personal URL in setup', 'phone-signup': 'Signed up', setup: 'Setup', removed: 'Uninstalled Closedhand from their PC', deleted: 'Deleted their Closedhand account' };
  const clock = v => new Date(v).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  let regions = null;
  try { regions = new Intl.DisplayNames(['en-GB'], { type: 'region' }); } catch (_) {}
  const countryName = c => (c === 'T1' ? 'Tor' : c === 'XX' || !c ? null : (regions && regions.of(c)) || c);
  // How far they got: signed up, or where setup or the download left them.
  function outcome(v) {
    const kinds = new Set(v.steps.map(s => s.kind)), s = v.setup;
    if (kinds.has('deleted')) return ['left', 'Deleted their account', 'warn'];
    if (s && s.removed_at) return ['removed', REMOVED, 'warn'];
    if (kinds.has('signup')) return ['signed', INSTALLED, 'good'];
    if (s && !s.finished) return ['stopped', s.next ? 'Stopped at ' + s.next : 'In setup', 'warn'];
    if (kinds.has('phone-signup')) return ['stopped', 'Signed up, not installed yet', 'warn'];
    if (kinds.has('download')) return ['stopped', 'Downloaded, no sign-up', 'warn'];
    // The other way in: a command to copy, so no download.
    if (v.steps.some(x => x.kind === 'install' || (x.kind === 'click' && /Docker|^Copy$/.test(x.detail || '')))) return ['stopped', 'Looked at Docker, no sign-up', 'warn'];
    return ['looked', '', ''];
  }
  const VISITS = [['all', 'Everyone', () => true], ['signed', INSTALLED, v => outcome(v)[0] === 'signed'], ['stopped', 'Got part of the way', v => outcome(v)[0] === 'stopped'], ['removed', REMOVED, v => outcome(v)[0] === 'removed'], ['left', 'Deleted their account', v => outcome(v)[0] === 'left'], ['looked', 'Only looked', v => outcome(v)[0] === 'looked']];
  let visitsShown = 'all', visitors = [];
  function shortWhen(v) {
    const then = new Date(v), today = new Date();
    const back = Math.round((new Date(today.toDateString()) - new Date(then.toDateString())) / 86400000);
    return (back === 0 ? 'Today' : back === 1 ? 'Yesterday' : then.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })) + ' ' + clock(v);
  }
  function visitDetails(v) {
    const s = v.setup, box = el('dl', 'person-details');
    const line = (label, value) => { if (value) box.append(el('dt', '', label), el('dd', '', value)); };
    line('Name', s && s.name);
    line('Email', v.email || (s && s.email));
    line('Personal URL', v.hostname);
    const browser = v.steps.find(x => x.kind === 'arrive' && x.detail);
    line('Browser', [v.device, browser && browser.detail].filter(Boolean).join(', '));
    if (s) {
      line('Computer', computerLine(s));
      line('Closedhand', s.version ? s.version + (s.desktop ? '' : ', Docker') : '');
      line('LLM', s.llm);
    }
    const steps = stepList(v.steps);
    return box.childNodes.length ? [box, steps] : [steps];
  }
  function stepList(list) {
    const steps = el('ol', 'visit-steps');
    let lastDay = '';
    for (const x of list) {
      if (x.kind === 'arrive') continue;
      const dayText = day(x.at), li = el('li');
      li.append(el('time', null, (dayText !== lastDay && lastDay ? dayText + ' ' : '') + clock(x.at)));
      lastDay = dayText;
      const joint = x.kind === 'leave' ? ' after ' : x.kind === 'click' ? ' ' : ' - ';
      li.append([x.kind === 'download' ? `Downloaded the ${x.path === '/download/windows' ? 'Windows' : 'Mac'} app` : x.kind === 'ask' && x.path === '/chat' ? 'Chatted' : STEP[x.kind] || x.kind, x.kind === 'page' || x.kind === 'leave' ? x.path : null].filter(Boolean).join(' ') + (x.detail ? joint + x.detail : ''));
      steps.append(li);
    }
    return steps;
  }
  function drawVisitorList() {
    filter('visit-filter', VISITS, visitors, visitsShown, key => { visitsShown = key; drawVisitorList(); });
    const rows = visitors.filter(VISITS.find(f => f[0] === visitsShown)[2]).map(v => {
      const [, said, tone] = outcome(v), steps = v.steps.filter(x => x.kind !== 'arrive').length;
      const main = el('span', 'row-main'), who = v.email || (v.setup && (v.setup.email || v.setup.name));
      const place = placeOf(v) || 'Somewhere unknown';
      const name = el('span', 'row-name', who || place);
      if (said) name.append(el('span', 'pill ' + tone, said));
      main.append(name, el('span', 'row-sub', [who ? place : null, v.device, v.source ? 'from ' + v.source : 'came directly', `${n(steps)} ${steps === 1 ? 'step' : 'steps'}`].filter(Boolean).join(' · ')));
      return row('v' + v.first + (v.source || '') + v.steps.length, [main, el('span', 'row-side', shortWhen(v.first))], () => visitDetails(v));
    });
    $('visitor-list').replaceChildren(...(rows.length ? rows : [el('li', 'empty', 'Nobody yet. Visitors appear here as they arrive.')]));
    foldList(rows, { name: 'visitors-' + visitsShown });
  }
  function drawVisitors(d) {
    // A visitor whose browser never ran the page is almost always a program:
    // counted, not listed (lib/visits.js recent).
    visitors = d.visitors?.people || [];
    const bots = d.visitors?.automated || 0, g = d.github, mac = g ? g.macTotal : 0, windows = d.installs.windows, installs = d.installs.total;
    const did = k => visitors.filter(v => v.steps.some(s => s.kind === k)).length;
    // The home page's question box, over the last 7 days: how many visitors
    // asked, and how many of them went on to the download.
    const asks = d.asks || [], sum = k => asks.reduce((t, a) => t + (a[k] || 0), 0), askers = sum('askers');
    $('visit-tiles').replaceChildren(...[
      tile({ label: 'Visitors in 14 days', value: n(visitors.length), sub: `${n(did('download'))} downloaded Closedhand (${pct(did('download'), visitors.length)}%), ${n(did('signup'))} set up on a computer, ${n(visitors.filter(v => !v.steps.some(s => s.kind === 'signup') && v.steps.some(s => s.kind === 'phone-signup')).length)} signed up and not installed it yet.` }),
      askers && tile({ label: 'Asked on the home page', value: n(askers), chip: asks[0] && asks[0].askers ? `${n(asks[0].askers)} today` : '',
        sub: `${n(sum('asks'))} ${sum('asks') === 1 ? 'question' : 'questions'} in 7 days. ${n(sum('went'))} went on to the download, ${n(sum('capped'))} used all their questions.` }),
      tile({ label: 'Downloads, all time', value: n(mac + windows + installs),
        bar: split([['Mac app', mac, 'tone-a'], ['Windows app', windows, 'tone-b'], ['Install command', installs, 'tone-quiet']]),
        sub: g ? `${n(mac)} Mac app, ${n(windows)} Windows app, ${n(installs)} install command` : `${n(windows)} Windows app, ${n(installs)} install command. GitHub didn't answer.` }),
      tile({ label: 'GitHub stars', value: g ? n(g.stars) : 'n/a', sub: g ? `${n(g.forks)} ${g.forks === 1 ? 'fork' : 'forks'}` : "GitHub didn't answer" }),
    ].filter(Boolean));
    $('visitors-left-out').textContent = bots ? `${n(bots)} more opened a page without running it, or in a browser with no screen: most likely programs, so left out.` : '';
    drawVisitorList();
  }

  // One tab at a time, named in the address so a reload stays on it.
  const TABS = [...document.querySelectorAll('.ins-tabs [role=tab]')];
  function show(name, focus) {
    if (!TABS.some(t => t.dataset.tab === name)) name = 'overview';
    for (const t of TABS) {
      const on = t.dataset.tab === name;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.dataset.tab).hidden = !on;
      if (on && focus) t.focus({ preventScroll: true });
      if (on) t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    history.replaceState(null, '', location.pathname + location.search + (name === 'overview' ? '' : '#' + name));
  }
  TABS.forEach((t, i) => {
    t.addEventListener('click', () => { show(t.dataset.tab); scrollTo({ top: 0 }); });
    t.addEventListener('keydown', e => {
      const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (by) show(TABS[(i + by + TABS.length) % TABS.length].dataset.tab, true);
    });
  });

  function draw(d) {
    drawNeeds(d.needs || []);
    drawMoney(d);
    drawLlm(d);
    drawRunning(d);
    drawTiles(d);
    drawFunnel(d);
    drawVisitors(d);
    drawWeeks(d.weeks || []);
    drawGrid(d.urls);
    everyone = [...(d.people || []), ...(d.closed || [])].sort((a, b) => new Date(b.signed_up) - new Date(a.signed_up));
    // Opened from a notice (?find=their personal URL): that person, open.
    const find = new URLSearchParams(location.search).get('find');
    if (find && !drawPeople.found) {
      drawPeople.found = true;
      $('search').value = find;
      const match = everyone.filter(p => [p.email, p.hostname].some(v => v && v.toLowerCase() === find.toLowerCase()));
      if (match.length === 1) opened.add('p' + match[0].id);
      show('people');
    }
    drawPeople();
    drawEmails();
    drawReports(d);
    drawMessages(d);
    $('updated').textContent = 'Only you can open this page. Updated ' +
      new Date(d.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + '.';
  }
  async function load() {
    try {
      const response = await fetch('/api/insights', { cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      draw(await response.json());
      $('status').textContent = '';
    } catch (_) { $('status').textContent = 'Could not load the numbers. Reload to try again.'; }
  }
  // Possible misuse: shown only when there is something to report.
  async function loadMisuse() {
    try {
      const response = await fetch('/api/insights/misuse', { cache: 'no-store' });
      if (!response.ok) return;
      const d = await response.json();
      if (!d.signs || !d.signs.length) return;
      $('misuse-summary').textContent = d.summary || "Closedhand couldn't write a summary just now. The signs it found are below.";
      $('misuse-signs').replaceChildren(...d.signs.map((text, i) => {
        const li = el('li', 'misuse-sign', text);
        if (d.mine && d.mine[i]) li.append(' ', el('span', 'chip', 'You'));
        return li;
      }));
      $('misuse').hidden = false;
    } catch (_) { /* nothing shown */ }
  }
  show(location.hash.slice(1));
  addEventListener('hashchange', () => show(location.hash.slice(1)));
  load();
  loadEmails();
  loadMisuse();
})();
