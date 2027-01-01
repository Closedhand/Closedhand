// Clearing out a list that piles up (archived pages, archived projects, files
// sent in chat): Select puts a tick on every row, Delete all takes the lot,
// and both ask once, in place (ask.js). One piece for every such list.
//
// The list draws a .pick-bar above its rows and gives each row data-pick (its
// id) and data-pick-name, then calls pickList(host, options) each time it is
// drawn; what is ticked is kept here, so a list drawn again keeps its ticks.
//   name    this list's own name
//   about   the line about the list, shown while nothing is being picked
//   total   how many there are, when more than are shown
//   things  (n) => "3 pages"
//   ask     (n) => the question before deleting n
//   remove  (ids, all) => a promise; all: the whole list, shown or not
//   reload  draws the list again
(function () {
  var picks = {};
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function link(cls, text, onclick) {
    var b = el('button', 'quiet-link ' + cls, text);
    b.type = 'button';
    b.onclick = onclick;
    return b;
  }

  function pickList(host, o) {
    var bar = host.querySelector('.pick-bar');
    if (!bar) return;
    var rows = Array.prototype.slice.call(host.querySelectorAll('[data-pick]'));
    var s = picks[o.name] || (picks[o.name] = { ids: new Set() });
    var step = 'pick-' + o.name;
    s.shut = function () {
      s.on = false; s.ids.clear(); draw();
      window.inPlace.back(step);
    };
    rows.forEach(function (row) { if (!row.querySelector('.pick-cover')) cover(row); });
    draw();

    // The whole row takes the tick while picking, and what is in it waits.
    function cover(row) {
      var label = el('label', 'pick-cover'), tick = el('input');
      tick.type = 'checkbox';
      tick.setAttribute('aria-label', row.dataset.pickName || 'Select this');
      tick.onchange = function () { s.ids[tick.checked ? 'add' : 'delete'](row.dataset.pick); draw(); };
      label.append(tick);
      row.append(label);
    }

    function draw() {
      var n = 0;
      if (rows.length < 2) s.on = false;
      host.classList.toggle('picking', !!s.on);
      rows.forEach(function (row) {
        var label = row.querySelector('.pick-cover'), tick = label.firstChild;
        Array.prototype.forEach.call(row.children, function (c) { if (c !== label) c.inert = !!s.on; });
        label.hidden = !s.on;
        tick.checked = !!s.on && s.ids.has(row.dataset.pick);
        if (tick.checked) n++;
      });
      var had = document.activeElement && bar.contains(document.activeElement) ? document.activeElement.dataset.does : null;
      bar.textContent = '';
      bar.classList.toggle('on', !!s.on);
      bar.style.top = s.on ? under() : '';
      if (!s.on) {
        bar.append(el('p', '', o.about));
        // One left has nothing to pick between; its own Delete is on it.
        if (rows.length > 1) bar.append(together(does('start', link('pick-start', 'Select', start)), does('all', link('pick-delete', 'Delete all', function () { remove(this, rows, true); }))));
        return;
      }
      var said = el('span', 'pick-said', n ? n + ' selected' : 'Choose what to delete');
      said.setAttribute('role', 'status');
      var every = n === rows.length;
      var gone = link('pick-delete', n ? 'Delete ' + n : 'Delete', function () { remove(this, rows.filter(function (r) { return s.ids.has(r.dataset.pick); }), false); });
      gone.disabled = !n;
      bar.append(said, together(
        does('every', link('', every ? 'Select none' : 'Select all', function () { rows.forEach(function (r) { s.ids[every ? 'delete' : 'add'](r.dataset.pick); }); draw(); })),
        does('gone', gone), does('cancel', link('', 'Cancel', function () { s.shut(); }))));
      var again = had && bar.querySelector('[data-does="' + had + '"]');
      if (again) again.focus({ preventScroll: true });
    }
    function together() { var g = el('span', 'pick-does'); g.append.apply(g, arguments); return g; }
    function does(what, b) { b.dataset.does = what; return b; }

    function start() {
      s.on = true;
      // A step in the page (in-place.js): Cancel, or closing the dashboard, ends it.
      window.inPlace.open(step, function () { s.shut(); }, function () { return bar.querySelector('.pick-start'); });
      draw();
      var first = rows[0] && rows[0].querySelector('.pick-cover input');
      if (first) first.focus({ preventScroll: true });
    }

    // In view however far down the list goes, under the tabs.
    function under() {
      var tabs = document.querySelector('.dashboard-toolbar');
      return tabs ? (parseFloat(getComputedStyle(tabs).top) || 0) + tabs.offsetHeight + 'px' : '0px';
    }

    async function remove(btn, going, all) {
      var n = all ? Math.max(o.total || 0, rows.length) : going.length;
      var ids = going.map(function (r) { return r.dataset.pick; });
      // What is asked about is what goes: the ticks hold still meanwhile.
      var hold = function (still) { rows.forEach(function (r) { r.querySelector('.pick-cover input').disabled = still; }); };
      hold(true);
      if (!(await window.askFirst(btn, { text: o.ask(n), yes: 'Delete' }))) { hold(false); return; }
      bar.classList.add('busy');
      bar.textContent = 'Deleting ' + o.things(n) + '…';
      try { await o.remove(ids, all); } catch (e) {
        // Some may have gone: the list is read again and says what is left.
        bar.classList.remove('busy');
        window.showToast('Could not delete them all. Try again shortly.', true);
        o.reload();
        return;
      }
      bar.classList.remove('busy');
      s.on = false; s.ids.clear();
      window.inPlace.forget(step);
      going.forEach(function (r) { r.classList.add('pick-gone'); });
      window.showToast('Deleted ' + o.things(n));
      setTimeout(o.reload, 220);
    }
  }
  // The list was folded away: nothing in it is being picked any more.
  pickList.end = function (name) { if (picks[name] && picks[name].on) picks[name].shut(); };
  window.pickList = pickList;
})();
