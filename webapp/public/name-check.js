// A new name for the personal URL, as it is typed (setup and the dashboard):
// the line under the box shows the address it makes and, a moment after
// typing stops, whether closedhand.com would give it, so a taken name is said
// before Save. `clean` tidies a name the way closedhand.com does.
(function () {
  window.ClosedHandNameCheck = function (input, line, clean) {
    var timer = null, asked = 0;
    function show() {
      var name = clean(input.value), mine = ++asked;
      clearTimeout(timer);
      line.textContent = name ? name + '.closedhand.ai' : '';
      if (name.length < 3) return;
      timer = setTimeout(function () {
        fetch('/api/phone/name-free', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name }) })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (a) {
            if (mine !== asked || !a || typeof a.free !== 'boolean') return;
            line.textContent = name + '.closedhand.ai ' + (a.free ? 'is available.' : 'is taken. Try another.');
          })
          .catch(function () {});
      }, 400);
    }
    input.addEventListener('input', show);
    return show;
  };
})();
