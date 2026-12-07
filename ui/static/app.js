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
  const stats = await fetch("/api/stats").then((r) => r.json());
  const m = stats.meta || {};
  document.getElementById("book-stats").textContent =
    `NBC 2026 · ${Number(m.clauses_count || 0).toLocaleString()} clauses · ${Number(m.tables_count || 0).toLocaleString()} tables · ${Number(m.figures_count || 0).toLocaleString()} diagrams`;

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

  const toc = await fetch("/api/toc").then((r) => r.json());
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
  const resultsPane = document.getElementById("results-pane");
  const sidebarBtn = document.getElementById("btn-toggle-sidebar");
  const keyModalBtn = document.getElementById("btn-key-modal");
  const toggleChatBtn = document.getElementById("btn-toggle-chat");
  const resizerLeft = document.getElementById("resizer-left");
  const resizerChat = document.getElementById("resizer-chat");

  const sidebarSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></svg>';
  const keySvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6M15.5 7.5 19 11"/></svg>';
  const bookBigSvg = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>';

  if (sidebarBtn) sidebarBtn.innerHTML = sidebarSvg;
  if (keyModalBtn) keyModalBtn.innerHTML = keySvg;
  const emptyIcon = document.getElementById("empty-detail-icon");
  if (emptyIcon) emptyIcon.innerHTML = bookBigSvg;

  if (sidebarBtn && resultsPane) {
    sidebarBtn.addEventListener("click", () => {
      const hidden = resultsPane.classList.toggle("is-hidden");
      if (resizerLeft) resizerLeft.classList.toggle("is-hidden", hidden);
      sidebarBtn.classList.toggle("is-active", !hidden);
    });
  }

  // Draggable panel resizers
  const savedLeftW = localStorage.getItem("shilp_left_w");
  if (savedLeftW && resultsPane) resultsPane.style.width = savedLeftW + "px";
  const drawerEl = document.getElementById("chat-drawer");
  const savedChatW = localStorage.getItem("shilp_chat_w");
  if (savedChatW && drawerEl) drawerEl.style.width = savedChatW + "px";

  const attachDrag = (handle, onMove, onEnd) => {
    if (!handle) return;
    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      handle.classList.add("is-dragging");
      const move = (ev) => onMove(ev);
      const up = () => {
        handle.classList.remove("is-dragging");
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        if (onEnd) onEnd();
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    });
  };
  attachDrag(
    resizerLeft,
    (ev) => {
      const w = Math.max(240, Math.min(520, ev.clientX));
      resultsPane.style.width = w + "px";
    },
    () => localStorage.setItem("shilp_left_w", String(parseInt(resultsPane.style.width, 10) || 330))
  );
  attachDrag(
    resizerChat,
    (ev) => {
      const w = Math.max(340, Math.min(820, window.innerWidth - ev.clientX));
      drawerEl.style.width = w + "px";
    },
    () => localStorage.setItem("shilp_chat_w", String(parseInt(drawerEl.style.width, 10) || 490))
  );

  const qInput = document.getElementById("q-input");
  qInput.addEventListener("input", () => {
    if (resultsPane && resultsPane.classList.contains("is-hidden") && qInput.value.trim()) {
      resultsPane.classList.remove("is-hidden");
      if (resizerLeft) resizerLeft.classList.remove("is-hidden");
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
  const ICONS = {
    plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    expand: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
    key: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6M15.5 7.5 19 11"/></svg>',
    x: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    up: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
    down: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12l7 7 7-7"/></svg>',
    stop: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>',
    copy: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    check: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    pencil: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    refresh: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
    chev: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
    upThumb: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>',
    downThumb: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M17 14V2M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/></svg>',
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

  document.getElementById("btn-new-chat").innerHTML = ICONS.plus;
  document.getElementById("btn-expand-chat").innerHTML = ICONS.expand;
  document.getElementById("btn-chat-key").innerHTML = ICONS.key;
  document.getElementById("btn-close-chat").innerHTML = ICONS.x;
  jumpBtn.innerHTML = ICONS.down;
  sendBtn.innerHTML = ICONS.up;

  const setChatOpen = (open) => {
    drawer.classList.toggle("is-hidden", !open);
    if (resizerChat) resizerChat.classList.toggle("is-hidden", !open);
    if (toggleChatBtn) toggleChatBtn.classList.toggle("is-open", open);
  };
  document.getElementById("btn-toggle-chat").addEventListener("click", () => setChatOpen(drawer.classList.contains("is-hidden")));
  document.getElementById("btn-close-chat").addEventListener("click", () => setChatOpen(false));
  document.getElementById("btn-expand-chat").addEventListener("click", () => drawer.classList.toggle("is-expanded"));
  document.getElementById("btn-chat-key").addEventListener("click", () => document.getElementById("btn-key-modal").click());
  document.getElementById("btn-new-chat").addEventListener("click", () => {
    if (state.chatAbort) state.chatAbort.abort();
    msgs.querySelectorAll(".chat-user-row, .chat-answer-wrap").forEach((el) => el.remove());
    state.chatHistory = [];
    if (emptyState) emptyState.classList.remove("is-hidden");
    chatHead.classList.remove("is-scrolled");
    chatInp.focus();
  });

  const MODES = [
    { id: "quick", name: "Quick", desc: "Short answer" },
    { id: "think", name: "Think", desc: "Checks conditions carefully" },
    { id: "converse", name: "Converse", desc: "Friendlier tone" },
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
      if ((role === "user" || role === "assistant") && content) hist.push({ role, content });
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

  async function runChat(msg, modeToUse, appendUserBubble = true) {
    if (state.chatAbort) {
      state.chatAbort.abort();
      state.chatAbort = null;
    }
    if (emptyState) emptyState.classList.add("is-hidden");

    if (appendUserBubble) {
      const userRow = document.createElement("div");
      userRow.className = "chat-user-row";
      const acts = document.createElement("div");
      acts.className = "chat-user-actions";
      const uCopy = document.createElement("button");
      uCopy.type = "button";
      uCopy.className = "icon-btn-sm";
      uCopy.title = "Copy message";
      uCopy.innerHTML = ICONS.copy;
      uCopy.addEventListener("click", () => copyWithCheck(msg, uCopy));
      const uEdit = document.createElement("button");
      uEdit.type = "button";
      uEdit.className = "icon-btn-sm";
      uEdit.title = "Edit message";
      uEdit.innerHTML = ICONS.pencil;
      uEdit.addEventListener("click", () => startInlineEdit(userRow));
      acts.append(uCopy, uEdit);

      const bubble = document.createElement("div");
      bubble.className = "chat-bubble-user";
      bubble.dataset.role = "user";
      bubble.dataset.raw = msg;
      bubble.textContent = msg;
      userRow.append(acts, bubble);
      msgs.appendChild(userRow);
    }

    const ansWrap = document.createElement("div");
    ansWrap.className = "chat-answer-wrap";
    ansWrap.dataset.question = msg;
    ansWrap.dataset.mode = modeToUse;
    const ansEl = document.createElement("div");
    ansEl.className = "chat-answer";
    ansEl.innerHTML = `<span class="chat-loading-dots"><span class="dots-pulse"><span></span><span></span><span></span></span>Checking NBC…</span>`;
    ansWrap.appendChild(ansEl);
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
        body: JSON.stringify({ question: msg, history: state.chatHistory.slice(-24), mode: modeToUse }),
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
          if (ev.type === "delta") {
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
      ansEl.innerHTML = `<p>${esc(errorMsg)}</p>`;
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "cite-btn";
      retryBtn.innerHTML = `${ICONS.refresh} Retry`;
      retryBtn.addEventListener("click", () => {
        ansWrap.remove();
        runChat(msg, modeToUse, false);
      });
      ansWrap.appendChild(retryBtn);
      scrollToBottom(false);
      return;
    }

    const ans = (finalPayload && finalPayload.answer) || streamedText;
    const usedMode = (finalPayload && finalPayload.mode) || modeToUse;
    ansEl.dataset.role = "assistant";
    ansEl.dataset.raw = ans;
    ansWrap.dataset.mode = usedMode;
    ansEl.innerHTML = renderMarkdown(ans);

    const citesList = (finalPayload && finalPayload.citations) || [];
    if (citesList.length) {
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
          state.terms = msg.split(/\s+/).filter((w) => w.length >= 3);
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
      ansWrap.appendChild(cites);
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
      runChat(msg, state.chatMode, false);
    });

    actions.append(copyBtn, regenBtn);
    ansWrap.appendChild(actions);

    rebuildHistoryFromDom();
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
