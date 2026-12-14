const QUICK_JUMPS = [
  "travel distance",
  "staircase width",
  "exit doorway width",
  "water closet hostel",
  "corridor clear width",
  "fireman lift",
  "ramp slope",
  "Table 5",
];

function toSentenceCase(s) {
  const txt = String(s || "").trim();
  if (!txt) return "";
  return txt.toLowerCase().replace(/\b(part\s+[a-z]|sp\s*7|nbc)\b/gi, (m) => m.toUpperCase()).replace(/^([a-z])/, (m) => m.toUpperCase());
}

const state = {
  query: "",
  kind: "all",
  part: "",
  results: [],
  terms: [],
  selected: null,
  timer: null,
  chatSessionId: null,
  chatHistory: [],
  chatMode: localStorage.getItem("shilp_chat_mode") || "quick",
  chatAbort: null,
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
  if (/Mac|iPhone|iPad/i.test(navigator.platform || "")) {
    const kh = document.querySelector(".kbd-hint");
    if (kh) kh.textContent = "⌘K";
  }

  let stats = { meta: {}, parts: [], ai_configured: true };
  try {
    const sr = await fetch("/api/stats");
    if (!sr.ok) throw new Error(`HTTP ${sr.status}`);
    stats = await sr.json();
  } catch (err) {
    const bh = document.getElementById("brand-header");
    if (bh) bh.title = "NBC 2026 · Offline index error";
  }
  if (!stats.ai_configured && sessionStorage.getItem("shilp_onboarding_dismissed") !== "1") {
    const obModal = document.getElementById("onboarding-modal");
    if (obModal) obModal.classList.remove("is-hidden");
  }
  const m = stats.meta || {};
  const bh = document.getElementById("brand-header");
  if (bh) {
    bh.title = `NBC 2026 · ${Number(m.clauses_count || 0).toLocaleString()} clauses · ${Number(m.tables_count || 0).toLocaleString()} tables · ${Number(m.figures_count || 0).toLocaleString()} diagrams`;
  }

  const sel = document.getElementById("part-filter");
  const partPop = document.getElementById("part-popover");
  const partLabel = document.getElementById("part-select-label");
  const partBtn = document.getElementById("btn-part-select");
  const allParts = ["", ...(stats.parts || [])];
  for (const p of stats.parts || []) {
    const opt = document.createElement("option");
    opt.value = p;
    opt.textContent = p;
    sel.appendChild(opt);
  }
  const renderPartMenu = () => {
    partLabel.textContent = state.part ? toSentenceCase(state.part) : "All Parts (SP 7 2026)";
    partPop.innerHTML = allParts
      .map((p) => {
        const label = p ? toSentenceCase(p) : "All Parts (SP 7 2026)";
        const active = state.part === p ? "is-selected" : "";
        return `<button type="button" class="part-opt ${active}" data-part-val="${esc(p)}" role="option"><span>${esc(label)}</span></button>`;
      })
      .join("");
    partPop.querySelectorAll("[data-part-val]").forEach((b) => {
      b.addEventListener("click", () => {
        state.part = b.dataset.partVal || "";
        sel.value = state.part;
        state.selected = null;
        renderPartMenu();
        partPop.classList.add("is-hidden");
        partBtn.setAttribute("aria-expanded", "false");
        runSearch();
      });
    });
  };
  renderPartMenu();
  partBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const hidden = partPop.classList.toggle("is-hidden");
    partBtn.setAttribute("aria-expanded", String(!hidden));
  });

  const chips = document.getElementById("quick-chips");
  chips.innerHTML = QUICK_JUMPS.map((q) => `<button type="button" class="chip" data-jump="${esc(q)}">${esc(q)}</button>`).join("");
  document.querySelectorAll("[data-jump]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("q-input").value = btn.dataset.jump;
      state.query = btn.dataset.jump;
      const pane = document.getElementById("results-pane");
      if (pane.classList.contains("is-hidden")) pane.classList.remove("is-hidden");
      runSearch();
    });
  });

  let toc = { sections: [] };
  try {
    const tr = await fetch("/api/toc");
    if (tr.ok) toc = await tr.json();
  } catch (_) {}
  const topSections = (toc.sections || []).filter((s) => s.level <= 2 && s.title.toUpperCase().includes("PART"));
  const groups = new Map();
  for (const s of topSections) {
    const mPart = s.title.match(/^(PART\s+[A-Z])\b/i);
    const key = mPart ? mPart[1].toUpperCase() : s.title;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const tocEl = document.getElementById("toc-list");
  let tocHtml = "";
  for (const [grpKey, items] of groups.entries()) {
    if (items.length === 1) {
      const s = items[0];
      tocHtml += `
        <div class="toc-group">
          <button type="button" class="toc-group-head" data-page="${s.start_page}" title="${esc(s.title)}">
            <span class="toc-group-title">${esc(toSentenceCase(s.title))}</span>
            <span class="toc-page">p. ${s.start_page}</span>
          </button>
        </div>`;
    } else {
      const first = items[0];
      const grpLabel = toSentenceCase(first.title.replace(/\s+SECTION\s+.*$/i, ""));
      tocHtml += `
        <div class="toc-group">
          <button type="button" class="toc-group-head js-toc-toggle" title="${esc(grpLabel)}">
            <span class="toc-group-title">${esc(grpLabel)} (${items.length})</span>
            <span class="toc-page">p. ${first.start_page}</span>
          </button>
          <div class="toc-children is-hidden">
            ${items
              .map(
                (s) => `
              <button type="button" class="toc-btn" data-page="${s.start_page}" title="${esc(s.title)}">
                <span class="toc-group-title">${esc(toSentenceCase(s.title.replace(/^PART\s+[A-Z]\s*/i, "")))}</span>
                <span class="toc-page">p. ${s.start_page}</span>
              </button>`
              )
              .join("")}
          </div>
        </div>`;
    }
  }
  tocEl.innerHTML = tocHtml;
  tocEl.querySelectorAll(".js-toc-toggle").forEach((btn) => {
    btn.addEventListener("click", () => btn.nextElementSibling.classList.toggle("is-hidden"));
  });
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
    state.selected = null;
    listEl.innerHTML = `<div class="empty-detail">No matching tables, clauses, or diagrams found.</div>`;
    const dp = document.getElementById("detail-pane");
    if (dp) dp.innerHTML = `<div class="empty-detail">No matching tables, clauses, or diagrams found.</div>`;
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
  const firstCard = pane.querySelector(".detail-card");
  if (firstCard) {
    firstCard.classList.add("is-jump-flash");
  }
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

function stripRefLine(md) {
  return String(md || "").replace(/\n*^\s*Ref:\s*[^\n]+$/gim, "").trim();
}

function repairBrokenBullets(md) {
  const rawLines = String(md || "").replace(/\r\n/g, "\n").split("\n");
  const fixed = [];
  for (const line of rawLines) {
    const t = line.trim();
    if (
      fixed.length &&
      fixed[fixed.length - 1].trim() &&
      !/^(?:\||#{1,3}\s|>|Note:|Ref:)/i.test(fixed[fixed.length - 1].trim()) &&
      t &&
      !/^(?:[-*]|\d+\.|#{1,3}\s|\||>|Note:|Ref:)/i.test(t) &&
      (/^[,;)\]]/.test(t) || (/^[a-z]/.test(t) && !/[.:;?!]$/.test(fixed[fixed.length - 1].trim())))
    ) {
      fixed[fixed.length - 1] += (/^[,;)\]]/.test(t) ? "" : " ") + t;
    } else {
      fixed.push(line);
    }
  }
  return fixed.join("\n");
}

function renderMarkdown(md) {
  const inline = (s) => {
    const nbsp = String(s)
      .replace(/(\d)\s+(\d{3})\b/g, "$1\u00A0$2")
      .replace(/(\d)\s+(m²|m2|mm|m|kg|hours?|%)\b/gi, "$1\u00A0$2");
    return esc(nbsp)
      .replace(/&lt;br\s*\/?&gt;/gi, "<br>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*\n]+)\*/g, "<em>$1</em>")
      .replace(/\(((?:Cl\.|Clause|Table|Fig\.?)\s*[^)]+)\)/gi, '<code class="inline-ref">($1)</code>')
      .replace(/\\([*_`])/g, "$1");
  };

  const lines = repairBrokenBullets(stripRefLine(md)).split("\n");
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
      out.push('<div class="chat-table-wrap"><table class="chat-table"><tbody>');
      rows.forEach((r, idx) => {
        const cells = r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        const tag = idx === 0 ? "th" : "td";
        out.push("<tr>" + cells.map((c) => `<${tag}>${inline(c)}</${tag}>`).join("") + "</tr>");
      });
      out.push("</tbody></table></div>");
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
    if (/^Note:\s*/i.test(t)) {
      out.push(`<div class="answer-note">${inline(t)}</div>`);
    } else if (/^#{1,3}\s+/.test(t)) {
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
  const workspaceEl = document.getElementById("workspace");
  const resultsPane = document.getElementById("results-pane");
  const quickScrim = document.getElementById("quick-scrim");
  const sidebarBtn = document.getElementById("btn-toggle-sidebar");
  const keyModalBtn = document.getElementById("btn-key-modal");
  const toggleChatBtn = document.getElementById("btn-toggle-chat");

  const panelLeftSvg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/></svg>';
  const panelLeftCloseSvg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/></svg>';
  const keyRoundSvg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/></svg>';
  const bookBigSvg = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>';

  if (keyModalBtn) keyModalBtn.innerHTML = keyRoundSvg;
  const emptyIcon = document.getElementById("empty-detail-icon");
  if (emptyIcon) emptyIcon.innerHTML = bookBigSvg;

  // 3-boolean Panel State Machine (persisted in localStorage)
  let quickOpen = localStorage.getItem("shilp_quick_open") !== "0";
  let historyOpen = localStorage.getItem("shilp_history_open") === "1";
  let chatOpen = localStorage.getItem("shilp_chat_open") === "1";
  let quickOverlayOpen = false;
  let chatExpanded = false;

  const isNarrow = () => window.innerWidth < 1100;

  function setPaneCollapsed(el, collapsed) {
    if (!el) return;
    if (collapsed) {
      el.setAttribute("inert", "");
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        el.classList.add("is-collapsed-pane");
      } else {
        clearTimeout(el._hideTimer);
        el._hideTimer = setTimeout(() => {
          if (el.hasAttribute("inert")) el.classList.add("is-collapsed-pane");
        }, 250);
      }
    } else {
      clearTimeout(el._hideTimer);
      el.removeAttribute("inert");
      el.classList.remove("is-collapsed-pane");
    }
  }

  function syncLayout() {
    if (!chatOpen) historyOpen = false;
    const useOverlay = isNarrow() || historyOpen;

    localStorage.setItem("shilp_quick_open", quickOpen ? "1" : "0");
    localStorage.setItem("shilp_history_open", historyOpen ? "1" : "0");
    localStorage.setItem("shilp_chat_open", chatOpen ? "1" : "0");

    workspaceEl.classList.toggle("is-chat-open", chatOpen);
    workspaceEl.classList.toggle("is-chat-expanded", chatOpen && chatExpanded);
    workspaceEl.classList.toggle("is-history-open", chatOpen && historyOpen);
    workspaceEl.classList.toggle("is-quick-closed", !quickOpen || useOverlay);

    if (resultsPane) {
      resultsPane.classList.toggle("is-overlay", useOverlay);
      resultsPane.classList.toggle("is-overlay-open", useOverlay && quickOverlayOpen);
    }
    if (quickScrim) quickScrim.classList.toggle("is-hidden", !(useOverlay && quickOverlayOpen));

    const quickVisible = useOverlay ? quickOverlayOpen : quickOpen;
    setPaneCollapsed(resultsPane, !quickVisible);
    setPaneCollapsed(document.getElementById("chat-history-sidebar"), !(chatOpen && historyOpen));
    setPaneCollapsed(document.getElementById("chat-drawer"), !chatOpen);

    if (sidebarBtn) {
      sidebarBtn.innerHTML = quickVisible ? panelLeftCloseSvg : panelLeftSvg;
      sidebarBtn.classList.toggle("is-active", quickVisible);
    }
    if (toggleChatBtn) toggleChatBtn.classList.toggle("is-open", chatOpen);

    const histBtn = document.getElementById("btn-chat-history");
    const newChatHeadBtn = document.getElementById("btn-new-chat");
    if (histBtn) histBtn.classList.toggle("is-active", historyOpen);
    if (newChatHeadBtn) newChatHeadBtn.classList.toggle("is-hidden", historyOpen);
  }

  if (sidebarBtn) {
    sidebarBtn.addEventListener("click", () => {
      if (isNarrow() || historyOpen) {
        quickOverlayOpen = !quickOverlayOpen;
      } else {
        quickOpen = !quickOpen;
      }
      syncLayout();
    });
  }
  if (quickScrim) {
    quickScrim.addEventListener("click", () => {
      quickOverlayOpen = false;
      syncLayout();
    });
  }
  window.addEventListener("resize", () => {
    if (!isNarrow() && !historyOpen) quickOverlayOpen = false;
    syncLayout();
  });
  if (resultsPane) {
    resultsPane.addEventListener("click", (e) => {
      if (resultsPane.classList.contains("is-overlay-open") && e.target.closest(".chip, .toc-btn, .toc-group-head, .result-card")) {
        quickOverlayOpen = false;
        syncLayout();
      }
    });
  }

  const qInput = document.getElementById("q-input");
  qInput.addEventListener("input", () => {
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
  const ICONS = {
    plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
    squarePen: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/></svg>',
    history: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>',
    panelLeftClose: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/></svg>',
    expand: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/></svg>',
    minimize: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" x2="21" y1="10" y2="3"/><line x1="3" x2="10" y1="21" y2="14"/></svg>',
    x: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
    xSm: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
    up: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>',
    down: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>',
    stop: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>',
    copy: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    pencil: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    refresh: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
    chev: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
    zap: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>',
    search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
    star: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
    starFilled: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
    trash2: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>',
    msgSquare: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    book: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>',
    grid: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 3v18"/></svg>',
    page: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
  };

  const drawer = document.getElementById("chat-drawer");
  const chatHead = document.getElementById("chat-head");
  const chatInp = document.getElementById("chat-input");
  const sendBtn = document.getElementById("chat-send");
  const msgs = document.getElementById("chat-messages");
  const emptyState = document.getElementById("chat-empty");
  const jumpBtn = document.getElementById("btn-jump-latest");
  const modePill = document.getElementById("btn-mode-pill");
  const modePillLabel = document.getElementById("mode-pill-label");
  const modePopover = document.getElementById("mode-popover");
  let userScrolledUp = false;

  document.getElementById("btn-chat-history").innerHTML = ICONS.history;
  document.getElementById("btn-close-history").innerHTML = ICONS.panelLeftClose;
  document.getElementById("btn-new-chat").innerHTML = ICONS.squarePen;
  document.getElementById("btn-expand-chat").innerHTML = ICONS.expand;
  document.getElementById("btn-close-chat").innerHTML = ICONS.x;
  document.getElementById("chs-new-chat").innerHTML = `${ICONS.plus}<span>New chat</span>`;
  document.getElementById("chs-search-icon").innerHTML = ICONS.search;
  document.getElementById("mode-pill-icon").innerHTML = ICONS.zap;
  document.getElementById("mode-pill-chev").innerHTML = ICONS.chev;
  jumpBtn.innerHTML = ICONS.down;
  sendBtn.innerHTML = ICONS.up;

  const setChatOpen = (open) => {
    chatOpen = !!open;
    if (!chatOpen) historyOpen = false;
    syncLayout();
    if (chatOpen && historyOpen) loadChatList();
  };
  syncLayout();
  if (chatOpen && historyOpen) loadChatList();

  document.getElementById("btn-toggle-chat").addEventListener("click", () => setChatOpen(!chatOpen));
  document.getElementById("btn-close-chat").addEventListener("click", () => setChatOpen(false));
  document.getElementById("btn-expand-chat").addEventListener("click", () => {
    chatExpanded = !chatExpanded;
    const expBtn = document.getElementById("btn-expand-chat");
    expBtn.innerHTML = chatExpanded ? ICONS.minimize : ICONS.expand;
    expBtn.title = chatExpanded ? "Collapse panel" : "Expand panel";
    syncLayout();
  });
  document.getElementById("btn-chat-history").addEventListener("click", () => {
    historyOpen = !historyOpen;
    if (historyOpen) {
      quickOverlayOpen = false;
      loadChatList();
    }
    syncLayout();
  });
  document.getElementById("btn-close-history").addEventListener("click", () => {
    historyOpen = false;
    syncLayout();
  });

  // Keyboard shortcuts: Ctrl+B (Quick lookup), Ctrl+Shift+H (History), Ctrl+Shift+O (New chat), Esc cascade
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const lb = document.getElementById("lightbox");
      if (lb && !lb.classList.contains("is-hidden")) { lb.classList.add("is-hidden"); return; }
      const km = document.getElementById("key-modal");
      if (km && !km.classList.contains("is-hidden")) { km.classList.add("is-hidden"); return; }
      if (!modePopover.classList.contains("is-hidden")) { modePopover.classList.add("is-hidden"); modePill.setAttribute("aria-expanded", "false"); return; }
      if (state.chatAbort) { state.chatAbort.abort(); return; }
      if (quickOverlayOpen) { quickOverlayOpen = false; syncLayout(); return; }
      return;
    }
    if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "b") {
      e.preventDefault();
      if (sidebarBtn) sidebarBtn.click();
    } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "h") {
      e.preventDefault();
      if (!chatOpen) setChatOpen(true);
      historyOpen = !historyOpen;
      if (historyOpen) { quickOverlayOpen = false; loadChatList(); }
      syncLayout();
    } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "o") {
      e.preventDefault();
      if (!chatOpen) setChatOpen(true);
      document.getElementById("btn-new-chat").click();
    }
  });
  document.getElementById("btn-new-chat").addEventListener("click", () => {
    if (state.chatAbort) state.chatAbort.abort();
    msgs.querySelectorAll(".chat-user-row, .chat-answer-wrap").forEach((el) => el.remove());
    state.chatSessionId = null;
    state.chatHistory = [];
    if (emptyState) emptyState.classList.remove("is-hidden");
    chatHead.classList.remove("is-scrolled");
    chatInp.focus();
  });

  // Claude-style Left Chat History Sidebar
  const historyList = document.getElementById("chat-history-list");
  const chsSearch = document.getElementById("chs-search");
  let allSavedChats = [];
  let saveChatTimer = null;

  async function saveCurrentChat() {
    if (!state.chatHistory.length) return;
    try {
      const res = await fetch("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: state.chatSessionId,
          mode: state.chatMode,
          messages: state.chatHistory,
        }),
      }).then((r) => r.json());
      if (res && res.ok && res.id) {
        state.chatSessionId = res.id;
        loadChatList();
      }
    } catch (_) {}
  }

  function scheduleSaveChat() {
    clearTimeout(saveChatTimer);
    saveChatTimer = setTimeout(() => {
      if (!state.chatAbort && state.chatHistory.length) saveCurrentChat();
    }, 350);
  }

  function dateGroup(isoStr) {
    if (!isoStr) return "Older";
    const d = new Date(isoStr);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diffDays = Math.floor((startOfToday - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
    if (diffDays <= 0) return "Today";
    if (diffDays === 1) return "Yesterday";
    if (diffDays <= 7) return "Previous 7 days";
    return "Older";
  }

  function renderChatList() {
    const q = (chsSearch && chsSearch.value ? chsSearch.value : "").trim().toLowerCase();
    const filtered = q ? allSavedChats.filter((c) => (c.title || "").toLowerCase().includes(q)) : allSavedChats;
    if (!filtered.length) {
      historyList.innerHTML = `<div class="chat-history-empty">${ICONS.msgSquare}<span>${q ? "No matching chats" : "No chats yet"}</span></div>`;
      return;
    }
    const groups = { Pinned: [], Today: [], Yesterday: [], "Previous 7 days": [], Older: [] };
    for (const c of filtered) {
      if (c.pinned) groups.Pinned.push(c);
      else groups[dateGroup(c.updated_at)].push(c);
    }
    const renderItem = (c) => {
      const active = c.id === state.chatSessionId ? "is-active" : "";
      const starBadge = c.pinned ? `<span class="chs-star-badge" aria-hidden="true">${ICONS.starFilled}</span>` : "";
      return `<div class="chat-history-item ${active}" data-chat-id="${esc(c.id)}">
        <div class="chat-history-title">${esc(c.title)}</div>
        ${starBadge}
        <div class="chs-item-actions">
          <button type="button" class="chs-act-btn" data-pin-chat="${esc(c.id)}" data-pinned="${c.pinned ? 1 : 0}" title="${c.pinned ? "Unpin" : "Pin"}" aria-label="${c.pinned ? "Unpin" : "Pin"}">${c.pinned ? ICONS.starFilled : ICONS.star}</button>
          <button type="button" class="chs-act-btn" data-rename-chat="${esc(c.id)}" title="Rename" aria-label="Rename">${ICONS.pencil}</button>
          <button type="button" class="chs-act-btn is-del" data-del-chat="${esc(c.id)}" title="Delete" aria-label="Delete">${ICONS.trash2}</button>
        </div>
      </div>`;
    };
    let html = "";
    for (const [label, items] of Object.entries(groups)) {
      if (!items.length) continue;
      html += `<div class="chs-section-label">${label}</div>` + items.map(renderItem).join("");
    }
    historyList.innerHTML = html;
    historyList.querySelectorAll(".chat-history-title").forEach((el) => {
      if (el.scrollWidth > el.clientWidth) el.title = el.textContent;
    });
  }

  async function loadChatList() {
    try {
      const res = await fetch("/api/chats").then((r) => r.json());
      allSavedChats = res.chats || [];
      renderChatList();
    } catch (_) {
      historyList.innerHTML = '<div class="chat-history-empty">Could not load history.</div>';
    }
  }

  if (chsSearch) chsSearch.addEventListener("input", renderChatList);
  const chsNewBtn = document.getElementById("chs-new-chat");
  if (chsNewBtn) chsNewBtn.addEventListener("click", () => document.getElementById("btn-new-chat").click());

  historyList.addEventListener("click", async (e) => {
    const pinBtn = e.target.closest("[data-pin-chat]");
    if (pinBtn) {
      e.stopPropagation();
      const id = pinBtn.getAttribute("data-pin-chat");
      const nextPinned = pinBtn.getAttribute("data-pinned") !== "1";
      await fetch(`/api/chats/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: nextPinned }),
      });
      loadChatList();
      return;
    }
    const renBtn = e.target.closest("[data-rename-chat]");
    if (renBtn) {
      e.stopPropagation();
      const id = renBtn.getAttribute("data-rename-chat");
      const row = renBtn.closest(".chat-history-item");
      const titleEl = row.querySelector(".chat-history-title");
      const cur = (allSavedChats.find((x) => x.id === id) || {}).title || "";
      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "chs-inline-input";
      inp.value = cur;
      titleEl.replaceWith(inp);
      inp.focus();
      inp.select();
      const cancel = () => renderChatList();
      const commit = async () => {
        const next = inp.value.trim();
        if (next && next !== cur) {
          await fetch(`/api/chats/${encodeURIComponent(id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: next }),
          });
          loadChatList();
        } else {
          renderChatList();
        }
      };
      inp.addEventListener("click", (ev) => ev.stopPropagation());
      inp.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") { ev.preventDefault(); commit(); }
        else if (ev.key === "Escape") { ev.preventDefault(); cancel(); }
      });
      inp.addEventListener("blur", commit);
      return;
    }
    const delBtn = e.target.closest("[data-del-chat]");
    if (delBtn) {
      e.stopPropagation();
      const id = delBtn.getAttribute("data-del-chat");
      const row = delBtn.closest(".chat-history-item");
      row.innerHTML = `<div class="chs-del-confirm"><span>Delete?</span><span style="display:flex;gap:2px;"><button type="button" class="chs-act-btn is-del" data-confirm-del="${esc(id)}" title="Confirm">${ICONS.check}</button><button type="button" class="chs-act-btn" data-cancel-del="1" title="Cancel">${ICONS.xSm}</button></span></div>`;
      return;
    }
    const confDel = e.target.closest("[data-confirm-del]");
    if (confDel) {
      e.stopPropagation();
      const id = confDel.getAttribute("data-confirm-del");
      await fetch(`/api/chats/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (state.chatSessionId === id) state.chatSessionId = null;
      loadChatList();
      return;
    }
    if (e.target.closest("[data-cancel-del]")) {
      e.stopPropagation();
      renderChatList();
      return;
    }
    const item = e.target.closest("[data-chat-id]");
    if (!item) return;
    const id = item.getAttribute("data-chat-id");
    try {
      const res = await fetch(`/api/chats/${encodeURIComponent(id)}`).then((r) => r.json());
      if (!res.ok) return;
      if (state.chatAbort) state.chatAbort.abort();
      msgs.querySelectorAll(".chat-user-row, .chat-answer-wrap").forEach((el) => el.remove());
      state.chatSessionId = id;
      state.chatHistory = [];
      if (emptyState) emptyState.classList.add("is-hidden");
      if (res.session && res.session.mode) {
        state.chatMode = res.session.mode;
        renderModeMenu();
      }
      let lastUserPrompt = "";
      for (const m of res.messages || []) {
        if (m.role === "user") {
          lastUserPrompt = m.content || "";
          msgs.appendChild(createUserRow(lastUserPrompt));
        } else {
          const { ansWrap, ansEl } = createAnswerSkeleton(lastUserPrompt, m.mode || state.chatMode);
          msgs.appendChild(ansWrap);
          finalizeAnswerDom(ansWrap, ansEl, m.content || "", m.citations || [], m.mode || state.chatMode, lastUserPrompt, !!m.isError);
        }
      }
      rebuildHistoryFromDom();
      markLatestAnswer();
      renderChatList();
      msgs.scrollTop = msgs.scrollHeight;
    } catch (_) {}
  });

  // Startup Onboarding Modal
  const obModal = document.getElementById("onboarding-modal");
  const obInput = document.getElementById("onboard-api-key");
  const obErr = document.getElementById("onboard-error");
  const obSave = document.getElementById("btn-onboard-save");
  const obSkip = document.getElementById("btn-onboard-skip");
  const obGetKey = document.getElementById("btn-get-gemini-key");
  if (obGetKey) {
    obGetKey.addEventListener("click", (e) => {
      e.preventDefault();
      fetch("/api/open-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://aistudio.google.com/apikey" }),
      }).catch(() => window.open("https://aistudio.google.com/apikey", "_blank", "noopener"));
    });
  }
  if (obSkip) {
    obSkip.addEventListener("click", () => {
      sessionStorage.setItem("shilp_onboarding_dismissed", "1");
      obModal.classList.add("is-hidden");
    });
  }
  const obOther = document.getElementById("btn-onboard-other");
  if (obOther) {
    obOther.addEventListener("click", () => {
      sessionStorage.setItem("shilp_onboarding_dismissed", "1");
      obModal.classList.add("is-hidden");
      document.getElementById("btn-key-modal").click();
    });
  }
  if (obSave) {
    obSave.addEventListener("click", async () => {
      const key = (obInput.value || "").trim();
      if (!key) {
        obErr.textContent = "Please paste your Gemini API key first, or click Skip for now.";
        obErr.classList.remove("is-hidden");
        return;
      }
      obErr.classList.add("is-hidden");
      obSave.disabled = true;
      obSave.textContent = "Saving…";
      try {
        const sr = await fetch("/api/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: "gemini", model: "gemini-2.5-flash", api_key: key }),
        });
        if (!sr.ok) throw new Error(`HTTP ${sr.status}`);
        obModal.classList.add("is-hidden");
        setChatOpen(true);
        chatInp.focus();
      } catch (_) {
        obErr.textContent = "Could not save key. Please try again.";
        obErr.classList.remove("is-hidden");
      } finally {
        obSave.disabled = false;
        obSave.textContent = "Save & Start";
      }
    });
  }

  const MODES = [
    { id: "quick", name: "Quick", desc: "Quick answer" },
    { id: "think", name: "Think", desc: "Deep thinking" },
    { id: "converse", name: "Converse", desc: "Long conversation" },
  ];
  const renderModeMenu = () => {
    modePillLabel.textContent = (MODES.find((m) => m.id === state.chatMode) || MODES[0]).name;
    modePopover.innerHTML = MODES.map(
      (m) => `
        <button type="button" class="mode-opt ${m.id === state.chatMode ? "is-selected" : ""}" data-pick-mode="${m.id}" role="option">
          <span><span class="mode-opt-name">${m.name}</span><span class="mode-opt-desc">${m.desc}</span></span>
          <span class="mode-opt-check">${m.id === state.chatMode ? ICONS.check : ""}</span>
        </button>
      `
    ).join("");
    modePopover.querySelectorAll("[data-pick-mode]").forEach((b) => {
      b.addEventListener("click", () => {
        state.chatMode = b.dataset.pickMode;
        localStorage.setItem("shilp_chat_mode", state.chatMode);
        renderModeMenu();
        modePopover.classList.add("is-hidden");
        modePill.setAttribute("aria-expanded", "false");
        chatInp.focus();
      });
    });
  };
  renderModeMenu();
  modePill.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = modePopover.classList.toggle("is-hidden");
    modePill.setAttribute("aria-expanded", String(!open));
  });
  document.addEventListener("click", (e) => {
    const partPopEl = document.getElementById("part-popover");
    const partBtnEl = document.getElementById("btn-part-select");
    if (partPopEl && !partPopEl.contains(e.target) && !partBtnEl.contains(e.target)) {
      partPopEl.classList.add("is-hidden");
      partBtnEl.setAttribute("aria-expanded", "false");
    }
    if (!modePopover.contains(e.target) && e.target !== modePill) {
      modePopover.classList.add("is-hidden");
      modePill.setAttribute("aria-expanded", "false");
    }
    msgs.querySelectorAll(".split-menu").forEach((m) => {
      if (!m.parentElement.contains(e.target)) m.classList.add("is-hidden");
    });
  });

  const syncSendBtn = () => {
    if (state.chatAbort) return;
    sendBtn.disabled = !chatInp.value.trim();
  };
  const autoResizeInput = () => {
    chatInp.style.height = "auto";
    chatInp.style.height = Math.min(chatInp.scrollHeight, 148) + "px";
    syncSendBtn();
  };
  const savedDraft = localStorage.getItem("shilp_chat_draft");
  if (savedDraft) {
    chatInp.value = savedDraft;
    autoResizeInput();
  }
  chatInp.addEventListener("input", () => {
    autoResizeInput();
    localStorage.setItem("shilp_chat_draft", chatInp.value);
  });

  const scrollToBottom = (force = false) => {
    if (force || !userScrolledUp) {
      msgs.scrollTop = msgs.scrollHeight;
      if (force) {
        userScrolledUp = false;
        jumpBtn.classList.add("is-hidden");
      }
    }
  };
  msgs.addEventListener("scroll", () => {
    chatHead.classList.toggle("is-scrolled", msgs.scrollTop > 6);
    const dist = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight;
    userScrolledUp = dist > 200;
    jumpBtn.classList.toggle("is-hidden", !userScrolledUp);
  });
  jumpBtn.addEventListener("click", () => scrollToBottom(true));

  document.querySelectorAll("[data-starter]").forEach((btn) => {
    btn.addEventListener("click", () => runChat(btn.dataset.starter, state.chatMode, true));
  });

  const isTouch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  let tipEl = null;
  let tipTimer = null;
  const hideTip = () => {
    clearTimeout(tipTimer);
    if (tipEl) { tipEl.remove(); tipEl = null; }
  };
  const bindTooltip = (el, text) => {
    if (isTouch || !text) return;
    el.addEventListener("mouseenter", () => {
      hideTip();
      tipTimer = setTimeout(() => {
        tipEl = document.createElement("div");
        tipEl.className = "shilp-tooltip";
        tipEl.textContent = text;
        document.body.appendChild(tipEl);
        const r = el.getBoundingClientRect();
        const pr = drawer.getBoundingClientRect();
        const tr = tipEl.getBoundingClientRect();
        let left = r.left + r.width / 2 - tr.width / 2;
        left = Math.max(pr.left + 8, Math.min(left, pr.right - tr.width - 8));
        let top = r.top - tr.height - 6;
        if (top < 8) top = r.bottom + 6;
        tipEl.style.left = `${left}px`;
        tipEl.style.top = `${top}px`;
      }, 400);
    });
    el.addEventListener("mouseleave", hideTip);
    el.addEventListener("mousedown", hideTip);
  };

  const formatChipParts = (c) => {
    const raw = String(c.label || "").trim();
    const pg = c.page_number ? `p. ${c.page_number}` : "";
    if (c.kind === "table") {
      const tName = raw.replace(/\s*·?\s*\(?p\.\s*\d+\)?/i, "").trim() || "Table";
      return { code: tName, page: pg };
    }
    if (c.kind === "page") {
      return { code: `Page ${c.page_number || ""}`.trim(), page: "" };
    }
    const clCode = raw
      .replace(/^(?:Cl\.|Clause)\s*/i, "")
      .replace(/\s*·?\s*\(?p\.\s*\d+\)?/i, "")
      .trim();
    return { code: clCode || raw, page: pg };
  };
  const mdToPlain = (md) =>
    String(md || "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/^#{1,3}\s+/gm, "")
      .replace(/\*\*([\s\S]+?)\*\*/g, "$1")
      .replace(/\*([^*\n]+)\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/^>\s*/gm, "")
      .replace(/\|/g, "  ")
      .trim();

  const copyWithCheck = async (text, iconBtn) => {
    try {
      await navigator.clipboard.writeText(text);
      const orig = iconBtn.innerHTML;
      iconBtn.innerHTML = ICONS.check;
      setTimeout(() => { iconBtn.innerHTML = orig; }, 1500);
    } catch (_) {}
  };

  const rebuildHistoryFromDom = () => {
    const hist = [];
    msgs.querySelectorAll("[data-role]").forEach((el) => {
      const role = el.dataset.role;
      const content = el.dataset.raw || "";
      if ((role === "user" || role === "assistant") && content) {
        let citations = [];
        try {
          citations = JSON.parse(el.dataset.citations || "[]");
        } catch (_) {}
        hist.push({
          role,
          content,
          mode: el.dataset.mode || "",
          citations: Array.isArray(citations) ? citations : [],
          isError: el.dataset.isError === "1",
        });
      }
    });
    state.chatHistory = hist.slice(-24);
  };

  const markLatestAnswer = () => {
    const wraps = msgs.querySelectorAll(".chat-answer-wrap");
    wraps.forEach((w, i) => w.classList.toggle("is-latest", i === wraps.length - 1));
  };

  const startInlineEdit = (userRow) => {
    const bubble = userRow.querySelector(".chat-bubble-user");
    const acts = userRow.querySelector(".chat-user-actions");
    const orig = bubble.dataset.raw || bubble.textContent;
    if (userRow.querySelector(".chat-edit-box")) return;
    const box = document.createElement("div");
    box.className = "chat-edit-box";
    const ta = document.createElement("textarea");
    ta.rows = 2;
    ta.value = orig;
    const btns = document.createElement("div");
    btns.className = "chat-edit-btns";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn btn-subtle btn-xs";
    cancel.textContent = "Cancel";
    const save = document.createElement("button");
    save.type = "button";
    save.className = "btn btn-primary btn-xs";
    save.textContent = "Send";
    btns.append(cancel, save);
    box.append(ta, btns);
    bubble.classList.add("is-hidden");
    acts.classList.add("is-hidden");
    userRow.appendChild(box);
    ta.focus();

    const finishCancel = () => {
      box.remove();
      bubble.classList.remove("is-hidden");
      acts.classList.remove("is-hidden");
    };
    const submitEdit = () => {
      const nextQ = ta.value.trim();
      if (!nextQ) return;
      while (userRow.nextSibling) userRow.nextSibling.remove();
      userRow.remove();
      rebuildHistoryFromDom();
      runChat(nextQ, state.chatMode, true);
    };
    cancel.addEventListener("click", finishCancel);
    save.addEventListener("click", submitEdit);
    ta.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); submitEdit(); }
      if (ev.key === "Escape") finishCancel();
    });
  };

  const createUserRow = (msg) => {
    const userRow = document.createElement("div");
    userRow.className = "chat-user-row";
    const acts = document.createElement("div");
    acts.className = "chat-user-actions";
    const uCopy = document.createElement("button");
    uCopy.type = "button";
    uCopy.className = "icon-btn-sm";
    uCopy.setAttribute("aria-label", "Copy message");
    uCopy.innerHTML = ICONS.copy;
    bindTooltip(uCopy, "Copy");
    uCopy.addEventListener("click", () => copyWithCheck(userRow.querySelector(".chat-bubble-user").dataset.raw || msg, uCopy));
    const uEdit = document.createElement("button");
    uEdit.type = "button";
    uEdit.className = "icon-btn-sm";
    uEdit.setAttribute("aria-label", "Edit message");
    uEdit.innerHTML = ICONS.pencil;
    bindTooltip(uEdit, "Edit");
    uEdit.addEventListener("click", () => startInlineEdit(userRow));
    acts.append(uCopy, uEdit);

    const bubble = document.createElement("div");
    bubble.className = "chat-bubble-user";
    bubble.dataset.role = "user";
    bubble.dataset.raw = msg;
    bubble.textContent = msg;
    userRow.append(acts, bubble);
    return userRow;
  };

  const createAnswerSkeleton = (msg, modeToUse) => {
    const ansWrap = document.createElement("div");
    ansWrap.className = "chat-answer-wrap";
    ansWrap.dataset.question = msg;
    ansWrap.dataset.mode = modeToUse;
    const row = document.createElement("div");
    row.className = "chat-answer-row";
    const av = document.createElement("img");
    av.src = "/static/logo-sawal.png";
    av.alt = "";
    av.className = "chat-ans-avatar";
    const body = document.createElement("div");
    body.className = "chat-answer-body";
    const ansEl = document.createElement("div");
    ansEl.className = "chat-answer";
    ansEl.innerHTML = `<span class="chat-loading-dots"><span class="dots-pulse"><span></span><span></span><span></span></span>Checking NBC 2026…</span>`;
    body.appendChild(ansEl);
    row.append(av, body);
    ansWrap.appendChild(row);
    return { ansWrap, ansEl, body };
  };

  const renderSourcesBlock = (citesList, promptMsg) => {
    const cites = document.createElement("div");
    cites.className = "chat-sources";
    const lbl = document.createElement("span");
    lbl.className = "chat-sources-label";
    lbl.textContent = "Sources";
    cites.appendChild(lbl);

    const renderChip = (c) => {
      const cb = document.createElement("button");
      cb.type = "button";
      cb.className = "cite-btn";
      cb.dataset.kind = c.kind;
      cb.dataset.id = String(c.id);
      const parts = formatChipParts(c);
      cb.innerHTML = `<span class="cite-code">${esc(parts.code)}</span>${parts.page ? `<span class="cite-page">${esc(parts.page)}</span>` : ""}`;
      if (c.preview) bindTooltip(cb, c.preview);
      cb.addEventListener("click", () => {
        hideTip();
        state.terms = (promptMsg || "").split(/\s+/).filter((w) => w.length >= 3);
        openItem(c.kind, Number(c.id));
      });
      return cb;
    };

    const maxVisible = 3;
    for (const c of citesList.slice(0, maxVisible)) {
      cites.appendChild(renderChip(c));
    }
    if (citesList.length > maxVisible) {
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "cite-btn";
      moreBtn.textContent = `+${citesList.length - maxVisible}`;
      moreBtn.addEventListener("click", () => {
        moreBtn.remove();
        for (const c of citesList.slice(maxVisible)) {
          cites.appendChild(renderChip(c));
        }
      });
      cites.appendChild(moreBtn);
    }
    return cites;
  };

  const finalizeAnswerDom = (ansWrap, ansEl, ans, citesList, usedMode, promptMsg, isErr = false) => {
    const body = ansEl.parentElement || ansWrap;
    ansEl.dataset.role = "assistant";
    ansEl.dataset.raw = ans;
    ansEl.dataset.mode = usedMode || "";
    ansEl.dataset.citations = JSON.stringify(citesList || []);
    ansEl.dataset.isError = isErr ? "1" : "0";
    ansWrap.dataset.mode = usedMode || "";
    ansEl.innerHTML = isErr ? `<p>${esc(ans)}</p>` : renderMarkdown(ans);

    if (isErr) {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "cite-btn";
      retryBtn.innerHTML = `${ICONS.refresh} Retry`;
      retryBtn.addEventListener("click", () => {
        ansWrap.remove();
        rebuildHistoryFromDom();
        runChat(promptMsg, state.chatMode, false);
      });
      body.appendChild(retryBtn);
      return;
    }

    if (Array.isArray(citesList) && citesList.length) {
      const citesBlock = renderSourcesBlock(citesList, promptMsg);
      body.appendChild(citesBlock);

      // Upgrade matching inline (Cl. X.X.X) / (Table N) tokens into clickable synced badges
      const syncHover = (kind, id, active) => {
        body.querySelectorAll(`[data-kind="${kind}"][data-id="${id}"]`).forEach((node) => {
          node.classList.toggle("is-sync-hover", active);
        });
      };
      citesBlock.querySelectorAll(".cite-btn").forEach((cb) => {
        cb.addEventListener("mouseenter", () => syncHover(cb.dataset.kind, cb.dataset.id, true));
        cb.addEventListener("mouseleave", () => syncHover(cb.dataset.kind, cb.dataset.id, false));
      });
      ansEl.querySelectorAll(".inline-ref").forEach((codeEl) => {
        const txt = codeEl.textContent.toLowerCase();
        const hit = citesList.find((c) => {
          const p = formatChipParts(c).code.toLowerCase();
          return p && txt.includes(p);
        });
        if (!hit) return;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cite-inline";
        btn.dataset.kind = hit.kind;
        btn.dataset.id = String(hit.id);
        btn.textContent = codeEl.textContent;
        if (hit.preview) bindTooltip(btn, hit.preview);
        btn.addEventListener("mouseenter", () => syncHover(hit.kind, String(hit.id), true));
        btn.addEventListener("mouseleave", () => syncHover(hit.kind, String(hit.id), false));
        btn.addEventListener("click", () => {
          hideTip();
          state.terms = (promptMsg || "").split(/\s+/).filter((w) => w.length >= 3);
          openItem(hit.kind, Number(hit.id));
        });
        codeEl.replaceWith(btn);
      });
    }

    const actions = document.createElement("div");
    actions.className = "chat-msg-actions";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "icon-btn-sm";
    copyBtn.setAttribute("aria-label", "Copy");
    copyBtn.innerHTML = ICONS.copy;
    bindTooltip(copyBtn, "Copy");
    copyBtn.addEventListener("click", () => copyWithCheck(mdToPlain(ans), copyBtn));

    const regenBtn = document.createElement("button");
    regenBtn.type = "button";
    regenBtn.className = "icon-btn-sm";
    regenBtn.setAttribute("aria-label", "Regenerate");
    regenBtn.innerHTML = ICONS.refresh;
    bindTooltip(regenBtn, "Regenerate");
    regenBtn.addEventListener("click", () => {
      hideTip();
      ansWrap.remove();
      rebuildHistoryFromDom();
      runChat(promptMsg, state.chatMode, false);
    });

    actions.append(copyBtn, regenBtn);
    body.appendChild(actions);
  };

  async function runChat(msg, modeToUse, appendUserBubble = true) {
    if (state.chatAbort) {
      state.chatAbort.abort();
      state.chatAbort = null;
    }
    if (emptyState) emptyState.classList.add("is-hidden");

    const priorHistory = state.chatHistory
      .filter((m) => !m.isError && (m.role === "user" || m.role === "assistant"))
      .map((m) => ({ role: m.role, content: m.content }))
      .slice(-24);

    if (appendUserBubble) {
      msgs.appendChild(createUserRow(msg));
    }

    const { ansWrap, ansEl } = createAnswerSkeleton(msg, modeToUse);
    msgs.appendChild(ansWrap);
    markLatestAnswer();
    scrollToBottom(true);

    const controller = new AbortController();
    state.chatAbort = controller;
    sendBtn.disabled = false;
    sendBtn.type = "button";
    sendBtn.innerHTML = ICONS.stop;
    sendBtn.title = "Stop generating";

    let streamedText = "";
    let finalPayload = null;
    let errorMsg = null;

    try {
      const r = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: msg, history: priorHistory, mode: modeToUse }),
        signal: controller.signal,
      });
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() || "";
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          const ev = JSON.parse(line.slice(6));
          if (ev.type === "status" && !streamedText) {
            ansEl.innerHTML = `<span class="chat-loading-dots"><span class="dots-pulse"><span></span><span></span><span></span></span>${esc(ev.text || "Checking NBC 2026…")}</span>`;
          } else if (ev.type === "delta") {
            streamedText += ev.text || "";
            ansEl.innerHTML = renderMarkdown(streamedText);
            scrollToBottom(false);
          } else if (ev.type === "done") {
            finalPayload = ev;
          } else if (ev.type === "error") {
            errorMsg = ev.error || "Request failed.";
          }
        }
      }
    } catch (err) {
      if (err.name === "AbortError") {
        errorMsg = streamedText ? null : "Stopped.";
        if (streamedText) finalPayload = { answer: streamedText, citations: [], mode: modeToUse };
      } else {
        errorMsg = `Request failed (${err.message}).`;
      }
    } finally {
      state.chatAbort = null;
      sendBtn.type = "submit";
      sendBtn.innerHTML = ICONS.up;
      sendBtn.title = "Send";
      syncSendBtn();
    }

    if (errorMsg) {
      finalizeAnswerDom(ansWrap, ansEl, errorMsg, [], modeToUse, msg, true);
      rebuildHistoryFromDom();
      scheduleSaveChat();
      scrollToBottom(false);
      return;
    }

    const ans = (finalPayload && finalPayload.answer) || streamedText;
    const usedMode = (finalPayload && finalPayload.mode) || modeToUse;
    const citesList = (finalPayload && finalPayload.citations) || [];
    finalizeAnswerDom(ansWrap, ansEl, ans, citesList, usedMode, msg, false);

    rebuildHistoryFromDom();
    scheduleSaveChat();
    markLatestAnswer();
    scrollToBottom(false);
  }

  sendBtn.addEventListener("click", () => {
    if (state.chatAbort) state.chatAbort.abort();
  });

  chatInp.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!state.chatAbort) {
        const msg = chatInp.value.trim();
        if (msg) {
          chatInp.value = "";
          localStorage.removeItem("shilp_chat_draft");
          autoResizeInput();
          runChat(msg, state.chatMode, true);
        }
      }
      return;
    }
    if (e.key === "ArrowUp" && !chatInp.value.trim()) {
      const rows = msgs.querySelectorAll(".chat-user-row");
      const lastRow = rows[rows.length - 1];
      if (lastRow) {
        e.preventDefault();
        startInlineEdit(lastRow);
      }
    }
  });

  document.getElementById("chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (state.chatAbort) return;
    const msg = chatInp.value.trim();
    if (!msg) return;
    chatInp.value = "";
    localStorage.removeItem("shilp_chat_draft");
    autoResizeInput();
    runChat(msg, state.chatMode, true);
  });

  // Key modal
  const modal = document.getElementById("key-modal");
  document.getElementById("btn-key-modal").addEventListener("click", async () => {
    try {
      const r = await fetch("/api/settings");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const s = await r.json();
      document.getElementById("ai-provider").value = s.provider || "gemini";
      document.getElementById("ai-model").value = s.model || "";
      document.getElementById("ai-key").value = "";
      document.getElementById("ai-key-status").textContent = s.api_key_configured ? `(Saved: ${s.api_key_masked})` : "(Not configured)";
      modal.classList.remove("is-hidden");
    } catch (_) {
      document.getElementById("ai-key-status").textContent = "(Could not load settings)";
      modal.classList.remove("is-hidden");
    }
  });
  document.getElementById("ai-provider").addEventListener("change", () => {
    document.getElementById("ai-model").value = "";
  });
  document.getElementById("btn-close-key").addEventListener("click", () => modal.classList.add("is-hidden"));
  document.getElementById("btn-save-key").addEventListener("click", async () => {
    const saveBtn = document.getElementById("btn-save-key");
    saveBtn.disabled = true;
    try {
      const r = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: document.getElementById("ai-provider").value,
          model: document.getElementById("ai-model").value,
          api_key: document.getElementById("ai-key").value,
        }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      modal.classList.add("is-hidden");
    } catch (err) {
      document.getElementById("ai-key-status").textContent = `(Save failed: ${err.message})`;
    } finally {
      saveBtn.disabled = false;
    }
  });
}

init();
