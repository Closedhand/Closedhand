// What someone on a PC is told once the download is pressed: which file to open
// and what Windows asks of an app it has not seen often. A line on each.
window.closedhandWindows = {
  note: ['Your download has started. When it finishes, open Closedhand-Setup.exe from your Downloads.',
    'Windows is wary of apps it hasn\u2019t seen often. If your browser warns you, choose Keep. If Windows does, press More info, then Run anyway.'],
  tell: function (el) {
    el.replaceChildren.apply(el, this.note.map(function (words) { var s = document.createElement('span'); s.className = 'dl-line'; s.textContent = words; return s; }));
  }
};
