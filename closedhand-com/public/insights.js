// The insights page (lib/insights.js), drawn from /api/insights, in five tabs:
// Overview (what needs you first, lib/needs.js, then how it is going and what
// Closedhand runs on), People (everyone with an account), Visitors (each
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
    const days = Math.floor(s / 86400);
    return days === 1 ? 'yesterday' : days + ' days ago';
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
    const how = y.maintainer ? "as Closedhand's creator" : y.running ? 'free days' : (y.plus && y.plus.active) ? 'subscribed' : '';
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
    run('Mac build', runs.mac, 'Built from');
    line('Mac app', latest ? latest.version : "Can't tell", '', latest ? `Released ${day(latest.at)}, ${n(latest.downloads)} downloads of it.` : "GitHub didn't answer.");
    $('running').replaceChildren(...out);
  }

  function drawTiles(d) {
    // Everyone else's numbers, with the maintainer's beside them; the limit on
    // personal URLs counts both.
    const a = d.accounts, u = d.urls;
    const ya = a.you || {}, yu = u.you || {}, taken = (u.used || 0) + (yu.used || 0), full = u.limit > 0 && taken / u.limit >= 0.8;
    $('tiles').replaceChildren(
      tile({ label: 'Closedhand accounts', value: n(a.total), chip: a.week ? `+${n(a.week)} this week` : '', you: ya.total ? n(ya.total) : '',
        bar: split([['Google', a.google, 'tone-a'], ['Microsoft', a.microsoft, 'tone-b'], ['Account number', a.anonymous, 'tone-quiet']]),
        sub: `${n(a.google)} Google, ${n(a.microsoft)} Microsoft, ${n(a.anonymous)} account number, not counting yours` }),
      tile({ label: 'Personal URLs taken', value: n(u.used), you: yu.used ? n(yu.used) : '', bar: meter(taken, u.limit, full ? 'tone-warn' : 'tone-b'),
        sub: `${n(taken)} of ${n(u.limit)} with yours. Past ${n(u.limit)} nobody new can claim one.`, tone: full ? 'warn' : '' }),
      tile({ label: 'Online today', value: n(u.day), you: yu.day ? n(yu.day) : '', bar: meter(u.day, u.working, 'tone-today'),
        sub: `of ${n(u.working)} personal ${u.working === 1 ? 'URL' : 'URLs'} working, not counting yours` }),
      tile({ label: 'Closedhand email', value: n(d.email.accounts), you: d.email.you && d.email.you.accounts ? n(d.email.you.accounts) : '',
        sub: `${d.email.accounts === 1 ? 'address' : 'addresses'} on, ${n(d.email.sent)} sent and ${n(d.email.received)} received this month` +
          (d.email.you && (d.email.you.sent || d.email.you.received) ? `, not counting your ${n(d.email.you.sent)} sent and ${n(d.email.you.received)} received` : '') }),
    );
  }

  function drawFunnel(d) {
    const g = d.github, downloads = (g ? g.macTotal : 0) + d.installs.total;
    const steps = [
      ['Downloads', downloads, 'downloads', 'Mac app and install command together'],
      ['Closedhand accounts', d.accounts.total, 'accounts', 'Signed in on closedhand.com, not counting yours'],
      ['Personal URLs working', d.urls.working, 'working URLs', 'Claimed and connected'],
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
    ['accounts', 'New accounts', 'tone-new'],
    ['claimed', 'Personal URLs claimed', 'tone-today'],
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
    if (!p.plus_status) return 'None';
    return `${p.plus_status}` + (p.plus_every > 1 ? `, every ${p.plus_every} months` : '') + (p.plus_since ? ` since ${when(p.plus_since)}` : '') +
      (p.plus_until ? `, ${p.plus_cancels ? 'ends' : 'renews'} ${when(p.plus_until)}` : '') +
      (p.plus_extended ? ', carried on past fair use this month' : '');
  }
  function details(p) {
    const box = el('dl', 'person-details');
    const row = (label, value) => { const dd = el('dd'); dd.append(...[].concat(value)); box.append(el('dt', '', label), dd); return dd; };
    const link = (host, rest) => { const a = el('a', '', host); a.href = 'https://' + host; a.rel = 'noopener noreferrer'; a.target = '_blank'; return [a, rest]; };
    const signIns = p.provider === 'anonymous' ? ['Account number, no email'] : [`${p.provider === 'microsoft' ? 'Microsoft' : 'Google'} ${p.email || '(no email given)'}${p.email_verified ? '' : ' (unverified)'}`]
      .concat((p.more_sign_ins || []).map(s => `${s.provider === 'microsoft' ? 'Microsoft' : 'Google'} ${s.email || '(no email given)'}`));
    row('Signs in with', signIns.join(', '));
    row('Signed up', when(p.signed_up));
    row('Personal URL', p.hostname ? link(p.hostname, ` (${p.state})${p.claimed ? `, claimed ${when(p.claimed)}` : ''}`) : p.held_name ? `Name held: ${p.held_name}` : 'None');
    if (p.hostname) row('Last online', p.last_online ? `${when(p.last_online)} (${ago(p.last_online)})` : 'Never');
    if (p.renames) row('Renamed', `${n(p.renames)} ${p.renames === 1 ? 'time' : 'times'}`);
    row('Closedhand email', p.assistant_email ? `${p.assistant_email}: ${n(p.email_sent)} sent, ${n(p.email_received)} received this month` : 'Off');
    row('Free 7 days', firstMonth(p));
    row('Subscription', plusLine(p));
    const pays = paying(p);
    if (p.first_month_usd != null || p.plus_status || pays) {
      const used = row('Uncensored LLM use', `Reading from ${provider}…`);
      const readUse = () => fetch('/api/insights/person/' + encodeURIComponent(p.id), { cache: 'no-store' })
        .then(r => (r.ok ? r.json() : Promise.reject()))
        .then(d => { used.textContent = d.usage ? `${usd(d.usage.used)} of ${usd(d.usage.limit)} (${pct(d.usage.used, d.usage.limit)}%)` : `No key at ${provider}`; })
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
  const PEOPLE = [['all', 'Everyone', () => true], ['online', 'Online this week', p => ['today', 'week'].includes(band(p.last_online))], ['paying', 'Paying', paying],
    ['free', 'Free days', onFreeDays], ['none', 'No personal URL', p => !p.hostname]];
  function plan(p) {
    if (p.maintainer) return "Uncensored LLM free as Closedhand's creator";
    if (p.ahead_until) return 'Paid ahead to ' + day(p.ahead_until);
    if (p.plus_status) return { active: 'Subscribed', trialing: 'Subscribed, first days free', past_due: 'Payment late' }[p.plus_status] || 'Subscription ' + p.plus_status;
    return onFreeDays(p) ? 'Free days to ' + new Date(p.first_month_until).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '';
  }
  function drawPeople() {
    const q = $('search').value.trim().toLowerCase();
    const found = everyone.filter(p => !q || [p.email, p.hostname, p.held_name, p.assistant_email, ...(p.more_sign_ins || []).map(s => s.email)].some(v => v && v.toLowerCase().includes(q)));
    filter('people-filter', PEOPLE, found, peopleShown, key => { peopleShown = key; drawPeople(); });
    const shown = found.filter(PEOPLE.find(f => f[0] === peopleShown)[2]);
    const rows = shown.map(p => {
      const main = el('span', 'row-main'), name = el('span', 'row-name', p.email || (p.provider === 'anonymous' ? 'Account number' : '(no email given)'));
      if (p.you) name.append(el('span', 'chip', 'You'));
      if (!p.email_verified && p.provider !== 'anonymous') name.append(el('span', 'chip warn', 'Email unverified'));
      if (p.hostname && p.state !== 'active') name.append(el('span', 'chip warn', p.state));
      main.append(name, el('span', 'row-sub', [p.hostname || (p.held_name ? `Name held: ${p.held_name}` : 'No personal URL'), plan(p)].filter(Boolean).join(' · ')));
      const seen = el('span', 'row-side');
      if (p.hostname) seen.append(el('i', 'dot tone-' + band(p.last_online)), p.last_online ? 'Online ' + ago(p.last_online) : 'Never online');
      else seen.append('Signed up ' + day(p.signed_up));
      return row('p' + p.id, [el('span', 'avatar', (p.email || '#').charAt(0).toUpperCase()), main, seen], () => details(p));
    });
    $('people-list').replaceChildren(...(rows.length ? rows : [el('li', 'empty', q ? 'Nobody matches that.' : 'Nobody yet.')]));
    foldList(rows, { name: 'people-' + peopleShown + q });
  }
  $('search').addEventListener('input', drawPeople);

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
  const STEP = { page: 'Opened', click: 'Pressed', leave: 'Left', download: 'Downloaded the Mac app', install: 'Fetched the install command',
    ask: 'Asked the question box', message: 'Sent a message', 'signin-start': 'Started signing in', signin: 'Signed in', signup: 'Signed up', 'phone-signup': 'Signed up on a phone', setup: 'Setup' };
  const clock = v => new Date(v).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  let regions = null;
  try { regions = new Intl.DisplayNames(['en-GB'], { type: 'region' }); } catch (_) {}
  const countryName = c => (c === 'T1' ? 'Tor' : c === 'XX' || !c ? null : (regions && regions.of(c)) || c);
  // How far they got: signed up, or where setup or the download left them.
  function outcome(v) {
    const kinds = new Set(v.steps.map(s => s.kind)), s = v.setup;
    if (kinds.has('signup')) return ['signed', 'Signed up', 'good'];
    if (s && !s.finished) return ['stopped', s.next ? 'Stopped at ' + s.next : 'In setup', 'warn'];
    if (kinds.has('phone-signup')) return ['stopped', 'Signed up on a phone, not on a computer yet', 'warn'];
    if (kinds.has('download')) return ['stopped', 'Downloaded, no sign-up', 'warn'];
    // The way in for anyone not on a Mac: a command to copy, so no download.
    if (v.steps.some(x => x.kind === 'install' || (x.kind === 'click' && /Docker|^Copy$/.test(x.detail || '')))) return ['stopped', 'Looked at Docker, no sign-up', 'warn'];
    return ['looked', '', ''];
  }
  const VISITS = [['all', 'Everyone', () => true], ['signed', 'Signed up', v => outcome(v)[0] === 'signed'], ['stopped', 'Got part of the way', v => outcome(v)[0] === 'stopped'], ['looked', 'Only looked', v => outcome(v)[0] === 'looked']];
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
      const c = s.computer || {};
      line('Computer', [c.model || c.kind, c.chip, c.memoryGb ? c.memoryGb + ' GB' : null, c.os, c.freeDiskGb != null ? c.freeDiskGb + ' GB free' : null].filter(Boolean).join(', '));
      line('Closedhand', s.version ? s.version + (s.desktop ? '' : ', Docker') : '');
      line('LLM', s.llm);
    }
    const steps = el('ol', 'visit-steps');
    let lastDay = '';
    for (const x of v.steps) {
      if (x.kind === 'arrive') continue;
      const dayText = day(x.at), li = el('li');
      li.append(el('time', null, (dayText !== lastDay && lastDay ? dayText + ' ' : '') + clock(x.at)));
      lastDay = dayText;
      const joint = x.kind === 'leave' ? ' after ' : x.kind === 'click' ? ' ' : ' - ';
      li.append([STEP[x.kind] || x.kind, x.kind === 'page' || x.kind === 'leave' ? x.path : null].filter(Boolean).join(' ') + (x.detail ? joint + x.detail : ''));
      steps.append(li);
    }
    return box.childNodes.length ? [box, steps] : [steps];
  }
  function drawVisitorList() {
    filter('visit-filter', VISITS, visitors, visitsShown, key => { visitsShown = key; drawVisitorList(); });
    const rows = visitors.filter(VISITS.find(f => f[0] === visitsShown)[2]).map(v => {
      const [, said, tone] = outcome(v), steps = v.steps.filter(x => x.kind !== 'arrive').length;
      const main = el('span', 'row-main'), who = v.email || (v.setup && (v.setup.email || v.setup.name));
      const place = [v.area, countryName(v.country)].filter(Boolean).join(', ') || 'Somewhere unknown';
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
    const bots = d.visitors?.automated || 0, g = d.github, mac = g ? g.macTotal : 0, installs = d.installs.total;
    const did = k => visitors.filter(v => v.steps.some(s => s.kind === k)).length;
    // The home page's question box, over the last 7 days: how many visitors
    // asked, and how many of them went on to the download.
    const asks = d.asks || [], sum = k => asks.reduce((t, a) => t + (a[k] || 0), 0), askers = sum('askers');
    $('visit-tiles').replaceChildren(...[
      tile({ label: 'Visitors in 14 days', value: n(visitors.length), sub: `${n(did('download'))} downloaded the Mac app (${pct(did('download'), visitors.length)}%), ${n(did('signup'))} signed up.` }),
      askers && tile({ label: 'Asked on the home page', value: n(askers), chip: asks[0] && asks[0].askers ? `${n(asks[0].askers)} today` : '',
        sub: `${n(sum('asks'))} ${sum('asks') === 1 ? 'question' : 'questions'} in 7 days. ${n(sum('went'))} went on to the download, ${n(sum('capped'))} used all their questions.` }),
      tile({ label: 'Downloads, all time', value: n(mac + installs),
        bar: split([['Mac app', mac, 'tone-a'], ['Install command', installs, 'tone-b']]),
        sub: g ? `${n(mac)} Mac app, ${n(installs)} install command` : `${n(installs)} install command. GitHub didn't answer.` }),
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
    everyone = d.people || [];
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
  loadMisuse();
})();
