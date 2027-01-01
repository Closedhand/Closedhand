// The Projects tab: each project as a card (its emoji and name, where it
// stands, when it last moved, its goal if it has one), with its page, an edit
// form and archiving. The goal is drawn by goals.js into the card's slot,
// and added in the form, as an optional part like instructions or context.
// The form starts one too: a name, any emoji, what it is about, and its
// context (files, notes, links, and emails, events or messages from connected
// apps). Context changes are kept in the form until Save, so Cancel undoes
// them. Chat changes the same projects (lib/projects.js); this tab is for
// control, and reading is done on each project's page.
(() => {
  const byId = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const btn = (cls, text, onclick) => { const b = el("button", cls, text); b.type = "button"; if (onclick) b.onclick = onclick; return b; };
  const KIND = { file: "File", note: "Note", link: "Link", email: "Email", event: "Event", message: "Message", page: "Page" };
  const markKey = (e) => String(e || "").replace(/[︎️\u{1F3FB}-\u{1F3FF}]/gu, "");
  let state = { projects: [], editing: null, archivedOpen: false };

  async function api(path, opts = {}) {
    const json = !(opts.body instanceof FormData);
    const res = await fetch(path, { ...opts, headers: json ? { "Content-Type": "application/json", ...(opts.headers || {}) } : opts.headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong. Try again."), { field: data.field });
    return data;
  }
  const shortDate = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  function showError(msg) { const e = byId("projects-error"); e.textContent = msg || ""; e.hidden = !msg; }

  async function load() {
    try {
      const [projects] = await Promise.all([api("/api/projects"), window.goalCards ? window.goalCards.load() : null]);
      state.projects = projects.projects; showError(""); render();
    } catch (e) { showError(e.message); }
  }

  // ---- Any emoji: Unicode's whole set, searchable, loaded on first open ----
  let emojiList = null;
  async function emojis() {
    if (!emojiList) emojiList = fetch("/emoji-list.json").then((r) => r.json()).then((d) => d.groups);
    return emojiList;
  }
  function picker(current, taken, onPick) {
    const box = el("div", "emoji-picker");
    const search = el("input", "emoji-search"); search.type = "search"; search.placeholder = "Search emoji"; search.setAttribute("aria-label", "Search emoji");
    const tabs = el("div", "emoji-tabs"); tabs.setAttribute("role", "tablist");
    const grid = el("div", "emoji-grid");
    box.append(search, tabs, grid);
    let groups = [], group = 0;
    const cell = ([e, words]) => {
      const name = words.split("|")[0];
      const owner = taken.get(markKey(e));
      const b = btn("emoji-cell" + (markKey(e) === markKey(current) ? " on" : ""), e);
      b.title = owner ? `${name}: already marks ${owner}` : name;
      b.setAttribute("aria-label", b.title);
      if (owner) b.disabled = true;
      else b.onclick = () => onPick(e);
      return b;
    };
    const show = () => {
      grid.textContent = "";
      const q = search.value.trim().toLowerCase();
      const list = q ? groups.flatMap((g) => g[1]).filter(([, w]) => w.toLowerCase().includes(q)).slice(0, 160) : (groups[group] || [null, []])[1];
      if (!list.length) grid.append(el("p", "emoji-none", "No emoji by that name."));
      for (const x of list) grid.append(cell(x));
      tabs.querySelectorAll("button").forEach((t, i) => t.classList.toggle("on", !q && i === group));
    };
    emojis().then((g) => {
      groups = g;
      g.forEach(([label, list], i) => {
        const t = btn("emoji-tab", list[0][0], () => { group = i; search.value = ""; show(); });
        t.title = label; t.setAttribute("aria-label", label); t.setAttribute("role", "tab");
        tabs.append(t);
      });
      show();
    }).catch(() => grid.append(el("p", "emoji-none", "The emoji list did not load. Type or paste an emoji instead.")));
    search.oninput = show;
    return box;
  }

  // ---- The form, for a new project or for changing one ----
  function field(label, control, hint, optional) {
    const f = el("label", "project-field");
    const name = el("span", "project-label", label);
    if (optional) name.append(el("span", "project-optional", "Optional"));
    f.append(name, control);
    if (hint) f.append(el("span", "project-hint", hint));
    return f;
  }

  function form(p) {
    const f = el("form", "project-form");
    // Editing a project: the way back to all of them, at the top.
    if (p) f.append(btn("project-back", "\u2190 All projects", closeForms));
    const name = el("input"); name.type = "text"; name.maxLength = 80; name.placeholder = "e.g. House move, or Acme website"; name.value = p ? p.name : "";

    // Emoji: typed or pasted, or chosen from the picker.
    const emojiWrap = el("div", "project-field");
    emojiWrap.append(el("span", "project-label", "Emoji"));
    const emojiRow = el("div", "project-emoji-row");
    const emoji = el("input", "project-emoji"); emoji.type = "text"; emoji.maxLength = 16; emoji.setAttribute("aria-label", "Emoji"); emoji.value = p ? p.emoji : "";
    const taken = new Map(state.projects.filter((x) => x.status === "active" && (!p || x.id !== p.id)).map((x) => [markKey(x.emoji), x.name]));
    let pick = null;
    const choose = btn("goal-small", "Choose emoji", () => {
      if (pick) { pick.remove(); pick = null; choose.textContent = "Choose emoji"; return; }
      pick = picker(emoji.value, taken, (e) => { emoji.value = e; emoji.dispatchEvent(new Event("input", { bubbles: true })); pick.remove(); pick = null; choose.textContent = "Choose emoji"; });
      emojiWrap.append(pick); choose.textContent = "Close";
      pick.querySelector("input").focus();
    });
    emojiRow.append(emoji, choose, el("span", "project-hint", "It marks the project in every chat."));
    emojiWrap.append(emojiRow);

    const about = el("textarea"); about.rows = 2; about.maxLength = 600; about.placeholder = "e.g. Moving from our flat in Leeds to a house in York in March"; about.value = p ? p.about || "" : "";
    const instructions = el("textarea"); instructions.rows = 3; instructions.maxLength = 4000; instructions.placeholder = "e.g. Always use the Leeds address on forms until the move"; instructions.value = p ? p.instructions || "" : "";

    // Context: what it has now, what is being added, what is being taken out.
    const have = p ? [...(p.context || [])] : [];
    const adding = [], files = [], items = [];
    const removing = new Set();
    const list = el("div", "project-context");
    const drawList = () => {
      list.textContent = "";
      const rows = [...have.filter((c) => !removing.has(c.id)), ...adding, ...items, ...files.map((x) => ({ kind: "file", title: x.name, pending: x }))];
      if (!rows.length) list.append(el("p", "project-hint", "Nothing yet. Add what Closedhand should know or have to hand for it."));
      for (const c of rows) {
        const row = el("div", "context-row");
        // A note shows the start of what it says, not only its title.
        const title = el("span", "context-title", c.title || c.url || String(c.text || "").split("\n")[0]);
        if (c.kind === "note" && c.text) {
          const start = String(c.text).replace(/\s+/g, " ").trim();
          title.append(el("span", "context-meta", start.length > 140 ? start.slice(0, 140) + "\u2026" : start));
        }
        row.append(el("span", "context-kind", KIND[c.kind] || "Item"), title);
        row.append(btn("goal-small goal-quiet", "Remove", () => {
          if (c.pending) files.splice(files.indexOf(c.pending), 1);
          else if (adding.includes(c)) adding.splice(adding.indexOf(c), 1);
          else if (items.includes(c)) items.splice(items.indexOf(c), 1);
          else removing.add(c.id);
          drawList();
        }));
        list.append(row);
      }
    };
    drawList();

    // The same choices as on the project's page (project-context.js), kept
    // in the form until Save.
    const adder = window.ProjectContext.adder((x) => {
      if (x.kind === "files") files.push(...x.files);
      else if (x.kind === "item") items.push(x.item);
      else adding.push(x.kind === "note" ? { kind: "note", title: x.title, text: x.text } : { kind: "link", url: x.url, title: x.title });
      drawList();
    }, { added: (it) => have.some((c) => c.id === it.id && !removing.has(c.id)) || items.some((c) => c.id === it.id) });

    const contextWrap = el("div", "project-field");
    const contextLabel = el("span", "project-label", "Files and notes"); contextLabel.append(el("span", "project-optional", "Optional"));
    contextWrap.append(contextLabel, el("span", "project-hint", "What you add for Closedhand to work from. What Closedhand learns as the project goes on shows on the project's page."), list, adder);

    f.append(field("Name", name), emojiWrap, field("What it's about", about, "A sentence or two on what it is.", true),
      field("Instructions", instructions, "How Closedhand should handle anything in this project, one a line.", true), contextWrap);

    // A goal, for a project that is one: optional, and shut until asked for.
    let goal = null;
    if (window.goalCards && !(p && window.goalCards.has(p.id))) {
      const goalWrap = el("div", "project-field");
      const goalLabel = el("span", "project-label", "Goal"); goalLabel.append(el("span", "project-optional", "Optional"));
      const open = btn("goal-small", "Add a goal", () => { goal = window.goalCards.fields(); open.replaceWith(goal.box); goal.focus(); });
      goalWrap.append(goalLabel, el("span", "project-hint", "For something you want to achieve or keep doing. Closedhand checks in on it and keeps count."), open);
      f.append(goalWrap);
    }

    const buttons = el("div", "goal-new-actions");
    const save = el("button", "", p ? "Save" : "Start project"); save.type = "submit";
    buttons.append(save, btn("goal-small goal-quiet", "Cancel", closeForms));
    f.append(buttons);
    // What is still needed is said at its field (needsField, the dashboard's
    // one way), never only in a line under the whole tab.
    const fieldOf = { name, emoji: emojiRow };
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      if (!name.value.trim()) return window.needsField(name, "Give it a name.");
      if (!emoji.value.trim()) return window.needsField(emojiRow, "Choose one emoji for it.");
      if (goal && goal.missing()) return;
      save.disabled = true;
      try {
        const typed = adding.map((c) => (c.kind === "note" ? { kind: "note", title: c.title, text: c.text } : { kind: "link", url: c.url, title: c.title }));
        const refs = items.map((c) => ({ source: c.source, ref: c.ref }));
        let saved;
        if (p) {
          saved = (await api(`/api/projects/${p.id}`, { method: "PATCH", body: JSON.stringify({ name: name.value, emoji: emoji.value, about: about.value, instructions: instructions.value, add_context: typed, add_items: refs }) })).project;
          for (const id of removing) saved = (await api(`/api/projects/${p.id}`, { method: "PATCH", body: JSON.stringify({ remove_context: id }) })).project;
        } else {
          saved = (await api("/api/projects", { method: "POST", body: JSON.stringify({ name: name.value, emoji: emoji.value, about: about.value, instructions: instructions.value, context: typed, items: refs }) })).project;
        }
        const wanted = goal && goal.value();
        if (wanted) await window.goalCards.add(saved.id, wanted);
        if (files.length) {
          const fd = new FormData();
          for (const file of files) fd.append("files", file);
          const up = await api(`/api/projects/${saved.id}/files`, { method: "POST", body: fd });
          if (up.refused && up.refused.length) showError(`Closedhand doesn't open ${up.refused.join(", ")}, so ${up.refused.length === 1 ? "it was" : "they were"} left out.`);
        }
        state.editing = null;
        if (!p) openNew(false);
        await load();
        window.inPlace.back("project-form");
      } catch (e) { if (fieldOf[e.field]) window.needsField(fieldOf[e.field], e.message); else showError(e.message); save.disabled = false; }
    };
    if (p) f.append(moreActions(p));
    return f;
  }

  // Merging, inside the edit form: rare, and final.
  function moreActions(p) {
    const box = el("div", "project-more");
    const others = state.projects.filter((x) => x.id !== p.id);
    if (others.length) {
      const row = el("div", "project-merge");
      const pick = el("select"); pick.setAttribute("aria-label", "Project to merge into this one");
      pick.append(new Option("Merge another project into this one…", ""));
      for (const o of others) pick.append(new Option(`${o.emoji} ${o.name}`, o.id));
      row.append(pick, btn("goal-small", "Merge", async () => {
        if (!pick.value) return window.needsField(row, "Choose another project to merge into this one.");
        try { await api(`/api/projects/${p.id}/merge`, { method: "POST", body: JSON.stringify({ from: pick.value }) }); state.editing = null; await load(); window.inPlace.back("project-form"); } catch (e) { showError(e.message); }
      }));
      box.append(row);
    }
    return box;
  }

  // The two ways into a project, drawn in the app's one line style.
  const ICON = {
    page: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  };
  const way = (tag, kind, text) => { const n = el(tag, "goal-small project-way"); n.insertAdjacentHTML("beforeend", ICON[kind]); n.append(el("span", null, text)); return n; };

  // A project's card leads into it two ways, as equals: its page, where it
  // stands in full, and its conversation in the web chat. The whole card opens
  // the page, through its one Open page link (.card-stretch, interface.css),
  // so nothing on it is a link with buttons inside. Edit, Archive and Delete
  // sit quietly at its foot, as on the page's own bar; Delete asks first.
  function card(p) {
    if (state.editing === p.id) { const wrap = el("div", "goal-card project-card editing"); wrap.append(form(p)); return wrap; }
    const archived = p.status === "archived";
    const c = el("div", "goal-card project-card card-stretch-host" + (archived ? " archived" : ""));
    c.dataset.project = p.id;
    if (archived) { c.dataset.pick = p.id; c.dataset.pickName = p.name; }
    const head = el("div", "project-head");
    const titles = el("div", "project-titles");
    const when = archived && p.archived_at ? `Archived ${shortDate(p.archived_at)}` : `Updated ${shortDate(p.last_touched)}`;
    titles.append(el("span", "project-name", p.name), el("span", "project-when", when + (p.expected_end ? ` · until ${shortDate(p.expected_end)}` : "")));
    head.append(el("span", "project-mark", p.emoji), titles);
    c.append(head);
    if (p.summary) c.append(el("p", "project-summary", p.summary));
    const goal = el("div", "project-goal"); goal.dataset.goalFor = p.id; goal.dataset.goalEmoji = p.emoji;
    c.append(goal);
    const foot = el("div", "project-foot");
    const ways = el("div", "project-actions");
    const page = way("a", "page", "Open page"); page.classList.add("card-stretch"); page.href = `/page/project/${p.id}`;
    ways.append(page);
    // Its conversation opens in the web chat: under the panel, or from the
    // dashboard's own page at the web chat's address for it.
    if (window.parent !== window && window.parent.openConversation) {
      const talk = way("button", "chat", "Open conversation"); talk.type = "button";
      talk.onclick = () => { window.parent.openConversation(p.id); if (window.parent.closeDashSlide) window.parent.closeDashSlide(); };
      ways.append(talk);
    } else if (window.parent === window) {
      const talk = way("a", "chat", "Open conversation"); talk.href = `/#project/${p.id}`;
      ways.append(talk);
    }
    const manage = el("div", "project-manage");
    const edit = btn("project-quiet", "Edit", () => { window.inPlace.open("project-form", closeForms, editOf(p.id)); state.editing = p.id; render(); });
    edit.dataset.edits = "";
    manage.append(
      edit,
      btn("project-quiet", archived ? "Bring back" : "Archive", async (ev) => {
        ev.target.disabled = true;
        try { await api(`/api/projects/${p.id}`, { method: "PATCH", body: JSON.stringify({ archived: !archived }) }); await load(); } catch (e) { ev.target.disabled = false; showError(e.message); }
      }),
      btn("project-quiet danger", "Delete", () => askDelete(c, p)),
    );
    foot.append(ways, manage);
    c.append(foot);
    return c;
  }

  // In the card, in the words the page's own Delete uses: what goes and what
  // stays. Gone, the web chat leaves its conversation if it is open there.
  function askDelete(c, p) {
    const open = c.querySelector(".project-confirm");
    if (open) { open.querySelector(".project-confirm-keep").focus(); return; }
    const box = el("div", "project-confirm");
    box.setAttribute("role", "group");
    // The words its page and chat use, from the server (deleteAsk); its
    // routines, when it has any, go too only if ticked.
    const ask = p.deleteAsk, words = el("span", null, ask.keep);
    box.append(words);
    let also = null;
    if (ask.with) {
      const label = el("label", "project-confirm-also");
      also = el("input"); also.type = "checkbox";
      also.onchange = () => { words.textContent = also.checked ? ask.with : ask.keep; };
      label.append(also, ` Delete ${ask.routines === 1 ? "its routine" : "its routines"} too`);
      box.append(label);
    }
    const yes = btn("project-confirm-yes", "Delete", async () => {
      yes.disabled = true;
      try {
        await api(`/api/projects/${p.id}`, { method: "DELETE", ...(also && also.checked ? { body: JSON.stringify({ routines: true }) } : {}) });
        if (window.parent !== window && window.parent.projectGone) window.parent.projectGone(p.id);
        c.classList.add("leaving");
        setTimeout(load, 220);
      } catch (e) { yes.disabled = false; showError(e.message); }
    });
    const keep = btn("project-confirm-keep", "Keep it", () => box.remove());
    box.append(yes, keep);
    c.append(box);
    keep.focus();
  }

  // Several archived projects deleted at once (pick-list.js), as one is: each
  // with its conversation, its routines left running.
  function clearing(old) {
    window.pickList(old, {
      name: "projects",
      about: "Archived projects stay here until you delete them or bring them back.",
      things: (n) => n === 1 ? "1 project" : `${n} projects`,
      ask: (n) => n === 1 ? "Delete this project, its conversation and its Context Notes? Its files and Pinned Facts stay, and any routines keep running."
        : `Delete these ${n} projects, their conversations and their Context Notes? Their files and Pinned Facts stay, and any routines keep running.`,
      remove: async (ids) => {
        for (const id of ids) {
          await api(`/api/projects/${id}`, { method: "DELETE" });
          if (window.parent !== window && window.parent.projectGone) window.parent.projectGone(id);
        }
      },
      reload: load,
    });
  }

  function render() {
    const list = byId("projects-list"); list.textContent = "";
    const active = state.projects.filter((p) => p.status === "active");
    const archived = state.projects.filter((p) => p.status === "archived");
    if (!active.length && byId("project-new").hidden) {
      list.append(el("p", "goal-empty", "No projects yet."));
    }
    for (const p of active) list.append(card(p));
    const old = byId("projects-archived"); old.textContent = "";
    if (archived.length) {
      // The same fold as every archived list (dashboard.html archiveRow).
      const row = btn("mc-section-label archive-row", "Archived ", () => { if (state.archivedOpen) window.pickList.end("projects"); state.archivedOpen = !state.archivedOpen; render(); });
      row.setAttribute("aria-expanded", String(state.archivedOpen));
      row.append(el("span", "count", `\u00b7 ${archived.length}`), el("span", "chevron-down"));
      old.append(row);
      if (state.archivedOpen) {
        old.append(el("div", "pick-bar"));
        for (const p of archived) old.append(card(p));
        window.foldList(old.querySelectorAll(".project-card"), { name: "projects-archived" });
        clearing(old);
      }
    }
    if (window.goalCards) window.goalCards.render();
    showWanted();
  }

  // #projects/<id>: the tab opened at that project, from its name above its
  // conversation in the web chat or its page's Back; #projects/<id>/edit
  // opens its form, from the page's Edit.
  function showWanted() {
    const m = location.hash.match(/^#projects\/([0-9a-f-]{36})(\/edit)?$/i);
    if (!m) return;
    const p = state.projects.find((x) => x.id === m[1]);
    if (p && m[2]) { history.replaceState(null, "", "#projects/" + p.id); window.inPlace.open("project-form", closeForms, editOf(p.id)); state.editing = p.id; render(); return; }
    if (p && p.status === "archived" && !state.archivedOpen) { state.archivedOpen = true; render(); return; }
    const at = document.querySelector(`.project-card[data-project="${m[1]}"]`);
    if (at) at.scrollIntoView({ block: "center" });
  }
  window.showWantedProject = showWanted;
  // A project's form, new or changed, is a step in the dashboard
  // (in-place.js): Back, Cancel or closing the dashboard closes it and puts
  // the person back where they were.
  // The list is drawn again as a form closes: focus goes back to the card's
  // new Edit, not the one that was pressed.
  const editOf = (id) => () => [...document.querySelectorAll(`.project-card[data-project="${id}"] .project-quiet`)].find((b) => b.dataset.edits);
  function closeForms() {
    state.editing = null;
    if (!byId("project-new").hidden) openNew(false); else render();
    window.inPlace.back("project-form");
  }

  function openNew(show) {
    if (show) window.inPlace.open("project-form", closeForms);
    byId("project-new-toggle").hidden = show;
    const next = show ? form(null) : el("form", "project-form");
    next.id = "project-new"; next.hidden = !show;
    byId("project-new").replaceWith(next);
    if (show) next.querySelector("input").focus();
    render();
  }

  window.loadProjects = load;
  document.addEventListener("DOMContentLoaded", () => {
    byId("project-new-toggle").onclick = () => openNew(true);
    // A link straight to #projects opens the tab before this deferred script
    // has run, so the tab's own load found nothing to call and the list
    // stayed empty until another tab was clicked.
    if (byId("tab-projects")?.classList.contains("active")) load();
  });
})();
