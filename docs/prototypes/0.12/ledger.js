const $ = selector => document.querySelector(selector);
const icons = {
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z",
  moon: "M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z",
  search: "M17 10a7 7 0 1 0-14 0 7 7 0 0 0 14 0Zm-2 5 6 6",
  arrow: "M12 4v16m-6-6 6 6 6-6",
  back: "M20 12H4m7-7-7 7 7 7",
  right: "m9 6 6 6-6 6",
  stack: "M3 7 12 2l9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5",
  cost: "M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0ZM12 5v2m0 10v2m3-12h-4a2.5 2.5 0 0 0 0 5h2a2.5 2.5 0 0 1 0 5H9",
  hit: "M3 11a9 9 0 0 1 15-6l2 2m0-5v5h-5m6 6a9 9 0 0 1-15 6l-2-2m0 5v-5h5",
  coverage: "M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0ZM12 11v5m0-9v.1"
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
const parts = { input: "Input", read: "Cache read", write: "Cache write", output: "Output" };
const keys = Object.keys(parts);
const pageSize = 5;
let days = 7;
let selected = null;
let descending = true;
let visible = pageSize;
let overviewScroll = 0;
const date = (d, year = false) => d.toLocaleDateString("en-US", {
  month: "short", day: "numeric", year: year ? "numeric" : undefined
});
const stamp = d => d.toTimeString().slice(0, 5);
const since = () => new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1);
const inRange = row => !days || row.ended >= since();
const total = values => {
  const known = values.filter(n => n != null);
  return known.length ? known.reduce((a, b) => a + b) : null;
};
function rollup(rows) {
  const turns = rows.filter(row => row.scope === "turn");
  const sums = Object.fromEntries(keys.map(key => [key, total(turns.map(row => row[key]))]));
  const prompts = turns.filter(row => row.input != null && row.read != null);
  const prompt = total(prompts.flatMap(row => [row.input, row.read, row.write]));
  const reads = total(prompts.map(row => row.read));
  const priced = turns.filter(row => row.cents != null);
  const complete = turns.filter(row => keys.every(key => row[key] != null)).length;
  const estimated = priced.filter(row => row.source === "Estimate").length;
  return {
    sums, complete, estimated, priced: priced.length, turns: turns.length,
    snapshots: rows.length - turns.length, tokens: total(Object.values(sums)),
    cost: total(priced.map(row => row.cents)), recent: rows[0]?.ended,
    partial: turns.length > complete, prompts: prompts.length,
    upper: reads > 0 && prompts.some(row => row.write == null),
    ratio: prompt > 0 ? reads / prompt : null
  };
}

function tokens(n, lower = false) {
  if (n == null) return "Unknown";
  const unit = n >= 1e6 ? 1e6 : n >= 1000 ? 1000 : 1;
  const factor = unit === 1e6 ? 100 : 10;
  const value = Math[lower ? "floor" : "round"](n * factor / unit) / factor;
  return (lower ? "≥" : "") + value + (unit === 1e6 ? "M" : unit === 1000 ? "k" : "");
}
const money = s => s.cost == null ? "Unknown" : (s.estimated ? "≈" : "") + "$" + (s.cost / 100).toFixed(2);
function hit({ ratio, upper }) {
  if (ratio == null || (upper && ratio >= .995)) return "?";
  const pct = 100 * ratio;
  if (!upper) return pct > 0 && pct < 1 ? "&lt;1%" : Math.round(pct) + "%";
  const factor = pct > 99 ? 10 : 1;
  return "≤" + (Math.ceil(pct * factor - 1e-9) / factor).toFixed(factor === 10 ? 1 : 0) + "%";
}
function segments(s, max = s.tokens) {
  if (!s.tokens) return "";
  const bars = keys.filter(key => s.sums[key] > 0).map(key =>
    `<i class="${key}" style="width:${100 * s.sums[key] / max}%"></i>`);
  return `<span class="bar" aria-hidden="true">${bars.join("")}</span>`;
}
function legend(s, exact = false) {
  return `<div class="legend">${keys.map(key => {
    const value = s.sums[key];
    const label = value == null ? "Unknown" : exact ? value.toLocaleString("en-US") : tokens(value);
    return `<span><i class="${key}"></i>${parts[key]} <b>${label}</b></span>`;
  }).join("")}</div>`;
}
function coverage(s, rows) {
  const earliest = rows.at(-1);
  const storage = ledger.flatMap(item => item.rows).reduce((a,b) => a.ended < b.ended ? a : b);
  return `<details id="coverage">
    <summary>${icon("coverage")}Data coverage ${icon("right")}</summary>
    <div class="notes">
      <div><b>Ledger starts ${date(storage.ended, true)}</b>
        <p>First record in view · ${date(earliest.ended, true)} at ${stamp(earliest.ended)}.
        ${s.turns && s.snapshots ? `Session snapshots excluded · ${s.snapshots}.` : ""}</p></div>
      ${s.turns ? `<div><b>Complete usage · ${s.complete} of ${s.turns} turns</b>
        <p>${s.tokens == null ? "No token counts available." : `${s.tokens.toLocaleString("en-US")} known tokens across uncached input, reads, writes and output.`}
        ${s.partial ? "≥ marks a lower bound." : ""}</p></div>
      <div><b>Known cost · ${s.priced} of ${s.turns} turns</b>
        <p>${s.priced - s.estimated} reported · ${s.estimated} estimated · ${s.turns - s.priced} unknown.
        ${s.estimated ? "≈ includes estimates." : ""} ${s.priced ? "Actual charges may differ." : ""}</p></div>
      <div><b>Cache hit calculation · ${s.prompts} of ${s.turns} turns</b>
        <p>Reads divided by total prompt tokens.
        ${s.upper ? "Missing writes give an upper bound (≤). Bounds of 99.5% or more show as ?." : ""}</p></div>` : ""}
    </div>
  </details>`;
}
function summary(rows) {
  if (!rows.length) return '<p class="empty">No records in this range. Try All time.</p>';
  const s = rollup(rows);
  if (!s.turns) return `<div class="snapshot"><b>Session snapshot</b>
    <p>Excluded from per-turn totals.</p>${legend({ sums: rows[0] }, true)}
    <p>${rows[0].cents == null ? "Unknown cost" : "Reported cost · " + money({ cost: rows[0].cents })}</p></div>
    ${coverage(s, rows)}`;
  return `<div class="metrics">
    <div><span>${icon("stack")}Billable tokens</span><strong>${tokens(s.tokens, s.partial)}</strong></div>
    <div><span>${icon("cost")}Known cost</span><strong>${money(s)}</strong></div>
    <div><span>${icon("hit")}Cache hit</span><strong>${hit(s)}</strong></div>
  </div>
  <div class="mix">${segments(s)}${legend(s)}</div>
  ${coverage(s, rows)}`;
}
function inView() {
  return ledger.map((item, index) => {
    const rows = item.rows.filter(inRange);
    return { ...item, rows, index, ...rollup(rows) };
  }).filter(item => item.rows.length);
}
function renderList() {
  const query = $("#query").value.trim().toLowerCase();
  const key = $("#sort").value;
  const sessions = inView().filter(item =>
    [item.title, item.workspace, item.model, item.provider].some(v => v.toLowerCase().includes(query))
  ).sort((a, b) => {
    if (a[key] == null || b[key] == null) return Number(a[key] == null) - Number(b[key] == null);
    return (a[key] - b[key]) * (descending ? -1 : 1);
  });
  $("#direction").title = descending ? "Descending · switch to ascending" : "Ascending · switch to descending";
  $("#direction").classList.toggle("up", !descending);
  $("#count").textContent = sessions.length;
  $("#status").textContent = sessions.length + " sessions, sorted by " + $("#sort").selectedOptions[0].text +
    (descending ? " descending" : " ascending");
  if (!sessions.length) {
    $("#list").innerHTML = '<div class="empty">No matching sessions. <button id="clear">Clear search</button></div>';
    return;
  }
  $("#list").innerHTML = `<div class="session columns">
      <span>Session</span><span>Last active</span><span>Turns</span><span>Billable tokens</span><span>Known cost</span>
    </div>` + sessions.map(item => {
    const when = item.recent >= today ? stamp(item.recent) : date(item.recent);
    return `<button class="session row" data-index="${item.index}">
      <span class="identity"><b>${item.title}</b><small>${item.workspace} · ${item.model}<span class="mobile"> · ${when}</span></small></span>
      <span class="desktop">${when}</span><span class="desktop">${item.turns || ""}</span>
      <span class="quantity">${item.turns ? tokens(item.tokens, item.partial) : "Snapshot"}<span class="mobile">${item.tokens != null ? " tok" : ""}</span></span>
      <b class="price">${item.turns ? money(item) : "Excluded"}</b>${icon("right")}
    </button>`;
  }).join("");
}
function turn(row, max) {
  const s = rollup([row]);
  const seq = selected.rows.length - selected.rows.indexOf(row);
  const source = row.cents == null ? "" : `<span>Cost source · ${row.source}</span>`;
  return `<details class="turn">
    <summary>
      <span class="number">#${seq}</span><span>${stamp(row.ended)}</span>
      <span class="track">${segments(s, max)}</span>
      ${s.tokens == null && s.cost == null
        ? '<b class="unavailable">No usage data</b>'
        : `<b>${s.tokens == null ? "Unknown" : tokens(s.tokens, s.partial) + " tok"}</b><b>${money(s)}</b>`}
      ${icon("right")}
    </summary>
    <div class="breakdown">
      ${s.tokens == null ? "Excluded from token and cache hit calculations." : `${legend(s, true)}
      <div>Cache hit ${hit(s)} ${source}</div>`}
    </div>
  </details>`;
}
function historyRows() {
  return selected.rows.filter(row => inRange(row) && row.scope === "turn");
}
function showHistory(append = false) {
  const rows = historyRows();
  const history = $("#history");
  if (!rows.length) {
    history.innerHTML = "";
    return;
  }
  const max = Math.max(...rows.map(row => rollup([row]).tokens ?? 0));
  if (!append) history.innerHTML = `<div class="tools"><h2>Turns <span>${rows.length}</span></h2>
    <small>Known tokens per turn</small></div>`;
  const start = append ? visible : 0;
  if (append) {
    $("#more").remove();
    visible += pageSize;
  }
  rows.slice(start, visible).forEach((row, i) => {
    const day = date(row.ended);
    const newDay = !rows[start+i-1] || date(rows[start+i-1].ended) !== day;
    const group = newDay ? `<h3 class="day">${day}</h3>` : "";
    history.insertAdjacentHTML("beforeend", group + turn(row, max));
  });
  if (visible < rows.length) {
    history.insertAdjacentHTML("beforeend", `<button id="more">Load earlier turns · ${rows.length - visible} left</button>`);
  }
  if (append) {
    history.querySelectorAll("summary")[start].focus();
    $("#status").textContent = `Showing ${Math.min(visible, rows.length)} of ${rows.length} turns`;
  }
}

function renderPreview() {
  if (!$("#preview").open || selected) return;
  const rows = inView().flatMap(item => item.rows.filter(row => row.scope === "turn")
    .map(row => ({...row, label: item[$("#group").value]})));
  const groups = key => Object.entries(Object.groupBy(rows, key))
    .map(([name, values]) => ({name, ...rollup(values)}));
  const ranks = groups(row => row.label).sort((a,b) => b.tokens - a.tokens);
  const daily = groups(row => date(row.ended)).sort((a,b) => a.recent - b.recent);
  for (const [container, series] of [["#daily", daily], ["#ranks", ranks]]) {
    const max = Math.max(...series.map(s => s.tokens));
    $(container).innerHTML = series.map(s => `<div class="chart">
      <span>${s.name}</span><b>${tokens(s.tokens, s.partial)}</b>${segments(s, max)}</div>`).join("");
  }
  $("#daily").insertAdjacentHTML("beforeend", "<small>Days with turn records only</small>");
}

function render() {
  const drill = selected !== null;
  const wasOpen = $("#coverage")?.open;
  const rows = (drill ? selected.rows.filter(inRange) : inView().flatMap(item => item.rows))
    .sort((a,b) => b.ended - a.ended);
  $("#back").hidden = !drill;
  $("#sessions").hidden = $("#preview").hidden = drill;
  $("#history").hidden = !drill;
  $("#heading").innerHTML = drill
    ? `<h1 tabindex="-1">${selected.title}</h1><small>${selected.workspace} · ${selected.provider} · ${selected.model}</small>`
    : '<h1 tabindex="-1">Usage overview</h1>';
  for (const button of document.querySelectorAll("#range button")) {
    button.setAttribute("aria-pressed", Number(button.dataset.days) === days);
  }
  $("#summary").innerHTML = summary(rows);
  if (wasOpen && $("#coverage")) $("#coverage").open = true;
  visible = pageSize;
  if (drill) showHistory();
  else {
    renderList();
    renderPreview();
  }
  $("#status").textContent = $("#range [aria-pressed=true]").textContent + " · " +
    ($("#summary .metrics")?.innerText ?? $("#summary").innerText);
}
function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("#theme").innerHTML = icon(dark ? "sun" : "moon");
  $("#theme").title = dark ? "Use light theme" : "Use dark theme";
}
setTheme(matchMedia("(prefers-color-scheme: dark)").matches);
$("#theme").onclick = () => setTheme(document.documentElement.dataset.theme !== "dark");
$(".search").insertAdjacentHTML("afterbegin", icon("search"));
$("#direction").innerHTML = icon("arrow");
$("#back").insertAdjacentHTML("afterbegin", icon("back"));
$("#query").oninput = renderList;
$("#sort").onchange = renderList;
$("#direction").onclick = () => {
  descending = !descending;
  renderList();
};
$("#range").onclick = event => {
  const button = event.target.closest("button");
  if (!button || days === Number(button.dataset.days)) return;
  days = Number(button.dataset.days);
  render();
};
$("#list").onclick = event => {
  if (event.target.id === "clear") {
    $("#query").value = "";
    renderList();
    $("#query").focus();
    return;
  }
  const row = event.target.closest("[data-index]");
  if (!row) return;
  overviewScroll = scrollY;
  selected = ledger[row.dataset.index];
  render();
  scrollTo(0, 0);
  $("h1").focus({ preventScroll: true });
};
$("#back").onclick = () => {
  const index = ledger.indexOf(selected);
  selected = null;
  render();
  scrollTo(0, overviewScroll);
  ($(`[data-index="${index}"]`) || $("#query")).focus();
};
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && selected) $("#back").click();
});
$("#history").onclick = event => {
  if (event.target.id === "more") showHistory(true);
};
$("#preview").ontoggle = renderPreview;
$("#group").onchange = renderPreview;
render();
