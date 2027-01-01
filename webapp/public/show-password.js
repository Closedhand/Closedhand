/* The eye in a field where the dashboard password is typed (setup, the
   sign-in page, the Wallet): pressed, the password shows until it is pressed
   again or sent. Every input marked data-show-password gets one. */
(function () {
  'use strict';
  var EYE = '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.75"/>';
  function add(input) {
    var wrap = document.createElement('span'), eye = document.createElement('button');
    wrap.className = 'pw-wrap';
    eye.type = 'button'; eye.className = 'pw-eye';
    eye.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + EYE + '<path class="pw-slash" d="M4.5 19.5 19.5 4.5"/></svg>';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input); wrap.appendChild(eye);
    function show(on) {
      var from = input.selectionStart, to = input.selectionEnd, typing = document.activeElement === input;
      input.type = on ? 'text' : 'password';
      wrap.classList.toggle('is-shown', on);
      eye.setAttribute('aria-label', on ? 'Hide password' : 'Show password');
      eye.title = on ? 'Hide password' : 'Show password';
      // Changing the type moves the cursor to the start in some browsers.
      if (typing && from !== null) try { input.setSelectionRange(from, to); } catch (_) {}
    }
    show(false);
    input.spellcheck = false; input.setAttribute('autocapitalize', 'none'); input.setAttribute('autocorrect', 'off');
    // Pressing the eye leaves the cursor where it was.
    eye.addEventListener('mousedown', function (e) { e.preventDefault(); });
    eye.addEventListener('click', function () { show(input.type === 'password'); });
    // Sent as a password, so the browser offers to save it as one.
    if (input.form) input.form.addEventListener('submit', function () { show(false); }, true);
  }
  document.querySelectorAll('input[data-show-password]').forEach(add);
})();
