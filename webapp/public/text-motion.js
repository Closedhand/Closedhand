// Three ways for text to come alive, for any page that wants them: typed out
// the way a person types, a number rolling to its value, and scrambled
// characters settling into words. With reduced motion, or once the page asks
// to skip, each one simply shows its final text.
(function () {
  "use strict";

  function still() {
    return !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
  }
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

  // Types text into el a character at a time, unevenly, pausing after
  // punctuation. opts.skip() returning true finishes it at once.
  async function type(el, text, opts) {
    opts = opts || {};
    if (window.closedhandSay) text = window.closedhandSay(text); // in the page's language (translate.js)
    var speed = opts.speed || 75, skip = opts.skip || function () { return false; };
    if (still() || skip()) { el.textContent = text; return; }
    el.textContent = "";
    for (var i = 0; i < text.length; i++) {
      if (skip()) { el.textContent = text; return; }
      el.textContent += text[i];
      await wait(speed * (0.55 + Math.random() * 0.9) + (/[,.!?、。]/.test(text[i]) ? speed * 4 : 0));
    }
  }

  // Shows a number in the reader's own format, each digit rolling up to its
  // new value on a wheel of its own, so only the digits move. Counting it
  // through every value in between changed the number's width each frame, and
  // the whole line it sat in shook (2026-12-08). A digit that appears opens
  // its own room as it rolls in. Called again mid-roll, it rolls on from there.
  var ROWS = 11; // a blank, then 0 to 9
  var EASE = "0.9s cubic-bezier(0.2, 0.8, 0.2, 1)";
  function wheel(el, before) {
    var w = document.createElement("span");
    w.style.cssText = "display:inline-block;overflow:hidden;height:1lh;vertical-align:top;width:1ch;transition:width " + EASE;
    var strip = document.createElement("span");
    strip.setAttribute("aria-hidden", "true");
    strip.style.cssText = "display:block;transition:transform " + EASE;
    for (var i = 0; i < ROWS; i++) {
      var row = document.createElement("span");
      row.style.cssText = "display:block;height:1lh";
      row.textContent = i ? String(i - 1) : "\u00a0";
      strip.appendChild(row);
    }
    w.appendChild(strip);
    el.insertBefore(w, before || null);
    return w;
  }
  function turn(w, digit) {
    w.firstChild.style.transform = "translateY(" + (-(digit === null ? 0 : digit + 1) * 100 / ROWS) + "%)";
  }
  // Sets the wheels to show text: rolling, or at once.
  function wheels(el, text, rolling) {
    var all = el._wheels, grown = [];
    // Matched from the right, as digits are: new ones join on the left.
    while (all.length < text.length) {
      var w = wheel(el, all[0] && all[0].node);
      if (rolling) { w.style.width = "0"; turn(w, null); grown.push(w); }
      all.unshift({ node: w, digit: true });
    }
    while (all.length > text.length) el.removeChild(all.shift().node);
    for (var i = 0; i < text.length; i++) {
      var digit = /\d/.test(text[i]);
      if (digit !== all[i].digit) {
        var node = digit ? wheel(el, all[i].node) : el.insertBefore(document.createElement("span"), all[i].node);
        el.removeChild(all[i].node);
        all[i] = { node: node, digit: digit };
      }
      if (!digit) all[i].node.textContent = text[i];
    }
    // New wheels are laid out blank and narrow first, so they roll in.
    if (grown.length) void el.offsetWidth;
    grown.forEach(function (g) { g.style.width = "1ch"; });
    for (var j = 0; j < text.length; j++) if (all[j].digit) turn(all[j].node, Number(text[j]));
  }
  function roll(el, to) {
    var format = new Intl.NumberFormat().format, from = el._motionValue || 0;
    el._motionValue = to;
    el.setAttribute("aria-label", format(to));
    if (still()) { el._wheels = null; el.textContent = format(to); return; }
    if (!el._wheels) {
      // Built showing what it showed, then rolled from there.
      el.textContent = "";
      el._wheels = [];
      wheels(el, format(from), false);
      void el.offsetWidth;
    }
    wheels(el, format(to), true);
  }

  // Shows text as scrambled characters that settle into place from left to
  // right. Dots, dashes and slashes stay put, so an address keeps its shape.
  function unscramble(el, text, opts) {
    opts = opts || {};
    var skip = opts.skip || function () { return false; };
    if (still() || skip()) { el.textContent = text; return Promise.resolve(); }
    var glyphs = "abcdefghijklmnopqrstuvwxyz0123456789";
    var ms = opts.duration || 1500, start = performance.now(), swapped = 0, shown = "";
    return new Promise(function (resolve) {
      (function step(now) {
        var settled = skip() ? text.length : Math.floor(text.length * Math.min(1, (now - start) / ms));
        // New random characters about twenty times a second, not every frame.
        if (now - swapped > 50 || settled === text.length) {
          swapped = now;
          shown = "";
          for (var i = 0; i < text.length; i++) {
            shown += i < settled || /[.\-:/]/.test(text[i]) ? text[i] : glyphs[Math.floor(Math.random() * glyphs.length)];
          }
          el.textContent = shown;
        }
        if (settled < text.length) requestAnimationFrame(step); else resolve();
      })(start);
    });
  }

  window.TextMotion = { type: type, roll: roll, unscramble: unscramble, still: still, wait: wait };
})();
