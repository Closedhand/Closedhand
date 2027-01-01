// A project's page: its Context ends with the dashed "+ Add" tile every list
// people can add to ends with, opening the same choices as the project's form
// on the dashboard (project-context.js). Each is saved at once, and the page
// shows it: files, a note or a link straight away, things from apps when
// their search is closed. Its bar archives, brings back and deletes it, and
// an open item's circle closes that item.
(() => {
  const bar = document.querySelector("header.bar[data-project]");
  if (!bar) return;
  const id = bar.dataset.project;
  // The web chat, when the page is open over it (the dashboard, or the page
  // panel beside a conversation).
  let chat = null;
  try { if (window.parent !== window && window.parent.location.origin === location.origin) chat = window.parent; } catch (e) {}
  const send = async (method, body) => {
    const res = await fetch(`/api/projects/${id}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
    return data;
  };
  const failed = (e, near) => {
    const note = document.createElement("p");
    note.className = "banner"; note.setAttribute("role", "alert"); note.textContent = e.message;
    near.after(note);
  };
  const archive = bar.querySelector("[data-archive]");
  archive.onclick = async () => {
    archive.disabled = true;
    try { await send("PATCH", { archived: archive.dataset.archive === "1" }); location.reload(); } catch (e) { archive.disabled = false; failed(e, bar); }
  };
  const ask = document.querySelector("[data-confirm]");
  bar.querySelector("[data-delete]").onclick = () => { ask.hidden = false; ask.querySelector("[data-delete-no]").focus(); };
  ask.querySelector("[data-delete-no]").onclick = () => { ask.hidden = true; };
  // Its routines, when it has any, go too only if ticked; the question says
  // which way it is.
  const withRoutines = ask.querySelector("[data-with-routines]"), words = ask.querySelector("[data-ask]");
  if (withRoutines) withRoutines.onchange = () => { words.textContent = withRoutines.checked ? words.dataset.with : words.dataset.keep; };
  ask.querySelector("[data-delete-yes]").onclick = async (ev) => {
    ev.target.disabled = true;
    try {
      await send("DELETE", withRoutines && withRoutines.checked ? { routines: true } : undefined);
      // The web chat leaves its conversation if it is the one open there.
      if (chat && chat.projectGone) chat.projectGone(id);
      location.href = "/dashboard#projects";
    } catch (e) { ev.target.disabled = false; failed(e, ask); }
  };
  // Opened from its card in the dashboard over the web chat, the page leads
  // into its conversation there, as the card does. Beside the conversation
  // (the web chat's page panel), it is already in view.
  let inDashboard = false;
  try { inDashboard = !!window.frameElement && window.frameElement.id === "dashIframe"; } catch (e) {}
  const titles = document.querySelector(".hero .titles");
  // Its conversation opens in the web chat: under the dashboard's panel, or,
  // opened from the dashboard's own page, at the web chat's address for it.
  const own = window.parent === window;
  if (titles && (own || inDashboard && chat && chat.openConversation)) {
    const talk = document.createElement(own ? "a" : "button");
    if (own) talk.href = `/#project/${id}`; else talk.type = "button";
    talk.className = "talk";
    talk.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>');
    talk.append(Object.assign(document.createElement("span"), { textContent: "Open conversation" }));
    if (!own) talk.onclick = () => { chat.openConversation(id); if (chat.closeDashSlide) chat.closeDashSlide(); };
    titles.append(talk);
  }
  for (const box of document.querySelectorAll("[data-close-open]")) {
    box.onclick = async () => {
      const li = box.closest("li");
      box.disabled = true;
      try {
        await send("PATCH", { close_open: box.dataset.closeOpen });
        li.classList.add("closing");
        setTimeout(() => {
          const list = li.parentElement, count = list.parentElement.querySelector("h2 .count");
          li.remove();
          if (!list.children.length) list.parentElement.remove();
          else if (count) count.textContent = String(list.children.length);
        }, 300);
      } catch (e) { box.disabled = false; failed(e, li); }
    };
  }
})();

(() => {
  const host = document.querySelector("[data-add-context]");
  if (!host || !window.ProjectContext) return;
  const id = host.dataset.addContext;
  async function call(path, opts) {
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
    return data;
  }
  const patch = (body) => call(`/api/projects/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const have = new Set([...document.querySelectorAll("[data-ctx-id]")].map((n) => n.dataset.ctxId));
  let fromApps = false;
  const tile = host.querySelector(".add-tile");
  tile.onclick = () => {
    tile.hidden = true;
    host.append(window.ProjectContext.adder(async (x) => {
      if (x.kind === "item") { await patch({ add_items: [{ source: x.item.source, ref: x.item.ref }] }); have.add(x.item.id); fromApps = true; return; }
      if (x.kind === "files") {
        const fd = new FormData();
        for (const f of x.files) fd.append("files", f);
        const up = await call(`/api/projects/${id}/files`, { method: "POST", body: fd });
        if (up.refused && up.refused.length) { setTimeout(() => location.reload(), 2500); throw new Error(`Closedhand doesn't open ${up.refused.join(", ")}, so ${up.refused.length === 1 ? "it was" : "they were"} left out.`); }
      } else {
        await patch({ add_context: [x.kind === "note" ? { kind: "note", title: x.title, text: x.text } : { kind: "link", url: x.url, title: x.title }] });
      }
      location.reload();
    }, { added: (it) => have.has(it.id), closed: () => { if (fromApps) location.reload(); } }));
  };
})();
