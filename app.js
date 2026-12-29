'use strict';
// À augmenter à chaque mise en ligne (et VERSION dans sw.js).
const APP_VERSION = '1.0.15';
/* Ma BDthèque — web app. Toutes les données restent sur l'appareil (IndexedDB). */

// ---------- Utilitaires ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const euro = (n) => (n == null || isNaN(n) ? '' : n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }));
const num = (s) => { if (s == null || s === '') return null; const v = parseFloat(String(s).replace(',', '.').replace('€', '').trim()); return isNaN(v) ? null : v; };
const int = (s) => { const v = num(s); return v == null ? null : Math.trunc(v); };
const checked = (s) => { const v = String(s ?? '').trim().toLowerCase(); return v !== '' && !['0', 'false', 'non', 'no', 'faux'].includes(v); };
const year = (d) => (d ? String(d).slice(0, 4) : '');
const frDate = (d) => { if (!d) return ''; const t = new Date(d); return isNaN(t) ? d : t.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }); };
const CATEGORIES = ['BD', 'Mangas', 'Comics', 'Jeunesse', 'Autre'];
const CONDITIONS = ['', 'Neuf', 'Très bon', 'Bon', 'Moyen', 'Abîmé'];

function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}

function normalizeDate(s) {
  s = String(s ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{4})-(\d{2})$/); if (m) return `${m[1]}-${m[2]}-01`;
  m = s.match(/(\d{4})/); if (m) return `${m[1]}-01-01`;
  return null;
}

const ISBN = {
  clean: (s) => String(s ?? '').replace(/[^0-9Xx]/g, '').toUpperCase(),
  validEAN13(code) {
    if (!/^\d{13}$/.test(code)) return false;
    const d = [...code].map(Number);
    const sum = d.slice(0, 12).reduce((a, x, i) => a + x * (i % 2 ? 3 : 1), 0);
    return (10 - (sum % 10)) % 10 === d[12];
  },
  to13(s) {
    s = ISBN.clean(s);
    if (s.length !== 10) return s;
    const core = '978' + s.slice(0, 9);
    const sum = [...core].reduce((a, x, i) => a + Number(x) * (i % 2 ? 3 : 1), 0);
    return core + ((10 - (sum % 10)) % 10);
  },
  to10(s) {
    s = ISBN.clean(s);
    if (s.length !== 13 || !s.startsWith('978')) return null;
    const core = s.slice(3, 12);
    const sum = [...core].reduce((a, x, i) => a + (10 - i) * Number(x), 0);
    const c = (11 - (sum % 11)) % 11;
    return core + (c === 10 ? 'X' : c);
  },
};

// ---------- Stockage (IndexedDB) ----------
const DB = {
  db: null,
  open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('bdtheque', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('albums', { keyPath: 'id' });
        db.createObjectStore('series', { keyPath: 'name' });
      };
      req.onsuccess = () => { DB.db = req.result; resolve(); };
      req.onerror = () => reject(req.error);
    });
  },
  all(store) {
    return new Promise((resolve, reject) => {
      const r = DB.db.transaction(store).objectStore(store).getAll();
      r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
  },
  put(store, items) {
    items = Array.isArray(items) ? items : [items];
    return new Promise((resolve, reject) => {
      const tx = DB.db.transaction(store, 'readwrite');
      const os = tx.objectStore(store);
      items.forEach((i) => os.put(i));
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  },
  del(store, key) {
    return new Promise((resolve, reject) => {
      const tx = DB.db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(key);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  },
  clear() {
    return new Promise((resolve, reject) => {
      const tx = DB.db.transaction(['albums', 'series'], 'readwrite');
      tx.objectStore('albums').clear(); tx.objectStore('series').clear();
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  },
};

// ---------- Données en mémoire ----------
const S = { albums: [], series: new Map(), filter: { q: '', cat: '' }, releases: null };

function seriesOf(name) {
  let s = S.series.get(name);
  if (!s) { s = { name, category: 'BD', totalVolumes: null, isFinished: false, rating: null, review: '' }; S.series.set(name, s); }
  return s;
}
const albumById = (id) => S.albums.find((a) => a.id === id);
const albumByEAN = (ean) => S.albums.find((a) => a.ean && a.ean === ean);
const tomeSort = (a, b) => (a.tome ?? 9999) - (b.tome ?? 9999) || fold(a.title).localeCompare(fold(b.title));
const displayTitle = (a) => a.title || (a.tome != null ? `Tome ${a.tome}` : a.seriesName || 'Sans titre');

function newAlbum(fields = {}) {
  return Object.assign({
    id: uid(), seriesName: '', title: '', tome: null, ean: '', bubbleID: '', format: '', collectionName: '',
    publisher: '', authors: '', publicationDate: null, price: null, addedAt: new Date().toISOString(),
    isOwned: true, isRead: false, isSigned: false, isFirstEdition: false, isLimitedEdition: false,
    isDigital: false, isForSale: false, lentTo: '', condition: '', purchasePrice: null, estimatedValue: null,
    rating: null, review: '', coverURL: '',
  }, fields);
}

async function saveAlbum(a) {
  if (!a.seriesName) a.seriesName = a.title || 'Sans série';
  a.updatedAt = new Date().toISOString();
  const i = S.albums.findIndex((x) => x.id === a.id);
  if (i >= 0) S.albums[i] = a; else S.albums.push(a);
  const s = seriesOf(a.seriesName);
  await DB.put('albums', a);
  await DB.put('series', s);
  markChanged();
  S.releases = S.releases && { ...S.releases, stale: true };
}
async function deleteAlbum(a) {
  S.albums = S.albums.filter((x) => x.id !== a.id);
  await DB.del('albums', a.id);
  markChanged();
}
const saveSeries = (s) => DB.put('series', s);

function seriesList() {
  const map = new Map();
  for (const a of S.albums) {
    if (!map.has(a.seriesName)) map.set(a.seriesName, []);
    map.get(a.seriesName).push(a);
  }
  return [...map.entries()].map(([name, albums]) => {
    albums.sort(tomeSort);
    const owned = albums.filter((a) => a.isOwned);
    return { info: seriesOf(name), name, albums, owned, wished: albums.filter((a) => !a.isOwned) };
  }).sort((x, y) => fold(x.name).localeCompare(fold(y.name), 'fr'));
}

// Dernier tome connu : saisi à la main, ou trouvé en ligne (BnF, Open Library, Google Books).
const knownTotal = (info) => {
  const owned = S.albums.filter((a) => a.isOwned && a.seriesName === info.name && a.tome != null).map((a) => a.tome);
  return Math.max(info.totalVolumes || 0, info.lastKnownTome || 0, ...owned) || null;
};
function missingTomes(ownedTomes, total) {
  const set = new Set(ownedTomes.filter((t) => t != null));
  if (!set.size) return [];
  const upper = Math.max(Math.max(...set), total || 0);
  const out = [];
  for (let i = 1; i <= upper; i++) if (!set.has(i)) out.push(i);
  return out;
}

// ---------- CSV (format Bubble) ----------
const COL = {
  series: 'Titre de la série', format: 'Type', collection: 'Collection', category: 'Catégory', categoryAlt: 'Catégorie',
  title: "Titre de l'album", ean: 'EAN', bubbleID: 'Identifiant Bubble', tome: 'Tome', pub: 'Date de publication',
  publisher: 'Editeur', authors: 'Auteurs', price: 'Prix', added: "Date d'ajout", owned: 'Dans ma collection', read: 'Lu',
  signed: 'Dédicacé', first: 'Edition originale', lent: 'Prété à', head: 'Tirage de tête', limited: 'Série limitée',
  digital: 'Version numérique', sale: 'A vendre', numbering: 'Numérotation', purchase: "Prix d'achat", value: 'Cote',
  cond: 'Etat', rating: "Ma note de l'album", review: "Mon avis de l'album", sRating: 'Ma note de la série', sReview: 'Mon avis de la série',
};
const EXPORT_HEADERS = [COL.series, COL.format, COL.collection, COL.category, COL.title, COL.ean, COL.bubbleID, COL.tome, COL.pub,
  COL.publisher, COL.authors, COL.price, COL.added, COL.owned, COL.read, COL.signed, COL.first, COL.lent, COL.head, COL.limited,
  COL.digital, COL.sale, COL.numbering, COL.purchase, COL.value, COL.cond, COL.rating, COL.review, COL.sRating, COL.sReview];

function parseCSV(text) {
  text = text.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delim = (firstLine.match(/;/g) || []).length >= (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = []; let field = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

const csvField = (v) => { v = String(v ?? ''); return /[";\n\r]/.test(v) || v === '' ? `"${v.replace(/"/g, '""')}"` : `"${v}"`; };

function categoryOf(raw) {
  const f = fold(raw);
  if (!f) return 'BD';
  if (f.startsWith('manga')) return 'Mangas';
  if (f.startsWith('comic')) return 'Comics';
  if (f.startsWith('jeunesse')) return 'Jeunesse';
  if (f === 'bd' || f.startsWith('bande')) return 'BD';
  return CATEGORIES.find((c) => fold(c) === f) || raw;
}

async function importCSV(text) {
  const rows = parseCSV(text);
  if (!rows.length) throw new Error('Le fichier est vide.');
  const idx = {}; rows[0].forEach((h, i) => (idx[h.trim()] = i));
  if (idx[COL.series] == null && idx[COL.ean] == null) throw new Error("Ce fichier ne ressemble pas à un export Bubble : colonnes « Titre de la série » ou « EAN » introuvables.");
  const byBubble = new Map(), byEAN = new Map();
  S.albums.forEach((a) => { if (a.bubbleID) byBubble.set(a.bubbleID, a); if (a.ean) byEAN.set(a.ean, a); });
  const knownSeries = new Map([...S.series.keys()].map((n) => [fold(n), n]));
  const sum = { created: 0, updated: 0, wish: 0, series: 0 };
  const changed = [];

  for (const r of rows.slice(1)) {
    const v = (k) => (idx[k] != null && idx[k] < r.length ? r[idx[k]].trim() : '');
    const title = v(COL.title), ean = v(COL.ean).replace(/\D/g, ''), bubbleID = v(COL.bubbleID);
    let seriesName = v(COL.series);
    if (!seriesName && !title && !ean) continue;
    if (!seriesName) seriesName = title || 'Sans série';
    const key = fold(seriesName);
    if (knownSeries.has(key)) seriesName = knownSeries.get(key);
    else { knownSeries.set(key, seriesName); sum.series++; }
    const s = seriesOf(seriesName);
    const cat = v(COL.category) || v(COL.categoryAlt);
    if (cat) s.category = categoryOf(cat);
    const sr = int(v(COL.sRating)); if (sr != null) s.rating = sr;
    if (v(COL.sReview)) s.review = v(COL.sReview);

    let a = (bubbleID && byBubble.get(bubbleID)) || null;
    if (!a && ean) { const e = byEAN.get(ean); if (e && (!bubbleID || !e.bubbleID)) a = e; }
    if (a) sum.updated++; else { a = newAlbum(); sum.created++; }

    Object.assign(a, {
      seriesName, title, ean, format: v(COL.format), collectionName: v(COL.collection),
      tome: int(v(COL.tome)), publicationDate: normalizeDate(v(COL.pub)), publisher: v(COL.publisher),
      authors: v(COL.authors).split(',').map((x) => x.trim()).filter(Boolean).join(', '),
      price: num(v(COL.price)), isOwned: idx[COL.owned] == null ? true : checked(v(COL.owned)),
      isRead: checked(v(COL.read)), isSigned: checked(v(COL.signed)), isFirstEdition: checked(v(COL.first)),
      lentTo: v(COL.lent), isLimitedEdition: checked(v(COL.head)) || checked(v(COL.limited)),
      isDigital: checked(v(COL.digital)), isForSale: checked(v(COL.sale)), purchasePrice: num(v(COL.purchase)),
      estimatedValue: num(v(COL.value)), condition: v(COL.cond), rating: int(v(COL.rating)), review: v(COL.review),
    });
    if (bubbleID) a.bubbleID = bubbleID;
    const added = normalizeDate(v(COL.added)); if (added) a.addedAt = new Date(added).toISOString();
    if (!a.isOwned) sum.wish++;
    if (!S.albums.includes(a)) S.albums.push(a);
    if (a.bubbleID) byBubble.set(a.bubbleID, a);
    if (a.ean) byEAN.set(a.ean, a);
    changed.push(a);
  }
  await DB.put('albums', changed);
  await DB.put('series', [...S.series.values()]);
  markChanged();
  return sum;
}

function exportCSV() {
  const iso = (d) => (d ? new Date(d).toISOString() : '');
  const n2 = (n) => (n == null ? '' : n.toFixed(2));
  const ck = (b) => (b ? '✓' : '');
  const lines = [EXPORT_HEADERS.map(csvField).join(';')];
  const sorted = [...S.albums].sort((a, b) => fold(a.seriesName).localeCompare(fold(b.seriesName), 'fr') || tomeSort(a, b));
  for (const a of sorted) {
    const s = seriesOf(a.seriesName);
    lines.push([a.seriesName, a.format, a.collectionName, s.category, a.title, a.ean, a.bubbleID, a.tome ?? '', iso(a.publicationDate),
      a.publisher, a.authors.replace(/, /g, ','), n2(a.price), iso(a.addedAt), ck(a.isOwned), ck(a.isRead), ck(a.isSigned),
      ck(a.isFirstEdition), a.lentTo, ck(a.isLimitedEdition), '', ck(a.isDigital), ck(a.isForSale), '', n2(a.purchasePrice),
      n2(a.estimatedValue), a.condition, a.rating ?? '', a.review, s.rating ?? '', s.review].map(csvField).join(';'));
  }
  return lines.join('\n') + '\n';
}

// ---------- Fiches en ligne (BnF, Open Library, Google Books) ----------
function splitSeries(m) {
  if (m.seriesName) return m;
  const pats = [
    /^(.+?)\.\s*(\d{1,3})\s*,\s*(.+)$/i,
    /^(.+?)\s*[-–,]\s*(?:tome|t\.?|vol\.?|volume)\s*(\d{1,3})\s*[-–:,.]?\s*(.*)$/i,
    /^(.+?)\s+(?:tome|t|vol\.?)\s*0*(\d{1,3})\s*[-–:,.]?\s*(.*)$/i,
  ];
  for (const p of pats) {
    const x = m.title.match(p);
    if (x) { m.seriesName = x[1].trim(); m.tome = parseInt(x[2], 10); m.title = (x[3] || '').trim(); return m; }
  }
  return m;
}

async function fetchJSON(url, ms = 8000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) throw new Error(r.status); return await r.json(); }
  finally { clearTimeout(t); }
}

// ---------- BnF : notices UNIMARC ----------
const MX = 'info:lc/xmlns/marcxchange-v2';
const bnfClean = (x) => String(x || '').replace(/[\u0080-\u009f]/g, '').replace(/\s+/g, ' ').trim();
function parseUnimarc(rec) {
  const fields = (tag) => [...rec.getElementsByTagNameNS(MX, 'datafield')].filter((d) => d.getAttribute('tag') === tag);
  const subs = (df, code) => [...df.getElementsByTagNameNS(MX, 'subfield')].filter((x) => x.getAttribute('code') === code).map((x) => bnfClean(x.textContent));
  const sub = (df, code) => subs(df, code)[0] || '';
  const ctl003 = [...rec.getElementsByTagNameNS(MX, 'controlfield')].find((c) => c.getAttribute('tag') === '003')?.textContent || '';
  const ark = (ctl003.match(/ark:\/12148\/[a-z0-9]+/) || [''])[0];
  const series = [];
  for (const [tag, tc] of [['461', 't'], ['225', 'a']]) for (const df of fields(tag)) {
    const name = sub(df, tc).replace(/[.\s]+$/, ''); const v = sub(df, 'v').replace(/[[\]\s]/g, '');
    if (name) series.push({ name, v: /^\d{1,3}$/.test(v) ? parseInt(v, 10) : null });
  }
  const f200 = fields('200')[0];
  const part = f200 ? sub(f200, 'h') : '';
  const pubF = [...fields('214'), ...fields('210')];
  return {
    ark, series,
    title: [f200 ? sub(f200, 'a') : '', part].filter(Boolean).join(', '),
    isbn: ISBN.to13(fields('010').map((d) => sub(d, 'a')).find(Boolean) || ''),
    date: normalizeDate(pubF.map((d) => sub(d, 'd')).find(Boolean) || ''),
    publisher: pubF.map((d) => sub(d, 'c')).find(Boolean) || '',
    authors: [...fields('700'), ...fields('701'), ...fields('702')].slice(0, 3).map((d) => `${sub(d, 'b')} ${sub(d, 'a')}`.trim()).filter(Boolean).join(', '),
    cover: ark ? `https://catalogue.bnf.fr/couverture?&appName=NE&idArk=${ark}&couverture=1` : '',
  };
}
async function bnfQuery(query, max = 5, start = 1, ms = 60000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(`https://catalogue.bnf.fr/api/SRU?version=1.2&operation=searchRetrieve&query=${encodeURIComponent(query)}&recordSchema=unimarcxchange&maximumRecords=${max}&startRecord=${start}`, { signal: ctl.signal });
    if (!r.ok) throw new Error('BnF ' + r.status);
    const xml = new DOMParser().parseFromString(await r.text(), 'application/xml');
    if (!xml.getElementsByTagNameNS('*', 'numberOfRecords').length) throw new Error('BnF : réponse illisible');
    return { xml, total: parseInt(xml.getElementsByTagNameNS('*', 'numberOfRecords')[0].textContent || '0', 10),
      records: [...xml.getElementsByTagNameNS(MX, 'record')].map(parseUnimarc) };
  } finally { clearTimeout(t); }
}
const bnfByISBN = async (isbn) => (await bnfQuery(`bib.isbn adj "${isbn}"`, 3, 1, 30000)).records[0] || null;

async function fromBnF(isbn) {
  const r = await bnfByISBN(isbn);
  if (!r || !r.title) return null;
  const ser = r.series.find((x) => x.v != null) || r.series[0];
  return { source: 'BnF', title: r.title, seriesName: ser?.name || '', tome: ser?.v ?? null, authors: r.authors,
    publisher: r.publisher, publicationDate: r.date, cover: r.cover };
}

async function fromOpenLibrary(isbn) {
  const j = await fetchJSON(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`);
  const b = j[`ISBN:${isbn}`]; if (!b || !b.title) return null;
  return splitSeries({
    source: 'Open Library', title: b.title, seriesName: '', tome: null,
    authors: (b.authors || []).map((x) => x.name).join(', '), publisher: (b.publishers || [])[0]?.name || '',
    publicationDate: normalizeDate(b.publish_date), cover: b.cover?.large || b.cover?.medium || '',
  });
}

async function fromGoogle(isbn) {
  const j = await fetchJSON(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`);
  const v = j.items?.[0]?.volumeInfo; if (!v) return null;
  const title = [v.title, v.subtitle].filter(Boolean).join(' - ');
  return splitSeries({
    source: 'Google Books', title, seriesName: '', tome: null, authors: (v.authors || []).join(', '),
    publisher: v.publisher || '', publicationDate: normalizeDate(v.publishedDate), price: null,
    cover: (v.imageLinks?.thumbnail || '').replace('http://', 'https://').replace('&edge=curl', ''),
  });
}

async function lookup(isbn) {
  const tries = [fromBnF, fromOpenLibrary, fromGoogle].map((f) => f(isbn).catch(() => null));
  const res = (await Promise.all(tries)).filter(Boolean);
  if (!res.length) return null;
  const pick = (k) => res.map((r) => r[k]).find((x) => x != null && x !== '');
  const m = { ean: isbn, seriesName: pick('seriesName') || '', tome: pick('tome') ?? null, title: '', authors: pick('authors') || '',
    publisher: pick('publisher') || '', publicationDate: pick('publicationDate') || null, cover: pick('cover') || '',
    sources: res.map((r) => r.source) };
  // le titre qui va avec la série retenue
  const withSeries = res.find((r) => r.seriesName === m.seriesName) || res[0];
  m.title = withSeries.title;
  // rattacher à une série déjà présente
  const known = [...S.series.keys()];
  const hit = known.find((n) => fold(n) === fold(m.seriesName)) ||
    known.filter((n) => n.length > 3 && fold(res[0].title).startsWith(fold(n))).sort((a, b) => b.length - a.length)[0];
  if (hit) m.seriesName = hit;
  if (!m.seriesName) { m.seriesName = m.title; m.title = ''; }
  return m;
}

// ---------- Couvertures ----------
// Ordre : photo prise par l'utilisateur, adresse déjà trouvée, puis Open Library, Amazon, et enfin Google Books.
const coverQueue = [];
const coverStage = new Map(); // id d'album → index de la source en cours d'essai
function coverCandidates(a) {
  const list = [`https://covers.openlibrary.org/b/isbn/${a.ean}-M.jpg?default=false`];
  const i10 = ISBN.to10(a.ean);
  if (i10) list.push(`https://images-na.ssl-images-amazon.com/images/P/${i10}.08.LZZZZZZZ.jpg`);
  return list;
}
function coverSrc(a) {
  if (a.coverPhoto) return a.coverPhoto;
  if (a.coverURL === '-') return '';
  if (a.coverURL) return a.coverURL;
  if (a.ean) return coverCandidates(a)[coverStage.get(a.id) || 0] || '';
  return '';
}
function coverHTML(a, big = false) {
  const src = coverSrc(a);
  const cls = `cover${big ? ' big' : ''}`;
  if (!src) return `<div class="${cls} ph" data-id="${esc(a.id)}">${esc(a.tome != null ? 'T' + a.tome : '')}</div>`;
  return `<img class="${cls}" loading="lazy" alt="" src="${esc(src)}" data-id="${esc(a.id)}">`;
}
function coverFailed(img) {
  const a = albumById(img.dataset.id);
  if (!a || a.coverPhoto) return;
  if (a.coverURL && a.coverURL !== '-') {
    if (!navigator.onLine) return;
    a.coverURL = ''; coverStage.delete(a.id); DB.put('albums', a);
  }
  const next = (coverStage.get(a.id) || 0) + 1;
  const cands = a.ean ? coverCandidates(a) : [];
  if (next < cands.length) { coverStage.set(a.id, next); img.src = cands[next]; return; }
  const ph = document.createElement('div'); ph.className = img.className + ' ph'; ph.dataset.id = a.id; ph.textContent = a.tome != null ? 'T' + a.tome : '';
  img.replaceWith(ph);
  if (a.ean && !a.coverURL && !coverQueue.includes(a)) { coverQueue.push(a); pumpCovers(); }
}
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.dataset.id) coverFailed(img);
}, true);
// Amazon renvoie une image de 1 pixel quand il n'a pas la couverture.
document.addEventListener('load', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.id) return;
  if (img.naturalWidth < 20) { coverFailed(img); return; }
  const a = albumById(img.dataset.id);
  if (a && !a.coverPhoto && !a.coverURL && !img.src.startsWith('data:')) { a.coverURL = img.src; DB.put('albums', a); }
}, true);

async function setCoverPhoto(a, file) {
  const bmp = await createImageBitmap(file);
  const w = Math.min(500, bmp.width), h = Math.round((bmp.height * w) / bmp.width);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  a.coverPhoto = c.toDataURL('image/jpeg', 0.8);
  await saveAlbum(a);
}
let coverWorkers = 0;
function pumpCovers() {
  // trois recherches Google Books en parallèle au maximum
  while (coverWorkers < 3 && coverQueue.length) { coverWorkers++; coverWorker().finally(() => coverWorkers--); }
}
// Vérifie qu'une adresse donne une vraie image (Amazon renvoie 1 pixel, la BnF une erreur).
function probeImage(url, ms = 12000) {
  return new Promise((resolve) => {
    const img = new Image(); const t = setTimeout(() => resolve(false), ms);
    img.onload = () => { clearTimeout(t); resolve(img.naturalWidth >= 20); };
    img.onerror = () => { clearTimeout(t); resolve(false); };
    img.src = url;
  });
}
async function googleCover(ean) {
  const j = await fetchJSON(`https://www.googleapis.com/books/v1/volumes?q=isbn:${ean}`);
  const t = j.items?.[0]?.volumeInfo?.imageLinks?.thumbnail;
  return t ? t.replace('http://', 'https://').replace('&edge=curl', '') : '';
}
// Toutes les sources, dans l'ordre ; `skip` = adresses à ne pas reprendre.
async function findCover(a, { skip = [], from = 0 } = {}) {
  const steps = [
    ...coverCandidates(a).map((u) => async () => u),
    async () => (await bnfByISBN(a.ean))?.cover || '',
    async () => googleCover(a.ean),
  ].slice(from);
  let reachable = false;
  for (const step of steps) {
    let url = '';
    try { url = await step(); reachable = true; } catch { continue; }
    if (url && !skip.includes(url) && (await probeImage(url))) return url;
  }
  if (!reachable) throw new Error('hors ligne');
  return '';
}
function showCover(a) {
  document.querySelectorAll(`[data-id="${a.id}"]`).forEach((el) => {
    if (!el.classList.contains('cover')) return;
    const img = document.createElement('img'); img.className = el.className.replace(' ph', ''); img.alt = ''; img.src = coverSrc(a);
    img.dataset.id = a.id; el.replaceWith(img);
  });
}
async function coverWorker() {
  while (coverQueue.length) {
    const a = coverQueue.shift();
    try {
      // Open Library et Amazon ont déjà échoué : BnF puis Google Books
      const url = await findCover(a, { from: coverCandidates(a).length });
      a.coverURL = url || '-';
      await DB.put('albums', a);
      if (url) showCover(a);
    } catch { coverQueue.length = 0; return; } // hors ligne : on réessaiera plus tard
    await new Promise((r) => setTimeout(r, 150));
  }
}

// ---------- Sauvegarde (fichier CSV, par ex. dans iCloud Drive) ----------
const BACKUP_NAME = 'ma-bdtheque-sauvegarde.json';
// Sauvegarde complète : albums (avec les images ajoutées à la main) et séries.
function backupJSON() {
  return JSON.stringify({ app: 'ma-bdtheque', format: 1, version: APP_VERSION, savedAt: new Date().toISOString(), device: deviceName(),
    albums: S.albums, series: [...S.series.values()] });
}
function deviceName() {
  const ua = navigator.userAgent;
  return /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Macintosh/.test(ua) ? (navigator.maxTouchPoints > 1 ? 'iPad' : 'Mac') : /Android/.test(ua) ? 'Android' : 'ordinateur';
}
const frDateTime = (d) => (d ? new Date(d).toLocaleString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
async function importBackup(data) {
  if (data?.app !== 'ma-bdtheque' || !Array.isArray(data.albums)) throw new Error("Ce fichier n'est pas une sauvegarde de Ma BDthèque.");
  const byId = new Map(S.albums.map((a) => [a.id, a]));
  const byBubble = new Map(S.albums.filter((a) => a.bubbleID).map((a) => [a.bubbleID, a]));
  const byEAN = new Map(S.albums.filter((a) => a.ean).map((a) => [a.ean, a]));
  const sum = { created: 0, updated: 0, wish: 0, series: 0, photos: 0 };
  const changed = [];
  for (const raw of data.albums) {
    const cur = byId.get(raw.id) || (raw.bubbleID && byBubble.get(raw.bubbleID)) || (raw.ean && byEAN.get(raw.ean));
    // album modifié plus récemment sur cet appareil que dans le fichier : on garde celui d'ici
    if (cur?.updatedAt && (!raw.updatedAt || cur.updatedAt > raw.updatedAt)) { sum.keptLocal = (sum.keptLocal || 0) + 1; continue; }
    const a = newAlbum({ ...raw, id: cur?.id || raw.id || uid() });
    if (cur) { Object.assign(cur, a); changed.push(cur); sum.updated++; } else { S.albums.push(a); changed.push(a); sum.created++; }
    if (!a.isOwned) sum.wish++;
    if (a.coverPhoto) sum.photos++;
  }
  for (const sr of data.series || []) {
    if (!sr?.name) continue;
    if (!S.series.has(sr.name)) sum.series++;
    S.series.set(sr.name, { ...(S.series.get(sr.name) || {}), ...sr });
  }
  S.albums.forEach((a) => seriesOf(a.seriesName));
  await DB.put('albums', changed);
  await DB.put('series', [...S.series.values()]);
  // cet appareil est maintenant à jour au moins jusqu'à la date du fichier
  const prev = Number(localStorage.getItem('lastChange') || 0), saved = new Date(data.savedAt || Date.now()).getTime();
  localStorage.setItem('lastChange', String(Math.max(prev, saved)));
  localStorage.setItem('lastImport', JSON.stringify({ at: new Date().toISOString(), savedAt: data.savedAt || '', device: data.device || '' }));
  return sum;
}
function markChanged() { localStorage.setItem('lastChange', String(Date.now())); }
const lastBackup = () => Number(localStorage.getItem('lastBackup') || 0);
function backupDue() {
  if (!S.albums.length) return false;
  const changed = Number(localStorage.getItem('lastChange') || 0);
  return changed > lastBackup() && Date.now() - lastBackup() > 7 * 864e5;
}
async function backup() {
  // deux fichiers : la sauvegarde complète (avec images) et le CSV au format Bubble
  const files = [new File([backupJSON()], BACKUP_NAME, { type: 'application/json' }),
    new File(['\uFEFF' + exportCSV()], 'ma-bdtheque-sauvegarde.csv', { type: 'text/csv' })];
  if (navigator.canShare?.({ files })) {
    try { await navigator.share({ files }); }
    catch (err) { if (err.name === 'AbortError') return false; throw err; }
  } else {
    for (const file of files) {
      const url = URL.createObjectURL(file); const link = document.createElement('a');
      link.href = url; link.download = file.name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  localStorage.setItem('lastBackup', String(Date.now()));
  return true;
}
function backupNotice() {
  if (!backupDue()) return '';
  const when = lastBackup() ? `Dernière sauvegarde le ${frDate(new Date(lastBackup()))}.` : "Aucune sauvegarde pour l'instant.";
  return `<div class="notice">${when} Ta collection n'existe que sur cet iPhone : sauvegarde-la dans iCloud Drive.
    <button class="btn block small" id="backup-now">Sauvegarder dans iCloud Drive</button></div>`;
}
function wireBackup(after) {
  $('#backup-now')?.addEventListener('click', async () => {
    try { if (await backup()) { toast('Sauvegarde faite ✅'); after?.(); } } catch (e) { toast('Sauvegarde impossible : ' + e.message); }
  });
}

// ---------- Vues ----------
const view = () => $('#view');
function setChrome(title, { back = false, tab = '' } = {}) {
  $('#title').textContent = title;
  $('#back').hidden = !back;
  document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
}
const stars = (n) => (n ? `<span class="stars">${'★'.repeat(n)}${'☆'.repeat(Math.max(0, 5 - n))}</span>` : '');

function emptyCollection() {
  return `<div class="empty"><p>Ta collection est vide.</p>
    <p>Importe ton export Bubble (fichier CSV) pour commencer, ou scanne un album.</p>
    <a class="btn" href="#/settings">Importer un CSV</a></div>`;
}

function renderAlbums() {
  setChrome('Albums', { tab: 'albums' });
  if (!S.albums.length) { view().innerHTML = emptyCollection(); return; }
  const cats = [...new Set(seriesList().map((s) => s.info.category))].sort();
  view().innerHTML = `${backupNotice()}
    <input class="search" id="q" type="search" placeholder="Série, titre, auteur, éditeur, ISBN" value="${esc(S.filter.q)}">
    <div class="chips">${['', ...cats].map((c) => `<button class="chip${S.filter.cat === c ? ' on' : ''}" data-cat="${esc(c)}">${esc(c || 'Tout')}</button>`).join('')}</div>
    <div id="results"></div>`;
  const draw = () => {
    const q = fold(S.filter.q);
    const list = seriesList().filter((s) => s.owned.length && (!S.filter.cat || s.info.category === S.filter.cat));
    let html;
    if (q) {
      const hits = S.albums.filter((a) => a.isOwned && (!S.filter.cat || seriesOf(a.seriesName).category === S.filter.cat) &&
        [a.seriesName, a.title, a.authors, a.publisher, a.ean].some((f) => fold(f).includes(q)))
        .sort((a, b) => fold(a.seriesName).localeCompare(fold(b.seriesName)) || tomeSort(a, b));
      html = hits.length ? `<p class="muted">${hits.length} album(s)</p><div class="list">${hits.slice(0, 300).map(albumRow).join('')}</div>`
        : `<div class="empty">Aucun album ne correspond.</div>`;
    } else {
      const total = list.reduce((n, s) => n + s.owned.length, 0);
      html = `<p class="muted">${list.length} séries · ${total} albums<span style="float:right">v${APP_VERSION}</span></p><div class="list">${list.map((s) => {
        const miss = missingTomes(s.owned.map((a) => a.tome), knownTotal(s.info)).length;
        return `<a class="row" href="#/series/${encodeURIComponent(s.name)}">${coverHTML(s.owned[0])}
          <div class="main"><div class="t">${esc(s.name)}</div><div class="s">${esc([...new Set(s.albums.map((a) => a.publisher).filter(Boolean))].join(', '))}</div></div>
          <div class="end">${s.owned.length}${knownTotal(s.info) ? ' / ' + knownTotal(s.info) : ''}${miss ? `<br><span class="badge warn">${miss} manquant${miss > 1 ? 's' : ''}</span>` : ''}</div></a>`;
      }).join('')}</div>`;
    }
    $('#results').innerHTML = html;
  };
  draw();
  wireBackup(renderAlbums);
  $('#q').addEventListener('input', (e) => { S.filter.q = e.target.value; draw(); });
  view().querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => {
    S.filter.cat = b.dataset.cat; view().querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b)); draw();
  }));
}

function albumRow(a) {
  const sub = [a.tome != null && a.title ? `T${a.tome}` : '', a.seriesName !== displayTitle(a) ? a.seriesName : '', a.authors].filter(Boolean).join(' · ');
  const flags = [a.isRead ? '<span class="badge ok">lu</span>' : '', a.isSigned ? '<span class="badge">dédicacé</span>' : '',
    a.lentTo ? '<span class="badge warn">prêté</span>' : ''].join('');
  return `<a class="row" href="#/album/${a.id}">${coverHTML(a)}<div class="main"><div class="t">${esc(a.tome != null && !a.title ? `Tome ${a.tome}` : displayTitle(a))}</div>
    <div class="s">${esc(sub)}</div><div>${flags}</div></div></a>`;
}

function renderSeries(name) {
  const s = seriesList().find((x) => x.name === name);
  if (!s) { location.hash = '#/albums'; return; }
  setChrome(name, { back: true, tab: 'albums' });
  const miss = missingTomes(s.owned.map((a) => a.tome), knownTotal(s.info));
  const read = s.owned.filter((a) => a.isRead).length;
  view().innerHTML = `
    <div class="detail-head">${coverHTML(s.owned[0] || s.albums[0], true)}<div>
      <h2>${esc(name)}</h2><div class="muted">${esc(s.info.category)}</div>
      <div>${s.owned.length} album(s) · ${read} lu(s)</div>${stars(s.info.rating)}
      ${miss.length ? `<div class="badge warn">Manquants : ${miss.join(', ')}</div>` : ''}</div></div>
    <form class="edit list" id="sform">
      <label><span>Nom de la série (tape le nom d'une autre série pour les réunir)</span><input name="seriesName" list="series-names" value="${esc(name)}" autocomplete="off"></label>
      <datalist id="series-names">${[...S.series.keys()].filter((n) => n !== name).sort((x, y) => fold(x).localeCompare(fold(y))).map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
      <div class="grid2">
        <label><span id="tv-label">${tvLabel(s.info)}</span><input name="totalVolumes" inputmode="numeric" value="${esc(knownTotal(s.info) ?? '')}" placeholder="?"></label>
        <label><span>Catégorie</span><select name="category">${[...new Set([...CATEGORIES, s.info.category])].map((c) => `<option${c === s.info.category ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      </div>
      <label class="check"><span>Série terminée</span><input type="checkbox" name="isFinished"${s.info.isFinished ? ' checked' : ''}></label>
    </form>
    <h3 class="section-title">Dans ma collection</h3>
    <div class="list">${s.owned.map(albumRow).join('') || '<div class="row muted">Aucun</div>'}</div>
    ${s.wished.length ? `<h3 class="section-title">Souhaits</h3><div class="list">${s.wished.map(albumRow).join('')}</div>` : ''}
    <h3 class="section-title">Ajouter des tomes</h3>
    <div id="addtomes"></div>
    <a class="btn block secondary" href="#/new/${encodeURIComponent(name)}">Ajouter un album à la main</a>
    <h3 class="section-title">Vérifier sur un site BD</h3>
    <div class="actions">${[['BDfugue', 'bdfugue.com'], ['Canal BD', 'canalbd.net'], ['Bedetheque', 'bedetheque.com']].map(([label, site]) =>
      `<a class="btn small secondary" target="_blank" rel="noopener" href="https://www.google.com/search?q=${encodeURIComponent(`site:${site} ${name}`)}">${label} ↗</a>`).join('')}</div>`;
  renderAddTomes(name);
  $('#sform').addEventListener('change', async (e) => {
    const f = e.currentTarget;
    if (e.target.name === 'seriesName') {
      const target = e.target.value.trim();
      if (!target || target === name) return;
      const existing = [...S.series.keys()].find((n) => n !== name && fold(n) === fold(target));
      if (existing && !confirm(`Réunir « ${name} » avec la série « ${existing} » ? Les ${s.albums.length} album(s) y seront déplacés.`)) { e.target.value = name; return; }
      const newName = await renameSeries(name, existing || target);
      toast(existing ? 'Séries réunies' : 'Série renommée');
      location.replace('#/series/' + encodeURIComponent(newName));
      return;
    }
    s.info.totalVolumes = int(f.totalVolumes.value);
    s.info.category = f.category.value;
    s.info.isFinished = f.isFinished.checked;
    await saveSeries(s.info);
    toast('Série enregistrée');
    renderSeries(name);
  });
}

// Tomes que l'on peut cocher depuis la fiche série : souhaits, nouveautés Google Books, trous de numérotation, tome suivant.
S.seriesHits = new Map();
function addTomeCandidates(name) {
  const s = seriesList().find((x) => x.name === name);
  if (!s) return [];
  const ownedEAN = new Set(s.owned.map((a) => a.ean).filter(Boolean));
  const ownedTomes = new Set(s.owned.map((a) => a.tome).filter((t) => t != null));
  const out = []; const seenTomes = new Set(); const seenEAN = new Set();
  for (const a of s.wished) {
    out.push({ key: 'w:' + a.id, wishId: a.id, tome: a.tome, title: displayTitle(a), sub: 'Dans tes souhaits', cover: coverSrc(a), ean: a.ean });
    if (a.tome != null) seenTomes.add(a.tome); if (a.ean) seenEAN.add(a.ean);
  }
  const hits = S.seriesHits.get(name)?.items || [];
  for (const h of hits) {
    if (h.isbn && (ownedEAN.has(h.isbn) || seenEAN.has(h.isbn) || albumByEAN(h.isbn))) continue;
    const tome = h.tome ?? null;
    if (tome != null && seenTomes.has(tome)) continue;
    if (tome != null && ownedTomes.has(tome)) continue; // déjà ce tome, sans doute une autre édition
    if (h.isbn) seenEAN.add(h.isbn); if (tome != null) seenTomes.add(tome);
    out.push({ key: 'g:' + (h.isbn || 't' + tome), tome, title: h.title || `Tome ${tome}`, sub: [frDate(h.date), h.publisher].filter(Boolean).join(' · '),
      cover: h.cover, ean: h.isbn, hit: h });
  }
  const miss = missingTomes([...ownedTomes], knownTotal(s.info));
  const maxOwned = ownedTomes.size ? Math.max(...ownedTomes) : 0;
  if (!s.info.isFinished && maxOwned && !miss.includes(maxOwned + 1)) miss.push(maxOwned + 1);
  for (const t of miss) {
    if (seenTomes.has(t)) continue;
    out.push({ key: 't:' + t, tome: t, title: `Tome ${t}`, sub: t > maxOwned ? 'Tome suivant' : 'Manquant dans ta numérotation', cover: '' });
  }
  return out.sort((a, b) => (a.tome ?? 9999) - (b.tome ?? 9999));
}

function tvLabel(info) {
  if (info.lastKnownTome && (info.totalVolumes || 0) <= info.lastKnownTome && info.totalVolumes !== info.lastKnownTome) return 'Tomes parus (trouvé en ligne)';
  return 'Tomes parus';
}
function renderAddTomes(name) {
  const box = $('#addtomes'); if (!box || decodeURIComponent(location.hash.split('/')[2] || '') !== name) return;
  let state = S.seriesHits.get(name);
  const info0 = seriesOf(name);
  if (!state && info0.volumes && info0.checkedAt && Date.now() - new Date(info0.checkedAt) < 7 * 864e5) {
    state = { items: info0.volumes, answered: info0.answered, cachedAt: info0.checkedAt };
    S.seriesHits.set(name, state);
  }
  if (!state) {
    S.seriesHits.set(name, { loading: true, items: [] });
    refreshSeriesVolumes(name)
      .catch(() => S.seriesHits.set(name, { items: [], error: true }))
      .finally(() => renderAddTomes(name));
  }
  const st = S.seriesHits.get(name);
  const cands = addTomeCandidates(name);
  const tv = $('#sform')?.totalVolumes;
  if (tv && !st.loading && document.activeElement !== tv) { const info = seriesOf(name); tv.value = knownTotal(info) ?? ''; $('#tv-label').textContent = tvLabel(info); }
  box.innerHTML = `
    ${st.loading ? '<p class="muted">Recherche des tomes parus (BnF, Open Library, Google Books)…</p>' : ''}
    ${st.error ? '<p class="muted">Les catalogues en ligne ne répondent pas pour le moment : seuls les numéros de tomes sont proposés.</p>' : ''}
    ${!st.loading && !st.error ? `<p class="muted">${st.items.length ? `${st.items.length} tome(s) trouvé(s) en ligne, jusqu'au tome ${Math.max(...st.items.map((v) => v.tome))}.` : 'Aucun tome trouvé en ligne pour ce nom de série.'}
      ${st.answered ? `Sources qui ont répondu : ${esc(st.answered.join(', ') || 'aucune')}.` : ''}
      ${st.cachedAt ? `Vérifié le ${esc(frDate(st.cachedAt))}.` : ''}</p>
      ${st.bnfMissing ? '<p class="muted">La BnF n\'a pas répondu à temps (elle est parfois lente) : la liste peut être incomplète.</p>' : ''}
      <button class="btn small secondary" id="recheck">Relancer la recherche</button>` : ''}
    ${cands.length ? `<div class="list">${cands.map((c) => `
      <label class="row" style="cursor:pointer">
        <input type="checkbox" data-key="${esc(c.key)}" style="transform:scale(1.4);margin:0 4px">
        ${c.cover ? `<img class="cover" loading="lazy" alt="" src="${esc(c.cover)}">` : `<div class="cover ph">${c.tome != null ? 'T' + c.tome : ''}</div>`}
        <div class="main"><div class="t">${esc(c.tome != null && !/^Tome \d+$/.test(c.title) ? `T${c.tome} · ${c.title}` : c.title)}</div><div class="s">${esc(c.sub)}</div></div>
      </label>`).join('')}</div>
      <div class="actions">
        <button class="btn" id="add-owned" disabled>Ajouter à ma collection</button>
        <button class="btn secondary" id="add-wish" disabled>En souhaits</button>
      </div>` : (st.loading ? '' : '<p class="muted">Rien à ajouter pour cette série.</p>')}`;
  $('#recheck')?.addEventListener('click', () => { S.seriesHits.delete(name); delete seriesOf(name).checkedAt; renderAddTomes(name); });
  const boxes = [...box.querySelectorAll('input[type=checkbox]')];
  const sync = () => {
    const n = boxes.filter((b) => b.checked).length;
    const o = $('#add-owned'), w = $('#add-wish'); if (!o) return;
    o.disabled = w.disabled = !n;
    o.textContent = n ? `Ajouter à ma collection (${n})` : 'Ajouter à ma collection';
  };
  boxes.forEach((b) => b.addEventListener('change', sync));
  const add = async (owned) => {
    const chosen = boxes.filter((b) => b.checked).map((b) => cands.find((c) => c.key === b.dataset.key));
    const s = seriesOf(name);
    for (const c of chosen) {
      if (c.wishId) { const a = albumById(c.wishId); if (owned) { a.isOwned = true; a.addedAt = new Date().toISOString(); } await saveAlbum(a); continue; }
      const h = c.hit;
      await saveAlbum(newAlbum({ seriesName: name, tome: c.tome, title: h?.title || '', ean: c.ean || '', isOwned: owned,
        publisher: h?.publisher || (seriesList().find((x) => x.name === name)?.owned[0]?.publisher ?? ''), authors: h?.authors || '',
        publicationDate: h?.date || null, coverURL: h?.cover || '' }));
    }
    if (chosen.length && owned && s.totalVolumes != null) {
      const top = Math.max(...chosen.map((c) => c.tome ?? 0));
      if (top > s.totalVolumes) { s.totalVolumes = top; await saveSeries(s); }
    }
    toast(`${chosen.length} tome(s) ajouté(s) ${owned ? 'à ta collection' : 'aux souhaits'}`);
    const y = view().scrollTop; renderSeries(name); view().scrollTop = y;
  };
  $('#add-owned')?.addEventListener('click', () => add(true));
  $('#add-wish')?.addEventListener('click', () => add(false));
}

async function renameSeries(oldName, newName) {
  const from = seriesOf(oldName);
  const into = S.series.get(newName);
  const moved = S.albums.filter((a) => a.seriesName === oldName);
  moved.forEach((a) => (a.seriesName = newName));
  if (into) {
    into.totalVolumes = Math.max(into.totalVolumes || 0, from.totalVolumes || 0) || null;
    into.rating ??= from.rating; into.review ||= from.review;
    delete into.checkedAt; delete into.volumes; // à revérifier avec ses nouveaux albums
  } else {
    S.series.set(newName, { ...from, name: newName, checkedAt: undefined, volumes: undefined });
  }
  S.series.delete(oldName); S.seriesHits.delete(oldName); S.seriesHits.delete(newName);
  await DB.del('series', oldName);
  await DB.put('series', S.series.get(newName));
  await DB.put('albums', moved);
  markChanged();
  return newName;
}

function renderAlbum(id) {
  const a = albumById(id);
  if (!a) { location.hash = '#/albums'; return; }
  setChrome(a.seriesName, { back: true, tab: a.isOwned ? 'albums' : 'wishes' });
  const rows = [
    ['Série', `<a href="#/series/${encodeURIComponent(a.seriesName)}">${esc(a.seriesName)}</a>`],
    ['Tome', esc(a.tome ?? '')], ['Auteurs', esc(a.authors)], ['Éditeur', esc(a.publisher)],
    ['Collection', esc(a.collectionName)], ['Parution', esc(frDate(a.publicationDate))], ['ISBN / EAN', esc(a.ean)],
    ['Prix éditeur', esc(euro(a.price))], ["Prix d'achat", esc(euro(a.purchasePrice))], ['Cote', esc(euro(a.estimatedValue))],
    ['État', esc(a.condition)], ['Prêté à', esc(a.lentTo)], ['Ajouté le', esc(frDate(a.addedAt))],
  ].filter(([, v]) => v !== '');
  const flags = [a.isOwned ? '' : 'Souhait', a.isRead ? 'Lu' : 'Pas lu', a.isSigned && 'Dédicacé', a.isFirstEdition && 'Édition originale',
    a.isLimitedEdition && 'Tirage de tête', a.isDigital && 'Numérique', a.isForSale && 'À vendre'].filter(Boolean);
  view().innerHTML = `
    <div class="detail-head">${coverHTML(a, true)}<div><h2>${esc(displayTitle(a))}</h2>
      <div>${flags.map((f) => `<span class="badge">${esc(f)}</span>`).join(' ')}</div>${stars(a.rating)}</div></div>
    <div class="actions">
      <button class="btn secondary" id="toggle-read">${a.isRead ? 'Marquer non lu' : 'Marquer lu'}</button>
      ${a.isOwned ? '' : '<button class="btn" id="bought">Acheté</button>'}
      <a class="btn secondary" href="#/edit/${a.id}">Modifier</a>
    </div>
    <h3 class="section-title">Couverture</h3>
    <div class="cover-actions">
      ${a.ean ? `<button class="btn secondary small" id="cover-search">🔎 ${coverSrc(a) && !a.coverPhoto ? 'Autre couverture' : 'Rechercher'}</button>` : ''}
      <button class="btn secondary small" id="cover-paste">📋 Coller une image</button>
      <label class="btn secondary small" for="cover-pick">🖼️ Choisir une image</label>
      <label class="btn secondary small" for="cover-file">📷 Prendre en photo</label>
      ${a.coverPhoto ? '<button class="btn secondary small" id="cover-remove">Retirer mon image</button>' : ''}
      <input type="file" id="cover-file" accept="image/*" capture="environment" hidden>
      <input type="file" id="cover-pick" accept="image/*" hidden>
    </div>
    <div class="list kv">${rows.map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join('')}</div>
    ${a.review ? `<h3 class="section-title">Mon avis</h3><div class="list" style="padding:12px">${esc(a.review)}</div>` : ''}`;
  const useImage = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { await setCoverPhoto(a, f); toast('Couverture enregistrée'); } catch { toast("Impossible de lire cette image"); }
    renderAlbum(id);
  };
  $('#cover-file').addEventListener('change', useImage);
  $('#cover-pick').addEventListener('change', useImage);
  // Coller : une image copiée (appui long › Copier sur un site), ou l'adresse d'une image.
  $('#cover-paste').addEventListener('click', async () => {
    try {
      if (!navigator.clipboard?.read) throw new Error('presse-papiers indisponible');
      const urls = []; let sawLink = false;
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) { await setCoverPhoto(a, await item.getType(type)); toast('Couverture collée'); renderAlbum(id); return; }
        // image dans un lien : le presse-papiers contient souvent le HTML avec l'adresse de l'image
        if (item.types.includes('text/html')) {
          const doc = new DOMParser().parseFromString(await (await item.getType('text/html')).text(), 'text/html');
          doc.querySelectorAll('img[src], source[srcset]').forEach((el) => urls.push(el.getAttribute('src') || el.getAttribute('srcset').split(/[\s,]+/)[0]));
          doc.querySelectorAll('a[href]').forEach((el) => urls.push(el.getAttribute('href')));
        }
        for (const t of ['text/uri-list', 'text/plain']) if (item.types.includes(t)) {
          (await (await item.getType(t)).text()).split(/\s+/).forEach((u) => urls.push(u));
        }
      }
      for (const u of [...new Set(urls)].filter((u) => /^https:\/\/\S+$/.test(u || ''))) {
        if (await probeImage(u)) { delete a.coverPhoto; a.coverURL = u; await saveAlbum(a); toast('Couverture enregistrée'); renderAlbum(id); return; }
        sawLink = true;
      }
      toast(sawLink
        ? "Tu as copié le lien de la page, pas l'image. Touche d'abord l'image pour l'agrandir, puis appuie longuement dessus › « Copier ». Ou « Enregistrer dans Photos » puis « Choisir une image »."
        : "Rien à coller : sur le site, appuie longuement sur l'image puis « Copier »", 7000);
    } catch (err) {
      if (err?.name !== 'NotAllowedError') toast("Impossible de lire le presse-papiers : enregistre l'image puis utilise « Choisir une image »", 4500);
    }
  });
  $('#cover-search')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = 'Recherche en cours…';
    try {
      const current = a.coverPhoto ? [] : [a.coverURL].filter((x) => x && x !== '-');
      const url = await findCover(a, { skip: current });
      if (url) { delete a.coverPhoto; a.coverURL = url; await saveAlbum(a); toast('Couverture trouvée'); }
      else toast(current.length ? "Pas d'autre couverture trouvée" : 'Aucune couverture trouvée : tu peux la prendre en photo', 3500);
    } catch { toast('Pas de connexion : réessaie plus tard'); }
    renderAlbum(id);
  });
  $('#cover-remove')?.addEventListener('click', async () => { delete a.coverPhoto; await saveAlbum(a); renderAlbum(id); });
  $('#toggle-read').addEventListener('click', async () => { a.isRead = !a.isRead; await saveAlbum(a); renderAlbum(id); });
  $('#bought')?.addEventListener('click', async () => { await markBought(a); renderAlbum(id); });
}

async function markBought(a) {
  a.isOwned = true; a.addedAt = new Date().toISOString();
  await saveAlbum(a);
  toast('Ajouté à la collection 🎉');
}

function renderEditor(id, preset) {
  const isNew = !id;
  const a = isNew ? newAlbum(preset) : { ...albumById(id) };
  if (!isNew && !a.id) { location.hash = '#/albums'; return; }
  setChrome(isNew ? 'Nouvel album' : 'Modifier', { back: true });
  const seriesNames = [...S.series.keys()].sort((x, y) => fold(x).localeCompare(fold(y)));
  const txt = (name, label, extra = '') => `<label><span>${label}</span><input name="${name}" value="${esc(a[name] ?? '')}" ${extra}></label>`;
  const chk = (name, label) => `<label class="check"><span>${label}</span><input type="checkbox" name="${name}"${a[name] ? ' checked' : ''}></label>`;
  view().innerHTML = `
    ${preset?._notice || ''}
    <form class="edit" id="aform">
      ${preset?.coverURL ? `<div style="text-align:center;margin-bottom:10px">${coverHTML(a, true)}</div>` : ''}
      <div class="list">
        ${txt('seriesName', 'Série', 'list="series-list" required')}
        <datalist id="series-list">${seriesNames.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
        <div class="grid2">${txt('tome', 'Tome', 'inputmode="numeric"')}${txt('ean', 'ISBN / EAN', 'inputmode="numeric"')}</div>
        ${txt('title', "Titre de l'album")}
        ${txt('authors', 'Auteurs')}
        <div class="grid2">${txt('publisher', 'Éditeur')}${txt('collectionName', 'Collection')}</div>
        <label><span>Date de parution</span><input type="date" name="publicationDate" value="${esc(a.publicationDate || '')}"></label>
      </div>
      <h3 class="section-title">Mon exemplaire</h3>
      <div class="list">
        ${chk('isOwned', 'Dans ma collection (sinon : souhait)')}
        ${chk('isRead', 'Lu')}${chk('isSigned', 'Dédicacé')}${chk('isFirstEdition', 'Édition originale')}
        ${chk('isLimitedEdition', 'Tirage de tête / limité')}${chk('isDigital', 'Version numérique')}${chk('isForSale', 'À vendre')}
        <label><span>État</span><select name="condition">${CONDITIONS.map((c) => `<option value="${esc(c)}"${c === a.condition ? ' selected' : ''}>${esc(c || 'Non renseigné')}</option>`).join('')}</select></label>
        ${txt('lentTo', 'Prêté à')}
        <div class="grid2">${txt('price', 'Prix éditeur (€)', 'inputmode="decimal"')}${txt('purchasePrice', "Prix d'achat (€)", 'inputmode="decimal"')}</div>
        <div class="grid2">${txt('estimatedValue', 'Cote (€)', 'inputmode="decimal"')}
          <label><span>Ma note</span><select name="rating">${['', 1, 2, 3, 4, 5].map((n) => `<option value="${n}"${String(n) === String(a.rating ?? '') ? ' selected' : ''}>${n ? '★'.repeat(n) : '—'}</option>`).join('')}</select></label></div>
        <label><span>Mon avis</span><textarea name="review" rows="3">${esc(a.review)}</textarea></label>
      </div>
      <button class="btn block" type="submit">Enregistrer</button>
      ${isNew ? '' : '<button class="btn block danger" type="button" id="del">Supprimer cet album</button>'}
    </form>`;
  $('#aform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const g = (n) => f[n].value.trim();
    Object.assign(a, {
      seriesName: g('seriesName'), tome: int(g('tome')), ean: g('ean').replace(/\D/g, ''), title: g('title'), authors: g('authors'),
      publisher: g('publisher'), collectionName: g('collectionName'), publicationDate: g('publicationDate') || null,
      condition: f.condition.value, lentTo: g('lentTo'), price: num(g('price')), purchasePrice: num(g('purchasePrice')),
      estimatedValue: num(g('estimatedValue')), rating: int(f.rating.value), review: f.review.value.trim(),
    });
    ['isOwned', 'isRead', 'isSigned', 'isFirstEdition', 'isLimitedEdition', 'isDigital', 'isForSale'].forEach((k) => (a[k] = f[k].checked));
    ['_notice', 'cover', 'sources'].forEach((k) => delete a[k]);
    const known = [...S.series.keys()].find((n) => fold(n) === fold(a.seriesName)); if (known) a.seriesName = known;
    await saveAlbum(a);
    toast(isNew ? (a.isOwned ? 'Ajouté à la collection' : 'Ajouté aux souhaits') : 'Enregistré');
    location.replace(`#/album/${a.id}`);
  });
  $('#as-wish')?.addEventListener('click', () => { $('#aform').isOwned.checked = false; $('#aform').requestSubmit(); });
  $('#del')?.addEventListener('click', async () => {
    if (!confirm(`Supprimer « ${displayTitle(a)} » ?`)) return;
    await deleteAlbum(a); toast('Album supprimé'); location.replace('#/albums');
  });
}

function renderMissing() {
  setChrome('Manquants', { tab: 'missing' });
  if (!S.albums.length) { view().innerHTML = emptyCollection(); return; }
  const list = seriesList().map((s) => ({ s, miss: missingTomes(s.owned.map((a) => a.tome), knownTotal(s.info)) })).filter((x) => x.miss.length);
  const total = list.reduce((n, x) => n + x.miss.length, 0);
  const scan = S.missingScan;
  const checked = seriesList().filter((x) => x.info.checkedAt).length;
  view().innerHTML = `
    <p class="muted">Trous dans la numérotation de tes séries, et derniers tomes parus que tu n'as pas encore. Les tomes parus sont cherchés sur la BnF, Open Library et Google Books (${checked} série(s) déjà vérifiée(s)).</p>
    <button class="btn block" id="scan-missing"${scan?.running ? ' disabled' : ''}>${scan?.running ? `Recherche… ${scan.done}/${scan.total}` : (names0 => names0 ? `Chercher les derniers tomes parus (${names0} série(s) à vérifier)` : 'Toutes tes séries ont été vérifiées cette semaine')(seriesList().filter((x) => x.owned.length && !x.info.isFinished && !(x.info.checkedAt && Date.now() - new Date(x.info.checkedAt) < 7 * 864e5)).length)}</button>
    ${scan?.error ? `<div class="notice">${esc(scan.error)}</div>` : ''}
    ${list.length ? `<p class="muted">${total} tome(s) manquant(s) dans ${list.length} série(s)</p>
      <div class="list">${list.map(({ s, miss }) => `<a class="row" href="#/series/${encodeURIComponent(s.name)}">${coverHTML(s.owned[0])}
        <div class="main"><div class="t">${esc(s.name)}</div><div class="s">Tome${miss.length > 1 ? 's' : ''} ${esc(compactRanges(miss))}</div></div>
        <div class="end">${s.owned.length}${knownTotal(s.info) ? ' / ' + knownTotal(s.info) : ''}</div></a>`).join('')}</div>`
      : '<div class="empty">Aucun trou dans tes séries 👌</div>'}`;
  $('#scan-missing').addEventListener('click', runMissingScan);
}
async function runMissingScan() {
  // séries non terminées pas vérifiées (avec la BnF) depuis 7 jours, trois à la fois
  const week = Date.now() - 7 * 864e5;
  const names = seriesList().filter((x) => x.owned.length && !x.info.isFinished && !(x.info.checkedAt && new Date(x.info.checkedAt) > week))
    .sort((a, b) => (a.info.checkedAt || '').localeCompare(b.info.checkedAt || '')).map((x) => x.name);
  S.missingScan = { running: true, done: 0, total: names.length, bnfMissing: 0 };
  renderMissing();
  let fails = 0; const queue = [...names];
  const worker = async () => {
    while (queue.length && fails < 6) {
      const name = queue.shift();
      try { await refreshSeriesVolumes(name); fails = 0; if (S.seriesHits.get(name)?.bnfMissing) S.missingScan.bnfMissing++; } catch { fails++; }
      S.missingScan.done++;
      if (location.hash === '#/missing') { const b = $('#scan-missing'); if (b) b.textContent = `Recherche… ${S.missingScan.done}/${S.missingScan.total}`; }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (fails >= 6) S.missingScan.error = 'Les catalogues en ligne ne répondent plus (hors ligne ou quota atteint). Réessaie plus tard : la recherche reprendra là où elle s\'est arrêtée.';
  else if (S.missingScan.bnfMissing) S.missingScan.error = `La BnF n'a pas répondu pour ${S.missingScan.bnfMissing} série(s). Relance la recherche plus tard pour les compléter.`;
  S.missingScan.running = false;
  if (location.hash === '#/missing') renderMissing();
}
function compactRanges(nums) {
  const out = []; let i = 0;
  while (i < nums.length) { let j = i; while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++; out.push(j > i + 1 ? `${nums[i]} à ${nums[j]}` : j === i + 1 ? `${nums[i]}, ${nums[j]}` : `${nums[i]}`); i = j + 1; }
  return out.join(', ');
}

function renderWishes() {
  setChrome('Souhaits', { tab: 'wishes' });
  const wishes = S.albums.filter((a) => !a.isOwned).sort((a, b) => fold(a.seriesName).localeCompare(fold(b.seriesName)) || tomeSort(a, b));
  view().innerHTML = wishes.length ? `<div class="list">${wishes.map((a) => `
      <div class="row">${coverHTML(a)}<a class="main" href="#/album/${a.id}" style="color:inherit;text-decoration:none">
        <div class="t">${esc(displayTitle(a))}</div><div class="s">${esc([a.seriesName, a.tome != null ? 'T' + a.tome : '', a.publicationDate && new Date(a.publicationDate) > new Date() ? 'sort le ' + frDate(a.publicationDate) : ''].filter(Boolean).join(' · '))}</div></a>
        <button class="btn small" data-buy="${a.id}">Acheté</button></div>`).join('')}</div>`
    : `<div class="empty">Ta liste de souhaits est vide.<br>Scanne un album en librairie, ou ajoute une nouveauté depuis l'onglet Sorties.</div>`;
  view().querySelectorAll('[data-buy]').forEach((b) => b.addEventListener('click', async () => { await markBought(albumById(b.dataset.buy)); renderWishes(); }));
}

// ---------- Tomes parus d'une série ----------
const seriesKeyMatch = (title, name) => {
  const t = fold(title).replace(/^(les aventures de|la|le|les|l')\s*/, ''), k = fold(name).replace(/^(les aventures de|la|le|les|l')\s*/, '');
  if (!t.startsWith(k)) return false;
  // « Travis Karmatronics - Tome 3 » n'est pas « Travis » : après le nom, il faut un séparateur ou un numéro de tome
  return /^(\s*$|\s*[-–,.:(;/]|\s+(tome|t\.?\s*\d|vol|n°|\d))/.test(t.slice(k.length));
};
function volumeFrom(title, name) {
  if (!seriesKeyMatch(title, name)) return null;
  const m = splitSeries({ title, seriesName: '', tome: null });
  if (m.tome == null || m.tome < 1 || m.tome > 300) return null;
  return { tome: m.tome, title: m.title };
}
// Tomes d'une série à la BnF : zone 461 (série $t, numéro $v), 225 en secours.
// Le nom de la série chez la BnF peut différer du tien (« Complots » / « Complot ») : on le lit d'abord
// dans les notices de deux de tes albums (par ISBN), puis on cherche sous les deux noms.
async function bnfVolumes(name) {
  const norm = (x) => fold(x).replace(/[^a-z0-9]+/g, ' ').trim().replace(/^(les aventures de |le |la |les |l )/, '');
  const names = new Map([[norm(name), name]]);
  const eans = S.albums.filter((a) => a.seriesName === name && /^\d{13}$/.test(a.ean || '')).map((a) => a.ean).slice(0, 2);
  const byISBN = (e) => bnfQuery(`bib.isbn adj "${e}"`, 3).then((r) => r.records[0] || null);
  const mine = await Promise.all(eans.map((e) => byISBN(e).catch(() => byISBN(e)).catch(() => null)));
  for (const rec of mine.filter(Boolean)) {
    for (const sr of rec.series) if (sr.v != null && !names.has(norm(sr.name))) names.set(norm(sr.name), sr.name);
  }
  const keys = new Set(names.keys());
  const search = async (label) => {
    const query = `bib.title all "${label}" and bib.doctype any "a"`;
    // la BnF met souvent 10 à 20 secondes à répondre : délai large et un second essai
    const page = (start) => bnfQuery(query, 200, start).catch(() => new Promise((r) => setTimeout(r, 1500)).then(() => bnfQuery(query, 200, start)));
    const first = await page(1);
    const starts = []; for (let st = 201; st <= Math.min(first.total, 1000); st += 200) starts.push(st);
    return [first, ...(await Promise.all(starts.map((st) => page(st).catch(() => null)))).filter(Boolean)].flatMap((pg) => pg.records);
  };
  const labels = [...names.values()].slice(0, 3);
  const results = await Promise.all(labels.map((l, k) => (k === 0 ? search(l) : search(l).catch(() => []))));
  const out = []; const seen = new Set();
  for (const rec of results.flat()) {
    const ser = rec.series.find((x) => x.v != null && x.v >= 1 && keys.has(norm(x.name)));
    if (!ser) continue;
    const sig = rec.isbn || rec.ark; if (sig && seen.has(sig)) continue; if (sig) seen.add(sig);
    out.push({ tome: ser.v, title: rec.title, isbn: /^\d{13}$/.test(rec.isbn) ? rec.isbn : '', date: rec.date,
      publisher: rec.publisher, authors: rec.authors, cover: rec.cover, source: 'BnF' });
  }
  // plusieurs éditions d'un même tome : on garde la plus récente
  out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return out;
}
async function openLibraryVolumes(name) {
  const j = await fetchJSON(`https://openlibrary.org/search.json?title=${encodeURIComponent(name)}&fields=title,isbn,first_publish_year,publisher,author_name&limit=100`, 10000);
  return (j.docs || []).map((d) => {
    const v = volumeFrom(d.title || '', name); if (!v) return null;
    const isbns = (d.isbn || []).map(ISBN.to13).filter((x) => /^97[89]\d{10}$/.test(x));
    return { ...v, isbn: isbns.find((x) => /^97[89]2/.test(x)) || isbns[0] || '', date: d.first_publish_year ? `${d.first_publish_year}-01-01` : null,
      publisher: (d.publisher || [])[0] || '', authors: (d.author_name || []).join(', '), cover: '', source: 'Open Library' };
  }).filter(Boolean);
}
async function googleVolumes(name) {
  const q = encodeURIComponent(`intitle:"${name}"`);
  const pages = await Promise.all([0, 40].map((start) =>
    fetchJSON(`https://www.googleapis.com/books/v1/volumes?q=${q}&langRestrict=fr&maxResults=40&startIndex=${start}&printType=books`).catch(() => null)));
  if (pages.every((x) => x === null)) throw new Error('Google Books ne répond pas');
  return pages.filter(Boolean).flatMap((j) => j.items || []).map((it) => {
    const x = it.volumeInfo || {};
    const v = volumeFrom([x.title, x.subtitle].filter(Boolean).join(' - '), name) || volumeFrom(x.title || '', name); if (!v) return null;
    return { ...v, isbn: (x.industryIdentifiers || []).find((i) => i.type === 'ISBN_13')?.identifier || '', date: normalizeDate(x.publishedDate),
      publisher: x.publisher || '', authors: (x.authors || []).join(', '), cover: (x.imageLinks?.thumbnail || '').replace('http://', 'https://').replace('&edge=curl', ''), source: 'Google Books' };
  }).filter(Boolean);
}
// Un résultat par numéro de tome, en complétant les champs d'une source par les autres.
async function findSeriesVolumes(name) {
  const res = await Promise.all([bnfVolumes, openLibraryVolumes, googleVolumes].map((f) => f(name).catch(() => null)));
  if (res.every((r) => r === null)) throw new Error('Aucune source ne répond');
  const answered = ['BnF', 'Open Library', 'Google Books'].filter((_, i) => res[i] !== null);
  // éditions de l'éditeur de ta série en premier
  const mainPub = fold(S.albums.find((a) => a.seriesName === name && a.publisher)?.publisher || '');
  const all = res.flat().filter(Boolean);
  if (mainPub) all.sort((a, b) => (fold(b.publisher).includes(mainPub) ? 1 : 0) - (fold(a.publisher).includes(mainPub) ? 1 : 0));
  // On écarte les homonymes (autre série, atlas, roman…) : il faut le même éditeur ou un auteur en commun avec tes albums.
  const mine = S.albums.filter((a) => a.seriesName === name);
  const pubs = [...new Set(mine.map((a) => fold(a.publisher)).filter((x) => x.length >= 3))];
  const names = [...new Set(mine.flatMap((a) => a.authors.split(',')).map((x) => fold(x).split(/\s+/).pop()).filter((x) => x && x.length >= 3))];
  const related = (v) => {
    const vp = fold(v.publisher), va = fold(v.authors);
    return (vp && pubs.some((p) => vp.includes(p) || p.includes(vp))) || (va && names.some((n) => va.includes(n)));
  };
  let kept = pubs.length || names.length ? all.filter(related) : all;
  // la BnF fait foi : un tome trouvé seulement ailleurs, au-delà du dernier tome BnF (+1 pour une sortie toute récente), est écarté
  const bnfMax = Math.max(0, ...kept.filter((v) => v.source === 'BnF').map((v) => v.tome));
  if (bnfMax) kept = kept.filter((v) => v.source === 'BnF' || v.tome <= bnfMax + 1);
  // pour un même tome, l'album simple passe avant une intégrale ou un coffret
  const bundle = (v) => /int[eé]grale|cycle|coffret|tomes?\s*\d+\s*(à|a|-|et)\s*\d+/i.test(v.title || '') ? 1 : 0;
  kept.sort((a, b) => bundle(a) - bundle(b));
  const byTome = new Map();
  for (const v of kept) {
    const cur = byTome.get(v.tome);
    if (!cur) { byTome.set(v.tome, { ...v, sources: [v.source] }); continue; }
    for (const k of ['isbn', 'title', 'date', 'publisher', 'authors', 'cover']) if (!cur[k] && v[k]) cur[k] = v[k];
    if (!cur.sources.includes(v.source)) cur.sources.push(v.source);
  }
  return { items: [...byTome.values()].sort((a, b) => a.tome - b.tome), answered };
}
async function refreshSeriesVolumes(name) {
  const { items, answered } = await findSeriesVolumes(name);
  const info = seriesOf(name);
  // albums de la série sans numéro de tome : on le reprend du catalogue d'après l'ISBN
  const fix = S.albums.filter((x) => x.seriesName === name && x.tome == null && x.ean)
    .map((x) => [x, items.find((v) => v.isbn === x.ean)]).filter(([, v]) => v);
  for (const [x, v] of fix) { x.tome = v.tome; if (!x.title) x.title = v.title; }
  if (fix.length) await DB.put('albums', fix.map(([x]) => x));
  const top = items.length ? Math.max(...items.map((v) => v.tome)) : 0;
  // une réponse BnF vide alors qu'on avait déjà trouvé des tomes est sans doute un raté : on ne l'écrase pas
  const bnfOK = answered.includes('BnF') && (items.some((v) => v.sources?.includes('BnF')) || !(info.volumes || []).some((v) => v.sources?.includes('BnF')));
  if (bnfOK) {
    // la BnF a répondu : résultat fiable, on le garde pour 7 jours
    info.lastKnownTome = top || null;
    info.checkedAt = new Date().toISOString();
    info.volumes = items; info.answered = answered;
  } else {
    // sans la BnF, le résultat est incomplet : on ne fait jamais baisser le dernier tome connu
    info.lastKnownTome = Math.max(info.lastKnownTome || 0, top) || null;
    if (!info.volumes) { info.volumes = items; info.answered = answered; }
  }
  await saveSeries(info);
  const kept = bnfOK ? items : mergeVolumes(info.volumes || [], items);
  S.seriesHits.set(name, { items: kept, answered, bnfMissing: !bnfOK });
  return kept;
}
function mergeVolumes(a, b) {
  const m = new Map(a.map((v) => [v.tome, v]));
  b.forEach((v) => { if (!m.has(v.tome)) m.set(v.tome, v); });
  return [...m.values()].sort((x, y) => x.tome - y.tome);
}

async function searchReleases(seriesName) {
  const q = encodeURIComponent(`intitle:"${seriesName}"`);
  const j = await fetchJSON(`https://www.googleapis.com/books/v1/volumes?q=${q}&orderBy=newest&langRestrict=fr&maxResults=15&printType=books`);
  const key = fold(seriesName);
  return (j.items || []).map((it) => {
    const v = it.volumeInfo || {};
    const title = [v.title, v.subtitle].filter(Boolean).join(' - ');
    const isbn = (v.industryIdentifiers || []).find((x) => x.type === 'ISBN_13')?.identifier;
    if (!isbn || !fold(title).includes(key)) return null;
    return { isbn, seriesName, title, date: normalizeDate(v.publishedDate), publisher: v.publisher || '', authors: (v.authors || []).join(', '),
      cover: (v.imageLinks?.thumbnail || '').replace('http://', 'https://') };
  }).filter(Boolean);
}

function renderReleases() {
  setChrome('Sorties', { tab: 'releases' });
  if (!S.albums.length) { view().innerHTML = emptyCollection(); return; }
  const upcoming = S.albums.filter((a) => !a.isOwned && a.publicationDate && new Date(a.publicationDate) >= new Date(Date.now() - 864e5));
  const r = S.releases;
  const candidates = (r?.items || []).filter((c) => !albumByEAN(c.isbn));
  view().innerHTML = `
    ${upcoming.length ? `<h3 class="section-title">À paraître (souhaits)</h3><div class="list">${upcoming.sort((a, b) => a.publicationDate.localeCompare(b.publicationDate)).map(albumRow).join('')}</div>` : ''}
    <h3 class="section-title">Nouveautés de tes séries en cours</h3>
    <p class="muted">Cherche sur Google Books les albums récents (un an) de tes séries non terminées que tu n'as pas encore.</p>
    <button class="btn block" id="go"${r?.running ? ' disabled' : ''}>${r?.running ? `Recherche… ${r.done}/${r.total}` : r ? 'Relancer la recherche' : 'Chercher les nouveautés'}</button>
    ${r?.error ? `<div class="notice">${esc(r.error)}</div>` : ''}
    ${r && !r.running && !candidates.length && !r.error ? '<div class="empty">Rien de nouveau trouvé.</div>' : ''}
    ${candidates.length ? `<div class="list" style="margin-top:12px">${candidates.map((c, i) => `
      <div class="row">${c.cover ? `<img class="cover" loading="lazy" alt="" src="${esc(c.cover)}">` : '<div class="cover ph"></div>'}
        <div class="main"><div class="t">${esc(c.title)}</div><div class="s">${esc([c.seriesName, frDate(c.date), c.publisher].filter(Boolean).join(' · '))}</div></div>
        <button class="btn small" data-wish="${i}">+ Souhait</button></div>`).join('')}</div>` : ''}`;
  $('#go').addEventListener('click', runReleaseSearch);
  view().querySelectorAll('[data-wish]').forEach((b) => b.addEventListener('click', async () => {
    const c = candidates[+b.dataset.wish];
    const m = splitSeries({ title: c.title, seriesName: '', tome: null });
    await saveAlbum(newAlbum({ seriesName: c.seriesName, tome: m.tome, title: m.seriesName ? m.title : c.title, ean: c.isbn,
      publisher: c.publisher, authors: c.authors, publicationDate: c.date, isOwned: false, coverURL: c.cover }));
    toast('Ajouté aux souhaits'); renderReleases();
  }));
}

async function runReleaseSearch() {
  const series = seriesList().filter((s) => s.owned.length && !s.info.isFinished).map((s) => s.name);
  const since = new Date(); since.setFullYear(since.getFullYear() - 1);
  S.releases = { running: true, done: 0, total: series.length, items: [], error: '' };
  renderReleases();
  let fails = 0;
  for (const name of series) {
    try {
      const found = await searchReleases(name);
      S.releases.items.push(...found.filter((c) => c.date && new Date(c.date) >= since));
    } catch { fails++; if (fails >= 5 && fails === S.releases.done + 1) { S.releases.error = 'Google Books ne répond pas pour le moment (quota atteint ?). Réessaie plus tard.'; break; } }
    S.releases.done++;
    if (location.hash === '#/releases') { const b = $('#go'); if (b) b.textContent = `Recherche… ${S.releases.done}/${S.releases.total}`; }
    await new Promise((r) => setTimeout(r, 300));
  }
  const seen = new Set();
  S.releases.items = S.releases.items.filter((c) => !seen.has(c.isbn) && seen.add(c.isbn)).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  S.releases.running = false;
  if (location.hash === '#/releases') renderReleases();
}

function bars(entries, max = 10) {
  entries = entries.sort((a, b) => b[1] - a[1]).slice(0, max);
  const top = Math.max(1, ...entries.map((e) => e[1]));
  return `<div class="bars">${entries.map(([k, n]) => `<div class="bar"><div class="lbl">${esc(k)}</div><div class="track"><div class="fill" style="width:${(n / top) * 100}%"></div></div><div class="n">${n}</div></div>`).join('')}</div>`;
}
function countBy(arr, f) { const m = new Map(); arr.forEach((x) => { const k = f(x); if (k) m.set(k, (m.get(k) || 0) + 1); }); return [...m.entries()]; }

function renderStats() {
  setChrome('Stats', { tab: 'stats' });
  const owned = S.albums.filter((a) => a.isOwned);
  if (!owned.length) { view().innerHTML = emptyCollection(); return; }
  const series = new Set(owned.map((a) => a.seriesName));
  const authors = new Set(owned.flatMap((a) => a.authors.split(',').map((x) => x.trim()).filter(Boolean)));
  const read = owned.filter((a) => a.isRead).length;
  const value = owned.reduce((n, a) => n + (a.estimatedValue ?? a.purchasePrice ?? a.price ?? 0), 0);
  const decades = countBy(owned, (a) => (a.publicationDate ? `${year(a.publicationDate).slice(0, 3)}0s` : '')).sort((a, b) => a[0].localeCompare(b[0]));
  const top = Math.max(1, ...decades.map((d) => d[1]));
  view().innerHTML = `
    <div class="stat-cards">
      <div class="stat"><b>${owned.length}</b><span>albums</span></div>
      <div class="stat"><b>${series.size}</b><span>séries</span></div>
      <div class="stat"><b>${authors.size}</b><span>auteurs</span></div>
      <div class="stat"><b>${Math.round((read / owned.length) * 100)} %</b><span>lus (${read})</span></div>
      <div class="stat"><b>${euro(Math.round(value))}</b><span>valeur (cote, sinon prix)</span></div>
      <div class="stat"><b>${S.albums.length - owned.length}</b><span>souhaits</span></div>
    </div>
    <h3 class="section-title">Par catégorie</h3>${bars(countBy(owned, (a) => seriesOf(a.seriesName).category))}
    <h3 class="section-title">Éditeurs les plus présents</h3>${bars(countBy(owned, (a) => a.publisher))}
    <h3 class="section-title">Par décennie de parution</h3>
    <div class="bars">${decades.map(([k, n]) => `<div class="bar"><div class="lbl">${esc(k)}</div><div class="track"><div class="fill" style="width:${(n / top) * 100}%"></div></div><div class="n">${n}</div></div>`).join('')}</div>`;
}

async function renderSettings() {
  setChrome('Réglages', { back: true });
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  view().innerHTML = `
    ${standalone ? '' : `<div class="notice"><b>Installe l'app sur l'écran d'accueil</b> : bouton Partager de Safari › « Sur l'écran d'accueil ». Safari peut effacer les données d'un site ouvert dans un onglet et pas utilisé depuis quelques semaines, mais pas celles d'une app installée.</div>`}
    <div class="notice ok">Ta collection est enregistrée sur cet appareil (${S.albums.length} albums)${persisted ? ', en stockage protégé' : ''}. Pour la partager entre tes appareils, sauvegarde-la dans iCloud Drive puis importe le fichier sur l'autre appareil.</div>
    <h3 class="section-title">Où en est cet appareil</h3>
    <div class="list kv">
      <div>Dernière modification</div><div>${esc(frDateTime(Number(localStorage.getItem('lastChange') || 0) || null) || '—')}</div>
      <div>Dernière sauvegarde</div><div>${esc(frDateTime(lastBackup() || null) || '—')}</div>
      <div>Dernier import</div><div>${(() => { const li = JSON.parse(localStorage.getItem('lastImport') || 'null'); return li ? esc(`fichier du ${frDateTime(li.savedAt) || '?'}${li.device ? ` (${li.device})` : ''}, importé le ${frDateTime(li.at)}`) : '—'; })()}</div>
      <div>Version de l'app</div><div>${APP_VERSION} <button class="btn small secondary" id="check-update">Vérifier</button></div>
    </div>
    <h3 class="section-title">Importer</h3>
    <div class="list" style="padding:12px">
      <p style="margin-top:0">Choisis ton export Bubble (bubblebd.com › Paramètres de la collection › Exporter ma collection) ou une sauvegarde de cette app (fichier .json, ou .csv pour les anciennes). Tu peux réimporter sans créer de doublons.</p>
      <label class="btn block" for="file">Choisir un fichier</label>
      <input type="file" id="file" accept=".csv,.json,text/csv,text/plain,application/json" hidden>
      <p id="import-result" class="muted"></p>
    </div>
    <h3 class="section-title">Sauvegarde iCloud Drive</h3>
    <div class="list" style="padding:12px">
      <p style="margin-top:0">${lastBackup() ? `Dernière sauvegarde : ${esc(frDate(new Date(lastBackup())))}.` : 'Aucune sauvegarde pour le moment.'}
        Dans la feuille de partage, choisis <b>Enregistrer dans Fichiers</b> › <b>iCloud Drive</b>, puis <b>Remplacer</b> s'il y a déjà une sauvegarde.
        La sauvegarde crée deux fichiers : <b>.json</b>, toute ta collection y compris les couvertures que tu as ajoutées toi-même, et <b>.csv</b>, au format Bubble (sans images).
        Pour restaurer, importe ce fichier ci-dessus.</p>
      <button class="btn block" id="backup-now">Sauvegarder dans iCloud Drive</button>
      <button class="btn block secondary" id="export-csv">Exporter au format CSV (Bubble, sans images)</button>
    </div>
    <h3 class="section-title">Couvertures</h3>
    <div class="list" style="padding:12px">
      <p style="margin-top:0" class="muted">Les couvertures viennent d'Open Library ou de Google Books et sont gardées en cache pour l'affichage hors ligne.</p>
      <button class="btn block secondary" id="retry-covers">Rechercher à nouveau les couvertures manquantes</button>
    </div>
    <h3 class="section-title">Zone dangereuse</h3>
    <div class="list" style="padding:12px"><button class="btn block danger" id="wipe">Effacer toute la collection de cet appareil</button></div>
    <p class="muted" style="text-align:center;margin-top:20px">Ma BDthèque · version ${APP_VERSION}</p>`;
  $('#file').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    $('#import-result').textContent = 'Import en cours…';
    try {
      const text = await file.text();
      const json = /^\s*\{/.test(text) ? JSON.parse(text) : null;
      if (json?.savedAt) {
        const local = Number(localStorage.getItem('lastChange') || 0);
        const saved = new Date(json.savedAt).getTime();
        $('#import-result').textContent = `Sauvegarde du ${frDateTime(json.savedAt)}${json.device ? ` (faite sur ${json.device})` : ''}…`;
        if (local > saved && !confirm(`Ce fichier date du ${frDateTime(json.savedAt)}, mais cet appareil a été modifié après (le ${frDateTime(local)}).\n\nImporter quand même ? Les albums modifiés ici plus récemment seront gardés.`)) {
          $('#import-result').textContent = 'Import annulé.'; e.target.value = ''; return;
        }
      }
      const s = json ? await importBackup(json) : await importCSV(text);
      $('#import-result').textContent = `${s.created} album(s) ajouté(s)${s.updated ? `, ${s.updated} mis à jour` : ''}${s.wish ? `, dont ${s.wish} en souhaits` : ''}, ${s.series} nouvelle(s) série(s)${s.photos ? `, ${s.photos} image(s) de couverture` : ''}${s.keptLocal ? `. ${s.keptLocal} album(s) plus récent(s) sur cet appareil gardé(s)` : ''}.${json?.savedAt ? ` Fichier du ${frDateTime(json.savedAt)}${json.device ? `, fait sur ${json.device}` : ''}.` : ''}`;
      navigator.storage?.persist?.();
      const msg = $('#import-result').textContent; await renderSettings(); $('#import-result').textContent = msg;
    } catch (err) { $('#import-result').textContent = err.message; }
    e.target.value = '';
  });
  wireBackup(renderSettings);
  $('#check-update').addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = '…';
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      await reg?.update();
      if (reg?.installing || reg?.waiting) { toast('Nouvelle version trouvée : installation…'); return; } // l'app se recharge toute seule
      toast(`Tu as la dernière version (${APP_VERSION})`);
    } catch { toast('Vérification impossible (hors ligne ?)'); }
    b.disabled = false; b.textContent = 'Vérifier';
  });
  $('#export-csv').addEventListener('click', async () => {
    const name = `ma-bdtheque-${new Date().toISOString().slice(0, 10)}.csv`;
    const file = new File(['\uFEFF' + exportCSV()], name, { type: 'text/csv' });
    if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch { /* annulé */ } return; }
    const url = URL.createObjectURL(file); const link = document.createElement('a');
    link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  });
  $('#retry-covers').addEventListener('click', async () => {
    const list = S.albums.filter((a) => a.coverURL === '-'); list.forEach((a) => { a.coverURL = ''; coverStage.delete(a.id); });
    await DB.put('albums', list); toast(`${list.length} couverture(s) à rechercher en parcourant la collection`);
  });
  $('#wipe').addEventListener('click', async () => {
    if (!confirm('Effacer toute la collection de cet appareil ? Exporte un CSV avant si tu veux la garder.')) return;
    await DB.clear(); S.albums = []; S.series = new Map(); toast('Collection effacée'); location.hash = '#/albums';
  });
}

// ---------- Scan ----------
const Scanner = {
  // Lecture avec zxing-cpp (WebAssembly) : beaucoup plus fiable que l'ancienne version JavaScript sur les EAN-13.
  stream: null, timer: null, busy: false, ready: null,
  formats: ['EAN13', 'EAN8', 'UPCA'],
  prepare() {
    if (!this.ready) {
      if (!window.ZXingWASM) return (this.ready = Promise.reject(new Error('lecteur absent')));
      ZXingWASM.prepareZXingModule({ overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? new URL('vendor/' + path, location.href).href : prefix + path) }, fireImmediately: true });
      this.ready = Promise.resolve();
    }
    return this.ready;
  },
  async read(source, tryHarder = true) {
    await this.prepare();
    const res = await ZXingWASM.readBarcodes(source, { formats: this.formats, tryHarder, tryRotate: true, maxNumberOfSymbols: 1 });
    return res.find((r) => r.isValid)?.text || null;
  },
  async open() {
    $('#scanner').hidden = false; $('#scan-msg').textContent = "Vise le code-barres au dos de l'album, à 10-15 cm"; $('#manual-isbn').value = '';
    this.busy = false;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    } catch (err) {
      $('#scan-msg').textContent = err?.name === 'NotAllowedError'
        ? 'Accès à la caméra refusé. Autorise-le dans Réglages › Safari › Caméra, ou prends le code en photo.'
        : 'Caméra indisponible : prends le code en photo ou tape le numéro.';
      return;
    }
    const track = this.stream.getVideoTracks()[0];
    try { // mise au point continue et léger zoom quand l'appareil le permet (aide les iPhone qui font mal le point de près)
      const caps = track.getCapabilities?.() || {};
      const adv = {};
      if (caps.focusMode?.includes('continuous')) adv.focusMode = 'continuous';
      if (caps.zoom && caps.zoom.max >= 1.5) adv.zoom = Math.min(2, caps.zoom.max);
      if (Object.keys(adv).length) await track.applyConstraints({ advanced: [adv] });
    } catch { /* pas grave */ }
    const video = $('#scan-video');
    video.srcObject = this.stream;
    try { await video.play(); } catch { /* lecture auto bloquée : l'image arrive quand même */ }
    try { await this.prepare(); } catch { $('#scan-msg').textContent = 'Lecteur de code-barres indisponible : tape le numéro.'; return; }
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let n = 0;
    const tick = async () => {
      if (!this.stream || this.busy) return;
      const w = video.videoWidth, h = video.videoHeight;
      if (w && h) {
        // une image sur deux : la bande centrale (là où est le cadre), sinon l'image entière
        const band = n++ % 2 === 0;
        const sy = band ? Math.round(h * 0.25) : 0, sh = band ? Math.round(h * 0.5) : h;
        const scale = Math.min(1, 1280 / w);
        canvas.width = Math.round(w * scale); canvas.height = Math.round(sh * scale);
        ctx.drawImage(video, 0, sy, w, sh, 0, 0, canvas.width, canvas.height);
        try {
          const text = await this.read(ctx.getImageData(0, 0, canvas.width, canvas.height), false);
          if (text && !this.busy) { this.found(text); return; }
        } catch { /* image suivante */ }
      }
      this.timer = setTimeout(tick, 120);
    };
    tick();
  },
  async fromPhoto(file) {
    $('#scan-msg').textContent = 'Lecture de la photo…';
    try {
      const text = await this.read(file, true);
      if (text) { this.found(text); return; }
      $('#scan-msg').textContent = "Pas de code-barres lisible sur la photo. Réessaie de plus près, bien à plat, ou tape le numéro.";
    } catch { $('#scan-msg').textContent = 'Impossible de lire la photo. Tape le numéro.'; }
  },
  close() {
    clearTimeout(this.timer); this.timer = null;
    this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null;
    $('#scan-video').srcObject = null;
    $('#scanner').hidden = true;
  },
  found(code) {
    code = ISBN.to13(code);
    if (!ISBN.validEAN13(code)) { $('#scan-msg').textContent = 'Code non reconnu, réessaie.'; return; }
    this.busy = true; navigator.vibrate?.(60);
    this.close();
    handleISBN(code);
  },
};

async function handleISBN(isbn) {
  const existing = albumByEAN(isbn) || albumByEAN(ISBN.to10(isbn) || '-');
  if (existing) {
    toast(existing.isOwned ? '✅ Déjà dans ta collection' : '⭐ Déjà dans tes souhaits', 3500);
    location.hash = `#/album/${existing.id}`;
    return;
  }
  setChrome('Recherche…', { back: true });
  view().innerHTML = `<div class="empty">Recherche de la fiche de ${esc(isbn)}…</div>`;
  const m = await lookup(isbn);
  const series = m && seriesList().find((s) => s.name === m.seriesName);
  let notice;
  if (!m) notice = `<div class="notice">Aucune fiche trouvée pour ${esc(isbn)}. Tu peux la remplir à la main.</div>`;
  else if (series) {
    const have = series.owned.some((a) => a.tome != null && a.tome === m.tome);
    notice = `<div class="notice${have ? '' : ' ok'}">Nouvel album d'une série que tu as déjà (${series.owned.length} album(s))${have ? ` — attention, tu as déjà un tome ${m.tome} (autre édition ?)` : ''}.</div>`;
  } else notice = `<div class="notice ok">Pas encore dans ta collection. Fiche trouvée (${esc(m.sources.join(', '))}) : vérifie-la puis enregistre.</div>`;
  S.pendingPreset = { ...(m || { ean: isbn }), coverURL: m?.cover || '', _notice: notice + `
    <div class="actions"><button class="btn secondary" id="as-wish" type="button">Mettre en souhait</button></div>` };
  if (location.hash === '#/new') route(); else location.hash = '#/new';
}

// ---------- Routeur ----------
function route() {
  if (!S.ready) return;
  const [, page, arg] = (location.hash || '#/albums').split('/');
  const a = arg && decodeURIComponent(arg);
  view().scrollTop = 0;
  switch (page) {
    case 'series': return renderSeries(a);
    case 'album': return renderAlbum(a);
    case 'edit': return renderEditor(a);
    case 'new': { const p = S.pendingPreset; S.pendingPreset = null; return renderEditor(null, p || (a ? { seriesName: a } : {})); }
    case 'missing': return renderMissing();
    case 'releases': return renderReleases();
    case 'wishes': return renderWishes();
    case 'stats': return renderStats();
    case 'settings': return renderSettings();
    default: return renderAlbums();
  }
}

async function start() {
  await DB.open();
  S.albums = await DB.all('albums');
  (await DB.all('series')).forEach((s) => S.series.set(s.name, s));
  S.albums.forEach((a) => seriesOf(a.seriesName));
  if (!localStorage.getItem('coversV2')) { // nouvelle source (Amazon) : on réessaie les couvertures introuvables
    const reset = S.albums.filter((x) => x.coverURL === '-'); reset.forEach((x) => (x.coverURL = ''));
    if (reset.length) await DB.put('albums', reset);
    localStorage.setItem('coversV2', '1');
  }
  if (!localStorage.getItem('volumesV2')) { // ancien filtre trop large : on oublie les derniers tomes trouvés, à rechercher de nouveau
    const all = [...S.series.values()].filter((x) => x.lastKnownTome || x.checkedAt);
    all.forEach((x) => { delete x.lastKnownTome; delete x.checkedAt; });
    if (all.length) await DB.put('series', all);
    localStorage.setItem('volumesV2', '1');
  }
  if (!localStorage.getItem('volumesV3')) { // vérifications faites sans la BnF : à refaire
    const redo = [...S.series.values()].filter((x) => x.checkedAt && !x.volumes);
    redo.forEach((x) => delete x.checkedAt);
    if (redo.length) await DB.put('series', redo);
    localStorage.setItem('volumesV3', '1');
  }
  S.ready = true;
  route();
  if (S.albums.length) navigator.storage?.persist?.();
}

window.addEventListener('hashchange', route);
// Saisie : on masque la barre d'onglets et le bouton de scan, et on garde le champ visible au-dessus du clavier.
const isField = (el) => el && el.matches?.('input:not([type=checkbox]):not([type=file]), textarea, select');
document.addEventListener('focusin', (e) => {
  if (!isField(e.target) || e.target.closest('#scanner')) return;
  document.body.classList.add('typing');
  setTimeout(() => e.target.scrollIntoView({ block: 'center', behavior: 'smooth' }), 350);
});
document.addEventListener('focusout', () => setTimeout(() => { if (!isField(document.activeElement)) document.body.classList.remove('typing'); }, 100));
$('#back').addEventListener('click', () => (history.length > 1 ? history.back() : (location.hash = '#/albums')));
$('#settings-btn').addEventListener('click', () => (location.hash = '#/settings'));
$('#scan-fab').addEventListener('click', () => Scanner.open());
$('#scan-close').addEventListener('click', () => Scanner.close());
$('#scan-photo').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) Scanner.fromPhoto(f); });
$('#manual-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = ISBN.to13($('#manual-isbn').value);
  if (!ISBN.validEAN13(v)) { $('#scan-msg').textContent = "Ce numéro n'est pas un ISBN valide."; return; }
  Scanner.close(); handleISBN(v);
});
if ('serviceWorker' in navigator) {
  // Nouvelle version publiée : on recharge l'app automatiquement.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !S.reloading) { S.reloading = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    reg.update();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update(); });
  }).catch(() => {});
}
start().catch((err) => { view().innerHTML = `<div class="notice">Impossible d'ouvrir le stockage local : ${esc(err.message)}</div>`; });
