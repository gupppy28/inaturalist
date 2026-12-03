// Shared app for every order page. Each page sets window.TAXON (ordre.html takes it from the URL hash).
const API = 'https://api.inaturalist.org/v1';
const USER = 'matthieu_trg', USER_ID = 9508328, ARTHROPODA = 47120;
const TAXON = window.TAXON || +location.hash.slice(1) || 47201;
const PAGES = window.PAGES || {};
const GRADE = { research: 'Recherche', needs_id: 'À identifier', casual: 'Occasionnelle' };
const NO_FAM = 'Famille non déterminée';
const MAX_THUMBS = 8;
const RANK = { genus: 'genre seul', subgenus: 'sous-genre', complex: 'complexe', tribe: 'tribu', subtribe: 'sous-tribu', subfamily: 'sous-famille', family: 'famille', superfamily: 'super-famille', epifamily: 'épifamille' };
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtDate = d => d ? new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
const store = { get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const nameOf = t => t ? (t.preferred_common_name || '') : '';
const place = p => (p || 'lieu inconnu').replace(/^\d{5}\s*/, '').replace(/,\s*(France|FR)$/, '');
const matchesQuery = (q, ...fields) => !q || fields.join(' ').toLowerCase().includes(q);

let obs = [], famOf = {}, changes = {}, view = 'all', fam = null, places = [];
let scope = 'mine';                          // 'mine' = my species (default, loads fast), 'find' = species to find
let layout = 'grid';                         // 'grid' (default) | 'tree'
let ctx = {};                                // taxon id -> what the clicked card knows
const taxa = store.get('hym_taxa2') || {};   // id -> [rank, name, common name]; taxonomy rarely changes
const missingByPlace = {}, missingLoading = {};

async function get(path, tries = 0) {
  const wait = () => new Promise(ok => setTimeout(ok, 2000 * 2 ** tries));
  let r;
  // a rate-limited reply often comes without CORS headers, so the browser reports it as a network error ("Load failed"): retry both
  try { r = await fetch(API + path); }
  catch (e) { if (tries < 3) { await wait(); return get(path, tries + 1); } throw new Error('Connexion à iNaturalist impossible. Réessaie dans un moment.'); }
  if (r.status === 429 && tries < 3) { await wait(); return get(path, tries + 1); }
  if (!r.ok) throw new Error(`iNaturalist a répondu ${r.status}. Réessaie dans un moment.`);
  return r.json();
}

async function loadObs() {
  let page = 1, all = [];
  for (;;) {
    const d = await get(`/observations?user_login=${USER}&taxon_id=${TAXON}&per_page=200&page=${page}&locale=fr&order_by=observed_on`);
    all = all.concat(d.results);
    if (all.length >= d.total_results || !d.results.length) return all;
    page++;
  }
}

async function ensureTaxa(ids) {
  const need = [...new Set(ids)].filter(id => id && !(id in taxa));
  const chunks = [];
  for (let i = 0; i < need.length; i += 30) chunks.push(need.slice(i, i + 30));
  for (let i = 0; i < chunks.length; i += 4) {
    await Promise.all(chunks.slice(i, i + 4).map(async c => {
      const d = await get(`/taxa/${c.join(',')}?locale=fr`);
      c.forEach(id => taxa[id] = ['?', '', '']);
      d.results.forEach(t => taxa[t.id] = [t.rank, t.name, t.preferred_common_name || '']);
    }));
  }
  if (need.length) store.set('hym_taxa2', taxa);
}
const ancestor = (t, rank) => (t?.ancestor_ids || []).find(id => taxa[id]?.[0] === rank) || null;
const famIdOf = t => t?.rank === 'family' ? t.id : ancestor(t, 'family');
const famNameOf = t => { const id = famIdOf(t); return id ? (taxa[id]?.[1] || t.name) : NO_FAM; };

// administrative places (country, region, département/county) that contain my observations
async function loadPlaces() {
  const n = {};
  obs.forEach(o => (o.place_ids || []).forEach(id => n[id] = (n[id] || 0) + 1));
  const ids = Object.keys(n), out = [];
  for (let i = 0; i < ids.length; i += 30) {
    const d = await get(`/places/${ids.slice(i, i + 30).join(',')}?locale=fr`);
    d.results.filter(p => [0, 10, 20].includes(p.admin_level)).forEach(p => out.push({ id: p.id, name: p.name, level: p.admin_level, n: n[p.id] }));
  }
  return out.sort((a, b) => b.level - a.level || b.n - a.n);
}
const curPlace = () => places.find(x => String(x.id) === $('place').value);
const month = () => $('month').value; // '' = every month, else '1'…'12'
const missKey = p => p.id + ':' + month();

// species seen by others (research grade) in a place, that I have never observed anywhere
async function loadMissing(placeId, m) {
  const mq = m ? `&month=${m}` : '';
  let all = [], total = 0;
  for (let page = 1; page <= 2; page++) { // shortcut: capped at the 1000 most observed species (matters only for whole countries)
    const d = await get(`/observations/species_counts?taxon_id=${TAXON}&place_id=${placeId}&unobserved_by_user_id=${USER_ID}&quality_grade=research&per_page=500&page=${page}&locale=fr${mq}`);
    all = all.concat(d.results); total = d.total_results;
    if (all.length >= total) break;
  }
  await ensureTaxa(all.flatMap(x => (x.taxon.ancestor_ids || []).slice(0, -1)));
  // GBIF adds species iNaturalist has no validated observation of here; my own species and iNat ones are left out by name
  const p = places.find(x => x.id === placeId);
  const species = n => (n || '').split(' ').slice(0, 2).join(' '); // a subspecies I saw counts for its species
  const known = new Set([...obs.map(o => species(o.taxon?.name)), ...all.map(x => x.taxon.name)]);
  let gbif = [];
  try { gbif = (await gbifSpecies(p, mq)).filter(g => !known.has(g.name)); } catch { /* GBIF down: iNaturalist alone */ }
  return missingByPlace[placeId + ':' + m] = { list: all, total, gbif };
}

// ---- GBIF: occurrences from every published source (collections, atlases, iNaturalist, Observation.org…) ----
const GBIF = 'https://api.gbif.org/v1';
const gbifNames = store.get('gbif_sp') || {};       // GBIF species key -> [name, family, genus] (0 = not a usable species)
const inatByNameCache = store.get('inat_by_name3') || {}; // name -> [inat id or 0, french name, square photo, medium photo, photo credit]
const gbifKeys = store.get('gbif_keys') || {};      // 'order:<inat id>' -> GBIF key, 'place:<inat id>' -> GADM gid
async function gjson(path) { const r = await fetch(GBIF + path); if (!r.ok) throw new Error(`GBIF a répondu ${r.status}`); return r.json(); }

async function gbifOrderKey() {
  const k = 'order:' + TAXON;
  if (!(k in gbifKeys)) {
    const name = PAGES[TAXON]?.sci || (await get(`/taxa/${TAXON}`)).results[0].name;
    gbifKeys[k] = (await gjson(`/species/match?name=${encodeURIComponent(name)}&rank=${(PAGES[TAXON]?.rank || 'order').toUpperCase()}`)).usageKey || 0;
    store.set('gbif_keys', gbifKeys);
  }
  return gbifKeys[k];
}
// iNaturalist place -> GADM area used by GBIF (département = level 2, région = 1, pays = 0)
async function gbifGid(p) {
  const k = 'place:' + p.id;
  if (!(k in gbifKeys)) {
    const lvl = { 20: 2, 10: 1, 0: 0 }[p.level];
    const r = (await gjson(`/geocode/gadm/search?q=${encodeURIComponent(p.name)}&gadmLevel=${lvl}`)).results;
    gbifKeys[k] = r[0]?.id || 0;
    store.set('gbif_keys', gbifKeys);
  }
  return gbifKeys[k];
}
async function gbifSpecies(p, mq) {
  const [order, gid] = await Promise.all([gbifOrderKey(), gbifGid(p)]);
  if (!order || !gid) return [];
  // shortcut: 600 most recorded species per place, enough for a département; a whole country would need paging
  const f = await gjson(`/occurrence/search?taxonKey=${order}&gadmGid=${gid}&occurrenceStatus=PRESENT&facet=speciesKey&facetLimit=600&limit=0${mq}`);
  const counts = f.facets[0]?.counts || [];
  const need = counts.map(c => c.name).filter(k => !(k in gbifNames));
  for (let i = 0; i < need.length; i += 10) {
    await Promise.all(need.slice(i, i + 10).map(async k => {
      try { const d = await gjson(`/species/${k}`); gbifNames[k] = d.rank === 'SPECIES' && d.canonicalName ? [d.canonicalName, d.family || '', d.genus || ''] : 0; }
      catch { /* skipped this time, retried next time */ }
    }));
  }
  if (need.length) store.set('gbif_sp', gbifNames);
  return counts.filter(c => gbifNames[c.name]).map(c => ({ key: c.name, name: gbifNames[c.name][0], family: gbifNames[c.name][1], genus: gbifNames[c.name][2], count: c.count }));
}

// French name and photo of a GBIF species, a few at a time, only when shown. Photo sources, most reliable first:
// iNaturalist (also through synonyms), then the Wikipédia article's lead image, then a freely licensed photo published on GBIF.
const lookupQueue = []; let lookupsRunning = 0;
function inatByName(name, gbifKey) {
  if (name in inatByNameCache) return Promise.resolve(inatByNameCache[name]);
  return new Promise(ok => { lookupQueue.push({ name, gbifKey, ok }); pumpLookups(); });
}
async function wikiPhoto(name) {
  for (const lang of ['fr', 'en']) {
    const d = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name.replace(/ /g, '_'))}`).then(r => r.ok ? r.json() : null).catch(() => null);
    const src = d?.type === 'standard' && d.thumbnail?.source;
    if (src) return [src.replace(/\/\d+px-/, '/160px-'), src.replace(/\/\d+px-/, '/500px-'), 'Wikipédia'];
  }
  return null;
}
async function gbifPhoto(key) {
  if (!key) return null;
  const d = await gjson(`/occurrence/search?taxonKey=${key}&mediaType=StillImage&limit=20`).catch(() => null);
  for (const o of d?.results || []) {
    const m = (o.media || []).find(x => x.type === 'StillImage' && x.identifier && !/all rights reserved/i.test(x.license || ''));
    if (!m) continue;
    const url = m.identifier.replace('/original.', '/medium.'); // iNaturalist originals are huge
    const who = [m.creator, m.rightsHolder, o.recordedBy, o.datasetName].find(x => x && !/^\d+$/.test(x)) || '';
    const square = url.replace('/medium.', '/square.').replace(/_[bco]\.jpg$/, '_q.jpg'); // Flickr square thumbnail
    return [square, url, `${who} via GBIF`.trim()];
  }
  return null;
}
// species moved to another genus (Anthophila nemorana -> Choreutis nemorana): same epithet, same family, one candidate only
const stem = w => (w || '').replace(/(us|um|a|is|e|i)$/, ''); // lineata = lineatum
async function sameEpithetInFamily(name, family) {
  const ep = name.split(' ')[1];
  if (!ep || !family) return null;
  const fk = 'fam:' + family;
  if (!(fk in gbifKeys)) {
    const f = (await get(`/taxa?q=${encodeURIComponent(family)}&rank=family&per_page=3`)).results.find(x => x.name === family);
    gbifKeys[fk] = f?.id || 0; store.set('gbif_keys', gbifKeys);
  }
  if (!gbifKeys[fk]) return null;
  const c = (await get(`/taxa?q=${encodeURIComponent(ep)}&rank=species&taxon_id=${gbifKeys[fk]}&per_page=10&locale=fr`)).results
    .filter(x => stem(x.name.split(' ')[1]) === stem(ep));
  return c.length === 1 ? c[0] : null;
}
async function lookup(name, gbifKey) {
  const d = await get(`/taxa?q=${encodeURIComponent(name)}&rank=species&per_page=5&locale=fr`);
  let t = d.results.find(x => x.name === name) || d.results.find(x => x.matched_term === name); // matched_term = a synonym
  if (!t) t = await sameEpithetInFamily(name, gbifNames[gbifKey]?.[1]);
  const entry = [t?.id || 0, t?.preferred_common_name || '', t?.default_photo?.square_url || '', t?.default_photo?.medium_url || '', t?.default_photo?.attribution_name || '', t?.ancestor_ids || null];
  if (t?.ancestor_ids) await ensureTaxa(t.ancestor_ids.slice(0, -1)); // names of its subfamily, tribe, subgenus… for the tree
  if (!entry[3]) {
    const ph = await wikiPhoto(name) || await gbifPhoto(gbifKey);
    if (ph) [entry[2], entry[3], entry[4]] = ph;
  }
  return entry;
}
async function pumpLookups() {
  while (lookupsRunning < 3 && lookupQueue.length) {
    const { name, gbifKey, ok } = lookupQueue.pop(); // newest first: the cards on screen now, not the ones scrolled past
    if (name in inatByNameCache) { ok(inatByNameCache[name]); continue; }
    lookupsRunning++;
    lookup(name, gbifKey).then(entry => { inatByNameCache[name] = entry; store.set('inat_by_name3', inatByNameCache); })
      .catch(() => {}).finally(() => { lookupsRunning--; ok(name in inatByNameCache ? inatByNameCache[name] : null); pumpLookups(); });
  }
}
// fill a GBIF card or leaf with the photo and French name once found
function fillLazy(el) {
  inatByName(el.dataset.lazyName, el.dataset.lazyKey).then(r => {
    if (r === null) { if (el.isConnected) setTimeout(() => fillLazy(el), 5000); return; } // lookup failed (network, rate limit): try again
    if (!r || !el.isConnected) return;
    const p = curPlace(), m = p && missingByPlace[missKey(p)];
    const twin = r[0] && [...document.querySelectorAll('[data-taxon^="g"]')].some(x => {
      const n = x.closest('.spec, .leaf')?.querySelector('.sci')?.textContent;
      return n && n !== el.dataset.lazyName && inatByNameCache[n]?.[0] === r[0];
    });
    if (r[0] && m && (knownIds(m).has(r[0]) || twin)) { clearTimeout(fillLazy.t); fillLazy.t = setTimeout(render, 400); return; } // a known species or a GBIF duplicate: redraw without it
    const img = el.querySelector('img'), src = el.classList.contains('leaf') ? r[2] : r[3];
    if (img && src) img.src = src;
    const v = el.querySelector('.vern-slot');
    if (v && r[1]) v.textContent = r[1];
    const c = el.querySelector('.credit-slot');
    if (c && r[4] && src) { c.textContent = '© ' + r[4]; c.hidden = false; }
  });
}

// ---- change tracking ----
const seenKey = () => TAXON === 47201 ? 'hym_seen' : `seen_${TAXON}`; // Hymenoptera keeps its original baseline
function snapshot() { return Object.fromEntries(obs.map(o => [o.id, [o.taxon?.id, o.taxon?.name, o.quality_grade]])); }
function diff() {
  const prev = store.get(seenKey());
  if (!prev) { store.set(seenKey(), snapshot()); return {}; } // first visit: everything is the baseline
  const out = {};
  obs.forEach(o => {
    const p = prev[o.id];
    if (!p) { out[o.id] = 'Nouvelle observation'; return; }
    const parts = [];
    if (p[0] !== o.taxon?.id) parts.push(`était ${p[1] || '?'}`);
    if (p[2] !== o.quality_grade) parts.push(`${GRADE[p[2]] || p[2]} → ${GRADE[o.quality_grade]}`);
    if (parts.length) out[o.id] = 'Changé : ' + parts.join(' · ');
  });
  return out;
}

// ---- items: one per taxon, mine (with my observations) or to find (with a count in the place) ----
// a species counts as "Recherche" as soon as one of my observations of it is research grade
const statusOf = list => list.some(o => o.quality_grade === 'research') ? 'research' : list.some(o => o.quality_grade === 'needs_id') ? 'needs_id' : 'casual';
const statusChip = list => `<span class="chip ${statusOf(list)}">${GRADE[statusOf(list)]}</span>`;
const myObsUrl = t => `https://www.inaturalist.org/observations?user_id=${USER}&taxon_id=${t.id}`;

function buildItems() {
  const q = $('q').value.trim().toLowerCase();
  const find = scope === 'find' && view === 'all';
  const items = [];
  if (!find || $('showseen').checked) {
    const groups = {};
    obs.filter(o => (view === 'all' || changes[o.id]) && (!month() || +o.observed_on?.slice(5, 7) === +month()) && matchesQuery(q, o.taxon?.name, o.taxon?.preferred_common_name, o.place_guess, famOf[o.id]))
      .sort((a, b) => (b.observed_on || '').localeCompare(a.observed_on || ''))
      .forEach(o => { const k = o.taxon?.id || 'none'; (groups[k] ||= { taxon: o.taxon || {}, fam: famOf[o.id], mine: [] }).mine.push(o); });
    items.push(...Object.values(groups));
  }
  const p = curPlace(), missing = find && p && missingByPlace[missKey(p)];
  if (missing) missing.list.forEach(x => {
    const f = famNameOf(x.taxon);
    if (matchesQuery(q, x.taxon.name, x.taxon.preferred_common_name, f)) items.push({ taxon: x.taxon, fam: f, count: x.count, placeId: p.id, placeName: p.name });
  });
  const known = missing ? knownIds(missing) : null;
  const gbifSeen = {}; // GBIF can hold one species under several keys or names: merge them, adding their counts
  if (missing) missing.gbif.forEach(g => {
    const hit = inatByNameCache[g.name];
    if (hit?.[0] && known.has(hit[0])) return; // same species under another name (synonym, Latin ending): already seen or listed
    const dup = gbifSeen[g.name] || (hit?.[0] && gbifSeen['id' + hit[0]]);
    if (dup) { dup.count += g.count; return; }
    const fam = g.family || NO_FAM;
    if (!matchesQuery(q, g.name, hit?.[1], fam)) return;
    const it = { taxon: { id: 'g' + g.key, name: g.name, rank: 'species', preferred_common_name: hit?.[1] || '' }, fam, genusName: g.genus,
      gbif: g, count: g.count, placeId: p.id, placeName: p.name, gid: gbifKeys['place:' + p.id] };
    gbifSeen[g.name] = it; if (hit?.[0]) gbifSeen['id' + hit[0]] = it;
    items.push(it);
  });
  return items;
}

// iNaturalist ids of taxa I observed (with their parents, so a subspecies covers its species) and of iNat species to find
function knownIds(missing) {
  const ids = new Set();
  obs.forEach(o => { if (o.taxon) { ids.add(o.taxon.id); (o.taxon.ancestor_ids || []).forEach(a => ids.add(a)); } });
  missing.list.forEach(x => ids.add(x.taxon.id));
  return ids;
}

function sortItems(items) {
  const name = i => i.taxon.name || '';
  const noFam = i => i.fam === NO_FAM;
  const last = i => i.mine ? i.mine[0].observed_on || '' : '';
  const n = i => i.mine ? i.mine.length : i.count;
  const by = { family: (a, b) => noFam(a) - noFam(b) || a.fam.localeCompare(b.fam) || name(a).localeCompare(name(b)),
               date: (a, b) => last(b).localeCompare(last(a)) || n(b) - n(a),
               count: (a, b) => n(b) - n(a) || name(a).localeCompare(name(b)),
               name: (a, b) => name(a).localeCompare(name(b)) };
  return items.sort(by[$('sort').value]);
}

// ---- grid ----
const thumb = o => `<a class="${o.quality_grade}${changes[o.id] ? ' changed' : ''}" href="https://www.inaturalist.org/observations/${o.id}" target="_blank" rel="noopener"
  title="${esc(GRADE[o.quality_grade])} · ${fmtDate(o.observed_on)} · ${esc(place(o.place_guess))}${changes[o.id] ? ' · ' + esc(changes[o.id]) : ''}"><img src="${esc(o.photos?.[0]?.url || '')}" alt="" loading="lazy"></a>`;

function card(it) {
  const t = it.taxon;
  ctx[t.id] = it;
  const cover = t.default_photo?.medium_url || it.mine?.[0]?.photos?.[0]?.url?.replace('square', 'medium') || '';
  const credit = t.default_photo ? (t.default_photo.attribution_name || '') : (it.mine ? 'ma photo' : '');
  const coverLink = `<a class="cover" data-taxon="${t.id}" href="https://www.inaturalist.org/taxa/${t.id}" target="_blank" rel="noopener">
      <img src="${esc(cover)}" alt="${esc(t.name)}" loading="lazy">
      <span class="badges">${it.mine ? `<span class="chip ${statusOf(it.mine)}">${it.mine.length} obs. · ${GRADE[statusOf(it.mine)]}</span>` : '<span class="chip find">À trouver</span>'}</span>
      ${credit ? `<span class="credit">© ${esc(credit)}</span>` : ''}
    </a>`;
  const label = extra => `<div class="det"><div class="sci">${esc(t.name || 'Sans identification')}</div>
        ${nameOf(t) ? `<div class="vern">${esc(nameOf(t))}</div>` : ''}<div class="by">${esc(it.fam)}${extra}</div></div>`;
  if (it.gbif) {
    const hit = inatByNameCache[t.name];
    return `<article class="spec st-find"${hit === undefined ? ` data-lazy-name="${esc(t.name)}" data-lazy-key="${it.gbif.key}"` : ''}>
      <a class="cover" data-taxon="${t.id}" href="https://www.gbif.org/species/${it.gbif.key}" target="_blank" rel="noopener">
        <img ${hit?.[3] ? `src="${esc(hit[3])}"` : ''} alt="" loading="lazy">
        <span class="badges"><span class="chip find">À trouver</span></span>
        <span class="credit credit-slot"${hit?.[4] && hit?.[3] ? '' : ' hidden'}>© ${esc(hit?.[4] || '')}</span></a>
      <div class="dets"><div class="det"><div class="sci">${esc(t.name)}</div><div class="vern vern-slot">${esc(hit?.[1] || '')}</div><div class="by">${esc(it.fam)}</div></div></div>
      <div class="foot">${plural(it.count, 'donnée')} GBIF en ${esc(it.placeName)}</div></article>`;
  }
  if (!it.mine) {
    return `<article class="spec st-find">${coverLink}<div class="dets">${label('')}</div>
      <div class="foot">${it.count} obs. iNaturalist validées en ${esc(it.placeName)}</div></article>`;
  }
  const list = it.mine, st = statusOf(list), lastObs = list[0];
  const logins = [...new Set(list.flatMap(o => (o.identifications || []).filter(i => i.current).map(i => i.user?.login)))];
  const dets = logins.slice(0, 4).join(', ') + (logins.length > 4 ? ` et ${logins.length - 4} autres` : '');
  const changed = list.filter(o => changes[o.id]);
  return `<article class="spec st-${st}">${coverLink}
    <div class="dets">
      ${changed.slice(0, 2).map(o => `<div class="det changed">${esc(changes[o.id])}</div>`).join('')}${changed.length > 2 ? `<div class="det changed">et ${changed.length - 2} autres changements</div>` : ''}
      ${label(dets ? ` · det. ${esc(dets)}` : '')}
    </div>
    <div class="mine">${list.slice(0, MAX_THUMBS).map(thumb).join('')}${list.length > MAX_THUMBS ? `<a class="more" href="${myObsUrl(t)}" target="_blank" rel="noopener">+${list.length - MAX_THUMBS}</a>` : ''}</div>
    <div class="foot">${list.length} obs. · dernière le ${fmtDate(lastObs.observed_on)} · ${esc(place(lastObs.place_guess))}</div>
  </article>`;
}

const tally = items => {
  const m = items.filter(i => !i.mine).length, s = items.length - m;
  if (scope !== 'find' || view !== 'all') return `${plural(s, 'taxon')} · ${items.reduce((k, i) => k + i.mine.length, 0)} obs.`;
  return `${m ? `<b>${m} à trouver</b>` : ''}${s && m ? ' · ' : ''}${s ? `${s} vu${s > 1 ? 's' : ''}` : ''}`;
};
const famVern = items => { const id = famIdOf(items[0].taxon); return id && taxa[id] ? taxa[id][2] : (Object.values(taxa).find(x => x[0] === 'family' && x[1] === items[0].fam)?.[2] || ''); };

function renderGrid(items) {
  if ($('sort').value !== 'family') return `<div class="grid">${items.map(card).join('')}</div>`;
  const sections = [];
  items.forEach(i => { const s = sections.at(-1); s && s.f === i.fam ? s.items.push(i) : sections.push({ f: i.fam, items: [i] }); });
  return sections.map(s => `<h2 class="famhead"><span class="${s.f === NO_FAM ? '' : 'sci'}">${esc(s.f)}</span>${famVern(s.items) ? `<span class="vern">${esc(famVern(s.items))}</span>` : ''}<span class="tally">${tally(s.items)}</span></h2>
      <div class="grid">${s.items.map(card).join('')}</div>`).join('');
}

// ---- tree: super-family > family > sub-family > tribe > genus > sub-genus > taxa ----
function leafHtml(it) {
  const t = it.taxon;
  ctx[t.id] = it;
  const img = t.default_photo?.square_url || it.mine?.[0]?.photos?.[0]?.url || '';
  const rank = t.rank !== 'species' && t.rank !== 'subspecies' ? ` <span>(${esc(RANK[t.rank] || t.rank)})</span>` : '';
  const names = `<span class="sci">${esc(t.name)}</span>${nameOf(t) ? `<span class="vern">${esc(nameOf(t))}</span>` : ''}`;
  if (it.mine) {
    return `<a class="leaf seen st-${statusOf(it.mine)}" data-taxon="${t.id}" href="${myObsUrl(t)}" target="_blank" rel="noopener">
      <img src="${esc(img)}" alt="" loading="lazy"><span class="txt">${names}<span class="st">${statusChip(it.mine)}${it.mine.length} obs.${rank}</span></span></a>`;
  }
  if (it.gbif) {
    const hit = inatByNameCache[t.name];
    return `<a class="leaf miss" data-taxon="${t.id}"${hit === undefined ? ` data-lazy-name="${esc(t.name)}" data-lazy-key="${it.gbif.key}"` : ''} href="https://www.gbif.org/species/${it.gbif.key}" target="_blank" rel="noopener">
      <img ${hit?.[2] ? `src="${esc(hit[2])}"` : ''} alt="" loading="lazy"><span class="txt"><span class="sci">${esc(t.name)}</span><span class="vern vern-slot">${esc(hit?.[1] || '')}</span>
      <span class="st"><span class="chip find">À trouver</span>${plural(it.count, 'donnée')} GBIF</span></span></a>`;
  }
  return `<a class="leaf miss" data-taxon="${t.id}" href="https://www.inaturalist.org/observations?taxon_id=${t.id}&place_id=${it.placeId}&quality_grade=research" target="_blank" rel="noopener">
    <img src="${esc(img)}" alt="" loading="lazy"><span class="txt">${names}<span class="st"><span class="chip find">À trouver</span>${it.count} obs. en ${esc(it.placeName)}</span></span></a>`;
}

// ranks shown as levels of the tree, from the highest; a level appears only where the taxonomy has it
const LEVELS = ['superfamily', 'epifamily', 'family', 'subfamily', 'tribe', 'subtribe', 'genus', 'subgenus', 'complex'];
const LEVEL_FR = { superfamily: 'super-famille', epifamily: 'épifamille', subfamily: 'sous-famille', tribe: 'tribu', subtribe: 'sous-tribu', subgenus: 'sous-genre', complex: 'complexe' };

// path of levels above an item: from iNaturalist ancestors, else (GBIF species unknown to iNaturalist) from its genus or family name
function treePath(it) {
  const anc = it.taxon.ancestor_ids || (it.gbif && inatByNameCache[it.taxon.name]?.[5]);
  if (!anc) return null;
  return anc.filter(id => LEVELS.includes(taxa[id]?.[0])).map(id => ({ key: 'i' + id, rank: taxa[id][0], name: taxa[id][1], vern: taxa[id][2] }));
}

function renderTree(items) {
  const paths = new Map(), byGenus = {}, byFamily = {};
  items.forEach(it => {
    const path = treePath(it);
    paths.set(it, path);
    (path || []).forEach((lv, i) => {
      if (lv.rank === 'genus') byGenus[lv.name] ||= path.slice(0, i + 1);
      if (lv.rank === 'family') byFamily[lv.name] ||= path.slice(0, i + 1);
    });
  });
  const root = { children: new Map(), items: [] };
  items.forEach(it => {
    let path = paths.get(it);
    if (!path) {
      const fam = byFamily[it.fam] || (it.fam !== NO_FAM ? [{ key: 'f' + it.fam, rank: 'family', name: it.fam }] : []);
      path = (it.genusName && byGenus[it.genusName]) || [...fam, ...(it.genusName ? [{ key: 'g' + it.genusName, rank: 'genus', name: it.genusName }] : [])];
    }
    let node = root;
    path.forEach(lv => {
      if (!node.children.has(lv.key)) node.children.set(lv.key, { ...lv, children: new Map(), items: [] });
      node = node.children.get(lv.key);
    });
    node.items.push(it);
  });
  const all = n => [...n.items, ...[...n.children.values()].flatMap(all)];
  const byName = (a, b) => a.taxon.name.localeCompare(b.taxon.name);
  const nodeHtml = n => {
    const kids = [...n.children.values()].sort((a, b) => a.name.localeCompare(b.name)).map(nodeHtml).join('');
    const leaves = n.items.length ? `<div class="leaves">${n.items.sort(byName).map(leafHtml).join('')}</div>` : '';
    const label = `${LEVEL_FR[n.rank] ? `<span class="rk">${LEVEL_FR[n.rank]}</span>` : ''}<span class="sci">${esc(n.name)}</span>${n.vern ? `<span class="vern">${esc(n.vern)}</span>` : ''}<span class="tally">${tally(all(n))}</span>`;
    if (n.rank === 'superfamily' || n.rank === 'family') return `<details class="${n.rank === 'family' ? 'fam' : 'sup'}" open><summary>${label}</summary><div class="lvl-body">${leaves}${kids}</div></details>`;
    return `<div class="lvl lvl-${n.rank}"><h3>${label}</h3>${leaves}${kids}</div>`;
  };
  const top = [...root.children.values()].sort((a, b) => (a.rank !== 'superfamily') - (b.rank !== 'superfamily') || a.name.localeCompare(b.name));
  const loose = root.items.length ? `<details class="fam" open><summary><span>${NO_FAM}</span><span class="tally">${tally(root.items)}</span></summary><div class="lvl-body"><div class="leaves">${root.items.sort(byName).map(leafHtml).join('')}</div></div></details>` : '';
  return `<div class="treebar"><button class="plain" id="fold">Tout replier</button></div><div class="tree">${top.map(nodeHtml).join('')}${loose}</div>`;
}

// ---- page ----
function renderFamilies(items) {
  const counts = {};
  items.forEach(i => counts[i.fam] = (counts[i.fam] || 0) + 1);
  const keys = Object.keys(counts).sort((a, b) => (a === NO_FAM) - (b === NO_FAM) || counts[b] - counts[a]);
  $('fams').innerHTML = `<h2>Familles</h2>
    <button data-f="" aria-pressed="${!fam}"><span>Toutes</span><span>${items.length}</span></button>
    ${keys.map(k => `<button data-f="${esc(k)}" aria-pressed="${fam === k}"><span>${esc(k)}</span><span>${counts[k]}</span></button>`).join('')}`;
}

function render() {
  ctx = {};
  const find = scope === 'find' && view === 'all';
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-selected', b.dataset.v === view));
  document.querySelectorAll('#scope button').forEach(b => { b.setAttribute('aria-pressed', b.dataset.s === scope); b.disabled = view !== 'all'; });
  document.querySelectorAll('#layout button').forEach(b => b.setAttribute('aria-pressed', b.dataset.l === layout));
  // the toolbar never changes shape: controls that do not apply are only disabled
  $('sort').disabled = layout === 'tree';
  $('place').disabled = !find;
  $('showseen').disabled = !find;

  const p = curPlace();
  if (find && p && !missingByPlace[missKey(p)]) {
    $('out').innerHTML = `<p class="msg">Recherche des espèces vues par d'autres en ${esc(p.name)}…</p>`;
    const k = missKey(p);
    if (!missingLoading[k]) missingLoading[k] = loadMissing(p.id, month()).then(render, e => { delete missingLoading[k]; $('out').innerHTML = `<p class="msg err">${esc(e.message)}</p>`; });
    return;
  }

  const items = sortItems(buildItems());
  renderFamilies(items);
  const visible = items.filter(i => !fam || i.fam === fam);
  const nMiss = visible.filter(i => !i.mine).length, nSeen = visible.length - nMiss, nGbif = visible.filter(i => i.gbif).length;
  $('count').textContent = find && p
    ? `${plural(nMiss, 'espèce')} à trouver en ${p.name} (${nMiss - nGbif} iNaturalist, ${nGbif} GBIF) · ${plural(nSeen, 'taxon')} vu${nSeen > 1 ? 's' : ''}`
    : `${plural(nSeen, 'taxon')} · ${plural(visible.reduce((k, i) => k + (i.mine?.length || 0), 0), 'observation')}`;
  const capped = find && p && missingByPlace[missKey(p)].total > missingByPlace[missKey(p)].list.length
    ? `<p class="note">Seules les ${missingByPlace[missKey(p)].list.length} espèces les plus observées sur ${missingByPlace[missKey(p)].total} sont affichées.</p>` : '';
  const ack = view === 'changed' && Object.keys(changes).length ? '<div class="treebar"><button class="plain" id="ack">Marquer les changements comme vus</button></div>' : '';
  if (!visible.length) {
    $('out').innerHTML = ack + `<p class="msg">${view === 'changed' ? 'Rien n\'a changé depuis ta dernière visite' : !obs.length && !find ? 'Tu n\'as encore rien observé dans cet ordre. Regarde ce qu\'il y a à trouver' : 'Rien à afficher avec ces filtres'}</p>`;
    return;
  }
  $('out').innerHTML = ack + capped + (layout === 'tree' ? renderTree(visible) : renderGrid(visible));
  [...document.querySelectorAll('[data-lazy-name]')].reverse().forEach(fillLazy); // queue is newest-first, so the top of the page is served first
}

// ---- species sheet: short text from Wikipédia, flight season from iNaturalist ----
const RE_ID = /descri|identif|morpholog|caractéris|apparence|reconna|appearance/i;
const RE_WHERE = /habitat|répartition|distribution|écolog|ecolog|biolog|mœurs|moeurs|comportement|behavio|alimentation|diet|période de vol|flight|phénolog|cycle|hôte|host|plante|flor|parasit|nid|nest/i;
const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
const MONTH_NAMES = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const sheetCache = {};

async function wiki(name) {
  for (const lang of ['fr', 'en']) {
    const d = await fetch(`https://${lang}.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&redirects=1&format=json&origin=*&titles=${encodeURIComponent(name)}`).then(r => r.json()).catch(() => null);
    const page = d && Object.values(d.query?.pages || {})[0];
    if (!page?.extract) continue;
    const parts = page.extract.split(/\n(==+)\s*([^=\n]+?)\s*==+\s*\n/);
    const secs = [];
    for (let i = 1; i < parts.length; i += 3) secs.push({ level: parts[i].length, title: parts[i + 1], text: (parts[i + 2] || '').trim() });
    return { lang, title: page.title, lead: parts[0].trim(), secs };
  }
  return null;
}

// sections whose title matches, each with its sub-sections folded in
function pick(w, re) {
  const out = [];
  for (let i = 0; i < w.secs.length; i++) {
    const sct = w.secs[i];
    if (!re.test(sct.title)) continue;
    let text = sct.text, j = i + 1;
    for (; j < w.secs.length && w.secs[j].level > sct.level; j++) text += '\n' + w.secs[j].text;
    if (text.trim()) out.push({ title: sct.title, text: text.trim() });
    i = j - 1;
  }
  return out;
}

function short(text, max = 520) {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max), end = cut.lastIndexOf('. ');
  return end > max * 0.5 ? cut.slice(0, end + 1) : cut + '…';
}

async function loadSheet(id) {
  if (sheetCache[id]) return sheetCache[id];
  const country = places.filter(p => p.level === 0).sort((a, b) => b.n - a.n)[0];
  const [taxon, hist] = await Promise.all([
    get(`/taxa/${id}?locale=fr`).then(d => d.results[0]),
    get(`/observations/histogram?taxon_id=${id}&interval=month_of_year&quality_grade=research${country ? `&place_id=${country.id}` : ''}`).catch(() => null),
  ]);
  const w = await wiki(taxon.name);
  return sheetCache[id] = { taxon, w, months: hist ? Object.values(hist.results.month_of_year) : null, where: country ? `en ${country.name}` : 'dans le monde' };
}

const paras = list => list.map(x => `<h4>${esc(x.title)}</h4><p>${esc(short(x.text))}</p>`).join('');

function seasonHtml(months, where) {
  const max = Math.max(...months);
  if (!max) return `<p class="sh-empty">Pas encore d'observation validée ${esc(where)}.</p>`;
  const peak = months.map((n, i) => n >= max * 0.25 ? i : -1).filter(i => i >= 0);
  const sum = months.reduce((a, b) => a + b, 0);
  return `<h4>Saison d'observation ${esc(where)}</h4>
    <p>Surtout de ${MONTH_NAMES[peak[0]]} à ${MONTH_NAMES[peak.at(-1)]} (${sum} obs. validées sur iNaturalist).</p>
    <div class="season" role="img" aria-label="Observations par mois">${months.map((n, i) => `<div class="${n >= max * 0.25 ? 'peak' : ''}" style="height:${Math.max(2, n / max * 100)}%" title="${MONTH_NAMES[i]} : ${n}"></div>`).join('')}</div>
    <div class="months">${MONTHS.map(m => `<span>${m}</span>`).join('')}</div>`;
}

async function openSheet(id) {
  const c = ctx[id] || {};
  if (c.gbif && !c.resolved) {
    const hit = await inatByName(c.taxon.name, c.gbif.key);
    if (hit?.[0]) { ctx[hit[0]] = { ...c, resolved: true }; return openSheet(hit[0]); }
    return openGbifSheet(c);
  }
  const dlg = $('sheet');
  const head = t => `<header class="sh-head"><div><div class="sci">${esc(t.name)}</div>${nameOf(t) ? `<div class="vern">${esc(nameOf(t))}</div>` : ''}<div class="fam">${esc(famNameOf(t))}</div></div>
    <button class="sh-close" aria-label="Fermer la fiche"><svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 2l10 10M12 2L2 12"/></svg></button></header>`;
  dlg.innerHTML = head(c.taxon || { name: '', id }) + '<div class="sh-body"><p class="sh-empty">Chargement de la fiche…</p></div>';
  if (!dlg.open) dlg.showModal();
  let d;
  try { d = await loadSheet(id); }
  catch (e) {
    dlg.querySelector('.sh-body').innerHTML = `<p class="msg err">${esc(e.message)}</p><button class="plain" id="sh-retry">Réessayer</button>`;
    $('sh-retry').onclick = () => openSheet(id);
    return;
  }
  if (!dlg.open) return;
  const t = d.taxon, w = d.w;
  const photos = (t.taxon_photos || []).slice(0, 4).map(tp => tp.photo);
  const status = c.mine
    ? `${statusChip(c.mine)} ${c.mine.length} obs., dernière le ${fmtDate(c.mine[0].observed_on)}<a href="${myObsUrl(t)}" target="_blank" rel="noopener">Mes observations</a>`
    : c.gbif ? `<span class="chip find">À trouver</span> ${plural(c.count, 'donnée')} GBIF en ${esc(c.placeName)}<a href="https://www.gbif.org/occurrence/search?taxon_key=${c.gbif.key}&gadm_gid=${c.gid}" target="_blank" rel="noopener">Voir les données</a>`
    : c.count ? `<span class="chip find">À trouver</span> ${c.count} obs. iNaturalist validées en ${esc(c.placeName)}<a href="https://www.inaturalist.org/observations?taxon_id=${t.id}&place_id=${c.placeId}&quality_grade=research" target="_blank" rel="noopener">Voir où</a>` : '';
  const ident = w ? pick(w, RE_ID) : [], where = w ? pick(w, RE_WHERE) : [];
  const lead = w?.lead || (t.wikipedia_summary || '').replace(/<[^>]+>/g, '');
  const wikiUrl = w ? `https://${w.lang}.wikipedia.org/wiki/${encodeURIComponent(w.title.replace(/ /g, '_'))}` : '';
  dlg.innerHTML = head(t) + `<div class="sh-body">
    ${photos.length ? `<div class="sh-photos">${photos.map(ph => `<figure><img src="${esc(ph.url.replace('square', 'medium'))}" alt="" loading="lazy"><span class="credit">© ${esc(ph.attribution_name || '')}</span></figure>`).join('')}</div>` : ''}
    ${status ? `<div class="sh-status">${status}</div>` : ''}
    ${lead ? `<p class="sh-lead">${esc(short(lead, 380))}</p>` : ''}
    <h3>Comment la reconnaître</h3>
    ${ident.length ? paras(ident) : `<p class="sh-empty">Wikipédia ne décrit pas ce taxon. Compare avec les photos ci-dessus et les observations validées sur iNaturalist.</p>`}
    <h3>Où et quand la trouver</h3>
    ${d.months ? seasonHtml(d.months, d.where) : ''}
    ${where.length ? paras(where) : `<p class="sh-empty">Pas d'information sur l'habitat, les fleurs ou les hôtes dans Wikipédia pour ce taxon.</p>`}
    <div class="sh-src">${w ? `Textes : <a href="${wikiUrl}" target="_blank" rel="noopener">Wikipédia${w.lang === 'en' ? ' (en anglais, pas d\'article en français)' : ''}</a>, licence CC BY-SA, résumés. ` : ''}Photos et saison : <a href="https://www.inaturalist.org/taxa/${t.id}" target="_blank" rel="noopener">iNaturalist</a>.</div>
  </div>`;
}

// a GBIF species unknown to iNaturalist: Wikipédia text only
async function openGbifSheet(c) {
  const dlg = $('sheet'), t = c.taxon;
  dlg.innerHTML = `<header class="sh-head"><div><div class="sci">${esc(t.name)}</div><div class="fam">${esc(c.fam)}</div></div>
    <button class="sh-close" aria-label="Fermer la fiche"><svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 2l10 10M12 2L2 12"/></svg></button></header><div class="sh-body"><p class="sh-empty">Chargement de la fiche…</p></div>`;
  if (!dlg.open) dlg.showModal();
  const w = await wiki(t.name);
  const ident = w ? pick(w, RE_ID) : [], where = w ? pick(w, RE_WHERE) : [];
  const ph = inatByNameCache[t.name];
  dlg.querySelector('.sh-body').innerHTML = `
    ${ph?.[3] ? `<div class="sh-photos one"><figure><img src="${esc(ph[3])}" alt=""><span class="credit">© ${esc(ph[4])}</span></figure></div>` : ''}
    <div class="sh-status"><span class="chip find">À trouver</span> ${plural(c.count, 'donnée')} GBIF en ${esc(c.placeName)}<a href="https://www.gbif.org/occurrence/search?taxon_key=${c.gbif.key}&gadm_gid=${c.gid}" target="_blank" rel="noopener">Voir les données</a></div>
    ${w?.lead ? `<p class="sh-lead">${esc(short(w.lead, 380))}</p>` : ''}
    <h3>Comment la reconnaître</h3>${ident.length ? paras(ident) : '<p class="sh-empty">Pas de description sur Wikipédia, et pas de photo sur iNaturalist pour cette espèce.</p>'}
    <h3>Où et quand la trouver</h3>${where.length ? paras(where) : '<p class="sh-empty">Pas d\'information sur Wikipédia.</p>'}
    <div class="sh-src">Données : <a href="https://www.gbif.org/species/${c.gbif.key}" target="_blank" rel="noopener">GBIF</a>${w ? ` · textes : Wikipédia, CC BY-SA` : ''}.</div>`;
}

// ---- order menu: each of my orders has its own page; other orders open in ordre.html ----
const orderLabel = t => PAGES[t.id]?.label || (t.preferred_common_name && t.preferred_common_name.length <= 24 && !t.preferred_common_name.includes(',') ? t.preferred_common_name[0].toUpperCase() + t.preferred_common_name.slice(1) : t.name);
async function loadOrders() {
  try {
    const all = (await get(`/taxa?taxon_id=${ARTHROPODA}&rank=order&is_active=true&per_page=200&locale=fr`)).results;
    const named = all.map(t => ({ id: t.id, label: orderLabel(t), sci: t.name, n: PAGES[t.id]?.n || 0 }));
    const opt = o => `<option value="${o.id}"${o.id === TAXON ? ' selected' : ''} data-short="${esc(o.label)}">${esc(o.label)}${o.label !== o.sci ? ` (${esc(o.sci)})` : ''}${o.n ? ` · ${o.n}` : ''}</option>`;
    const mine = g => Object.entries(PAGES).filter(([, p]) => p.group === g).map(([id, p]) => ({ id: +id, ...p })).sort((a, b) => b.n - a.n).map(opt).join('');
    $('order').innerHTML = `<optgroup label="Plantes, oiseaux, mammifères…">${mine('Groupes')}</optgroup>
      <optgroup label="Mes arthropodes">${mine('Arthropodes')}</optgroup>
      <optgroup label="Autres ordres observés">${mine('Autres')}</optgroup>
      <optgroup label="Autres ordres d'arthropodes">${named.filter(o => !PAGES[o.id]).sort((a, b) => a.label.localeCompare(b.label)).map(opt).join('')}</optgroup>`;
    showOrderTitle();
  } catch { /* the menu keeps the current order only */ }
}
// the closed select shows just the short name; the open list shows the full label
function showOrderTitle() {
  const sel = $('order');
  [...sel.options].forEach(x => { if (x.dataset.full) x.textContent = x.dataset.full; });
  const o = sel.options[sel.selectedIndex];
  if (!o?.dataset.short) return;
  o.dataset.full = o.textContent; o.textContent = o.dataset.short;
  document.title = `${o.dataset.short} · ${USER}`;
}

// ---- start ----
async function init() {
  try {
    const list = await loadObs();
    await ensureTaxa(list.flatMap(o => o.taxon ? [...(o.taxon.ancestor_ids || [])] : []));
    list.forEach(o => famOf[o.id] = famNameOf(o.taxon));
    obs = list; // only now: a render triggered while loading must not see observations without a family
    changes = diff();
    $('n-all').textContent = obs.length;
    const nc = Object.keys(changes).length;
    $('n-changed').textContent = nc;
    document.querySelector('[data-v="changed"]').classList.toggle('alert', nc > 0);
    $('stamp').textContent = `À jour au ${new Date().toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · ${USER}`;
    if (nc) view = 'changed';
    render();
  } catch (e) {
    $('stamp').textContent = 'Échec du chargement';
    $('out').innerHTML = `<p class="msg err">Impossible de joindre iNaturalist : ${esc(e.message)} Vérifie ta connexion puis recharge la page.</p>`;
    return;
  }
  try {
    const found = await loadPlaces();
    // an order I never observed has no places of its own: reuse the last known ones
    places = found.length ? found : (store.get('places_cache') || []);
    if (found.length) store.set('places_cache', found);
    const label = { 20: 'Départements, comtés', 10: 'Régions, provinces', 0: 'Pays' };
    $('place').innerHTML = [20, 10, 0].map(l => `<optgroup label="${label[l]}">${places.filter(p => p.level === l).map(p => `<option value="${p.id}">${esc(p.name)} (${p.n} obs.)</option>`).join('')}</optgroup>`).join('');
  } catch { $('place').innerHTML = '<option value="">Lieux indisponibles</option>'; }
  if (scope === 'find') render();
}

document.querySelector('nav').onclick = e => { const b = e.target.closest('button'); if (b) { view = b.dataset.v; fam = null; render(); } };
$('scope').onclick = e => { const b = e.target.closest('button'); if (b && !b.disabled) { scope = b.dataset.s; render(); } };
$('layout').onclick = e => { const b = e.target.closest('button'); if (b) { layout = b.dataset.l; render(); } };
$('fams').onclick = e => { const b = e.target.closest('button'); if (b) { fam = b.dataset.f || null; render(); } };
$('q').oninput = render; $('sort').onchange = render; $('place').onchange = render; $('month').onchange = render; $('showseen').onchange = render;
$('order').onchange = () => { const id = +$('order').value; location.href = PAGES[id]?.file || `ordre.html#${id}`; };
$('out').addEventListener('click', e => {
  if (e.target.id === 'fold') {
    const open = e.target.textContent === 'Tout replier';
    document.querySelectorAll('.tree details').forEach(d => d.open = !open);
    e.target.textContent = open ? 'Tout déplier' : 'Tout replier';
    return;
  }
  if (e.target.id === 'ack') {
    store.set(seenKey(), snapshot()); changes = {};
    $('n-changed').textContent = 0; document.querySelector('[data-v="changed"]').classList.remove('alert');
    render();
    return;
  }
  const a = e.target.closest('[data-taxon]');
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return; // modified clicks keep the iNaturalist link
  e.preventDefault();
  openSheet(a.dataset.taxon);
});
$('sheet').addEventListener('click', e => { if (e.target === $('sheet') || e.target.closest('.sh-close')) $('sheet').close(); });
window.addEventListener('hashchange', () => { if (!window.TAXON) location.reload(); });
init(); loadOrders();
