/**
 * Persists blocklist and default action (blur vs hide) via chrome.storage.sync.
 */

const STORAGE_KEYS = {
  keywords: "keywords",
  action: "action",
};

const DEFAULTS = {
  keywords: [],
  action: "blur",
};

const keywordInput = document.getElementById("keyword-input");
const addForm = document.getElementById("add-form");
const keywordList = document.getElementById("keyword-list");
const emptyHint = document.getElementById("empty-hint");
const actionBlur = document.getElementById("action-blur");
const actionHide = document.getElementById("action-hide");

function normalizeKeyword(raw) {
  return raw.trim().replace(/\s+/g, " ");
}

function dedupeKeywords(list) {
  const seen = new Set();
  const out = [];
  for (const k of list) {
    const n = normalizeKeyword(k);
    if (!n) continue;
    const key = n.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

function renderList(keywords) {
  keywordList.innerHTML = "";
  keywords.forEach((kw, index) => {
    const li = document.createElement("li");
    li.className = "keyword-item";
    li.dataset.index = String(index);

    const span = document.createElement("span");
    span.className = "keyword-text";
    span.textContent = kw;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn btn-remove";
    removeBtn.textContent = "Remove";
    removeBtn.setAttribute("aria-label", `Remove keyword ${kw}`);
    removeBtn.addEventListener("click", () => removeAt(index));

    li.appendChild(span);
    li.appendChild(removeBtn);
    keywordList.appendChild(li);
  });

  const empty = keywords.length === 0;
  emptyHint.hidden = !empty;
  keywordList.hidden = empty;
}

async function loadState() {
  const data = await chrome.storage.sync.get({
    [STORAGE_KEYS.keywords]: DEFAULTS.keywords,
    [STORAGE_KEYS.action]: DEFAULTS.action,
  });
  const keywords = dedupeKeywords(data[STORAGE_KEYS.keywords] || []);
  const action = data[STORAGE_KEYS.action] === "hide" ? "hide" : "blur";

  renderList(keywords);
  if (action === "hide") {
    actionHide.checked = true;
  } else {
    actionBlur.checked = true;
  }
}

async function saveKeywords(keywords) {
  const next = dedupeKeywords(keywords);
  await chrome.storage.sync.set({ [STORAGE_KEYS.keywords]: next });
  renderList(next);
}

async function saveAction(action) {
  const value = action === "hide" ? "hide" : "blur";
  await chrome.storage.sync.set({ [STORAGE_KEYS.action]: value });
}

addForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const raw = keywordInput.value;
  const added = normalizeKeyword(raw);
  if (!added) return;

  const data = await chrome.storage.sync.get(STORAGE_KEYS.keywords);
  const current = Array.isArray(data[STORAGE_KEYS.keywords])
    ? data[STORAGE_KEYS.keywords]
    : [];
  const next = dedupeKeywords([...current, added]);
  keywordInput.value = "";
  await chrome.storage.sync.set({ [STORAGE_KEYS.keywords]: next });
  renderList(next);
});

async function removeAt(index) {
  const data = await chrome.storage.sync.get(STORAGE_KEYS.keywords);
  const current = Array.isArray(data[STORAGE_KEYS.keywords])
    ? [...data[STORAGE_KEYS.keywords]]
    : [];
  current.splice(index, 1);
  await saveKeywords(current);
}

actionBlur.addEventListener("change", () => {
  if (actionBlur.checked) saveAction("blur");
});

actionHide.addEventListener("change", () => {
  if (actionHide.checked) saveAction("hide");
});

loadState();
