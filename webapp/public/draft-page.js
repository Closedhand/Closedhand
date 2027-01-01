// The draft review page (webapp/draft-page.js). Send, once pressed, says it
// is sending and can't be pressed twice; the server also sends a draft only
// once. Edit opens the subject and wording where they stand, and Save writes
// them into the draft without leaving the page: what the server answers
// takes the page's place, saved and ready to send. Words typed and not saved
// are never lost to a slip: leaving asks first, and a save that did not go
// through keeps them. Times read in this device's own zone.
(function () {
  var main = document.querySelector("main");
  var editor = null; // { form, subject, wording, was, saving }

  function sendForm() {
    var form = document.querySelector("form.send");
    if (!form) return;
    var button = form.querySelector(".go");
    var label = form.querySelector(".label");
    form.addEventListener("submit", function (e) {
      if (form.classList.contains("sending")) { e.preventDefault(); return; }
      form.classList.add("sending");
      button.setAttribute("aria-busy", "true");
      label.textContent = "Sending…";
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
    });
  }

  // A field as tall as its words, where the browser can't do it itself.
  var sizesItself = window.CSS && CSS.supports && CSS.supports("field-sizing", "content");
  function fit(field) {
    if (sizesItself || !field) return;
    field.style.height = "auto";
    field.style.height = field.scrollHeight + 2 + "px";
  }

  function changed() {
    return !!editor && (editor.subject.value !== editor.was.subject || editor.wording.value !== editor.was.wording);
  }
  function startEditing(focus) {
    document.body.classList.add("editing");
    fit(editor.subject); fit(editor.wording);
    if (focus) {
      var w = editor.wording;
      w.focus({ preventScroll: true });
      var end = w.value.length;
      try { w.setSelectionRange(end, end); } catch (_) {}
      w.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
  }
  function stopEditing() {
    editor.subject.value = editor.was.subject;
    editor.wording.value = editor.was.wording;
    document.body.classList.remove("editing");
    if (location.search) history.replaceState(null, "", location.pathname);
    var problem = editor.form.querySelector(".notice.problem");
    if (problem) problem.remove();
    var edit = document.querySelector("a.edit");
    if (edit) edit.focus({ preventScroll: true });
  }
  function problem(text) {
    var p = editor.form.querySelector(".notice.problem");
    if (!p) {
      p = document.createElement("p");
      p.className = "notice problem";
      p.setAttribute("role", "alert");
      editor.form.querySelector("dl.who").before(p);
    }
    p.textContent = text;
  }
  function saving(on) {
    var bar = editor.form.querySelector(".send");
    var button = bar.querySelector(".go");
    editor.saving = on;
    bar.classList.toggle("saving", on);
    button.disabled = on;
    if (on) button.setAttribute("aria-busy", "true"); else button.removeAttribute("aria-busy");
    bar.querySelector(".label").textContent = on ? "Saving…" : "Save";
  }

  function editForm() {
    var form = document.querySelector("form.draft");
    if (!form) { editor = null; return; }
    editor = { form: form, subject: form.querySelector("textarea.subject"), wording: form.querySelector("textarea.wording"), saving: false };
    editor.was = { subject: editor.subject.value, wording: editor.wording.value };
    var edit = document.querySelector("a.edit");
    if (edit) edit.addEventListener("click", function (e) { e.preventDefault(); startEditing(true); });
    var cancel = form.querySelector("a.cancel");
    // After a save that did not go through, Cancel reloads: the page then
    // shows the draft as the mailbox has it now.
    if (cancel && !form.hasAttribute("data-typed")) cancel.addEventListener("click", function (e) {
      e.preventDefault();
      if (!changed()) return stopEditing();
      // Asked in place of Cancel, the way every page asks (ask.js).
      window.askFirst(cancel, { text: "Discard your changes?", yes: "Discard", no: "Keep editing" }).then(function (answer) {
        if (answer) stopEditing();
      });
    });
    [editor.subject, editor.wording].forEach(function (f) { f.addEventListener("input", function () { fit(f); }); });
    // A subject is one line: Return moves on to the wording.
    editor.subject.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); editor.wording.focus(); }
    });
    form.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
      // Esc inside the question answers it (ask.js); anywhere else it is Cancel.
      else if (e.key === "Escape" && cancel && !e.target.closest(".ask")) { e.preventDefault(); cancel.click(); }
    });
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (editor.saving) return;
      // Nothing changed: back to reading, with nothing to write.
      if (!changed() && !form.hasAttribute("data-typed")) { stopEditing(); return; }
      saving(true);
      fetch(form.action, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(new FormData(form)) })
        .then(function (r) {
          return r.text().then(function (text) {
            // The mailbox not answering: the words stay where they are.
            if (!r.ok && r.status !== 404) throw new Error("not saved");
            var next = new DOMParser().parseFromString(text, "text/html");
            editor = null;
            main.innerHTML = next.querySelector("main").innerHTML;
            document.body.className = next.body.className;
            document.title = next.title;
            history.replaceState(null, "", location.pathname);
            ready();
            var said = document.querySelector(".saved, .notice");
            if (said && said.getBoundingClientRect().top < 0) said.scrollIntoView({ block: "center", behavior: "smooth" });
            if (editor && document.body.classList.contains("editing")) editor.wording.focus({ preventScroll: true });
          });
        })
        .catch(function () {
          if (!editor) return;
          saving(false);
          problem("Your changes didn't save just now. Try again.");
        });
    });
    if (document.body.classList.contains("editing")) startEditing(!form.querySelector(".notice"));
  }

  function localTimes() {
    var times = document.querySelectorAll("time[datetime]");
    for (var i = 0; i < times.length; i++) {
      var d = new Date(times[i].getAttribute("datetime"));
      if (!isNaN(d)) times[i].textContent = d.toLocaleString([], { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
    }
  }

  function ready() { sendForm(); editForm(); localTimes(); }
  ready();

  // Leaving with words typed and not saved asks first.
  window.addEventListener("beforeunload", function (e) {
    if (!editor || editor.saving || !document.body.classList.contains("editing") || !changed()) return;
    e.preventDefault();
    e.returnValue = "";
  });
  // Back to this page from the next one: ready to press again.
  window.addEventListener("pageshow", function (e) {
    if (!e.persisted) return;
    var form = document.querySelector("form.send");
    if (!form) return;
    form.classList.remove("sending");
    form.querySelector(".go").removeAttribute("aria-busy");
    form.querySelector(".label").textContent = "Send";
  });
})();
