"use strict";
const SHOW = 50, CSV_MAX = 5000;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
const fmt = (n) => n.toLocaleString("en");
let R, M, N, S, OFFS, BITS, PAT, OPEN, SNIP = null, snipReady = null, EX = null, exploreReady = null, csvUrl = null;
const IK = new Map(), IK1 = new Map(), CAN = new Map(), RECS = [];
let fpReady = null, NAME_LC, DOI_LC, PMC_LC, ID_LC;

async function gunzipFetch(url) {
  const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf[0] !== 0x1f || buf[1] !== 0x8b) return buf.buffer;  // already decoded by the server
  return await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
const push = (map, k, v) => { if (!k) return; const a = map.get(k); if (a) a.push(v); else map.set(k, [v]); };

async function boot() {
  const [rd, metaBuf] = await Promise.all([initRDKitModule({locateFile: () => "RDKit_minimal.wasm"}), gunzipFetch("data/meta.json.gz")]);
  R = rd; M = JSON.parse(new TextDecoder().decode(metaBuf));
  N = M.id.length; S = M.smiles.length;
  OPEN = M.lic.map((l) => M.lics[l] === "CC BY" || M.lics[l] === "CC0");
  for (let k = 0; k < S; k++) { RECS.push([]); push(IK, M.inchikey[k], k); push(IK1, M.inchikey[k].slice(0, 14), k); push(CAN, M.can[k], k); }
  for (let i = 0; i < N; i++) if (M.s[i] >= 0) RECS[M.s[i]].push(i);
  const nA = M.tier.filter((t) => t === 0).length;
  $("lede").textContent = `${fmt(N)} experimental specific rotations from open-access literature · ${fmt(nA)} in tier A with checked, fully assigned structures`;
  $("summary").textContent = "";
  fpReady = Promise.all([gunzipFetch("data/morgan.bin.gz"), gunzipFetch("data/pattern.bin.gz")]).then(([mb, pb]) => {
    OFFS = new Uint32Array(mb, 0, S + 1); BITS = new Uint16Array(mb, 4 * (S + 1), OFFS[S]); PAT = new Uint8Array(pb);
  });
  const q = new URLSearchParams(location.search).get("smiles");
  if (q) { $("smiles").value = q; searchStructure(); }
}

// ---------- filters ----------
const keep = (i) => ($("lic").dataset.v !== "open" || OPEN[i]) && ($("tierf").dataset.v !== "A" || M.tier[i] === 0);
const filt = (idx) => idx.filter(keep);

// ---------- rendering ----------
function molSvg(smi, hl) {
  if (!smi) return '<div class="nostruct">no structure</div>';
  const m = R.get_mol(smi); if (!m) return '<div class="nostruct">no structure</div>';
  let svg; const o = {width: 168, height: 120, clearBackground: false, bondLineWidth: 1, addStereoAnnotation: true};
  try { svg = m.get_svg_with_highlights(JSON.stringify(hl ? {...hl, ...o} : o)); } finally { m.delete(); }
  return svg.replace(/<\?xml[^>]*\?>/, "");
}
const signCls = (v) => v > 0 ? "plus" : v < 0 ? "minus" : "zero";
const signed = (v, nd = 1) => v == null ? "?" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(nd);
function rotation(i) {
  const v = M.val[i], T = M.T[i], wl = M.wl[i];
  const sub = wl === 589 || wl == null ? "D" : `${wl}`;
  const cond = [];
  if (M.c[i] != null) { const u = M.units[M.cu[i]]; cond.push(`c ${M.c[i]}${u && !u.includes("assumed") ? " " + esc(u) : ""}`); }
  const sol = M.solvs[M.sol[i]]; if (sol) cond.push(esc(sol));
  return `<span class="rot">[α]<sub>${sub}</sub>${T != null ? `<sup>${T}</sup>` : ""} <span class="${signCls(v)}">${signed(v, Math.abs(v) < 1 ? 2 : 1)}</span>` +
    `${cond.length ? ` <span class="cond">(${cond.join(", ")})</span>` : ""}</span>`;
}
function srcLink(i) {
  const d = M.doi[i], p = M.pmcid[i];
  if (d) return `<a href="https://doi.org/${esc(d)}" target="_blank" rel="noopener">doi:${esc(d)}</a>`;
  if (p) return `<a href="https://europepmc.org/article/PMC/${esc(p.slice(3))}" target="_blank" rel="noopener">${esc(p)}</a>`;
  return "";
}
function card(i, note, hl) {
  const s = M.s[i], smi = s >= 0 ? M.smiles[s] : "";
  const meta = [`tier ${M.tiers[M.tier[i]]}`, esc(M.lics[M.lic[i]]), M.part[i] ? "supporting information" : "main text"];
  if (M.lit[i]) meta.push("literature value quoted for comparison");
  if (!M.sx[i]) meta.push("sign not written");
  if (note) meta.push(note);
  const nm = [M.name[i] && esc(M.name[i]), M.label[i] && `<span class="dim">(${esc(M.label[i])})</span>`].filter(Boolean).join(" ") || '<span class="dim">no compound name</span>';
  const more = [];
  if (OPEN[i]) more.push(`<a class="more" data-snip="${i}">source text</a>`);
  if (s >= 0) more.push(`<a class="more" data-look="${s}">this structure and its mirror image</a>`);
  return `<div class="card"><div class="mol">${molSvg(smi, hl)}</div><div class="info">
    <div>${rotation(i)}</div><div class="name">${nm}</div><div class="meta">${meta.join(" · ")}</div>
    <div class="src">${srcLink(i)}<span class="dim"> · ${esc(M.id[i])}</span>${more.join("")}</div><div class="snipbox" id="snip-${i}"></div></div></div>`;
}
function writeCsv(idx) {
  if (csvUrl) URL.revokeObjectURL(csvUrl);
  $("csvline").hidden = idx.length === 0; if (!idx.length) return;
  const q = (v) => v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v;
  const rows = [["record_id", "value_deg", "temperature_C", "wavelength_nm", "concentration", "concentration_unit", "solvent", "compound_name", "compound_label",
                 "smiles", "inchikey", "tier", "licence", "literature_value", "doi", "pmcid"].join(",")];
  for (const i of idx.slice(0, CSV_MAX)) { const s = M.s[i];
    rows.push([M.id[i], M.val[i], M.T[i], M.wl[i], M.c[i], M.units[M.cu[i]], M.solvs[M.sol[i]], M.name[i], M.label[i],
               s >= 0 ? M.smiles[s] : "", s >= 0 ? M.inchikey[s] : "", M.tiers[M.tier[i]], M.lics[M.lic[i]], M.lit[i] ? "true" : "false", M.doi[i], M.pmcid[i]].map(q).join(",")); }
  csvUrl = URL.createObjectURL(new Blob([rows.join("\n")], {type: "text/csv"}));
  $("csv").href = csvUrl; $("csv").download = "orexp_results.csv";
  $("csv").textContent = `Download ${fmt(Math.min(idx.length, CSV_MAX))} record${idx.length === 1 ? "" : "s"} as CSV`;
}
function showRecords(idx, note, hl) {
  $("lookup").hidden = true;
  idx = filt(idx);
  $("summary").textContent = typeof note === "function" ? note(idx.length) : note;
  $("results").innerHTML = idx.slice(0, SHOW).map((i) => card(i, null, hl && hl(i))).join("");
  writeCsv(idx);
}
const secs = (t) => `${((performance.now() - t) / 1000).toFixed(2)} s`;
const byTierValue = (a, b) => M.tier[a] - M.tier[b] || M.sol[a] - M.sol[b] || (M.val[a] ?? 0) - (M.val[b] ?? 0);

// ---------- structure ----------
function parse(q) {
  if (/^[A-Z]{14}-[A-Z]{10}-[A-Z]$/.test(q)) { const k = IK.get(q); return k ? {can: M.can[k[0]], ik: q} : {ik: q, can: null}; }
  const m = R.get_mol(q); if (!m) return null;
  let ik = ""; try { ik = R.get_inchikey_for_inchi(m.get_inchi()); } catch (e) {}
  const can = m.get_smiles(); m.delete(); return {can, ik};
}
const mirrorSmiles = (smi) => smi.replace(/@@|@/g, (x) => x === "@@" ? "@" : "@@");
function structIds(p) { return [...new Set([...(IK.get(p.ik) || []), ...(p.can ? CAN.get(p.can) || [] : [])])]; }
function stats(recs) {
  const v = recs.filter((i) => !M.lit[i] && M.val[i] != null).map((i) => M.val[i]).sort((a, b) => a - b);
  if (!v.length) return null;
  const med = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  const pos = v.filter((x) => x > 0).length, neg = v.filter((x) => x < 0).length;
  const sc = new Map(); recs.forEach((i) => { if (!M.lit[i]) sc.set(M.sol[i], (sc.get(M.sol[i]) || 0) + 1); });
  const topSol = [...sc.entries()].sort((a, b) => b[1] - a[1])[0];
  return {n: v.length, med, pos, neg, sol: topSol ? M.solvs[topSol[0]] : ""};
}
function sideHtml(title, st, other) {
  if (!st) {
    let note = "No measurement in ORexp under the current filters.";
    if (other) note += ` Its mirror image is measured at ${signed(other.med)}° (median of ${other.n}), so expect about <span class="${signCls(-other.med)}">${signed(-other.med)}°</span> under the same conditions.`;
    return `<div class="side"><h2>${title}</h2><div class="note">${note}</div></div>`;
  }
  const agree = st.pos && st.neg ? `${st.pos} positive, ${st.neg} negative values` : `${st.n === 1 ? "one value" : "all values"} ${st.med > 0 ? "positive" : st.med < 0 ? "negative" : "zero"}`;
  return `<div class="side"><h2>${title}</h2><div class="big ${signCls(st.med)}">${signed(st.med)}°</div>
    <div class="note">median of ${st.n} experimental value${st.n > 1 ? "s" : ""} · ${agree}${st.sol ? ` · mostly ${esc(st.sol)}` : ""}</div></div>`;
}
function exactLookup(q, t) {
  const p = parse(q); if (!p) return showRecords([], "Could not parse the SMILES.");
  const sids = structIds(p);
  const recs = filt(sids.flatMap((k) => RECS[k])).sort(byTierValue);
  let mrecs = [], chiral = false;
  const base = p.can || (sids.length ? M.can[sids[0]] : "");
  if (base && base.includes("@")) {
    const mp = parse(mirrorSmiles(base));
    if (mp && mp.can !== base) { chiral = true; mrecs = filt(structIds(mp).filter((k) => !sids.includes(k)).flatMap((k) => RECS[k])).sort(byTierValue); }
  }
  const b1 = p.ik ? p.ik.slice(0, 14) : "";
  const seen = new Set([...recs, ...mrecs]);
  const others = filt((IK1.get(b1) || []).flatMap((k) => RECS[k])).filter((i) => !seen.has(i)).sort(byTierValue);
  const st = stats(recs), ms = chiral ? stats(mrecs) : null;
  const lk = $("lookup");
  lk.innerHTML = sideHtml("This structure", st, ms) + (chiral ? sideHtml("Mirror image (enantiomer)", ms, st)
    : `<div class="side"><h2>Mirror image</h2><div class="note">${base && !base.includes("@") ? "No tetrahedral stereocentres in the query, so it has no distinct mirror image here. Records of the same constitution are listed below." : "The structure is its own mirror image (achiral or meso)."}</div></div>`);
  lk.hidden = false;
  $("summary").textContent = `${fmt(recs.length)} records of this structure · ${fmt(mrecs.length)} of its mirror image · ${fmt(others.length)} of other stereoisomers · ${secs(t)}`;
  const grp = (title, idx) => idx.length ? `<p class="group">${title}</p>` + idx.slice(0, SHOW).map((i) => card(i)).join("") : "";
  $("results").innerHTML = grp("This structure", recs) + grp("Mirror image", mrecs) + grp("Other stereoisomers and unassigned forms, same constitution", others);
  writeCsv([...recs, ...mrecs, ...others]);
}
function structCards(order, scores, note, hl) {
  $("lookup").hidden = true;
  const out = [], all = [];
  for (let c = 0; c < order.length && out.length < SHOW; c++) {
    const k = order[c], recs = filt(RECS[k]).sort(byTierValue); if (!recs.length) continue;
    const st = stats(recs);
    const extra = [scores ? scores[c] : null, recs.length > 1 ? `${recs.length} records${st ? `, median ${signed(st.med)}°` : ""}` : null].filter(Boolean).join(" · ");
    out.push(card(recs[0], esc(extra), hl && hl(k))); all.push(...recs);
  }
  $("summary").textContent = note(out.length);
  $("results").innerHTML = out.join(""); writeCsv(all);
}
async function searchStructure() {
  const q = $("smiles").value.trim(), mode = $("mode").dataset.v, t = performance.now();
  if (!q) return showRecords([], "Enter a SMILES string or InChIKey.");
  if (mode === "exact") return exactLookup(q, t);
  $("summary").textContent = "Loading fingerprints…"; await fpReady;
  if (mode === "similarity") {
    const m = R.get_mol(q); if (!m) return showRecords([], "Could not parse the SMILES.");
    const fp = m.get_morgan_fp_as_uint8array(JSON.stringify({radius: 2, nBits: 2048})); m.delete();
    const qb = new Uint8Array(2048); let qc = 0;
    for (let b = 0; b < 2048; b++) if (fp[b >> 3] & (1 << (b & 7))) { qb[b] = 1; qc++; }
    const sim = new Float32Array(S);
    for (let k = 0; k < S; k++) { let inter = 0; const a = OFFS[k], e = OFFS[k + 1]; for (let j = a; j < e; j++) inter += qb[BITS[j]]; sim[k] = inter / (e - a + qc - inter || 1); }
    const ord = Array.from(sim.keys()).filter((k) => RECS[k].some(keep)).sort((a, b) => sim[b] - sim[a]).slice(0, SHOW);
    return structCards(ord, ord.map((k) => `Tanimoto ${sim[k].toFixed(2)}`),
      (n) => `Top ${n} structures by Morgan (r = 2, 2048 bits) Tanimoto. Morgan bits ignore stereochemistry, so both enantiomers rank together · ${secs(t)}`);
  }
  let qm = R.get_mol(q); if (!qm) qm = R.get_qmol(q);
  if (!qm) return showRecords([], "Could not parse the SMILES or SMARTS.");
  const qp = qm.get_pattern_fp_as_uint8array(JSON.stringify({nBits: 2048}));
  const nz = []; for (let j = 0; j < 256; j++) if (qp[j]) nz.push(j);
  const cand = [];
  for (let k = 0; k < S; k++) { if (!RECS[k].some(keep)) continue; let ok = true; const o = k * 256; for (const j of nz) if ((PAT[o + j] & qp[j]) !== qp[j]) { ok = false; break; } if (ok) cand.push(k); }
  const hits = [], match = new Map(); let stopped = false;
  for (let c = 0; c < cand.length; c++) {
    const m = R.get_mol(M.smiles[cand[c]]);
    if (m) { const r = m.get_substruct_match(qm); m.delete(); if (r !== "{}") { hits.push(cand[c]); match.set(cand[c], JSON.parse(r)); } }
    if (hits.length >= SHOW * 4 || performance.now() - t > 20000) { stopped = c < cand.length - 1; break; }
    if (c % 400 === 399) { $("summary").textContent = `Matching… ${c + 1} of ${fmt(cand.length)} screened`; await new Promise((r) => setTimeout(r)); }
  }
  qm.delete();
  structCards(hits, null, (n) => `${stopped ? "First " : ""}${fmt(n)} matching structures shown (${fmt(cand.length)} candidates after screening) · ${secs(t)}`, (k) => match.get(k));
}

// ---------- text ----------
function searchText() {
  const t = performance.now(), raw = $("text").value.trim();
  if (!raw) return showRecords([], "Enter a DOI, PMCID, record id or name.");
  const idx = [];
  if ($("field").dataset.v === "source") {
    DOI_LC ||= M.doi.map((s) => s.toLowerCase()); PMC_LC ||= M.pmcid.map((s) => s.toLowerCase()); ID_LC ||= M.id.map((s) => s.toLowerCase());
    let q = raw.toLowerCase().replace(/^(https?:\/\/)?(dx\.)?doi\.org\//, "").replace(/^doi:/, "");
    if (/^or[0-9a-f]{12}$/.test(q)) { for (let i = 0; i < N; i++) if (ID_LC[i] === q) idx.push(i); }
    else if (/^(pmc)?\d+$/.test(q)) { if (!q.startsWith("pmc")) q = "pmc" + q; for (let i = 0; i < N; i++) if (PMC_LC[i] === q) idx.push(i); }
    else { for (let i = 0; i < N; i++) if (DOI_LC[i] === q) idx.push(i);
           if (!idx.length && q.length >= 4) for (let i = 0; i < N; i++) if (DOI_LC[i].includes(q)) idx.push(i); }
  } else {
    NAME_LC ||= M.name.map((s) => s.toLowerCase()); const q = raw.toLowerCase();
    for (let i = 0; i < N; i++) if (NAME_LC[i].includes(q)) idx.push(i);
  }
  showRecords(idx, (n) => `${fmt(n)} records · ${secs(t)}`);
}

// ---------- explore ----------
function loadExplore() {
  return exploreReady ||= fetch("data/explore.json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then((d) => { EX = d; });
}
function niceMax(n) { const p = 10 ** Math.floor(Math.log10(n || 1)); return Math.ceil((n || 1) / p) * p; }
const klab = (v) => v >= 1000 ? `${v / 1000}k` : String(v);
function signedHist(h) {
  const w = 420, H = 140, l = 28, r = 6, top = 6, bot = 30, iw = w - l - r, ih = H - top - bot, n = h.counts.length, bw = iw / n, ymax = niceMax(Math.max(...h.counts));
  let s = `<svg viewBox="0 0 ${w} ${H}"><line x1="${l}" y1="${top + ih}" x2="${w - r}" y2="${top + ih}" class="axis"/>`;
  for (const v of [0, ymax / 2, ymax]) s += `<text x="${l - 4}" y="${(top + ih - v / ymax * ih).toFixed(1)}" text-anchor="end" dominant-baseline="middle">${klab(v)}</text>`;
  h.counts.forEach((c, i) => { const bh = c / ymax * ih; if (bh > 0) s += `<rect x="${(l + i * bw).toFixed(2)}" y="${(top + ih - bh).toFixed(2)}" width="${(bw - .4).toFixed(2)}" height="${bh.toFixed(2)}" fill="${h.edges[i] < 0 ? "#2e5578" : "#b3420f"}"/>`; });
  for (const v of [-1000, -100, -10, 0, 10, 100, 1000]) { const x = Math.sign(v) * Math.log10(1 + Math.abs(v)); const px = l + (x - h.edges[0]) / (h.edges[n] - h.edges[0]) * iw;
    s += `<text x="${px.toFixed(1)}" y="${top + ih + 12}" text-anchor="middle">${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)}</text>`; }
  s += `<text x="${l + iw / 2}" y="${H - 3}" text-anchor="middle">[α] (°), signed log scale</text>`;
  return s + "</svg>";
}
function hbars(rows, color) {
  const w = 420, rh = 15, l = 104, r = 44, H = rows.length * rh + 4, max = Math.max(...rows.map((x) => x[1]));
  let s = `<svg viewBox="0 0 ${w} ${H}">`;
  rows.forEach(([k, v], i) => { const y = 2 + i * rh, bw = v / max * (w - l - r);
    s += `<text x="${l - 6}" y="${y + rh / 2}" text-anchor="end" dominant-baseline="middle" class="lbl">${esc(k)}</text><rect x="${l}" y="${y + 2}" width="${bw.toFixed(1)}" height="${rh - 5}" fill="${color}"/>
          <text x="${(l + bw + 4).toFixed(1)}" y="${y + rh / 2}" dominant-baseline="middle">${fmt(v)}</text>`; });
  return s + "</svg>";
}
function stacked(tl) {
  const w = 420, rh = 18, l = 56, r = 50, H = tl.tiers.length * rh + 22, tot = tl.counts.map((c) => c.reduce((a, b) => a + b, 0)), max = Math.max(...tot);
  const cols = ["#2e5578", "#8fb4d9"]; let s = `<svg viewBox="0 0 ${w} ${H}">`;
  tl.tiers.forEach((t, i) => { let x = l; const y = 2 + i * rh;
    s += `<text x="${l - 6}" y="${y + rh / 2}" text-anchor="end" dominant-baseline="middle" class="lbl">tier ${t}</text>`;
    tl.counts[i].forEach((c, j) => { const bw = c / max * (w - l - r); s += `<rect x="${x.toFixed(1)}" y="${y + 3}" width="${bw.toFixed(1)}" height="${rh - 6}" fill="${cols[j]}"/>`; x += bw; });
    s += `<text x="${(x + 4).toFixed(1)}" y="${y + rh / 2}" dominant-baseline="middle">${fmt(tot[i])}</text>`; });
  const ly = H - 8; tl.classes.forEach((c, j) => { const x = l + j * 150; s += `<rect x="${x}" y="${ly - 7}" width="9" height="9" fill="${cols[j]}"/><text x="${x + 13}" y="${ly}" class="lbl">${esc(c === "NC" ? "CC BY-NC (incl. ND, SA)" : c)}</text>`; });
  return s + "</svg>";
}
function renderExplore() {
  if (!EX) return;
  $("overview").textContent = `${fmt(EX.records)} records · ${fmt(EX.experimental)} experimental, the rest literature values quoted for comparison · ${fmt(EX.articles)} articles · ${fmt(EX.structures)} distinct structures · ${fmt(EX.tierA)} tier A records`;
  $("charts").innerHTML = `<div class="chart"><h2>Experimental specific rotations</h2>${signedHist(EX.signed_log)}</div>
    <div class="chart"><h2>Records by solvent (eight most frequent)</h2>${hbars(EX.solvents, "#59636e")}</div>
    <div class="chart"><h2>Records by tier and source licence</h2>${stacked(EX.tier_licence)}</div>`;
}
function randomRecord() {
  const pool = []; for (let i = 0; i < N; i++) if (M.tier[i] === 0 && keep(i)) pool.push(i);
  if (!pool.length) return showRecords([], "No tier A records in this licence filter.");
  showRecords([pool[Math.floor(Math.random() * pool.length)]], "Random tier A record");
}

// ---------- wiring ----------
function toggle(id) { const el = $(id); el.dataset.v = el.querySelector("a.on").dataset.v;
  el.addEventListener("click", (e) => { const a = e.target.closest("a"); if (!a) return;
    el.querySelectorAll("a").forEach((x) => x.classList.toggle("on", x === a)); el.dataset.v = a.dataset.v; }); }
["mode", "field", "lic", "tierf"].forEach(toggle);
document.querySelectorAll(".tabs a").forEach((a) => a.addEventListener("click", () => {
  document.querySelectorAll(".tabs a").forEach((x) => x.classList.toggle("on", x === a));
  document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("on", p.id === "tab-" + a.dataset.tab));
  if (a.dataset.tab === "explore") loadExplore().then(renderExplore).catch((e) => { $("overview").textContent = "Could not load overview: " + e.message; });
}));
document.querySelectorAll("[data-smi]").forEach((a) => a.addEventListener("click", () => { $("smiles").value = a.dataset.smi; }));
const guard = (f) => async () => { if (!M) return; try { await f(); } catch (e) { $("summary").textContent = "Search failed: " + e.message; } };
$("go-structure").onclick = guard(searchStructure); $("go-text").onclick = guard(searchText);
[["smiles", searchStructure], ["text", searchText]].forEach(([id, f]) => $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") guard(f)(); }));
$("results").addEventListener("click", async (e) => {
  const a = e.target.closest("a"); if (!a) return;
  if (a.dataset.look) {
    $("smiles").value = M.smiles[+a.dataset.look];
    document.querySelector('.tabs a[data-tab=structure]').click();
    $("mode").querySelector('a[data-v=exact]').click();
    guard(searchStructure)(); window.scrollTo({top: 0, behavior: "smooth"});
  } else if (a.dataset.snip) {
    const i = +a.dataset.snip, box = $("snip-" + i);
    if (box.innerHTML) { box.innerHTML = ""; return; }
    box.innerHTML = '<div class="snip">Loading…</div>';
    snipReady ||= gunzipFetch("data/snippets.json.gz").then((b) => { SNIP = JSON.parse(new TextDecoder().decode(b)); });
    try { await snipReady; box.innerHTML = `<div class="snip">${esc(SNIP[i] || "No excerpt stored.")}</div>`; }
    catch (err) { box.innerHTML = `<div class="snip">Could not load the excerpt: ${esc(err.message)}</div>`; }
  }
});
window.jsmeOnLoad = function () {
  window.jsme = new JSApplet.JSME("jsme", "100%", "240px", {options: "oldlook,nocanonize,zoom,stereo"});
  jsme.setAfterStructureModifiedCallback(() => { const s = jsme.smiles(); if (s) $("smiles").value = s; });
};
$("clear-drawing").onclick = () => { if (window.jsme) jsme.reset(); };
$("random").onclick = guard(randomRecord);
boot().catch((e) => { $("summary").textContent = "Could not load data: " + e.message; });
