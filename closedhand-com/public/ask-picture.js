// A picture Closedhand makes on closedhand.com, the same in the home page's box
// (ask.js) and the chat (chat.js): asked for in the LLM's answer, which only the
// page can read, made by the picture model in its own sealed hardware, and kept
// in this browser alone. The first on the home page is shown; the next waits
// behind smoke (veil) until the free trial begins, and then clears (chat.js).
(function () {
  if (!window.AskTalk) return;
  // A picture is an answer that begins so (lib/ask.js PICTURE), then its
  // description, which is what the conversation keeps.
  var TAG = /^\s*\[picture (square|portrait|landscape)\]\s*/i;
  function maybePicture(text) { var start = text.replace(/^\s+/, '').slice(0, 8).toLowerCase(); return '[picture'.indexOf(start) === 0; }
  // The pictures themselves, in this browser alone (IndexedDB), each under the
  // time of its turn. The box and the chat keep them in one place, so a
  // conversation that moves into the chat has its pictures there already.
  function pictures(mode, go) {
    return new Promise(function (resolve, reject) {
      var open = indexedDB.open('ch-chat', 1);
      open.onupgradeneeded = function () { open.result.createObjectStore('pictures'); };
      open.onerror = function () { reject(open.error); };
      open.onsuccess = function () {
        var t = open.result.transaction('pictures', mode), asked = go(t.objectStore('pictures'));
        t.oncomplete = function () { open.result.close(); resolve(asked && asked.result); };
        t.onerror = t.onabort = function () { open.result.close(); reject(t.error); };
      };
    });
  }
  var ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v11M7 12l5 5 5-5M6 20h12"/></svg>';
  function frame(el, text) {
    var box = document.createElement('div');
    box.className = 'chat-picture ' + TAG.exec(text)[1].toLowerCase();
    el.textContent = ''; el.classList.add('picture'); el.appendChild(box);
    return box;
  }
  function hang(box, text, bytes) {
    var blob = new Blob([bytes], { type: bytes[0] === 137 ? 'image/png' : 'image/jpeg' });
    var img = document.createElement('img'), save = document.createElement('a');
    img.alt = text.replace(TAG, '');
    img.src = save.href = URL.createObjectURL(blob);
    save.className = 'chat-save'; save.download = 'picture.jpg'; save.title = 'Save picture'; save.setAttribute('aria-label', 'Save picture'); save.innerHTML = ARROW;
    box.textContent = ''; box.appendChild(img); box.appendChild(save);
  }
  // A picture waiting to be seen. All of it is here, locked, and closedhand.com
  // gives the key once they subscribe (lib/ask.js keep), so there is nothing of
  // it here to find. What shows blurred is a tiny one made from the same
  // description. Once they subscribe the smoke draws off and the picture
  // sharpens into view (lift).
  // Blurred here rather than by the page's styles, which Safari hardly does on a
  // canvas: its shapes and colours left, and nothing that can be read.
  function blurred(bytes, into) {
    var url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' })), img = new Image();
    img.onload = function () {
      var W = 96, H = Math.round(W * img.naturalHeight / img.naturalWidth), small = document.createElement('canvas'), x = small.getContext('2d');
      small.width = W; small.height = H; x.drawImage(img, 0, 0, W, H); URL.revokeObjectURL(url);
      var made = x.getImageData(0, 0, W, H), src = Float32Array.from(made.data), size = 3;
      // Three passes each way of a plain average come to an even, round blur.
      for (var pass = 0; pass < 6; pass++) {
        var out = new Float32Array(src.length), down = pass % 2, n = down ? H : W, lines = down ? W : H, by = (down ? W : 1) * 4, next = (down ? 1 : W) * 4;
        for (var l = 0; l < lines; l++) for (var part = 0; part < 4; part++) {
          var at = l * next + part, sum = 0, i;
          for (i = -size; i <= size; i++) sum += src[at + Math.min(n - 1, Math.max(0, i)) * by];
          for (i = 0; i < n; i++) {
            out[at + i * by] = sum / (size * 2 + 1);
            sum += src[at + Math.min(n - 1, i + size + 1) * by] - src[at + Math.max(0, i - size) * by];
          }
        }
        src = out;
      }
      made.data.set(src); x.putImageData(made, 0, 0);
      into.width = W * 5; into.height = H * 5;
      var y = into.getContext('2d'); y.imageSmoothingQuality = 'high'; y.drawImage(small, 0, 0, into.width, into.height);
    };
    img.src = url;
  }
  // Its one button is the free trial: go(button, say) is what pressing it does.
  function veil(box, t, kept, fresh, go) {
    var base = document.createElement('canvas'), smoke = document.createElement('span'), panel = document.createElement('div'), all = document.createElement('strong'), b = document.createElement('button'), fine = document.createElement('p');
    box.textContent = ''; box.classList.add('veiled');
    if (fresh) { box.classList.add('arriving'); setTimeout(function () { box.classList.remove('arriving'); }, 3200); }
    // What the page says on it is put into the reader's language (translate.js).
    if (box.parentNode) box.parentNode.removeAttribute('data-own');
    base.className = 'veil-base'; base.setAttribute('aria-hidden', 'true'); box.appendChild(base);
    if (kept.hint && kept.hint.length) window.AskPrivate.open(kept.hint, kept.secret).then(function (b64) { blurred(bytesOf(b64), base); }).catch(function () {});
    smoke.className = 'veil-smoke'; panel.className = 'veil-panel';
    b.type = 'button'; b.className = 'veil-go';
    all.textContent = 'Unlock all of Closedhand';
    panel.appendChild(all); panel.appendChild(b); panel.appendChild(fine);
    box.appendChild(smoke); box.appendChild(panel);
    b.addEventListener('click', function () { go(b, function (said) { fine.textContent = said; }); });
    return { box: box, at: t.at, kept: kept, go: b, fine: fine, lift: function (bytes) {
      hang(box, t.text, bytes);
      box.insertBefore(base, box.firstChild); box.insertBefore(smoke, box.lastChild);
      box.classList.remove('arriving', 'starting'); box.classList.add('lifting');
      setTimeout(function () { base.remove(); smoke.remove(); box.classList.remove('veiled', 'lifting'); }, 2800);
    } };
  }
  // What it asks for: days of the free trial, none once they have had it.
  function asks(v, days, price) {
    v.go.disabled = false;
    v.go.textContent = days ? 'Remove blur with free trial' : 'Remove blur with a subscription';
    v.fine.textContent = days ? 'No charge if you cancel within ' + days + ' days.' + (price ? '\n' + 'Then ' + price + ' a month, cancel any time.' : '') : (price ? price + ' a month. ' : '') + 'Cancel any time.';
  }
  function whole(kept, key) {
    var c = window.crypto.subtle, P = window.AskPrivate;
    return c.importKey('raw', P.fromHex(key), 'AES-GCM', false, ['decrypt']).then(function (k) {
      return c.decrypt({ name: 'AES-GCM', iv: kept.rest.subarray(0, 12) }, k, kept.rest.subarray(12));
    }).then(function (rest) {
      // One kept before 17:00 UTC on 1 January 2027 came with its start apart (head).
      var head = kept.head || new Uint8Array(0), all = new Uint8Array(head.length + rest.byteLength);
      all.set(head); all.set(new Uint8Array(rest), head.length);
      return P.open(all, kept.secret);
    }).then(bytesOf);
  }
  function bytesOf(b64) { return Uint8Array.from(atob(b64), function (c) { return c.charCodeAt(0); }); }
  // The description goes encrypted to the picture model's sealed hardware, and
  // the picture comes back encrypted to a key made here for it. had: how many
  // the home page has made in this browser (lib/ask.js homePicture).
  function draw(route, text, had, again) {
    var P = window.AskPrivate, mine = P.keys();
    return (again ? Promise.resolve(again) : fetch(route, { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) { if (!d.key) throw new Error('busy'); return d.key; })).then(function (key) {
      return P.seal(text.replace(TAG, '').slice(0, 2000), key).then(function (prompt) {
        return fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: key, client: mine.publicHex, prompt: prompt, shape: TAG.exec(text)[1].toLowerCase(), had: had }) });
      });
    }).then(function (res) {
      if (res.ok) return res.arrayBuffer().then(function (body) {
        var bytes = new Uint8Array(body), kept = /^([0-9a-f]{32})\.(\d+)$/.exec(res.headers.get('X-Picture-Kept') || '');
        return kept ? { id: kept[1], hint: bytes.slice(0, Number(kept[2])), rest: bytes.slice(Number(kept[2])), secret: mine.secret } : P.open(bytes, mine.secret).then(bytesOf);
      });
      return res.json().then(function (d) { if (res.status === 409 && d.key && !again) return draw(route, text, had, d.key); throw new Error(d.error || 'busy'); });
    });
  }
  window.AskPicture = { TAG: TAG, maybe: maybePicture, store: pictures, frame: frame, hang: hang, veil: veil, asks: asks, whole: whole, draw: draw };
})();
