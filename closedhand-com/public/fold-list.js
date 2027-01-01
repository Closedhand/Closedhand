// A long list shows its first ten rows, then says how many there are, with
// the next lot a press away: nobody scrolls past a hundred rows to reach what
// is under them. One piece for every long list, on the app and closedhand.com
// (kept byte-identical in both).
//
//   foldList(rows, { name: 'uploads' })   rows: the list's elements, in order
//
// Called each time a list is drawn. How far it was opened is kept by its name,
// so a list drawn again stays as it was. Three rows over fold away nothing: the
// line saying so would take as much room.
(function () {
  var FIRST = 10, STEP = 25, SPARE = 3, open = {};
  function foldList(rows, o) {
    rows = Array.prototype.slice.call(rows);
    var foot = null;
    document.querySelectorAll('.fold-foot').forEach(function (f) { if (f.dataset.fold === o.name) f.remove(); });
    draw();
    function draw(from) {
      var total = rows.length, shown = Math.max(FIRST, open[o.name] || 0);
      if (total - shown <= SPARE) shown = total;
      rows.forEach(function (r, i) { r.classList.toggle('folded', i >= shown); });
      if (foot) foot.remove();
      foot = null;
      if (total <= FIRST + SPARE) return;
      foot = document.createElement('div');
      foot.className = 'fold-foot';
      foot.dataset.fold = o.name;
      var said = document.createElement('span'), b = document.createElement('button');
      b.type = 'button'; b.className = 'quiet-link';
      if (shown < total) {
        var left = total - shown, next = left - STEP <= SPARE ? left : STEP;
        said.textContent = shown + ' of ' + total;
        b.textContent = 'Show ' + next + ' more';
        b.onclick = function () { open[o.name] = shown + next; draw(shown); };
      } else {
        said.textContent = 'All ' + total;
        b.textContent = 'Show fewer';
        b.onclick = function () { delete open[o.name]; draw(); rows[0].scrollIntoView({ block: 'center' }); };
      }
      foot.append(said, b);
      rows[total - 1].after(foot);
      // From the keyboard, on to the first of the rows just shown.
      if (from != null) {
        var row = rows[from], to = row.matches('a, button, [tabindex]') ? row : row.querySelector('a, button, [tabindex]');
        if (to) to.focus({ preventScroll: true }); else b.focus({ preventScroll: true });
      }
    }
  }
  window.foldList = foldList;
})();
