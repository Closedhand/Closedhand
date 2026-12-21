// The insights page (lib/insights.js), drawn from /api/insights: what needs
// you first (lib/needs.js), then money, the uncensored LLM, people, what
// Closedhand runs on and growth as tiles, the steps from download to daily
// use, a weekly chart, and a square for each personal URL closedhand.com can
// give out, each visitor's steps on the site. Then everyone, the bug reports,
// messages and notices lately.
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
      if (x.do) li.append(el('p', 'need-do', x.do));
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
    $('money').replaceChildren(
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
    const h = d.health || {}, runs = (d.github && d.github.runs) || {}, out = [];
    const b = h.backup;
    if (b) out.push(tile({ label: 'Backups', value: b.error ? 'n/a' : n(b.count), tone: b.error || !b.newest ? 'warn' : '',
      sub: b.error ? "Couldn't list them." : b.newest ? `Newest ${when(b.newest)} (${ago(b.newest)}).` : 'None yet.' }));
    const c = h.crypto;
    if (c) out.push(tile({ label: 'Crypto payments', value: c.error ? 'Unreachable' : c.behind.length ? 'Behind' : 'Followed', tone: c.error || c.behind.length ? 'warn' : 'good',
      sub: c.error ? "BTCPay didn't answer." : `USDT on ${c.networks.join(' and ')}${c.behind.length ? `; behind on ${c.behind.join(' and ')}` : ''}.` }));
    const run = (label, r, what) => tile({ label, value: !r ? 'n/a' : r.conclusion === 'success' ? 'Passed' : r.conclusion === 'skipped' ? 'Skipped' : ['cancelled', 'timed_out'].includes(r.conclusion) ? 'Stopped' : 'Failed',
      tone: !r ? '' : r.conclusion === 'success' || r.conclusion === 'skipped' ? 'good' : 'warn',
      sub: !r ? "GitHub didn't answer." : `${what} ${r.sha}, ${ago(r.at)}${r.running ? '. Another is running now.' : '.'}` });
    out.push(run('Checks', runs.checks, 'The latest push,'), run('Mac build', runs.mac, 'Built from'));
    $('running').replaceChildren(...out);
  }

  function drawTiles(d) {
    // Everyone else's numbers, with the maintainer's beside them; the limit on
    // personal URLs counts both.
    const a = d.accounts, u = d.urls, g = d.github, mac = g ? g.macTotal : 0, installs = d.installs.total, latest = g && g.macLatest;
    const ya = a.you || {}, yu = u.you || {}, taken = (u.used || 0) + (yu.used || 0), full = u.limit > 0 && taken / u.limit >= 0.8;
    $('tiles').replaceChildren(
      tile({ label: 'Closedhand accounts', value: n(a.total), chip: a.week ? `+${n(a.week)} this week` : '', you: ya.total ? n(ya.total) : '',
        bar: split([['Google', a.google, 'tone-a'], ['Microsoft', a.microsoft, 'tone-b'], ['Account number', a.anonymous, 'tone-quiet']]),
        sub: `${n(a.google)} Google, ${n(a.microsoft)} Microsoft, ${n(a.anonymous)} account number, not counting yours` }),
      tile({ label: 'Personal URLs taken', value: n(u.used), you: yu.used ? n(yu.used) : '', bar: meter(taken, u.limit, full ? 'tone-warn' : 'tone-b'),
        sub: `${n(taken)} of ${n(u.limit)} with yours. Past ${n(u.limit)} nobody new can claim one.`, tone: full ? 'warn' : '' }),
      tile({ label: 'Online today', value: n(u.day), you: yu.day ? n(yu.day) : '', bar: meter(u.day, u.working, 'tone-today'),
        sub: `of ${n(u.working)} personal ${u.working === 1 ? 'URL' : 'URLs'} working, not counting yours` }),
    );
    // Growth: how many come, and the app they get.
    $('more').replaceChildren(
      tile({ label: 'Downloads', value: n(mac + installs),
        bar: split([['Mac app', mac, 'tone-a'], ['Install command', installs, 'tone-b']]),
        sub: g ? `${n(mac)} Mac app, ${n(installs)} install command` : `${n(installs)} install command. GitHub didn't answer.` }),
      tile({ label: 'GitHub stars', value: g ? n(g.stars) : 'n/a', sub: g ? `${n(g.forks)} ${g.forks === 1 ? 'fork' : 'forks'}` : "GitHub didn't answer" }),
      tile({ label: 'Mac app', value: latest ? latest.version : 'n/a', sub: latest ? `Released ${day(latest.at)}, ${n(latest.downloads)} downloads of it.` : "GitHub didn't answer" }),
      tile({ label: 'Bug reports this week', value: n(d.bugs.week), sub: d.bugs.open ? `${n(d.bugs.open)} open, listed below` : 'None open' }),
    );
    // The home page's question box, over the last 7 days: how many visitors
    // asked, and how many of them went on to the download.
    const asks = d.asks || [], sum = k => asks.reduce((t, a) => t + (a[k] || 0), 0), askers = sum('askers');
    if (askers) $('more').append(tile({ label: 'Asked on the home page', value: n(askers), chip: asks[0] && asks[0].askers ? `${n(asks[0].askers)} today` : '',
      bar: meter(sum('went'), askers, 'tone-a'),
      sub: `${n(sum('asks'))} ${sum('asks') === 1 ? 'question' : 'questions'} in 7 days. ${n(sum('went'))} went on to the download, ${n(sum('capped'))} used all their questions.` }));
    $('tiles').append(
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
      col.append(bars, el('span', 'col-label', i === weeks.length - 1 ? 'This week' : weekOf(w.week)));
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
    const row = (label, value) => { box.append(el('dt', '', label), el('dd', '', value)); return box.lastChild; };
    const signIns = p.provider === 'anonymous' ? ['Account number, no email'] : [`${p.provider === 'microsoft' ? 'Microsoft' : 'Google'} ${p.email || '(no email given)'}${p.email_verified ? '' : ' (unverified)'}`]
      .concat((p.more_sign_ins || []).map(s => `${s.provider === 'microsoft' ? 'Microsoft' : 'Google'} ${s.email || '(no email given)'}`));
    row('Signs in with', signIns.join(', '));
    row('Signed up', when(p.signed_up));
    row('Personal URL', p.hostname ? `${p.hostname} (${p.state})${p.claimed ? `, claimed ${when(p.claimed)}` : ''}` : p.held_name ? `Name held: ${p.held_name}` : 'None');
    if (p.hostname) row('Last online', p.last_online ? `${when(p.last_online)} (${ago(p.last_online)})` : 'Never');
    if (p.renames) row('Renamed', `${n(p.renames)} ${p.renames === 1 ? 'time' : 'times'}`);
    row('Closedhand email', p.assistant_email ? `${p.assistant_email}: ${n(p.email_sent)} sent, ${n(p.email_received)} received this month` : 'Off');
    row('Free 7 days', firstMonth(p));
    row('Subscription', plusLine(p));
    const paying = ['active', 'trialing', 'past_due'].includes(p.plus_status) || (p.ahead_until && new Date(p.ahead_until) > Date.now());
    if (p.first_month_usd != null || p.plus_status || paying) {
      const used = row('Uncensored LLM use', `Reading from ${provider}…`);
      const readUse = () => fetch('/api/insights/person/' + encodeURIComponent(p.id), { cache: 'no-store' })
        .then(r => (r.ok ? r.json() : Promise.reject()))
        .then(d => { used.textContent = d.usage ? `${usd(d.usage.used)} of ${usd(d.usage.limit)} (${pct(d.usage.used, d.usage.limit)}%)` : `No key at ${provider}`; })
        .catch(() => { used.textContent = `${provider} didn't answer`; });
      readUse();
      // Someone paying can be given another month's fair use this month, once.
      if (paying && !p.maintainer) {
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

  let everyone = [];
  const open = new Set();
  function drawPeople() {
    const q = $('search').value.trim().toLowerCase();
    const shown = everyone.filter(p => !q || [p.email, p.hostname, p.held_name, p.assistant_email, ...(p.more_sign_ins || []).map(s => s.email)].some(v => v && v.toLowerCase().includes(q)));
    $('people-list').replaceChildren(...shown.map(p => {
      const li = el('li', 'person');
      li.append(el('span', 'avatar', (p.email || '?').charAt(0).toUpperCase()));
      const main = el('div', 'person-main');
      const head = el('p', 'person-head');
      const seen = el('span', 'person-seen');
      seen.append(el('i', 'dot tone-' + (p.hostname ? band(p.last_online) : 'never')), !p.hostname ? 'no personal URL' : p.last_online ? 'online ' + ago(p.last_online) : 'never online');
      const name = el('button', 'person-email', p.email || (p.provider === 'anonymous' ? p.hostname || 'Account number' : '(no email given)'));
      name.type = 'button';
      name.setAttribute('aria-expanded', String(open.has(p.id)));
      head.append(name, seen);
      main.append(head);
      const line = el('p', 'person-url');
      if (p.hostname) {
        const link = el('a', '', p.hostname);
        link.href = 'https://' + p.hostname; link.rel = 'noopener noreferrer'; link.target = '_blank';
        line.append(link);
        if (p.state !== 'active') line.append(el('span', 'chip warn', p.state));
      } else line.textContent = p.held_name ? `Name held: ${p.held_name}` : 'Signed in, nothing claimed';
      main.append(line);
      const chips = el('p', 'chips');
      if (p.you) chips.append(el('span', 'chip', 'You'));
      chips.append(el('span', 'chip', { microsoft: 'Microsoft', anonymous: 'Account number' }[p.provider] || 'Google'));
      if (!p.email_verified && p.provider !== 'anonymous') chips.append(el('span', 'chip warn', 'email unverified'));
      chips.append(el('span', 'chip', 'signed up ' + day(p.signed_up)));
      if (p.claimed) chips.append(el('span', 'chip', 'claimed ' + day(p.claimed)));
      if (p.renames) chips.append(el('span', 'chip', `renamed ${p.renames}x`));
      if (p.assistant_email) chips.append(el('span', 'chip', `${p.assistant_email}: ${n(p.email_sent)} sent, ${n(p.email_received)} received this month`));
      if (p.maintainer) chips.append(el('span', 'chip', "Uncensored LLM free as Closedhand's creator"));
      else if (p.ahead_until) chips.append(el('span', 'chip up', 'paid ahead in crypto to ' + day(p.ahead_until)));
      else if (p.plus_status) chips.append(el('span', 'chip' + (p.plus_status === 'active' ? ' up' : ''), 'Subscription ' + p.plus_status));
      else if (p.first_month_usd != null && !p.first_month_stopped && new Date(p.first_month_until) > Date.now()) chips.append(el('span', 'chip', 'free days to ' + day(p.first_month_until)));
      main.append(chips);
      let more = open.has(p.id) ? details(p) : null;
      if (more) main.append(more);
      name.addEventListener('click', () => {
        if (more) { more.remove(); more = null; open.delete(p.id); }
        else { more = details(p); main.append(more); open.add(p.id); }
        name.setAttribute('aria-expanded', String(!!more));
      });
      li.append(main);
      return li;
    }));
    $('everyone-title').textContent = q ? `Everyone (${shown.length} of ${everyone.length})` : `Everyone (${everyone.length})`;
  }
  $('search').addEventListener('input', drawPeople);

  // Where the report was sent from.
  const PLATFORMS = { web: 'web chat', dashboard: 'dashboard', telegram: 'Telegram', whatsapp_linked: 'WhatsApp', email: 'email', own_email: 'email' };
  function drawReports(d) {
    const list = d.reports || [];
    $('reports-title').textContent = d.bugs.open ? `Bug reports (${n(d.bugs.open)} open)` : 'Bug reports';
    if (!list.length) {
      $('reports').replaceChildren(el('li', 'empty', 'None yet. Reports people choose to send arrive here.'));
      return;
    }
    $('reports').replaceChildren(...list.map(r => {
      const li = el('li', 'report');
      const head = el('p', 'chips');
      head.append(el('span', 'pill ' + (r.status === 'open' ? 'warn' : r.status === 'resolved' ? 'good' : ''), r.status), el('span', 'report-day', day(r.created_at)));
      if (r.platform) head.append(el('span', 'chip', PLATFORMS[r.platform] || r.platform));
      if (r.app_version) head.append(el('span', 'chip', r.app_version));
      if (r.resolved_at) head.append(el('span', 'chip', 'resolved ' + day(r.resolved_at)));
      li.append(head, el('p', 'report-text', r.comment || '(no comment)'));
      return li;
    }));
  }

  // Messages from the site, quoted as sent with the email to reply to, and
  // the maintainer notices closedhand.com sent lately.
  function drawMessages(d) {
    const list = d.messages || [];
    $('messages-title').textContent = list.length ? `Messages (${n(list.length)})` : 'Messages';
    $('messages').replaceChildren(...(list.length ? list.map(m => {
      const li = el('li', 'report');
      const head = el('p', 'chips');
      head.append(el('span', 'report-day', when(m.created_at)));
      if (m.reply_to) head.append(el('span', 'chip', m.reply_to));
      if (m.page) head.append(el('span', 'chip', m.page));
      li.append(head, el('p', 'report-text', m.message));
      return li;
    }) : [el('li', 'empty', 'None waiting.')]));
    const notices = d.notices || [];
    $('notices').replaceChildren(...(notices.length ? notices.map(x => {
      const li = el('li', 'report');
      li.append(el('p', 'report-day', when(x.created_at)), el('p', 'report-text', x.text));
      return li;
    }) : [el('li', 'empty', 'None in the last 14 days.')]));
  }

  // Each visitor lately: where they are, their device and where they came
  // from, what they reached (download, sign-up), then every step in order.
  const STEP = { page: 'Opened', click: 'Pressed', leave: 'Left', download: 'Downloaded the Mac app', install: 'Fetched the install command',
    ask: 'Asked the question box', message: 'Sent a message', 'signin-start': 'Started signing in', signin: 'Signed in', signup: 'Signed up', 'phone-signup': 'Signed up on a phone', setup: 'Setup' };
  const clock = v => new Date(v).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  let regions = null;
  try { regions = new Intl.DisplayNames(['en-GB'], { type: 'region' }); } catch (_) {}
  const countryName = c => (c === 'T1' ? 'Tor' : c === 'XX' || !c ? null : (regions && regions.of(c)) || c);
  function drawVisitors(d) {
    // A visitor whose browser never ran the page is almost always a program:
    // counted, not listed (lib/visits.js recent).
    const list = d.visitors?.people || [], bots = d.visitors?.automated || 0;
    const did = k => list.filter(v => v.steps.some(s => s.kind === k)).length;
    $('visitors-title').textContent = list.length ? `Visitors (${n(list.length)})` : 'Visitors';
    $('visit-tiles').replaceChildren(
      tile({ label: 'Visitors', value: n(list.length), sub: bots ? `In the last 14 days, and ${n(bots)} more most likely automated.` : 'In the last 14 days.' }),
      tile({ label: 'Downloaded', value: n(did('download')), sub: `${pct(did('download'), list.length)}% of visitors.` }),
      tile({ label: 'Signed up', value: n(did('signup')), sub: `${pct(did('signup'), did('download'))}% of those who downloaded.` }));
    $('visitors').replaceChildren(...(list.length ? list.map(v => {
      const li = el('li', 'report');
      const head = el('p', 'chips');
      head.append(el('span', 'report-day', when(v.first)));
      const kinds = new Set(v.steps.map(s => s.kind));
      // How far they got: signed up, or where setup or the download left them.
      const s = v.setup;
      if (kinds.has('signup')) head.append(el('span', 'pill good', 'Signed up'));
      else if (s && !s.finished) head.append(el('span', 'pill warn', s.next ? 'Stopped at ' + s.next : 'In setup'));
      else if (kinds.has('phone-signup')) head.append(el('span', 'pill warn', 'Signed up on a phone, not on a computer yet'));
      else if (kinds.has('download')) head.append(el('span', 'pill warn', 'Downloaded, no sign-up'));
      // The way in for anyone not on a Mac: a command to copy, so no download.
      else if (v.steps.some(x => x.kind === 'install' || (x.kind === 'click' && /Docker|^Copy$/.test(x.detail || '')))) head.append(el('span', 'pill warn', 'Looked at Docker, no sign-up'));
      if (s && s.name) head.append(el('span', 'chip', s.name));
      if (v.email || (s && s.email)) head.append(el('span', 'chip', v.email || s.email));
      if (s) {
        const c = s.computer || {};
        const pc = [c.model || c.kind, c.chip, c.memoryGb ? c.memoryGb + ' GB' : null, c.os, c.freeDiskGb != null ? c.freeDiskGb + ' GB free' : null].filter(Boolean).join(', ');
        if (pc) head.append(el('span', 'chip', pc));
        if (s.version) head.append(el('span', 'chip', 'Closedhand ' + s.version + (s.desktop ? '' : ', Docker')));
        if (s.llm) head.append(el('span', 'chip', s.llm));
      }
      if (v.hostname) head.append(el('span', 'chip', v.hostname));
      const where = [v.area, countryName(v.country)].filter(Boolean).join(', ');
      if (where) head.append(el('span', 'chip', where));
      if (v.device) head.append(el('span', 'chip', v.device));
      const browser = v.steps.find(s => s.kind === 'arrive' && s.detail);
      if (browser) head.append(el('span', 'chip', browser.detail));
      head.append(el('span', 'chip', v.source || 'Direct'));
      const steps = el('ol', 'visit-steps');
      let lastDay = '';
      for (const s of v.steps) {
        if (s.kind === 'arrive') continue;
        const dayText = day(s.at);
        const li2 = el('li');
        li2.append(el('time', null, (dayText !== lastDay && lastDay ? dayText + ' ' : '') + clock(s.at)));
        lastDay = dayText;
        const joint = s.kind === 'leave' ? ' after ' : s.kind === 'click' ? ' ' : ' - ';
        li2.append([STEP[s.kind] || s.kind, s.kind === 'page' || s.kind === 'leave' ? s.path : null].filter(Boolean).join(' ') + (s.detail ? joint + s.detail : ''));
        steps.append(li2);
      }
      li.append(head, steps);
      return li;
    }) : [el('li', 'empty', bots ? 'No people yet, only visitors that look automated.' : 'Nobody yet. Visitors appear here as they arrive.')]));
    if (bots) $('visitors').append(el('li', 'empty', `${n(bots)} more opened a page without running it or ran it in a browser with no screen, so most likely a program, and are left out above.`));
  }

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
      if (match.length === 1) open.add(match[0].id);
    }
    drawPeople();
    if (find && open.size) $('people-list').querySelector('.person')?.scrollIntoView({ block: 'center' });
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
  load();
  loadMisuse();
})();
