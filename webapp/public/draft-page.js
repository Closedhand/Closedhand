// The draft review page (webapp/draft-page.js). Send, once pressed, says it
// is sending and can't be pressed twice; the server also sends a draft only
// once. Times read in this device's own zone.
(function () {
  var form = document.querySelector("form.send");
  if (form) {
    var button = form.querySelector("button");
    var label = form.querySelector(".label");
    form.addEventListener("submit", function (e) {
      if (form.classList.contains("sending")) { e.preventDefault(); return; }
      form.classList.add("sending");
      button.setAttribute("aria-busy", "true");
      label.textContent = "Sending…";
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
    });
    // Back to this page from the next one: ready to press again.
    window.addEventListener("pageshow", function (e) {
      if (!e.persisted) return;
      form.classList.remove("sending");
      button.removeAttribute("aria-busy");
      label.textContent = "Send";
    });
  }
  var times = document.querySelectorAll("time[datetime]");
  for (var i = 0; i < times.length; i++) {
    var d = new Date(times[i].getAttribute("datetime"));
    if (!isNaN(d)) times[i].textContent = d.toLocaleString([], { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  }
})();
