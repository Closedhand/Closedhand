// The Pricing page as it is for this person: the price where they are,
// the LLM Closedhand picks now, and the main button. Someone new starts the
// free trial; someone signed in with a
// Closedhand of their own subscribes; someone who has them sees no button.
(function () {
  var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };
  fetch('/api/managed-models', { cache: 'no-store', credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (!d) return;
      if (d.price) $$('[data-price]').forEach(function (n) { n.textContent = d.price; });
      if (d.model) $$('[data-model]').forEach(function (n) { n.textContent = d.model; });
      if (d.days) $$('[data-days]').forEach(function (n) { n.textContent = d.days; });
      // Every 6 or 12 months: its price and what that comes to a month.
      (d.longer || []).forEach(function (o) {
        $$('[data-longer="' + o.months + '"]').forEach(function (row) {
          row.querySelector('dd').textContent = o.price + (o.monthly ? ' (' + o.monthly + ' a month)' : '');
          row.hidden = false;
        });
      });
      // Paying ahead in crypto, answered among the questions: each length
      // with its price, in one sentence.
      var coins = (d.crypto || []).map(function (o) { return o.months + ' months for ' + o.price; });
      if (coins.length) {
        var said = coins.length > 1 ? coins.slice(0, -1).join(', ') + ' or ' + coins[coins.length - 1] : coins[0];
        $$('[data-crypto-months]').forEach(function (n) { n.textContent = said; });
        $$('[data-crypto]').forEach(function (n) { n.hidden = false; });
      }
      // Someone with a Closedhand of their own: Subscribe is the main button,
      // or nothing once they have it. Everyone else sees the free trial, and
      // the free way with an LLM of their own below it.
      if (d.subscribed || d.subscribe) $$('[data-trial], [data-free-way]').forEach(function (n) { n.hidden = true; });
      if (d.subscribe) $$('[data-subscribe]').forEach(function (n) {
        // Never had a free trial: the subscription starts with it.
        if (d.freeDays) n.textContent = 'Start ' + (d.days || 7) + ' day free trial';
        n.hidden = false;
      });
    })
    .catch(function () { /* The page as written still reads right. */ });
})();
