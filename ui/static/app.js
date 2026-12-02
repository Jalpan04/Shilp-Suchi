const QUICK_JUMPS = [
  "travel distance",
  "staircase width",
  "exit doorway width",
  "water closet hostel",
  "corridor clear width",
  "fireman lift",
  "natural ventilation",
  "ramp slope",
  "refuge area",
  "Table 5",
];

const state = {
  query: "",
  kind: "all",
  part: "",
  results: [],
  terms: [],
  selected: null,
  timer: null,
};

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const STOPWORDS = new Set([
  "the", "and", "for", "are", "but", "not", "you", "all", "can", "had", "her",
  "was", "one", "our", "out", "has", "his", "how", "man", "new", "now", "old",
  "see", "two", "way", "who", "did", "get", "may", "say", "she", "too", "use",
  "is", "it", "in", "on", "at", "to", "of", "as", "by", "or", "an", "be",
  "if", "no", "so", "up", "do", "go", "me", "my", "we", "he", "with", "from",
  "that", "this", "what", "which", "when", "where", "will", "into", "than",
]);

function highlightHtml(text, terms) {
  const raw = esc(text);
  const clean = [...new Set((terms || []).map((t) => String(t || "").trim()).filter((t) => t.length >= 2 && !STOPWORDS.has(t.toLowerCase())))];
  if (!clean.length) return raw;
  clean.sort((a, b) => b.length - a.length);
  const parts = clean.map((t) => {
    const safe = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return /^[a-z0-9_]+$/i.test(t) ? `\\b${safe}\\b` : safe;
  });
  return raw.replace(new RegExp(`(${parts.join("|")})`, "gi"), "<mark>$1</mark>");
}

async function init() {
  const stats = await fetch("/api/stats").then((r) => r.json());
  const m = stats.meta || {};
  document.getElementById("book-stats").textContent =
    `NBC 2026 · ${Number(m.clauses_count || 0).toLocaleString()} clauses · ${Number(m.tables_count || 0).toLocaleString()} tables · ${Number(m.figures_count || 0).toLocaleString()} diagrams`;

  const sel = document.getElementById("part-filter");
  for (const p of stats.parts || []) {
    const opt = document.createElement("option");
    opt.value = p;
    opt.textContent = p;
    sel.appendChild(opt);
  }

  const chips = document.getElementById("quick-chips");
  chips.innerHTML = QUICK_JUMPS.map((q) => `<button type="button" class="chip" data-jump="${esc(q)}">${esc(q)}</button>`).join("");
  chips.querySelectorAll("[data-jump]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("q-input").value = btn.dataset.jump;
      state.query = btn.dataset.jump;
      runSearch();
    });
  });

  const toc = await fetch("/api/toc").then((r) => r.json());
  const topSections = (toc.sections || []).filter((s) => s.level <= 2 && s.title.toUpperCase().includes("PART"));
  const tocEl = document.getElementById("toc-list");
  tocEl.innerHTML = topSections
    .map(
      (s) => `
      <button type="button" class="toc-btn" data-page="${s.start_page}">
        <span>${esc(s.title)}</span>
        <span class="muted">p. ${s.start_page}</span>
      </button>
    `
    )
    .join("");
  tocEl.querySelectorAll("[data-page]").forEach((btn) => {
    btn.addEventListener("click", () => openItem("page", Number(btn.dataset.page)));
  });

  bindEvents();
}

async function runSearch() {
  const q = state.query.trim();
  const welcome = document.getElementById("welcome-box");
  const listEl = document.getElementById("results-list");
  const metaEl = document.getElementById("query-meta");

  if (!q) {
    state.results = [];
    state.terms = [];
    welcome.classList.remove("is-hidden");
    listEl.innerHTML = "";
    metaEl.textContent = "";
    return;
  }

  welcome.classList.add("is-hidden");
  const params = new URLSearchParams({ q, kind: state.kind, part: state.part, limit: "40" });
  const data = await fetch(`/api/search?${params.toString()}`).then((r) => r.json());
  state.results = data.results || [];
  state.terms = data.terms || [];
  metaEl.textContent = `${data.total} matches in ${data.elapsed_ms} ms`;

  if (!state.results.length) {
    listEl.innerHTML = `<div class="empty-detail">No matching tables, clauses, or diagrams found.</div>`;
    return;
  }

  listEl.innerHTML = state.results
    .map((r) => {
      const badgeCls =
        r.kind === "table" ? "badge-table" : r.kind === "figure" ? "badge-figure" : r.kind === "page" ? "badge-page" : "badge-clause";
      const selectedCls = state.selected && state.selected.kind === r.kind && state.selected.id === r.id ? "is-selected" : "";
      return `
        <button type="button" class="result-card ${selectedCls}" data-kind="${r.kind}" data-id="${r.id}">
          <div class="rc-top">
            <span class="badge ${badgeCls}">${esc(r.kind)}</span>
            <span class="rc-code">${esc(r.code)}</span>
            <span class="rc-page">p. ${r.page_number}</span>
          </div>
          <div class="rc-title">${highlightHtml(r.title, state.terms)}</div>
          ${r.part_name ? `<div class="rc-part">${esc(r.part_name)}</div>` : ""}
          <div class="rc-snip">${highlightHtml(r.snippet, state.terms)}</div>
        </button>
      `;
    })
    .join("");

  listEl.querySelectorAll(".result-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      openItem(btn.dataset.kind, Number(btn.dataset.id));
    });
  });

  if (state.results.length && !state.selected) {
    openItem(state.results[0].kind, state.results[0].id);
  }
}

function formatClauseHtml(text, terms) {
  const rawLines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const isMarker = (s) => /^(?:[a-z]\)|\(\s*[a-z0-9]+\s*\)|\d+\)|[ivxlcdm]+\)|NOTE\b|\[Figure)/i.test(s);
  const blocks = [];
  for (const line of rawLines) {
    const t = line.trim();
    if (!t) {
      if (blocks.length && blocks[blocks.length - 1] !== "") blocks.push("");
      continue;
    }
    if (
      blocks.length &&
      blocks[blocks.length - 1] !== "" &&
      !isMarker(t) &&
      !/[.:;?!—]$/.test(blocks[blocks.length - 1])
    ) {
      blocks[blocks.length - 1] += " " + t;
    } else {
      blocks.push(t);
    }
  }
  return blocks
    .filter((b) => b !== "")
    .map((b) => {
      if (/^\[Figure:/i.test(b)) {
        return `<div class="clause-fig-ref">${esc(b.replace(/^\[|\]$/g, ""))}</div>`;
      }
      if (/^NOTE\b/i.test(b)) {
        return `<div class="clause-note">${highlightHtml(b, terms)}</div>`;
      }
      if (/^(?:[a-z]\)|\(\s*[a-z0-9]+\s*\)|\d+\)|[ivxlcdm]+\))\s+/i.test(b)) {
        return `<div class="clause-item">${highlightHtml(b, terms)}</div>`;
      }
      return `<p>${highlightHtml(b, terms)}</p>`;
    })
    .join("");
}

function renderTableHtml(t) {
  let hdrs = (t.headers || []).map((c) => String(c ?? "").trim());
  let rows = (t.rows || []).map((r) => r.map((c) => String(c ?? "").trim()));
  const termsLow = (state.terms || []).map((x) => x.toLowerCase()).filter((x) => x.length >= 2);

  // If stored as 2-column ["Line", "Table Content"] fallback, render as clean structured text instead of numbered lines
  if (hdrs.length === 2 && hdrs[0] === "Line" && hdrs[1] === "Table Content") {
    const contentLines = rows.map((r) => r[1] || "").filter(Boolean);
    return `
      <div class="detail-card">
        <div class="detail-head">
          <div>
            <span class="badge badge-table">Table</span>
            <h2 class="detail-title">${esc(t.caption || t.table_no)}</h2>
            <div class="rc-part">${esc(t.part_name || "")} ${t.page_number ? `· Page ${t.page_number}` : ""}</div>
          </div>
          ${t.page_number ? `<button type="button" class="btn btn-subtle btn-sm" data-open-page="${t.page_number}">Full Page p.${t.page_number}</button>` : ""}
        </div>
        <div class="detail-prose">${formatClauseHtml(contentLines.join("\n"), state.terms)}</div>
      </div>
    `;
  }

  // Drop duplicate table-title header row if it only repeats the caption/table_no
  const nonEmptyH = hdrs.filter(Boolean);
  if (nonEmptyH.length === 1 && (/^table\b/i.test(nonEmptyH[0]) || nonEmptyH[0] === (t.caption || "").trim())) {
    hdrs = [];
  }

  // Drop completely empty columns across headers and body rows
  const colCount = Math.max(hdrs.length, ...rows.map((r) => r.length), 0);
  const keepCols = [];
  for (let c = 0; c < colCount; c++) {
    const hasH = Boolean(hdrs[c]);
    const hasR = rows.some((r) => Boolean(r[c]));
    if (hasH || hasR) keepCols.push(c);
  }
  if (keepCols.length && keepCols.length < colCount) {
    if (hdrs.length) hdrs = keepCols.map((c) => hdrs[c] || "");
    rows = rows.map((r) => keepCols.map((c) => r[c] || ""));
  }

  // Filter out empty rows and group full-width NOTES rows
  const cleanedRows = [];
  let inNotes = false;
  for (const r of rows) {
    const nonEmpty = r.filter(Boolean);
    if (!nonEmpty.length) continue;
    const isSingleCol = nonEmpty.length === 1 && r.indexOf(nonEmpty[0]) <= 1;
    const cell0 = nonEmpty[0];
    if (/^NOTES?:?$/i.test(cell0) && isSingleCol) {
      inNotes = true;
      cleanedRows.push({ type: "note-head", text: cell0 });
      continue;
    }
    if (inNotes && isSingleCol) {
      const prev = cleanedRows[cleanedRows.length - 1];
      if (prev && prev.type === "note" && !/^(?:\d+[\.\)]|\*|[a-z]\)|NOTE)/i.test(cell0)) {
        prev.text += " " + cell0;
      } else {
        cleanedRows.push({ type: "note", text: cell0 });
      }
      continue;
    }
    if (isSingleCol && /^(?:\d+\s+[A-Z]|NOTE\b)/.test(cell0) && r.length > 2) {
      inNotes = true;
      cleanedRows.push({ type: "note", text: cell0 });
      continue;
    }
    inNotes = false;
    const isColIdx = nonEmpty.every((x) => /^\(\d+\)$/.test(x));
    cleanedRows.push({ type: isColIdx ? "subhdr" : "data", cells: r });
  }

  const finalCols = Math.max(hdrs.length, ...cleanedRows.filter((x) => x.cells).map((x) => x.cells.length), 1);

  return `
    <div class="detail-card">
      <div class="detail-head">
        <div>
          <span class="badge badge-table">Table</span>
          <h2 class="detail-title">${esc(t.caption || t.table_no)}</h2>
          <div class="rc-part">${esc(t.part_name || "")} ${t.page_number ? `· Page ${t.page_number}` : ""}</div>
        </div>
        ${t.page_number ? `<button type="button" class="btn btn-subtle btn-sm" data-open-page="${t.page_number}">Full Page p.${t.page_number}</button>` : ""}
      </div>
      <div class="table-scroll">
        <table class="nbc-table">
          ${hdrs.length ? `<thead><tr>${hdrs.map((h) => `<th>${highlightHtml(h, state.terms)}</th>`).join("")}</tr></thead>` : ""}
          <tbody>
            ${cleanedRows
              .map((item) => {
                if (item.type === "note-head") {
                  return `<tr class="table-note-head"><td colspan="${finalCols}">${esc(item.text)}</td></tr>`;
                }
                if (item.type === "note") {
                  return `<tr class="table-note-row"><td colspan="${finalCols}">${highlightHtml(item.text, state.terms)}</td></tr>`;
                }
                const rowText = item.cells.join(" ").toLowerCase();
                const hit = item.type === "data" && termsLow.length && termsLow.some((tm) => rowText.includes(tm));
                const cls = item.type === "subhdr" ? "is-subheader" : hit ? "is-row-hit" : "";
                return `<tr class="${cls}">${item.cells.map((cell) => `<td>${highlightHtml(cell, state.terms)}</td>`).join("")}</tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderFigureCard(fg) {
  const title = fg.caption || fg.fig_no || "Diagram";
  return `<div class="detail-card"><img class="fig-img" src="/api/figure/${fg.id}/image" data-caption="${esc(title)}" alt="${esc(title)}" /><div class="fig-caption">${esc(title)}</div></div>`;
}

async function openItem(kind, id) {
  state.selected = { kind, id };
  document.querySelectorAll(".result-card").forEach((el) => {
    el.classList.toggle("is-selected", el.dataset.kind === kind && Number(el.dataset.id) === id);
  });

  const pane = document.getElementById("detail-pane");
  let d;
  try {
    const r = await fetch(`/api/item/${encodeURIComponent(kind)}/${id}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    d = await r.json();
  } catch (err) {
    pane.innerHTML = `<div class="empty-detail">Failed to load item (${esc(err.message)}).</div>`;
    return;
  }

  let html = "";
  if (d.kind === "table") {
    html += renderTableHtml(d);
    if ((d.related_clauses || []).length) {
      html += `<div class="detail-card"><strong>Clauses on Page ${d.page_number}:</strong><div class="quick-chips" style="margin-top:8px;">
        ${d.related_clauses.map((c) => `<button type="button" class="chip" data-nav-item="clause" data-nav-id="${c.id}">Clause ${esc(c.clause_no)} ${esc(c.heading || "")}</button>`).join("")}
      </div></div>`;
    }
    if ((d.related_figures || []).length) {
      html += d.related_figures.map(renderFigureCard).join("");
    }
  } else if (d.kind === "clause") {
    html += `
      <div class="detail-card">
        <div class="detail-head">
          <div>
            <span class="badge badge-clause">Clause ${esc(d.clause_no)}</span>
            <h2 class="detail-title">${esc(d.heading || `Clause ${d.clause_no}`)}</h2>
            <div class="rc-part">${esc(d.part_name || "")} · Page ${d.page_number}</div>
          </div>
          <button type="button" class="btn btn-subtle btn-sm" data-open-page="${d.page_number}">Full Page p.${d.page_number}</button>
        </div>
        <div class="detail-prose">${formatClauseHtml(d.text, state.terms)}</div>
      </div>
    `;
    for (const t of d.related_tables || []) {
      html += renderTableHtml({ ...t, part_name: d.part_name, page_number: d.page_number });
    }
    for (const fg of d.related_figures || []) {
      html += renderFigureCard(fg);
    }
  } else if (d.kind === "figure") {
    const figTitle = d.caption || d.fig_no || "Diagram";
    html += `
      <div class="detail-card">
        <div class="detail-head">
          <div>
            <span class="badge badge-figure">Diagram</span>
            <h2 class="detail-title">${esc(figTitle)}</h2>
            <div class="rc-part">${esc(d.part_name || "")} · Page ${d.page_number}</div>
          </div>
          <button type="button" class="btn btn-subtle btn-sm" data-open-page="${d.page_number}">Full Page p.${d.page_number}</button>
        </div>
        <img class="fig-img" src="/api/figure/${d.id}/image" data-caption="${esc(figTitle)}" alt="${esc(figTitle)}" />
        <div class="fig-caption">${esc(figTitle)}</div>
      </div>
    `;
  } else if (d.kind === "page") {
    html += `
      <div class="detail-card">
        <div class="detail-head">
          <div>
            <span class="badge badge-page">Page ${d.page_number}</span>
            <h2 class="detail-title">${esc(d.part_name || `Page ${d.page_number}`)}</h2>
          </div>
        </div>
        ${(d.clauses || []).map((c) => `<div style="margin-bottom:14px;"><strong>${esc(c.clause_no)} ${esc(c.heading)}</strong><div class="detail-prose" style="margin-top:4px;">${formatClauseHtml(c.text, state.terms)}</div></div>`).join("")}
        ${!(d.clauses || []).length ? `<div class="detail-prose">${formatClauseHtml(d.text, state.terms)}</div>` : ""}
      </div>
    `;
    for (const t of d.tables || []) {
      html += renderTableHtml({ ...t, page_number: d.page_number });
    }
    for (const fg of d.figures || []) {
      html += renderFigureCard(fg);
    }
  }

  pane.innerHTML = html;
  pane.scrollTop = 0;
  pane.querySelectorAll("[data-open-page]").forEach((b) => {
    b.addEventListener("click", () => openItem("page", Number(b.dataset.openPage)));
  });
  pane.querySelectorAll("[data-nav-item]").forEach((b) => {
    b.addEventListener("click", () => openItem(b.dataset.navItem, Number(b.dataset.navId)));
  });
  pane.querySelectorAll(".fig-img").forEach((img) => {
    img.addEventListener("click", () => {
      document.getElementById("lightbox-img").src = img.src;
      document.getElementById("lightbox-cap").textContent = img.dataset.caption || img.alt || "";
      document.getElementById("lightbox").classList.remove("is-hidden");
    });
  });
}

function renderMarkdown(md) {
  const inline = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*\n]+)\*/g, "<em>$1</em>")
      .replace(/\\([*_`])/g, "$1");

  const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inList = false;
  let tableRows = [];

  const flushList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };
  const flushTable = () => {
    if (!tableRows.length) return;
    const rows = tableRows.filter((r) => !/^\s*\|?[\s:-]+\|/.test(r));
    if (rows.length) {
      out.push('<table class="chat-table"><tbody>');
      rows.forEach((r, idx) => {
        const cells = r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        const tag = idx === 0 ? "th" : "td";
        out.push("<tr>" + cells.map((c) => `<${tag}>${inline(c)}</${tag}>`).join("") + "</tr>");
      });
      out.push("</tbody></table>");
    }
    tableRows = [];
  };

  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith("|") && t.includes("|", 1)) {
      flushList();
      tableRows.push(t);
      continue;
    }
    flushTable();
    if (/^(?:[-*]|\d+\.)\s+/.test(t)) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${inline(t.replace(/^(?:[-*]|\d+\.)\s+/, ""))}</li>`);
      continue;
    }
    flushList();
    if (!t) continue;
    if (/^#{1,3}\s+/.test(t)) {
      out.push(`<p><strong>${inline(t.replace(/^#{1,3}\s+/, ""))}</strong></p>`);
    } else if (t.startsWith(">")) {
      out.push(`<blockquote>${inline(t.replace(/^>\s*/, ""))}</blockquote>`);
    } else {
      out.push(`<p>${inline(t)}</p>`);
    }
  }
  flushList();
  flushTable();
  return out.join("");
}

function bindEvents() {
  const resultsPane = document.getElementById("results-pane");
  const sidebarBtn = document.getElementById("btn-toggle-sidebar");
  if (sidebarBtn && resultsPane) {
    sidebarBtn.addEventListener("click", () => {
      const hidden = resultsPane.classList.toggle("is-hidden");
      sidebarBtn.textContent = hidden ? "Show Panel" : "Hide Panel";
    });
  }

  const qInput = document.getElementById("q-input");
  qInput.addEventListener("input", () => {
    if (resultsPane && resultsPane.classList.contains("is-hidden") && qInput.value.trim()) {
      resultsPane.classList.remove("is-hidden");
      if (sidebarBtn) sidebarBtn.textContent = "Hide Panel";
    }
    state.query = qInput.value;
    state.selected = null;
    clearTimeout(state.timer);
    state.timer = setTimeout(runSearch, 90);
  });

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      qInput.focus();
      qInput.select();
    } else if (e.key === "Escape") {
      document.getElementById("lightbox").classList.add("is-hidden");
      document.getElementById("key-modal").classList.add("is-hidden");
    }
  });

  document.querySelectorAll("[data-kind]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-kind]").forEach((x) => x.classList.remove("is-active"));
      btn.classList.add("is-active");
      state.kind = btn.dataset.kind;
      state.selected = null;
      runSearch();
    });
  });

  document.getElementById("part-filter").addEventListener("change", (e) => {
    state.part = e.target.value;
    state.selected = null;
    runSearch();
  });

  document.getElementById("lightbox").addEventListener("click", () => {
    document.getElementById("lightbox").classList.add("is-hidden");
  });

  // Chat drawer
  const drawer = document.getElementById("chat-drawer");
  document.getElementById("btn-toggle-chat").addEventListener("click", () => drawer.classList.toggle("is-hidden"));
  document.getElementById("btn-close-chat").addEventListener("click", () => drawer.classList.add("is-hidden"));

  document.getElementById("chat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const inp = document.getElementById("chat-input");
    const msg = inp.value.trim();
    if (!msg) return;
    inp.value = "";

    const msgs = document.getElementById("chat-messages");
    msgs.innerHTML += `<div class="chat-msg is-user">${esc(msg)}</div>`;
    const waitEl = document.createElement("div");
    waitEl.className = "chat-msg is-bot";
    waitEl.textContent = "Searching NBC 2026 tables and clauses...";
    msgs.appendChild(waitEl);
    msgs.scrollTop = msgs.scrollHeight;

    let resp;
    try {
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: msg }),
      });
      resp = await r.json();
    } catch (err) {
      resp = { ok: false, error: `Request failed (${err.message}).` };
    }

    waitEl.innerHTML = resp.ok ? renderMarkdown(resp.answer) : esc(resp.error);
    if ((resp.citations || []).length) {
      const cites = document.createElement("div");
      cites.className = "chat-cites";
      for (const c of resp.citations) {
        const cb = document.createElement("button");
        cb.type = "button";
        cb.className = "cite-btn";
        cb.textContent = c.label;
        cb.addEventListener("click", () => openItem(c.kind, Number(c.id)));
        cites.appendChild(cb);
      }
      waitEl.appendChild(cites);
    }
    msgs.scrollTop = msgs.scrollHeight;
  });

  // Key modal
  const modal = document.getElementById("key-modal");
  document.getElementById("btn-key-modal").addEventListener("click", async () => {
    const s = await fetch("/api/settings").then((r) => r.json());
    document.getElementById("ai-provider").value = s.provider || "gemini";
    document.getElementById("ai-model").value = s.model || "";
    document.getElementById("ai-key").value = "";
    document.getElementById("ai-key-status").textContent = s.api_key_configured ? `(Saved: ${s.api_key_masked})` : "(Not configured)";
    modal.classList.remove("is-hidden");
  });
  document.getElementById("ai-provider").addEventListener("change", () => {
    document.getElementById("ai-model").value = "";
  });
  document.getElementById("btn-close-key").addEventListener("click", () => modal.classList.add("is-hidden"));
  document.getElementById("btn-save-key").addEventListener("click", async () => {
    await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: document.getElementById("ai-provider").value,
        model: document.getElementById("ai-model").value,
        api_key: document.getElementById("ai-key").value,
      }),
    });
    modal.classList.add("is-hidden");
  });
}

init();
