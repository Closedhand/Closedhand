// A page in the reader's own language. Pages and scripts are written once, in
// English, and a word list says each piece of text in another language, by its
// English: the server puts a page's own text into the language before sending
// it (lib/languages.js, webapp/languages.js), and in the browser this file does
// the same for whatever a script or closedhand.com's answers put on the page
// afterwards, before it is drawn. An English reader is never sent this file.
//
// A piece is the text of one element, with anything inside it numbered:
//   Read our <1>Terms</1> first.
// so another language can put the link where its own grammar wants it. A name
// in braces stands for whatever is there, {n} and {total} for a number: Signing
// in with {provider}…, {n} of {total}. A word that means two things is told apart
// by data-means around it: 'Address #home' is tried before 'Address'.
// ¦ is where a line may break, for headings in a language without spaces.
// Several sentences put together by a script are looked up one by one.
// Anything not in the list stays in English, and what sits inside
// translate="no" or data-own is never touched, and counts as one thing in the
// piece around it: <1/>. data-own is for the person's own words and the LLM's
// (a message, a page): only this file reads it, so a browser's own translation
// still works there. Their words elsewhere, a name or a title among
// Closedhand's, are known by where they came from (keepTheirs).
(function () {
  'use strict';
  var RAW = /^(svg|script|style|br|img|input|video|canvas|iframe|hr|meta|link|source|wbr)$/i;
  var SAID = ['placeholder', 'aria-label', 'title', 'alt'];
  var LETTER = /[A-Za-z]/;

  function tidy(text) { return text.replace(/[ \t\r\n\u00a0]+/g, ' ').trim(); }

  // Looks a piece up: word for word, then by the pieces with names in braces,
  // the most particular first. A name's own value is looked up too.
  var MONTHS = 'JanFebMarAprMayJunJulAugSepOctNovDec';
  var DATE = /^(?:(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,? )?(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)(?:,? (\d{4}))?(?: at (\d{1,2}:\d\d))?$/;
  // kept: words that stay as they are though the list has them.
  function speaker(words, kept) {
    // By their first letter, as every new text is held against them; those
    // beginning with a name in braces are tried for all.
    var patterns = {}, open = [];
    Object.keys(words).forEach(function (english) {
      if (!/\{[a-z]+\}/i.test(english)) return;
      var names = [], quoted = [];
      var source = english.split(/(\{[a-z]+\})/i).map(function (part) {
        var name = /^\{([a-z]+)\}$/i.exec(part);
        if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        names.push(name[1]);
        // In quotation marks it is a title someone gave: never put into words.
        quoted.push(english.indexOf('"{' + name[1] + '}"') >= 0);
        if (/^(n|total)$/.test(name[1])) return '(\\d[\\d.,]*)';
        return '((?:(?![.!?…] )[^<>])+?)'; // never runs on into the next sentence
      }).join('');
      var first = english.charAt(0), to = first === '{' ? open : (patterns[first] = patterns[first] || []);
      to.push({ is: new RegExp('^' + source + '$'), names: names, quoted: quoted, says: words[english], weight: english.replace(/\{[a-z]+\}/gi, '').length });
    });
    function heaviest(a, b) { return b.weight - a.weight; }
    Object.keys(patterns).forEach(function (first) { patterns[first] = patterns[first].concat(open).sort(heaviest); });
    open.sort(heaviest);
    function say(text, means) {
      var key = tidy(text);
      if (!key || !LETTER.test(key)) return null;
      if (means && words[key + ' #' + means]) return words[key + ' #' + means];
      var said = find(key);
      if (said !== null) return said.replace(/¦/g, '\u200b');
      var each = key.split(/([.!?…]) (?=[A-Z])/), all = [];
      if (each.length < 3) return null;
      for (var i = 0; i < each.length; i += 2) {
        said = find(each[i] + (each[i + 1] || ''));
        // A short line of the list, made a sentence by another after it.
        if (said === null && each[i + 1] === '.' && Object.prototype.hasOwnProperty.call(words, each[i])) said = words[each[i]] + '。';
        if (said === null) return null;
        all.push(said);
      }
      return all.join('').replace(/¦/g, '\u200b');
    }
    // A date the server wrote in words, as its language writes one (#day, #date
    // with its year, and #weekday around either).
    function dated(key) {
      var on = DATE.exec(key), as = on && words[on[4] ? '#date' : '#day'];
      if (!as) return null;
      as = as.replace('{day}', on[2]).replace('{month}', MONTHS.indexOf(on[3].slice(0, 3)) / 3 + 1).replace('{year}', on[4]);
      if (on[1] && words['#weekday']) as = words['#weekday'].replace('{date}', as).replace('{day}', words[on[1]] || on[1]);
      return on[5] ? as + ' ' + on[5] : as;
    }
    function find(key) {
      if (Object.prototype.hasOwnProperty.call(words, key)) return words[key];
      if (DATE.test(key)) return dated(key);
      var tries = patterns[key.charAt(0)] || open;
      for (var i = 0; i < tries.length; i++) {
        var one = tries[i], found = one.is.exec(key);
        if (!found) continue;
        return one.says.replace(/\{([a-z]+)\}/gi, function (whole, name) {
          var at = one.names.indexOf(name);
          if (at < 0) return whole;
          var own = one.quoted[at] || (kept && kept.has(tidy(found[at + 1]))) ? null : say(found[at + 1]);
          return own === null ? found[at + 1] : own;
        });
      }
      return null;
    }
    return say;
  }

  var api = { RAW: RAW, SAID: SAID, LETTER: LETTER, tidy: tidy, speaker: speaker };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }

  var words = window.closedhandWords;
  if (!words) return;
  var theirs = new Set(), knows = speaker(words, theirs);
  // Words that are in the list and are also the person's own (a project called
  // Home, a reminder reading Done) stay as they wrote them.
  function say(text, el) {
    var about = el && el.closest('[data-means]');
    return theirs.has(tidy(text)) ? null : knows(text, about && about.getAttribute('data-means'));
  }
  // What the server answers is theirs, apart from the parts it says itself: by
  // the part's name, by the answers that are all Closedhand's own (what can be
  // connected), and any whole sentence of the list, which nobody else wrote.
  var SAYS = /^(error|message|detail|details|reason|why|note|notes|notices|hint|status|state|label|summary_line|says|said|text_line|warning|help|step|steps|action|activity|verb|button|kind|category|when|schedule|description|check_in_text|watch_text|trigger_human_schedule|repeats|last|keep|with|instruction|linkText|submitText|news|on|off|stoodIn|lacks|provides|unlocks|clash|failed|lastError|speech_error|memoryNote)$/i;
  var OURS = /\/api\/(mcps|connection-catalogue|connections|bank|model-config|agents\/places|run-here)(\/|\?|$)/;
  function keepTheirs(value, name) {
    if (typeof value === 'string') {
      if (value.length > 160 || SAYS.test(name)) return;
      var own = tidy(value);
      if (own.length > 24 && Object.prototype.hasOwnProperty.call(words, own)) return;
      if (own && !theirs.has(own) && knows(own) !== null) theirs.add(own);
    } else if (value && typeof value === 'object') {
      Object.keys(value).forEach(function (key) { keepTheirs(value[key], Array.isArray(value) ? name : key); });
    }
  }
  var json = window.Response && Response.prototype.json;
  if (json) Response.prototype.json = function () {
    var ours = OURS.test(this.url);
    return json.call(this).then(function (answer) { if (!ours) keepTheirs(answer, ''); return answer; });
  };
  // Dates written for an English reader are written for this one; a date asked
  // for in any other language is for a machine to read.
  var lang = document.documentElement.lang;
  ['toLocaleDateString', 'toLocaleTimeString', 'toLocaleString'].forEach(function (name) {
    var writes = Date.prototype[name];
    Date.prototype[name] = function (reads, how) { return writes.call(this, !reads || !reads.length || reads === 'en-GB' ? lang : reads, how); };
  });
  // For text shown a character at a time, which is never whole on the page.
  window.closedhandSay = function (text) {
    if (Object.prototype.hasOwnProperty.call(words, text)) return words[text];
    var said = knows(String(text));
    return said === null ? text : said;
  };
  // The browser's own boxes are never on the page either.
  ['alert', 'confirm'].forEach(function (name) {
    var asks = window[name];
    if (asks) window[name] = function (text) { return asks.call(window, window.closedhandSay(text)); };
  });

  function own(node) {
    var el = node.nodeType === 1 ? node : node.parentElement;
    return !!(el && el.closest('[translate="no"], [data-own], script, style, svg'));
  }
  function hasText(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && LETTER.test(n.data)) return true;
    return false;
  }
  // The element's text with what is inside it numbered, and those elements.
  function piece(el, inside) {
    var key = '';
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) key += n.data;
      else if (n.nodeType === 1) {
        var at = inside.push(n);
        key += RAW.test(n.tagName) || n.getAttribute('translate') === 'no' || n.hasAttribute('data-own') ? '<' + at + '/>' : '<' + at + '>' + piece(n, inside) + '</' + at + '>';
      }
    }
    return key;
  }
  function fill(el, said, inside) {
    var into = [el], made = document.createDocumentFragment(), tops = [made];
    said.split(/(<\/?\d+\/?>)/).forEach(function (part) {
      var tag = /^<(\/?)(\d+)(\/?)>$/.exec(part), top = tops[tops.length - 1];
      if (!tag) { if (part) top.appendChild(document.createTextNode(part)); return; }
      if (tag[1]) { into.pop().replaceChildren(tops.pop()); return; }
      var child = inside[tag[2] - 1];
      if (!child) return;
      top.appendChild(child);
      if (!tag[3]) { into.push(child); tops.push(document.createDocumentFragment()); }
    });
    el.replaceChildren(made);
  }
  function words1(node) {
    var said = say(node.data, node.parentElement);
    if (said !== null && said !== tidy(node.data)) node.data = /^\s*/.exec(node.data)[0] + said + /\s*$/.exec(node.data)[0];
  }
  function text(el) {
    if (!hasText(el)) return;
    if (el.firstElementChild) {
      var inside = [], said = say(piece(el, inside), el);
      if (said !== null) { fill(el, said, inside); return; }
    }
    for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3) words1(n);
  }
  function attributes(el) {
    SAID.forEach(function (name) {
      var said = el.hasAttribute(name) ? say(el.getAttribute(name), el) : null;
      if (said !== null && said !== el.getAttribute(name)) el.setAttribute(name, said);
    });
  }
  function all(el) {
    // A drawing keeps its own letters; what it is called is said.
    if (el.tagName === 'svg' && !own(el.parentElement)) attributes(el);
    if (own(el)) return;
    attributes(el);
    text(el);
    for (var c = el.firstElementChild; c; c = c.nextElementSibling) all(c);
  }
  new MutationObserver(function (changes) {
    var seen = new Set();
    changes.forEach(function (change) {
      if (change.type === 'attributes') { if (!own(change.target)) attributes(change.target); return; }
      if (change.type === 'characterData') { var p = change.target.parentElement; if (p && !own(p)) text(p); return; }
      if (!change.addedNodes.length) return;
      if (!seen.has(change.target)) {
        seen.add(change.target);
        if (change.target.nodeType === 1 && change.target.isConnected && !own(change.target)) text(change.target);
      }
      change.addedNodes.forEach(function (n) { if (n.nodeType === 1 && n.isConnected) all(n); });
    });
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: SAID });
})();
