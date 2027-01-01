// "Send yourself the link": on a phone, where Closedhand can't be downloaded,
// the phone's own share sheet sends closedhand.com to wherever its owner will
// open it on a computer (their mail, notes or messages). Without a share
// sheet, the link is copied. Every button marked data-send-link works this
// way; the page hears 'ch-send-link' when one is pressed (ask.js counts it as
// going on to the download).
(function () {
  var HERE = 'https://closedhand.com/';
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-send-link]');
    if (!b) return;
    document.dispatchEvent(new CustomEvent('ch-send-link'));
    var words = b.querySelector('.send-link-words') || b;
    if (navigator.share) return navigator.share({ title: 'Closedhand', url: HERE }).catch(function () {});
    if (navigator.clipboard) navigator.clipboard.writeText(HERE).then(function () { words.textContent = 'Link copied'; }, function () {});
  });
})();
