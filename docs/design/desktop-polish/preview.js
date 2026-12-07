"use strict";

const byId = id => document.getElementById(id);
const make = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
};

const providers = {
  codex: { name: "Codex", mark: "CX" },
  claude: { name: "Claude Code", mark: "CL" },
  gemini: { name: "Gemini CLI", mark: "GM" },
  deepseek: { name: "DeepSeek Harness", mark: "DS" },
  local: { name: "Multi-AI", mark: "MA" }
};
const profiles = [
  { id: "codex-a", name: "Codex A", provider: "codex", identity: "dev-a@example.invalid", state: "Connected", value: "0% remaining", window: "5-hour window", seen: "9:40 AM", context: "Resets at 11:40 AM", warning: true },
  { id: "codex-b", name: "Codex B", provider: "codex", identity: "dev-b@example.invalid", state: "Connected", value: "81% remaining", window: "5-hour window", seen: "10:20 AM", context: "Eligible for the archive project" },
  { id: "claude", name: "Claude Desktop", provider: "claude", identity: "Organization unconfirmed", state: "Confirm organization", value: "37% used", window: "Previous organization sample", seen: "yesterday, 6:20 PM", context: "Routing waits for a confirmed organization", warning: true },
  { id: "gemini-a", name: "Gemini A", provider: "gemini", identity: "atlas-a@example.invalid", state: "Connected", value: "58% remaining", window: "Pro model group", seen: "9:47 AM", context: "Daily window resets at 4:00 PM" },
  { id: "gemini-b", name: "Gemini B", provider: "gemini", identity: "atlas-b@example.invalid", state: "Verified", value: "22% remaining", window: "Pro model group", seen: "10:00 AM", context: "Daily window resets at 4:00 PM" },
  { id: "deepseek", name: "DeepSeek Harness", provider: "deepseek", identity: "Local Harness profile", state: "Connected", value: "CNY 32.50", window: "Prepaid balance", seen: "10:18 AM", context: "Balance reported by the local Harness" }
];
const projects = [
  { id: "work", name: "Atlas Notes", path: "Projects/atlas-notes", next: "gemini-b", reason: "Codex A reached its 5-hour limit until 11:40 AM. Gemini B is next for this project." },
  { id: "archive", name: "Atlas Notes", path: "Archive/atlas-notes", next: "codex-b", reason: "Codex B is the first available account for this project." }
];
const chats = [
  { id: "csv", project: "work", title: "Fix blank lines in CSV imports", source: "claude", messages: [
    ["You", "Blank rows in this CSV become untitled notes. Can we skip them?"],
    ["Claude Code", "I traced the empty notes to splitRows in the CSV parser. A blank physical line currently becomes a row with one empty field."],
    ["You", "Keep the physical line numbers. They need to match the source file."],
    ["Claude Code", "We can skip an empty row when emitting notes and keep counting every source line. That preserves the row number in an import error."]
  ] },
  { id: "markdown", project: "work", title: "Tidy the Markdown export options", source: "gemini", messages: [
    ["You", "Keep fenced code blocks intact when exporting Markdown."],
    ["Gemini CLI", "The exporter can preserve the fence and language tag. I’ll keep that option beside the existing heading setting."]
  ] },
  { id: "dates", project: "work", title: "Review date parsing in the importer", source: "deepseek", titleOnly: true, messages: [] },
  { id: "cache", project: "work", title: "Explain the attachment cache", source: "codex", messages: [
    ["You", "Where does a repeated attachment get its cached preview?"],
    ["Codex", "The preview is associated with the file’s content hash, so importing the same file can reuse its thumbnail."]
  ] },
  { id: "csv-archive", project: "archive", title: "Fix blank lines in CSV imports", source: "codex", messages: [
    ["Codex", "The archive keeps the earlier fixture so we can compare old imports."]
  ] }
];

const drafts = new Map();
const expandedProjects = new Set(["work", "archive"]);
const refreshes = new Map();
let activeChat = null;
let found = [];
let selectedResult = -1;
let opener = null;
let newChatCount = 0;
const search = byId("search");
const draft = byId("draft");
const panel = byId("detail-panel");
const compact = window.matchMedia("(max-width: 1050px)");
const projectFor = chat => projects.find(project => project.id === chat.project);
const nextFor = project => profiles.find(profile => profile.id === project.next);

function definitions(entries) {
  const list = make("dl");
  for (const [term, value] of entries) list.append(make("dt", "", term), make("dd", "", value));
  return list;
}

function renderAccounts() {
  for (const p of profiles) {
    const card = make("section", "account");
    card.setAttribute("aria-label", p.name);
    const row = make("div", "account-row");
    const identity = make("div", "identity");
    const initials = make("span", "provider", providers[p.provider].mark);
    initials.setAttribute("aria-hidden", "true");
    const names = make("div");
    names.append(make("strong", "", p.name), make("small", "", p.identity));
    identity.append(initials, names);
    const amount = make("div", p.warning ? "amount warn" : "amount");
    amount.append(make("strong", "", p.value), make("small", "", p.window));
    const status = make("div", "row-status");
    const observed = make("span", "observed", "Observed " + p.seen);
    status.append(make("span", p.id === "claude" ? "state warn" : "state", p.state), observed);
    const actions = make("div", "row-actions");
    const refresh = make("button", "", "Refresh");
    const details = make("button", "", "Details");
    refresh.type = details.type = "button";
    refresh.setAttribute("aria-label", "Refresh " + p.name);
    details.setAttribute("aria-label", "Details for " + p.name);
    const extra = make("div", "account-detail");
    extra.id = "profile-" + p.id;
    extra.hidden = true;
    details.setAttribute("aria-controls", extra.id);
    details.setAttribute("aria-expanded", "false");
    extra.append(definitions([["Reading source", providers[p.provider].name], ["Profile", p.identity], ["Window", p.window], ["Last reading", p.seen], ["Routing", p.context]]));
    details.addEventListener("click", () => {
      extra.hidden = !extra.hidden;
      details.setAttribute("aria-expanded", String(!extra.hidden));
    });
    refresh.addEventListener("click", () => refreshProfile(p, refresh, observed));
    refresh.dataset.profile = p.id;
    actions.append(refresh, details);
    row.append(identity, amount, status, actions);
    card.append(row, extra);
    byId("account-list").append(card);
  }
}

function refreshProfile(profile, button, observed) {
  if (refreshes.has(profile.id)) return refreshes.get(profile.id);
  button.setAttribute("aria-disabled", "true");
  button.textContent = "Checking…";
  const done = new Promise(resolve => setTimeout(resolve, 450)).then(() => {
    // Checking the same fixture again must not give the older reading a new observation time.
    observed.textContent = "Checked just now · observed " + profile.seen;
    button.textContent = "Refresh";
    button.removeAttribute("aria-disabled");
    refreshes.delete(profile.id);
    byId("notice").textContent = profile.name + " checked in this preview.";
  });
  refreshes.set(profile.id, done);
  return done;
}

byId("refresh-all").addEventListener("click", async event => {
  const all = event.currentTarget;
  if (all.getAttribute("aria-disabled") === "true") return;
  all.setAttribute("aria-disabled", "true");
  all.textContent = "Checking…";
  for (const button of byId("account-list").querySelectorAll("button[data-profile]")) button.click();
  await Promise.all([...refreshes.values()]);
  all.removeAttribute("aria-disabled");
  all.textContent = "Refresh all";
  byId("notice").textContent = "All six sample profiles checked.";
});

function renderProjects() {
  const nav = byId("project-nav");
  nav.replaceChildren();
  for (const project of projects) {
    const group = make("details", "group");
    group.open = expandedProjects.has(project.id);
    const summary = make("summary", "", project.name);
    summary.append(make("small", "", project.path));
    group.append(summary);
    group.addEventListener("toggle", () => {
      if (!group.isConnected) return;
      if (group.open) expandedProjects.add(project.id);
      else expandedProjects.delete(project.id);
    });
    for (const chat of chats.filter(c => c.project === project.id)) {
      const button = make("button", "chat-link");
      button.type = "button";
      button.setAttribute("aria-label", chat.title + " · " + project.path);
      if (activeChat === chat) button.setAttribute("aria-current", "page");
      const badge = make("span", "mini", providers[chat.source].mark);
      badge.setAttribute("aria-hidden", "true");
      button.append(badge, make("span", "link-title", chat.title));
      if (activeChat !== chat && drafts.get(chat.id)?.text) button.append(make("span", "draft-flag", "Draft"));
      button.addEventListener("click", () => openChat(chat));
      group.append(button);
    }
    const add = make("button", "new-chat", "+ New chat");
    add.type = "button";
    add.setAttribute("aria-label", "New chat in " + project.path);
    add.addEventListener("click", () => {
      const chat = { id: "new-" + ++newChatCount, project: project.id, title: "New chat", source: "local", messages: [] };
      chats.push(chat);
      openChat(chat);
    });
    group.append(add);
    nav.append(group);
  }
}

function markText(el, value, query) {
  const at = value.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0 || !query) { el.textContent = value; return; }
  el.append(value.slice(0, at), make("mark", "", value.slice(at, at + query.length)), value.slice(at + query.length));
}

function excerpt(text, query) {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  let start = Math.max(0, at - 24);
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  let end = Math.min(text.length, at + query.length + 36);
  while (end < text.length && !/\s/.test(text[end])) end++;
  return (start ? "… " : "") + text.slice(start, end).trim() + (end < text.length ? " …" : "");
}

function selectResult(index) {
  selectedResult = index;
  const options = byId("results").children;
  Array.from(options).forEach((option, i) => option.setAttribute("aria-selected", String(i === index)));
  if (options[index]) {
    search.setAttribute("aria-activedescendant", options[index].id);
    options[index].scrollIntoView({ block: "nearest" });
  } else search.removeAttribute("aria-activedescendant");
}

function updateSearch() {
  const query = search.value.trim();
  const term = query.toLowerCase();
  byId("project-nav").hidden = !!term;
  byId("search-panel").hidden = !term;
  byId("clear").hidden = !search.value;
  byId("shortcut").hidden = !!search.value;
  search.setAttribute("aria-expanded", String(!!term));
  found = [];
  const list = byId("results");
  list.replaceChildren();
  if (term) for (const chat of chats) {
    if (chat.title.toLowerCase().includes(term)) found.push({ chat, message: -1 });
    chat.messages.forEach(([, body], i) => { if (body.toLowerCase().includes(term)) found.push({ chat, message: i }); });
  }
  found.forEach(({ chat, message }, i) => {
    const row = make("div", "option");
    row.id = "result-" + i;
    row.setAttribute("role", "option");
    const title = make("b");
    markText(title, chat.title, query);
    row.append(title);
    if (message >= 0) {
      const snippet = make("span");
      markText(snippet, excerpt(chat.messages[message][1], query), query);
      row.append(snippet);
    }
    row.append(make("small", "", projectFor(chat).path + " · " + providers[chat.source].name));
    row.addEventListener("click", () => openChat(chat, message));
    list.append(row);
  });
  byId("result-count").textContent = !term ? "" : found.length ? found.length + (found.length === 1 ? " match" : " matches") : "No matches";
  byId("empty-search").hidden = !term || !!found.length;
  selectResult(-1);
}

function clearSearch() {
  search.value = "";
  updateSearch();
}
search.addEventListener("input", updateSearch);
byId("clear").addEventListener("click", () => { clearSearch(); search.focus(); });
search.addEventListener("keydown", e => {
  if (e.isComposing) return;
  if (e.key === "Escape") { e.preventDefault(); clearSearch(); return; }
  if (!found.length) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const down = e.key === "ArrowDown";
    const next = selectedResult < 0 ? (down ? 0 : found.length - 1) : (selectedResult + (down ? 1 : -1) + found.length) % found.length;
    selectResult(next);
  } else if (e.key === "Enter") {
    e.preventDefault();
    const target = found[selectedResult < 0 ? 0 : selectedResult];
    openChat(target.chat, target.message);
  }
});

function rememberChat() {
  if (!activeChat) return;
  drafts.set(activeChat.id, { text: draft.value, start: draft.selectionStart, end: draft.selectionEnd, top: byId("transcript").scrollTop });
}

function setRoute(open) {
  byId("route-why").hidden = !open;
  byId("route").setAttribute("aria-expanded", String(open));
}

function showMessages(chat) {
  const list = byId("messages");
  list.replaceChildren();
  if (chat.titleOnly || !chat.messages.length) {
    const empty = make("div", "empty-chat");
    if (chat.titleOnly) {
      empty.append(make("h2", "", "Only the chat title was imported"), make("p", "", "Earlier messages from " + providers[chat.source].name + " are unavailable. You can continue here."));
    } else {
      empty.append(make("h2", "", "New chat in " + projectFor(chat).name), make("p", "", projectFor(chat).path));
    }
    list.append(empty);
  }
  chat.messages.forEach(([who, body], index) => {
    const article = make("article", "message");
    article.id = "message-" + index;
    article.tabIndex = -1;
    const text = make("p", "", body);
    text.id = "message-text-" + index;
    article.setAttribute("aria-labelledby", text.id);
    article.append(make("strong", "", who), text);
    list.append(article);
  });
}

function hideNavigation() {
  document.body.classList.remove("rail-open");
  byId("rail-toggle").setAttribute("aria-expanded", "false");
}
function leaveView() {
  rememberChat();
  if (panel.open) {
    opener = null;
    panel.close();
  }
  hideNavigation();
  clearSearch();
}

function openChat(chat, message = null) {
  leaveView();
  activeChat = chat;
  const project = projectFor(chat);
  const next = nextFor(project);
  expandedProjects.add(project.id);
  byId("accounts-nav").removeAttribute("aria-current");
  byId("accounts-view").hidden = true;
  byId("chat-view").hidden = false;
  byId("crumb").textContent = project.path;
  byId("chat-title").textContent = chat.title;
  byId("origin").textContent = chat.source === "local" ? "Created in Multi-AI" : "History from " + providers[chat.source].name;
  byId("draft-label").textContent = "Message to " + next.name;
  byId("route").textContent = "Next reply · " + next.name;
  byId("reason").textContent = project.reason;
  setRoute(false);
  renderProjects();
  showMessages(chat);
  const saved = drafts.get(chat.id);
  draft.value = saved?.text || "";
  draft.setSelectionRange(saved?.start || 0, saved?.end || 0);
  byId("send").disabled = !draft.value.trim();
  const target = message !== null && message >= 0 ? byId("message-" + message) : null;
  if (target) {
    // A message search names an explicit destination and takes priority over the old scroll position.
    target.classList.add("match");
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
  } else {
    byId("transcript").scrollTop = saved?.top ?? byId("transcript").scrollHeight;
    draft.focus({ preventScroll: true });
  }
}

function openAccounts() {
  leaveView();
  activeChat = null;
  byId("accounts-nav").setAttribute("aria-current", "page");
  byId("chat-view").hidden = true;
  byId("accounts-view").hidden = false;
  byId("crumb").textContent = "Workspace / Accounts";
  renderProjects();
  byId("accounts-title").focus({ preventScroll: true });
}
byId("accounts-nav").addEventListener("click", openAccounts);
byId("route").addEventListener("click", () => setRoute(byId("route-why").hidden));
draft.addEventListener("input", () => { byId("send").disabled = !draft.value.trim(); });
draft.addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    byId("composer").requestSubmit();
  }
});
byId("composer").addEventListener("submit", e => {
  e.preventDefault();
  if (!activeChat || !draft.value.trim()) return;
  const text = draft.value.trim();
  if (activeChat.source === "local" && !activeChat.messages.length) {
    activeChat.title = text.split("\n")[0];
    byId("chat-title").textContent = activeChat.title;
    renderProjects();
  }
  activeChat.messages.push(["You · saved in this preview", text]);
  showMessages(activeChat);
  byId("transcript").scrollTop = byId("transcript").scrollHeight;
  draft.value = "";
  byId("send").disabled = true;
  draft.focus();
  byId("notice").textContent = "Message saved in this preview.";
});

function openDetails(from) {
  if (panel.open) { panel.close(); return; }
  opener = from;
  const project = projectFor(activeChat);
  const account = nextFor(project);
  const content = definitions([["Next reply", account.name], ["Identity", account.identity], ["Reading", account.value + " · " + account.window], ["Source", providers[account.provider].name], ["Observed", account.seen], ["Why this account", project.reason]]);
  byId("detail-content").replaceChildren(...content.childNodes);
  if (compact.matches) panel.showModal();
  else panel.show();
  byId("open-details").setAttribute("aria-expanded", "true");
  byId("close-details").focus();
}
byId("open-details").setAttribute("aria-controls", panel.id);
byId("open-details").setAttribute("aria-expanded", "false");
byId("open-details").addEventListener("click", e => openDetails(e.currentTarget));
byId("more").addEventListener("click", e => openDetails(e.currentTarget));
byId("close-details").addEventListener("click", () => panel.close());
panel.addEventListener("close", () => {
  if (panel.open) return;
  byId("open-details").setAttribute("aria-expanded", "false");
  if (opener?.isConnected) {
    const target = opener.getClientRects().length ? opener : byId("route");
    target.focus({ preventScroll: true });
  }
  opener = null;
});
panel.addEventListener("keydown", e => {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    panel.close();
    return;
  }
  if (e.key !== "Tab" || !panel.matches(":modal")) return;
  // In an embedded preview, the browser can otherwise move Tab into the surrounding player.
  const controls = [...panel.querySelectorAll("button:not(:disabled), a[href], [tabindex='0']")].filter(control => control.getClientRects().length);
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (first && document.activeElement === (e.shiftKey ? first : last)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
});
compact.addEventListener("change", () => { if (panel.open) panel.close(); });

byId("rail-toggle").addEventListener("click", () => {
  const open = document.body.classList.toggle("rail-open");
  byId("rail-toggle").setAttribute("aria-expanded", String(open));
  if (open) search.focus();
});
document.addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && !panel.open) {
    e.preventDefault();
    if (getComputedStyle(byId("rail-toggle")).display !== "none") {
      document.body.classList.add("rail-open");
      byId("rail-toggle").setAttribute("aria-expanded", "true");
    }
    search.focus();
    search.select();
  }
});

function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  byId("theme").textContent = dark ? "Light appearance" : "Dark appearance";
}
const preferred = new URLSearchParams(location.search).get("theme");
setTheme(preferred ? preferred === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
byId("theme").addEventListener("click", () => setTheme(document.documentElement.dataset.theme !== "dark"));
byId("shortcut").textContent = navigator.platform.toLowerCase().includes("mac") ? "⌘K" : "Ctrl K";
renderProjects();
renderAccounts();
