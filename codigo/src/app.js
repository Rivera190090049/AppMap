import L from 'leaflet';
import { db, uid } from './db.js';
import { loadMapFile, CrsNeeded } from './loaders.js';
import { mapTransform, lonLatToUtm, distance, bearing, parseCrs, fitAffine, applyAffine } from './georef.js';
import * as EX from './export.js';
import { stereonetSvg, KIND_COLORS } from './stereo.js';
import { STRUCT_KINDS, fmtStruct, strikeOf, parseStruct, deviceAxes, planeFromNormal, lineFromAxis, meanVec } from './structs.js';
const { toGPX, shareOrDownload } = EX;
import { makeZip } from './zip.js';

// Exportações com as fotos (nome do arquivo e visada) de cada ponto.
const safeName = n => String(n).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '_');
function withPhotos(points) {
  return points.map(p => {
    const phs = pointPhotos(p.id);
    return { ...p, _fotos: phs.map((ph, i) => `F${i + 1} visada ${fmtAz(ph.azimuth)}`).join('; '),
      _photoFiles: phs.map((ph, i) => ({ ph, file: `files/${safeName(p.name)}_F${i + 1}.jpg`, label: `F${i + 1} · visada ${fmtAz(ph.azimuth)}` })) };
  });
}
const fx = fts => fts.map(f => ({ ...f, _typeLabel: FEATURE_TYPES[f.ftype]?.label || f.ftype, _summary: featureSummary(f), _color: featureStyle(f).color }));
const toShapefile = (pts, T, trs = [], fts = []) => EX.toShapefile(withPhotos(pts), T, trs, fx(fts));
const toGeoJSON = (pts, T, fts = []) => EX.toGeoJSON(withPhotos(pts), T, fx(fts));
const toCSV = (pts, T) => EX.toCSV(withPhotos(pts), T);
const toXLSX = (pts, T) => EX.toXLSX(withPhotos(pts), T);
const toKML = (pts, T, trs = [], fts = []) => EX.toKML(withPhotos(pts), T, trs, fx(fts));
async function toKMZ(pts, T, trs = [], fts = []) {
  const wp = withPhotos(pts);
  const files = [{ name: 'doc.kml', data: EX.toKML(wp, T, trs, fx(fts)) }];
  for (const p of wp) for (const f of p._photoFiles) files.push({ name: f.file, data: new Uint8Array(await (S.settings.photoStamp ? await stampPhoto(f.ph) : f.ph.blob).arrayBuffer()) });
  return makeZip(files, 'application/vnd.google-earth.kmz');
}
const blobToDataUrl = b => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });

// ------------------------------------------------------------------ Estado

const DEFAULT_TEMPLATE = `Código da amostra:
Cor:
Granulação:
Textura / estrutura:
Alteração / intemperismo:
Magnetismo:
Reação com HCl:
Observações:`;

// Tipos de marcador predefinidos (editáveis em Configurações › Tipos de marcador).
// "prefix" entra antes do número no modo dia.ponto: ex. PC2.1 para ponto de controle.
const DEFAULT_TYPES = [
  { id: 'afloramento', label: 'Ponto', color: '#e53935', shape: 'circle', prefix: '' },
  { id: 'controle', label: 'Ponto de controle', color: '#1e88e5', shape: 'square', prefix: 'PC' },
  { id: 'descanso', label: 'Ponto de descanso', color: '#9e9e9e', shape: 'circle', prefix: 'PD' },
  { id: 'amostra', label: 'Amostra', color: '#8e24aa', shape: 'triangle', prefix: 'AM' },
  { id: 'contato', label: 'Contato', color: '#43a047', shape: 'triangle', prefix: 'CT' },
  { id: 'estrutura', label: 'Estrutura', color: '#fb8c00', shape: 'diamond', prefix: 'ES' },
  { id: 'outro', label: 'Outro', color: '#616161', shape: 'star', prefix: 'OU' },
];
const PIN_COLORS = ['#e53935', '#d81b60', '#8e24aa', '#3949ab', '#1e88e5', '#00acc1', '#43a047', '#7cb342', '#fdd835', '#fb8c00', '#6d4c41', '#757575', '#212121', '#ffffff'];
const SHAPES = { circle: 'Círculo', square: 'Quadrado', triangle: 'Triângulo', diamond: 'Losango', star: 'Estrela' };
const TYPES = {};
function rebuildTypes() {
  for (const k of Object.keys(TYPES)) delete TYPES[k];
  for (const t of S.settings.types || DEFAULT_TYPES) TYPES[t.id] = { label: t.label, color: t.color, shape: t.shape, prefix: t.prefix || '' };
}

const OUTCROP_TYPES = ['Lajedo', 'Corte de estrada', 'Blocos rolados', 'Matacões', 'Leito de drenagem', 'Encosta / escarpa', 'Frente de lavra / cava', 'Saprolito', 'Solo'];

const DEFAULT_SETTINGS = {
  template: DEFAULT_TEMPLATE,
  prefix: 'P',
  counter: 1,
  showLabels: true,
  quality: 16000000,
  declination: 0,
  lastMapId: null,
  lastBackup: null,
  defaultType: 'afloramento',
  naming: 'dia',
  coordFmt: 'utm',
  startDate: null,
  showStructs: true,
  compassAlways: true,
  photoStamp: true,
};

const S = {
  settings: { ...DEFAULT_SETTINGS },
  maps: [],
  current: null, // registro do mapa aberto
  tf: null, // transformação do mapa aberto
  overlay: null,
  overlayUrl: null,
  points: [],
  layers: [],
  photos: [],
  tracks: [],
  features: [],
  rec: null,
  libTab: 'maps',
  gps: null,
  heading: null,
  follow: false,
  target: null,
  wakeLock: null,
};

const $ = (sel, el = document) => el.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function saveSettings() { await db.put('settings', S.settings, 'main'); }

// ------------------------------------------------------------------ Mapa (Leaflet)

const lmap = L.map('map', {
  crs: L.CRS.Simple,
  zoomControl: false,
  attributionControl: false,
  zoomSnap: 0.25,
  zoomDelta: 0.5,
  minZoom: -6,
  maxZoom: 4,
  tapHold: true,
  // Zoom (pinça, duplo toque, roda) sempre em torno do centro da tela/mira.
  touchZoom: 'center',
  scrollWheelZoom: 'center',
  doubleClickZoom: 'center',
});
const pointsLayer = L.layerGroup().addTo(lmap);
const gpsLayer = L.layerGroup().addTo(lmap);
const targetLine = L.polyline([], { color: '#ff1744', weight: 3, dashArray: '8 6', interactive: false }).addTo(lmap);

const pix2ll = (px, py) => L.latLng(-py, px);
const ll2pix = ll => [ll.lng, -ll.lat];

function insideMap(px, py, margin = 0) {
  return S.current && px >= -margin && py >= -margin && px <= S.current.w + margin && py <= S.current.h + margin;
}

// ------------------------------------------------------------------ Mapas online (satélite etc.)
// Coordenadas internas = pixels Web Mercator no zoom 0 (0–256), então o zoom do Leaflet = zoom do tile.
const ONLINE_SOURCES = {
  esri: {
    name: 'Satélite (Esri)', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    maxNative: 19, attribution: 'Imagens © Esri, Maxar, Earthstar Geographics e colaboradores',
    labels: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
  },
  topo: { name: 'Topográfico (OpenTopoMap)', url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', maxNative: 17, attribution: '© OpenStreetMap, SRTM · estilo © OpenTopoMap (CC-BY-SA)' },
  osm: { name: 'Ruas (OpenStreetMap)', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxNative: 19, attribution: '© colaboradores do OpenStreetMap' },
};
const WEB_R = 256 / (2 * Math.PI);
function onlineTransform() {
  const toPix = (lon, lat) => {
    const la = Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180;
    return [128 + lon * 256 / 360, 128 - WEB_R * Math.log(Math.tan(Math.PI / 4 + la / 2))];
  };
  const toLonLat = (px, py) => [(px - 128) * 360 / 256, (2 * Math.atan(Math.exp((128 - py) / WEB_R)) - Math.PI / 2) * 180 / Math.PI];
  return {
    toPix, toLonLat, online: true,
    get mPerPx() {
      const [, lat] = toLonLat(0, ll2pix(lmap.getCenter())[1]);
      return 156543.03392 * Math.cos(lat * Math.PI / 180);
    },
  };
}
const tfFor = m => (m.online ? onlineTransform() : mapTransform(m));
let onlineLayers = [];
const attribution = L.control.attribution({ prefix: false, position: 'bottomleft' });

function newOnlineMap() {
  openSheet(`
    <div class="sheet-head"><h2>Novo mapa online</h2><button class="x" data-close>✕</button></div>
    <p class="hint">Carrega a imagem pela internet. As áreas que você olhar ficam guardadas no iPhone e continuam aparecendo sem sinal, nos mesmos zooms que você usou.</p>
    <ul class="menu">
      <li><button data-src="esri-labels">🛰️ Satélite com nomes de lugares</button></li>
      <li><button data-src="esri">🛰️ Satélite</button></li>
      <li><button data-src="topo">⛰️ Topográfico (curvas de nível)</button></li>
      <li><button data-src="osm">🛣️ Ruas</button></li>
    </ul>`);
  $('#sheet').querySelectorAll('[data-src]').forEach(b => (b.onclick = async () => {
    const [src, lab] = b.dataset.src.split('-');
    const rec = {
      id: uid(), online: src, labels: !!lab, name: ONLINE_SOURCES[src].name + (lab ? ' + nomes' : ''),
      w: 256, h: 256, source: 'Online', created: new Date().toISOString(),
    };
    await db.put('maps', rec);
    S.maps.push(rec);
    closeSheet();
    openMap(rec);
  }));
}

function chooseImport() {
  openSheet(`
    <div class="sheet-head"><h2>Adicionar mapa</h2><button class="x" data-close>✕</button></div>
    <ul class="menu">
      <li><button data-a="file">📄 Importar GeoPDF ou GeoTIFF</button></li>
      <li><button data-a="online">🛰️ Mapa online (satélite, topográfico, ruas)</button></li>
    </ul>`);
  $('#sheet').querySelector('[data-a=file]').onclick = () => { closeSheet(); $('#lib-file').click(); };
  $('#sheet').querySelector('[data-a=online]').onclick = newOnlineMap;
}

// ------------------------------------------------------------------ Mapas sobrepostos (ex.: geofísica)

// Imagem posicionada por uma transformação afim (pixel da imagem -> unidades do mapa de fundo).
const AffineImage = L.Layer.extend({
  initialize(url, w, h, aff, opacity) { Object.assign(this, { url, w, h, aff, opacity }); },
  onAdd(map) {
    const img = (this._img = L.DomUtil.create('img', 'leaflet-image-layer leaflet-zoom-hide affine-img'));
    img.src = this.url;
    Object.assign(img.style, { position: 'absolute', left: '0', top: '0', width: this.w + 'px', height: this.h + 'px', transformOrigin: '0 0', opacity: this.opacity });
    map.getPanes().overlayPane.appendChild(img);
    map.on('zoomend viewreset', this._reset, this);
    this._reset();
  },
  onRemove(map) { this._img.remove(); map.off('zoomend viewreset', this._reset, this); },
  setOpacity(o) { this.opacity = o; if (this._img) this._img.style.opacity = o; },
  _reset() {
    const m = this._map;
    const P = (x, y) => m.latLngToLayerPoint(pix2ll(...applyAffine(this.aff, x, y)));
    const tl = P(0, 0), tr = P(this.w, 0), bl = P(0, this.h);
    this._img.style.transform = `matrix(${(tr.x - tl.x) / this.w},${(tr.y - tl.y) / this.w},${(bl.x - tl.x) / this.h},${(bl.y - tl.y) / this.h},${tl.x},${tl.y})`;
  },
});

const overlayLayers = new Map(); // mapId -> { layer, url }
function overlayState(id) {
  S.settings.overlays = S.settings.overlays || {};
  return (S.settings.overlays[id] = S.settings.overlays[id] || { on: false, opacity: 0.6 });
}
function overlayCandidates() { return S.maps.filter(m => !m.online && m.blob && m.id !== S.current?.id); }

function renderOverlays() {
  for (const { layer, url } of overlayLayers.values()) { lmap.removeLayer(layer); URL.revokeObjectURL(url); }
  overlayLayers.clear();
  if (!S.tf || !S.current) return;
  for (const m of overlayCandidates()) {
    const st = overlayState(m.id);
    if (!st.on) continue;
    // Ajusta uma afim por mínimos quadrados numa grade 5x5 (corrige diferenças de projeção).
    const otf = mapTransform(m);
    const src = [], dst = [];
    for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
      const x = m.w * i / 4, y = m.h * j / 4;
      const [lon, lat] = otf.toLonLat(x, y);
      src.push([x, y]); dst.push(S.tf.toPix(lon, lat));
    }
    let aff;
    try { aff = fitAffine(src, dst); } catch { continue; }
    const url = URL.createObjectURL(m.blob);
    const layer = new AffineImage(url, m.w, m.h, aff, st.opacity).addTo(lmap);
    overlayLayers.set(m.id, { layer, url });
  }
}

async function openMap(rec, opts = {}) {
  let prev = null;
  if (opts.keepView && S.tf && S.current) {
    const c = centerLonLat();
    prev = { c, mpsp: S.tf.mPerPx / 2 ** lmap.getZoom() };
  }
  await openBase(rec);
  if (prev && rec && S.tf) {
    const [px, py] = S.tf.toPix(prev.c[0], prev.c[1]);
    if (rec.online || insideMap(px, py)) {
      const mpp = rec.online ? 156543.03392 * Math.cos(prev.c[1] * Math.PI / 180) : S.tf.mPerPx;
      lmap.setView(pix2ll(px, py), Math.log2(mpp / prev.mpsp), { animate: false });
    }
  }
  renderOverlays();
  updateCoordPill(); updateScale();
}

async function openBase(rec) {
  onlineLayers.forEach(l => lmap.removeLayer(l)); onlineLayers = [];
  lmap.removeControl(attribution);
  if (rec?.online) {
    if (S.overlay) { lmap.removeLayer(S.overlay); S.overlay = null; }
    if (S.overlayUrl) { URL.revokeObjectURL(S.overlayUrl); S.overlayUrl = null; }
    S.current = rec;
    S.tf = onlineTransform();
    $('#map-title').textContent = rec.name;
    $('#library').hidden = true;
    const src = ONLINE_SOURCES[rec.online];
    const world = L.latLngBounds(pix2ll(0, 256), pix2ll(256, 0));
    const opts = { tileSize: 256, minZoom: 2, maxZoom: 21, maxNativeZoom: src.maxNative, noWrap: true, bounds: world, crossOrigin: 'anonymous', subdomains: 'abc', attribution: src.attribution, keepBuffer: 4 };
    onlineLayers.push(L.tileLayer(src.url, opts).addTo(lmap));
    if (rec.labels && src.labels) onlineLayers.push(L.tileLayer(src.labels, { ...opts, attribution: '' }).addTo(lmap));
    attribution.addTo(lmap);
    lmap.setMinZoom(2); lmap.setMaxZoom(21);
    lmap.setMaxBounds(world);
    const g = S.gps || S.points[S.points.length - 1];
    if (rec.view) lmap.setView(pix2ll(...S.tf.toPix(rec.view[0], rec.view[1])), rec.view[2]);
    else if (g) lmap.setView(pix2ll(...S.tf.toPix(g.lon, g.lat)), 15);
    else lmap.setView(pix2ll(...S.tf.toPix(-47.9, -15.8)), 4);
    S.settings.lastMapId = rec.id;
    saveSettings();
    renderPoints(); renderTracks(); renderFeatures(); renderGps(); updateScale();
    if (S.measure) setMeasure(false);
    updateCoordPill();
    return;
  }
  if (S.overlay) { lmap.removeLayer(S.overlay); S.overlay = null; }
  if (S.overlayUrl) { URL.revokeObjectURL(S.overlayUrl); S.overlayUrl = null; }
  S.current = rec;
  S.tf = rec ? mapTransform(rec) : null;
  $('#map-title').textContent = rec ? rec.name : 'App Map';
  if (rec) $('#library').hidden = true;
  if (rec) {
    S.overlayUrl = URL.createObjectURL(rec.blob);
    const bounds = L.latLngBounds(pix2ll(0, rec.h), pix2ll(rec.w, 0));
    S.overlay = L.imageOverlay(S.overlayUrl, bounds, { interactive: false }).addTo(lmap);
    const fit = lmap.getBoundsZoom(bounds);
    lmap.setMinZoom(Math.floor(fit) - 1);
    lmap.setMaxZoom(Math.max(3, fit + 6));
    lmap.setMaxBounds(bounds.pad(0.5));
    lmap.fitBounds(bounds);
    S.settings.lastMapId = rec.id;
    saveSettings();
  }
  if (S.draw) endDraw();
  renderPoints();
  renderTracks();
  renderFeatures();
  renderGps();
  updateScale();
  if (S.measure) setMeasure(false);
  updateCoordPill();
}

// ------------------------------------------------------------------ Escala

function niceNumber(x) {
  const p = 10 ** Math.floor(Math.log10(x));
  const f = x / p;
  return (f >= 5 ? 5 : f >= 2 ? 2 : 1) * p;
}
function updateScale() {
  const el = $('#scale');
  if (!S.tf) { el.hidden = true; return; }
  el.hidden = false;
  const mPerScreenPx = S.tf.mPerPx / 2 ** lmap.getZoom();
  const m = niceNumber(mPerScreenPx * 100);
  el.style.width = `${m / mPerScreenPx}px`;
  el.textContent = m >= 1000 ? `${m / 1000} km` : `${m} m`;
}
lmap.on('zoomend', updateScale);
lmap.on('moveend', () => {
  if (!S.current?.online) return;
  updateScale();
  const [lon, lat] = S.tf.toLonLat(...ll2pix(lmap.getCenter()));
  S.current.view = [lon, lat, lmap.getZoom()];
  clearTimeout(lmap._saveView);
  lmap._saveView = setTimeout(() => db.put('maps', S.current), 1500);
});

// ------------------------------------------------------------------ Pontos

function markerSvg(type, size = 22, ov = null) {
  const base = TYPES[type] || { label: type, color: '#9e9e9e', shape: 'circle' };
  const t = { ...base, color: ov?.color || base.color, shape: ov?.shape || base.shape };
  const s = size, h = s / 2;
  const stroke = 'stroke="#fff" stroke-width="2"';
  let shape;
  switch (t.shape) {
    case 'square': shape = `<rect x="3" y="3" width="${s - 6}" height="${s - 6}" fill="${t.color}" ${stroke}/>`; break;
    case 'triangle': shape = `<polygon points="${h},2 ${s - 2},${s - 3} 2,${s - 3}" fill="${t.color}" ${stroke}/>`; break;
    case 'diamond': shape = `<polygon points="${h},1 ${s - 1},${h} ${h},${s - 1} 1,${h}" fill="${t.color}" ${stroke}/>`; break;
    case 'star': {
      const pts = [];
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? h * 0.45 : h - 1, a = Math.PI / 5 * i - Math.PI / 2;
        pts.push(`${(h + r * Math.cos(a)).toFixed(1)},${(h + r * Math.sin(a)).toFixed(1)}`);
      }
      shape = `<polygon points="${pts.join(' ')}" fill="${t.color}" ${stroke}/>`;
      break;
    }
    default: shape = `<circle cx="${h}" cy="${h}" r="${h - 2}" fill="${t.color}" ${stroke}/>`;
  }
  return `<svg width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">${shape}</svg>`;
}

function pointIcon(p, sel) {
  const label = S.settings.showLabels && !sel ? `<span class="plabel">${esc(p.name)}</span>` : '';
  return L.divIcon({ className: sel ? 'pmarker sel' : 'pmarker', html: markerSvg(p.type, 22, p) + label, iconSize: [22, 22], iconAnchor: [11, 11] });
}

function renderPoints() {
  pointsLayer.clearLayers();
  structLayer.clearLayers();
  if (!S.tf) return;
  const hidden = new Set(S.layers.filter(l => !l.visible).map(l => l.id));
  for (const p of S.points) {
    if (hidden.has(p.layer)) continue;
    const [px, py] = S.tf.toPix(p.lon, p.lat);
    if (!insideMap(px, py, 50)) continue;
    const sel = S.selected === p.id;
    if (S.settings.showStructs && p.structures?.length) {
      const svg = structSymbolSvg(p, northAngle(p.lon, p.lat));
      if (svg) structLayer.addLayer(L.marker(pix2ll(px, py), { icon: L.divIcon({ className: 'stsym', html: svg, iconSize: [120, 120], iconAnchor: [60, 60] }), interactive: false, keyboard: false, zIndexOffset: -1000 }));
    }
    const m = L.marker(pix2ll(px, py), { icon: pointIcon(p, sel), keyboard: false, zIndexOffset: sel ? 900 : 0 });
    // 1º toque seleciona e mostra o nome; 2º toque abre o ponto.
    m.on('click', e => {
      L.DomEvent.stopPropagation(e);
      // Desenhando ou medindo: o toque no ponto vira vértice exatamente sobre ele.
      if (S.draw) return drawAdd([p.lon, p.lat]);
      if (S.measure) { S.measure.push([p.lon, p.lat]); return updateMeasure(); }
      if (S.selected === p.id) { S.selected = null; renderPoints(); editPoint(p); }
      else { S.selected = p.id; if (S.selectedF) { S.selectedF = null; renderFeatures(); } renderPoints(); }
    });
    if (sel) {
      const d = S.gps ? ` · ${fmtDist(distance(S.gps.lon, S.gps.lat, p.lon, p.lat))}` : '';
      m.bindTooltip(`<b>${esc(p.name)}</b> · ${esc(TYPES[p.type]?.label || '')}${d}<br><small>toque de novo para abrir</small>`,
        { permanent: true, direction: 'top', offset: [0, -14], className: 'sel-tip' });
    }
    pointsLayer.addLayer(m);
  }
}

// Dia de mapeamento contado a partir da data de início (dia 1 = data de início).
function mappingDay(date = new Date()) {
  const st = S.settings.startDate;
  if (!st) return 1;
  const [y, m, d] = st.split('-').map(Number);
  const start = new Date(y, m - 1, d);
  const today = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.max(1, Math.round((today - start) / 86400000) + 1);
}

// Numeração "dia.ponto", contada separadamente para cada tipo (cor) de marcador.
function autoName(type) {
  // Sem data de início, o primeiro ponto define hoje como dia 1.
  if (!S.settings.startDate) { S.settings.startDate = new Date().toLocaleDateString('sv-SE'); saveSettings(); }
  const day = mappingDay();
  const prefix = TYPES[type]?.prefix || '';
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${day}\\.(\\d+)$`, 'i');
  let max = 0;
  for (const p of S.points) {
    if (p.type !== type) continue;
    const m = String(p.name).trim().match(re);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${day}.${max + 1}`;
}

function nextName(type) {
  if (S.settings.naming === 'dia') return autoName(type);
  const n = S.settings.counter++;
  saveSettings();
  return `${S.settings.prefix}${String(n).padStart(3, '0')}`;
}

async function savePoint(p) {
  p.updated = new Date().toISOString();
  await db.put('points', p);
  const i = S.points.findIndex(x => x.id === p.id);
  if (i >= 0) S.points[i] = p; else S.points.push(p);
  renderPoints();
}

function newPoint(lon, lat, extra = {}) {
  const type = S.settings.defaultType || 'afloramento';
  return {
    id: uid(), name: nextName(type), type, layer: activeLayerId(),
    lon, lat, alt: null, acc: null, source: 'mapa',
    outcropType: '', lithology: '', mineralogy: '', ln: '', sn: '',
    outcrop: '', sample: '', notes: '',
    created: new Date().toISOString(), ...extra,
  };
}

function addPointAtGps(type) {
  if (!S.gps) return toast('Aguardando o sinal do GPS…');
  const g = S.gps;
  if (type && TYPES[type]) { S.settings.defaultType = type; }
  editPoint(newPoint(g.lon, g.lat, { alt: g.alt, acc: g.acc, source: 'gps' }), true);
}

// Atalho na tela do mapa: só o primeiro tipo (ponto vermelho). O ponto de controle fica no seletor de tipo.
function renderQuick() {
  const q = $('#quick');
  const ids = Object.keys(TYPES).filter(k => k !== '__preview').slice(0, 1);
  q.innerHTML = ids.map(id => {
    const t = TYPES[id];
    return `<button class="quick" data-type="${id}" style="background:${t.color}" aria-label="Marcar ${esc(t.label)} aqui">${esc(t.prefix || 'P')}</button>`;
  }).join('');
  q.querySelectorAll('[data-type]').forEach(b => (b.onclick = () => addPointAtGps(b.dataset.type)));
}

lmap.on('contextmenu', e => {
  if (!S.tf) return;
  const [px, py] = ll2pix(e.latlng);
  const [lon, lat] = S.tf.toLonLat(px, py);
  editPoint(newPoint(lon, lat), true);
});

function fmtCoords(lon, lat) {
  const u = lonLatToUtm(lon, lat);
  return `${lat.toFixed(6)}, ${lon.toFixed(6)}<br>UTM ${u.zone}${u.south ? 'S' : 'N'} · ${Math.round(u.e)} E · ${Math.round(u.n)} N`;
}

// ------------------------------------------------------------------ Fotos com visada

async function resizeImage(file, max, q = 0.85) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
  c.width = c.height = 1;
  return blob;
}

const photoUrls = new Map();
function photoUrl(ph, full) {
  const key = ph.id + (full ? 'f' : 't');
  if (!photoUrls.has(key)) photoUrls.set(key, URL.createObjectURL(full ? ph.blob : ph.thumb));
  return photoUrls.get(key);
}
const pointPhotos = id => S.photos.filter(ph => ph.pointId === id).sort((a, b) => (a.created < b.created ? -1 : 1));
const fmtAz = a => (a == null ? 'sem visada' : `${String(Math.round(a) % 360).padStart(3, '0')}°`);

async function addPhoto(p, file, azimuth, source) {
  const ph = {
    id: uid(), pointId: p.id, created: new Date().toISOString(), azimuth: azimuth == null ? null : Math.round(azimuth) % 360,
    source, lon: S.gps?.lon ?? p.lon, lat: S.gps?.lat ?? p.lat,
    blob: await resizeImage(file, 2000), thumb: await resizeImage(file, 320, 0.75),
  };
  await db.put('photos', ph);
  S.photos.push(ph);
  return ph;
}

function photosHtml(p) {
  const list = pointPhotos(p.id);
  return list.map((ph, i) => `<button type="button" class="ph" data-ph="${ph.id}" style="background-image:url(${photoUrl(ph)})">
    <span>F${i + 1} · ${fmtAz(ph.azimuth)}</span></button>`).join('') || '<p class="hint">Nenhuma foto ainda.</p>';
}

function bindPhotoSection(p) {
  const refresh = () => { $('#ph-list').innerHTML = photosHtml(p); bindThumbs(); };
  const bindThumbs = () => $('#ph-list').querySelectorAll('[data-ph]').forEach(b => (b.onclick = () => showPhoto(S.photos.find(x => x.id === b.dataset.ph), p, refresh)));
  bindThumbs();
  // Visada ao vivo: o azimute é gravado no instante em que você toca em "Tirar foto".
  const live = () => {
    const el = $('#ph-live');
    if (!el) return clearInterval(timer);
    el.innerHTML = S.heading != null ? `Visada agora: <b>${fmtAz(S.heading)}</b>` : 'Bússola desligada: ligue para gravar a visada';
    $('#ph-compass').hidden = S.heading != null;
  };
  const timer = setInterval(live, 250);
  live();
  $('#ph-compass').onclick = () => { if (!$('#btn-compass').classList.contains('on')) toggleCompass(); };
  let pending = null;
  $('#ph-cam').onclick = () => { pending = { az: S.heading, src: 'camera' }; $('#ph-in-cam').click(); };
  $('#ph-gal').onclick = () => { pending = { az: null, src: 'galeria' }; $('#ph-in-gal').click(); };
  const onFiles = async e => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    showBusy('Salvando foto…');
    try {
      for (const f of files) {
        let az = pending?.az ?? null;
        if (pending?.src === 'galeria') {
          const t = prompt(`Visada da foto ${f.name} (azimute em graus, 0–360). Deixe vazio se não souber.`, '');
          az = t && !isNaN(parseFloat(t)) ? parseFloat(t) : null;
        }
        await addPhoto(p, f, az, pending?.src || 'camera');
      }
    } catch (err) { alert('Não foi possível salvar a foto: ' + err.message); }
    hideBusy();
    refresh();
  };
  $('#ph-in-cam').onchange = onFiles;
  $('#ph-in-gal').onchange = onFiles;
}

// Direções nas bordas esquerda e direita da foto (como nas pranchas de relatório).
const DIR8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const dir8 = a => DIR8[Math.round((((a % 360) + 360) % 360) / 45) % 8];
function edgeDirs(az, w, h) {
  // campo de visão horizontal da câmera principal do iPhone (≈67° deitado, ≈53° em pé)
  const fov = w >= h ? 67 : 53;
  return [dir8(az - fov / 2), dir8(az + fov / 2)];
}
async function stampPhoto(ph) {
  if (ph.azimuth == null) return ph.blob;
  const bmp = await createImageBitmap(ph.blob);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0);
  const [l, r] = edgeDirs(ph.azimuth, c.width, c.height);
  const fs = Math.round(Math.min(c.width, c.height) * 0.055), pad = Math.round(fs * 0.28), lw = Math.max(2, Math.round(fs * 0.07));
  g.font = `600 ${fs}px -apple-system, Helvetica, Arial, sans-serif`;
  g.textBaseline = 'middle';
  const box = (txt, right) => {
    const tw = g.measureText(txt).width, bw = tw + pad * 2, bh = fs + pad * 1.4;
    const x = right ? c.width - bw - lw / 2 : lw / 2, y = lw / 2;
    g.fillStyle = '#fff'; g.fillRect(x, y, bw, bh);
    g.strokeStyle = '#000'; g.lineWidth = lw; g.strokeRect(x, y, bw, bh);
    g.fillStyle = '#000'; g.fillText(txt, x + pad, y + bh / 2 + fs * 0.04);
  };
  box(l, false); box(r, true);
  g.strokeStyle = '#000'; g.lineWidth = lw * 1.5; g.strokeRect(0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(b => res(b || ph.blob), 'image/jpeg', 0.9));
}

function showPhoto(ph, p, onChange) {
  const ov = document.createElement('div');
  ov.className = 'ph-view';
  ov.innerHTML = `<div class="ph-img"><img src="${photoUrl(ph, true)}" alt=""><span class="ph-dir l"></span><span class="ph-dir r"></span></div>
    <div class="ph-bar">
      <label>Visada (°)<input type="number" min="0" max="359" step="1" value="${ph.azimuth ?? ''}" id="ph-az"></label>
      <button class="btn small" id="ph-save">Salvar</button>
      <button class="btn small" id="ph-share">Compartilhar</button>
      <button class="btn small danger" id="ph-del">Excluir</button>
      <button class="btn small" id="ph-close">Fechar</button>
    </div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.querySelector('#ph-close').onclick = close;
  // Prévia das direções nas bordas, posicionadas sobre a imagem exibida.
  const img = ov.querySelector('img');
  const place = () => {
    const az = ov.querySelector('#ph-az').value;
    const box = img.getBoundingClientRect(), wrap = img.parentElement.getBoundingClientRect();
    const k = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight);
    const w = img.naturalWidth * k, h = img.naturalHeight * k;
    const x0 = (box.width - w) / 2 + box.left - wrap.left, y0 = (box.height - h) / 2 + box.top - wrap.top;
    const [l, r] = az === '' ? ['', ''] : edgeDirs(Number(az), img.naturalWidth, img.naturalHeight);
    const sl = ov.querySelector('.ph-dir.l'), sr = ov.querySelector('.ph-dir.r');
    sl.textContent = l; sr.textContent = r; sl.hidden = sr.hidden = !l || !S.settings.photoStamp;
    sl.style.left = `${x0}px`; sl.style.top = `${y0}px`;
    sr.style.left = `${x0 + w}px`; sr.style.top = `${y0}px`;
  };
  img.onload = place; if (img.complete) place();
  ov.querySelector('#ph-az').oninput = place;
  ov.querySelector('#ph-share').onclick = async () => {
    const blob = S.settings.photoStamp ? await stampPhoto(ph) : ph.blob;
    shareOrDownload(blob, `${safeName(p.name)}_${fmtAz(ph.azimuth).replace('°', '')}.jpg`);
  };
  ov.querySelector('#ph-save').onclick = async () => {
    const v = ov.querySelector('#ph-az').value;
    ph.azimuth = v === '' ? null : ((Math.round(parseFloat(v)) % 360) + 360) % 360;
    await db.put('photos', ph); close(); onChange();
  };
  ov.querySelector('#ph-del').onclick = async () => {
    if (!confirm('Excluir esta foto?')) return;
    await db.del('photos', ph.id);
    S.photos = S.photos.filter(x => x.id !== ph.id);
    close(); onChange();
  };
}

function editPoint(p, isNew = false) {
  const typeOpts = Object.entries(TYPES).map(([k, t]) => `<option value="${k}" ${k === p.type ? 'selected' : ''}>${t.label}</option>`).join('');
  openSheet(`
    <div class="sheet-head"><h2>${isNew ? 'Novo ponto' : 'Ponto'}</h2><button class="x" data-close>✕</button></div>
    <form id="pform">
      <div class="row2">
        <label>Nome<span class="name-row"><button type="button" class="pin-btn" id="pin-btn" aria-label="Mudar o marcador deste ponto"></button><input name="name" value="${esc(p.name)}" autocomplete="off"></span></label>
        <label>Tipo<select name="type">${typeOpts}</select></label>
      </div>
      <div class="pin-pick" id="pin-pick" hidden>
        <div class="pin-colors">${PIN_COLORS.map(c => `<button type="button" data-pc="${c}" style="background:${c}" aria-label="cor ${c}"></button>`).join('')}<label class="pin-custom" aria-label="outra cor">🎨<input type="color" id="pin-color"></label></div>
        <div class="pin-shapes">${Object.entries(SHAPES).map(([k, v]) => `<button type="button" data-ps="${k}" aria-label="${v}"></button>`).join('')}</div>
        <button type="button" class="btn small" id="pin-reset">Usar o marcador do tipo</button>
      </div>
      <label>Camada<select name="layer">${S.layers.map(l => `<option value="${l.id}" ${l.id === p.layer ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>
      <div class="coords" id="pcoords">${fmtCoords(p.lon, p.lat)}${p.acc != null ? `<br>Precisão ±${Math.round(p.acc)} m` : ''}${p.alt != null ? ` · Alt. ${Math.round(p.alt)} m` : ''}</div>
      <button type="button" class="btn small" id="use-gps">Usar posição atual do GPS</button>
      <div class="row2">
        <label>Tipo de afloramento<input name="outcropType" list="outcrop-types" value="${esc(p.outcropType)}" autocomplete="off"></label>
        <label>Litologia<input name="lithology" value="${esc(p.lithology)}" autocomplete="off"></label>
      </div>
      <datalist id="outcrop-types">${OUTCROP_TYPES.map(t => `<option value="${t}">`).join('')}</datalist>
      <label>Descrição do afloramento<textarea name="outcrop" rows="4">${esc(p.outcrop)}</textarea></label>
      <h3>Medidas estruturais</h3>
      <ul class="list st-list" id="st-list"></ul>
      <div class="st-add">
        <select id="st-kind">${kindOptions(S.settings.lastStructKind || 'sn')}</select>
        <input id="st-val" placeholder="120/35" inputmode="numeric" autocomplete="off">
        <input id="st-notes" placeholder="obs." autocomplete="off">
        <button type="button" class="btn small inline" id="st-add">＋</button>
      </div>
      <div class="row3"><button type="button" class="btn" id="st-clino">📐 Plano (Sn)</button><button type="button" class="btn" id="st-clino-ln">📐 Linha (Ln)</button><button type="button" class="btn" id="st-stereo">🌐 Estereograma</button></div>
      <p class="hint">Planos: azimute de mergulho / mergulho (ex.: 120/35). Linhas: caimento / mergulho (ex.: 045/20).</p>
      <div class="row2">
        <div><label>Medidas Ln (texto livre)<textarea name="ln" rows="2" placeholder="ex.: 045/20">${esc(p.ln)}</textarea></label>
          <div class="free-btns"><button type="button" class="btn small" data-fclino="ln">📐 Medir Ln</button><button type="button" class="btn small" data-fstereo="line">🌐 Estereograma Ln</button></div></div>
        <div><label>Medidas Sn (texto livre)<textarea name="sn" rows="2" placeholder="ex.: 210/45">${esc(p.sn)}</textarea></label>
          <div class="free-btns"><button type="button" class="btn small" data-fclino="sn">📐 Medir Sn</button><button type="button" class="btn small" data-fstereo="plane">🌐 Estereograma Sn</button></div></div>
      </div>
      <label>Mineralogia<input name="mineralogy" value="${esc(p.mineralogy)}" autocomplete="off"></label>
      <label>Descrição da amostra
        <textarea name="sample" rows="6">${esc(p.sample)}</textarea></label>
      <button type="button" class="btn small" id="use-template">Inserir modelo de descrição</button>
      <label>Observações<textarea name="notes" rows="3">${esc(p.notes)}</textarea></label>
      <h3>Fotos</h3>
      <div class="ph-live"><span id="ph-live"></span> <button type="button" class="btn small inline" id="ph-compass">Ligar bússola</button></div>
      <div class="row2">
        <button type="button" class="btn" id="ph-cam">📷 Tirar foto</button>
        <button type="button" class="btn" id="ph-gal">🖼️ Da galeria</button>
      </div>
      <p class="hint">Aponte o celular para o que vai fotografar e toque em "Tirar foto": a visada é gravada nesse momento. Fotos da galeria pedem a visada digitada.</p>
      <input type="file" id="ph-in-cam" accept="image/*" capture="environment" hidden>
      <input type="file" id="ph-in-gal" accept="image/*" multiple hidden>
      <div id="ph-list" class="ph-list">${photosHtml(p)}</div>
      <div class="actions">
        ${isNew ? '' : '<button type="button" class="btn danger" id="del">Excluir</button>'}
        ${isNew ? '' : '<button type="button" class="btn" id="goto">Navegar até</button>'}
        <button type="submit" class="btn primary">Salvar</button>
      </div>
    </form>`);
  const f = $('#pform');
  // Marcador próprio deste ponto (cor e/ou formato), por cima do padrão do tipo.
  const pin = { color: p.color || '', shape: p.shape || '' };
  const drawPin = () => {
    $('#pin-btn').innerHTML = markerSvg(f.type.value, 26, pin);
    $('#pin-pick').querySelectorAll('[data-ps]').forEach(b => { b.innerHTML = markerSvg(f.type.value, 24, { color: pin.color, shape: b.dataset.ps }); b.classList.toggle('on', (pin.shape || TYPES[f.type.value]?.shape) === b.dataset.ps); });
    $('#pin-pick').querySelectorAll('[data-pc]').forEach(b => b.classList.toggle('on', (pin.color || TYPES[f.type.value]?.color) === b.dataset.pc));
  };
  $('#pin-btn').onclick = () => { $('#pin-pick').hidden = !$('#pin-pick').hidden; };
  $('#pin-pick').querySelectorAll('[data-pc]').forEach(b => (b.onclick = () => { pin.color = b.dataset.pc; drawPin(); }));
  $('#pin-pick').querySelectorAll('[data-ps]').forEach(b => (b.onclick = () => { pin.shape = b.dataset.ps; drawPin(); }));
  $('#pin-color').oninput = e => { pin.color = e.target.value; drawPin(); };
  $('#pin-reset').onclick = () => { pin.color = ''; pin.shape = ''; drawPin(); };
  f.type.addEventListener('change', drawPin);
  drawPin();
  if (isNew && S.settings.naming === 'dia') {
    // Ao trocar o tipo de marcador, o nome automático acompanha (se não foi editado à mão).
    let auto = f.name.value;
    f.type.onchange = () => {
      if (f.name.value === auto) { auto = autoName(f.type.value); f.name.value = auto; }
    };
  }
  $('#use-gps').onclick = () => {
    if (!S.gps) return toast('Sem sinal de GPS ainda');
    Object.assign(p, { lon: S.gps.lon, lat: S.gps.lat, alt: S.gps.alt, acc: S.gps.acc, source: 'gps' });
    $('#pcoords').innerHTML = `${fmtCoords(p.lon, p.lat)}<br>Precisão ±${Math.round(p.acc)} m${p.alt != null ? ` · Alt. ${Math.round(p.alt)} m` : ''}`;
  };
  bindPhotoSection(p);
  const structs = (p.structures || []).map(x => ({ ...x }));
  bindStructSection(structs);
  S.formCtx = { pointId: p.id, list: structs, free: () => ({ sn: f.sn.value, ln: f.ln.value }), name: () => f.name.value };
  $('#st-stereo').onclick = () => showStereo(S.formCtx);
  // Botões embaixo das caixas de texto: a medida do clinômetro entra no próprio texto.
  f.querySelectorAll('[data-fclino]').forEach(b => (b.onclick = () => {
    const ta = f[b.dataset.fclino];
    openClino(b.dataset.fclino, m => {
      const v = fmtStruct(m) + (m.notes ? ` (${m.notes})` : '');
      ta.value = ta.value.trim() ? `${ta.value.trim().replace(/;$/, '')}; ${v}` : v;
    });
  }));
  f.querySelectorAll('[data-fstereo]').forEach(b => (b.onclick = () => showStereo(S.formCtx, b.dataset.fstereo)));
  $('#st-kind').onchange = e => { S.settings.lastStructKind = e.target.value; };
  $('#use-template').onclick = () => {
    const ta = f.sample;
    ta.value = ta.value.trim() ? `${ta.value.trimEnd()}\n\n${S.settings.template}` : S.settings.template;
    ta.focus();
  };
  if (!isNew) {
    $('#del').onclick = async () => {
      if (!confirm(`Excluir o ponto ${p.name}?`)) return;
      await db.del('points', p.id);
      for (const ph of pointPhotos(p.id)) await db.del('photos', ph.id);
      S.photos = S.photos.filter(ph => ph.pointId !== p.id);
      S.points = S.points.filter(x => x.id !== p.id);
      if (S.target?.id === p.id) setTarget(null);
      renderPoints();
      closeSheet();
    };
    $('#goto').onclick = () => { setTarget(p); closeSheet(); };
  }
  f.onsubmit = async e => {
    e.preventDefault();
    Object.assign(p, {
      name: f.name.value.trim() || p.name, type: f.type.value,
      outcropType: f.outcropType.value.trim(), lithology: f.lithology.value.trim(), mineralogy: f.mineralogy.value.trim(),
      ln: f.ln.value.trim(), sn: f.sn.value.trim(), layer: f.layer.value,
      outcrop: f.outcrop.value, sample: f.sample.value, notes: f.notes.value, structures: structs, color: pin.color, shape: pin.shape,
    });
    S.settings.defaultType = p.type;
    saveSettings();
    await savePoint(p);
    closeSheet();
    toast(`Ponto ${p.name} salvo`);
  };
}

// ------------------------------------------------------------------ GPS

let gpsMarker, accCircle;

// Sem internet o iPhone às vezes entrega uma posição antiga ou grosseira (por antena/Wi-Fi),
// longe da real. Essas leituras são ignoradas enquanto houver uma boa e recente.
function acceptFix(n, o) {
  if (!o) return true;
  if (n.t && o.t && n.t < o.t) return false; // leitura mais velha que a atual
  const age = Math.max(0, (n.t || Date.now()) - (o.t || 0)) / 1000;
  if (age > 120) return true;
  if (n.acc > 100 && o.acc <= 50) return false;
  const d = distance(o.lon, o.lat, n.lon, n.lat);
  if (n.acc > 30 && d > 2 * n.acc + o.acc + 60 * age) return false; // salto impossível
  return true;
}
function onPosition(pos) {
  const c = pos.coords;
  const fix = { lon: c.longitude, lat: c.latitude, acc: c.accuracy, alt: c.altitude, speed: c.speed, gpsHeading: c.heading, t: pos.timestamp };
  if (!acceptFix(fix, S.gps)) { S.gpsRejected = (S.gpsRejected || 0) + 1; return; }
  S.gps = fix;
  recordFix(S.gps);
  renderGps();
}

function northAngle(lon, lat) {
  // Ângulo (graus) entre o "para cima" da imagem e o norte verdadeiro naquele local.
  const [x1, y1] = S.tf.toPix(lon, lat);
  const [x2, y2] = S.tf.toPix(lon, lat + 0.001);
  return Math.atan2(x2 - x1, -(y2 - y1)) * 180 / Math.PI;
}

function renderGps() {
  const info = $('#info');
  const g = S.gps;
  if (!g) { setInfo('<span class="muted">Aguardando GPS…</span>'); return; }
  const gu = lonLatToUtm(g.lon, g.lat);
  let html = `<span class="gps-line">GPS ±${Math.round(g.acc)} m${g.alt != null ? ` · Alt. ${Math.round(g.alt)} m` : ''}</span>` +
    `<span class="gps-utm">Zona ${gu.zone}${gu.south ? 'S' : 'N'} · ${Math.round(gu.e)} E · ${Math.round(gu.n)} N</span>`;
  if (S.target) {
    const d = distance(g.lon, g.lat, S.target.lon, S.target.lat);
    const b = bearing(g.lon, g.lat, S.target.lon, S.target.lat);
    html += `<div class="target">→ ${esc(S.target.name)}: ${d >= 1000 ? (d / 1000).toFixed(2) + ' km' : Math.round(d) + ' m'} · rumo ${Math.round(b)}° <button id="stop-target">parar</button></div>`;
  }
  if (!S.tf) { setInfo(html); return; }
  const [px, py] = S.tf.toPix(g.lon, g.lat);
  const inside = insideMap(px, py);
  if (!inside) html = `<div class="warn">Você está fora da área deste mapa</div>${html}`;
  setInfo(html);

  const ll = pix2ll(px, py);
  const rad = g.acc / S.tf.mPerPx;
  const html2 = '<div class="gps-dot"><div class="gps-cone" hidden></div><div class="gps-core"></div></div>';
  if (!gpsMarker) {
    accCircle = L.circle(ll, { radius: rad, color: '#1e88e5', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(gpsLayer);
    gpsMarker = L.marker(ll, { zIndexOffset: 1000, icon: L.divIcon({ className: 'gps-wrap', html: html2, iconSize: [60, 60], iconAnchor: [30, 30] }), interactive: false, keyboard: false }).addTo(gpsLayer);
  } else {
    accCircle.setLatLng(ll).setRadius(rad);
    gpsMarker.setLatLng(ll);
  }
  renderHeading();
  if (S.target) {
    const [tx, ty] = S.tf.toPix(S.target.lon, S.target.lat);
    targetLine.setLatLngs([ll, pix2ll(tx, ty)]);
  }
  // Segue a posição só quando ela muda (a bússola não move o mapa).
  if (S.follow && inside && (renderGps.lastLon !== g.lon || renderGps.lastLat !== g.lat || renderGps.lastMap !== S.tf)) {
    renderGps.lastLon = g.lon; renderGps.lastLat = g.lat; renderGps.lastMap = S.tf;
    lmap.panTo(ll, { animate: true });
  }
}

// Só gira o cone de direção: chamado a cada leitura da bússola, precisa ser leve.
function renderHeading() {
  const g = S.gps, el = gpsMarker?.getElement()?.querySelector('.gps-cone');
  if (!el || !g || !S.tf) return;
  const hdg = S.heading != null ? S.heading : (g.speed > 1 && g.gpsHeading != null ? g.gpsHeading : null);
  if (hdg == null) { el.hidden = true; return; }
  if (renderHeading.na == null || renderHeading.at !== g || renderHeading.tf !== S.tf) { renderHeading.na = northAngle(g.lon, g.lat); renderHeading.at = g; renderHeading.tf = S.tf; }
  el.hidden = false;
  el.style.transform = `rotate(${(hdg + renderHeading.na).toFixed(1)}deg)`;
}

// Atualiza o quadro do GPS só quando o texto muda (os botões continuam tocáveis).
function setInfo(html) {
  const info = $('#info');
  if (!info._main) {
    info.innerHTML = '<div class="rec" hidden><span class="rec-txt"></span> <button id="stop-rec">parar</button></div><div class="info-main"></div>';
    info._rec = info.querySelector('.rec'); info._recTxt = info.querySelector('.rec-txt'); info._main = info.querySelector('.info-main');
  }
  const t = S.rec;
  info._rec.hidden = !t;
  if (t) {
    const dur = Date.now() - new Date(t.created).getTime();
    const txt = `● ${fmtDist(t.dist)} · ${fmtDur(dur)}${t.gain || t.loss ? ` · ↑${Math.round(t.gain)} ↓${Math.round(t.loss)} m` : ''}`;
    if (info._recTxt.textContent !== txt) info._recTxt.textContent = txt;
  }
  if (info._html === html) return;
  info._html = html;
  info._main.innerHTML = html;
}

function bindTargetStop() {}

function setTarget(p) {
  S.target = p;
  if (!p) targetLine.setLatLngs([]);
  renderGps();
}

function startGps() {
  if (!('geolocation' in navigator)) return toast('Este aparelho não oferece GPS ao navegador');
  navigator.geolocation.watchPosition(onPosition, err => {
    if (err.code === 1) toast('Permita o acesso à localização nos Ajustes do iPhone para usar o GPS');
    else toast('GPS: ' + err.message);
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
}

function setFollow(on) {
  S.follow = on;
  $('#btn-follow').classList.toggle('on', on);
  if (on && S.gps && S.tf) {
    const [px, py] = S.tf.toPix(S.gps.lon, S.gps.lat);
    if (insideMap(px, py)) lmap.setView(pix2ll(px, py), Math.max(lmap.getZoom(), 0));
    else toast('Você está fora da área deste mapa');
  } else if (on && !S.gps) toast('Aguardando o sinal do GPS…');
}
lmap.on('dragstart', () => S.follow && setFollow(false));

// Bússola (direção do aparelho)
function onOrientation(e) {
  let h = null;
  if (e.webkitCompassHeading != null) h = e.webkitCompassHeading; // iOS: em relação ao norte magnético
  else if (e.absolute && e.alpha != null) h = 360 - e.alpha;
  if (h == null) return;
  const screenAngle = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
  S.heading = (h + screenAngle + Number(S.settings.declination || 0) + 360) % 360;
  if (!onOrientation.raf) onOrientation.raf = requestAnimationFrame(() => { onOrientation.raf = 0; renderHeading(); });
}
// A bússola fica sempre ligada (opção "compassAlways"). No iPhone a permissão só pode ser
// pedida num toque: se ainda não foi dada, o primeiro toque em qualquer lugar do app pede.
function compassListen(on) {
  const fn = on ? 'addEventListener' : 'removeEventListener';
  window[fn]('deviceorientation', onOrientation);
  window[fn]('deviceorientationabsolute', onOrientation);
  $('#btn-compass').classList.toggle('on', on);
  if (!on) { S.heading = null; renderGps(); }
}
async function enableCompass(fromGesture) {
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r !== 'granted') { if (fromGesture) toast('Permissão da bússola negada'); return false; }
    }
  } catch (e) {
    if (fromGesture) toast('Bússola indisponível: ' + e.message);
    return false;
  }
  compassListen(true);
  return true;
}
function compassOnFirstTouch() {
  const h = async () => {
    document.removeEventListener('touchend', h, true);
    document.removeEventListener('click', h, true);
    if (S.settings.compassAlways && !$('#btn-compass').classList.contains('on')) await enableCompass(false);
  };
  document.addEventListener('touchend', h, true);
  document.addEventListener('click', h, true);
}
async function autoCompass() {
  if (!S.settings.compassAlways) return;
  if (!(await enableCompass(false))) compassOnFirstTouch();
}
async function toggleCompass() {
  if ($('#btn-compass').classList.contains('on')) {
    compassListen(false);
    S.settings.compassAlways = false; saveSettings();
    toast('Bússola desligada. Toque em 🧭 para ligar de novo');
    return;
  }
  if (await enableCompass(true)) { S.settings.compassAlways = true; saveSettings(); }
}

// ------------------------------------------------------------------ Mapas (lista / importação)

async function importMapFile(file, crsOverride) {
  showBusy(`Processando ${file.name}…<br><small>Mapas grandes podem levar alguns segundos.</small>`);
  try {
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    const r = await loadMapFile(file, { maxPx: Number(S.settings.quality) || DEFAULT_SETTINGS.quality, crsOverride });
    const rec = { id: uid(), name: file.name.replace(/\.(pdf|tiff?)$/i, ''), created: new Date().toISOString(), ...r };
    rec.thumb = await makeThumb(r.blob).catch(() => null);
    await db.put('maps', rec);
    S.maps.push(rec);
    hideBusy();
    closeSheet();
    await openMap(rec);
    toast(`Mapa "${rec.name}" importado`);
  } catch (e) {
    hideBusy();
    console.error(e);
    if (e instanceof CrsNeeded) return askCrs(file, e.message);
    alert('Não foi possível abrir o mapa.\n\n' + (e.message || e));
  }
}

function askCrs(file, msg) {
  openSheet(`
    <div class="sheet-head"><h2>Sistema de coordenadas</h2><button class="x" data-close>✕</button></div>
    <p>${esc(msg)} Escolha o sistema em que o mapa foi gerado:</p>
    <form id="crsform">
      <label>Sistema<select name="pick">
        <option value="">Outro (digitar abaixo)</option>
        ${[18, 19, 20, 21, 22, 23, 24, 25].map(z => `<option value="${31960 + z}">SIRGAS 2000 / UTM ${z}S (EPSG ${31960 + z})</option>`).join('')}
        <option value="4674">SIRGAS 2000 geográficas (EPSG 4674)</option>
        <option value="4326">WGS 84 geográficas (EPSG 4326)</option>
        ${[18, 19, 20, 21, 22, 23, 24, 25].map(z => `<option value="${32700 + z}">WGS 84 / UTM ${z}S (EPSG ${32700 + z})</option>`).join('')}
        ${[18, 19, 20, 21, 22, 23, 24, 25].map(z => `<option value="${29170 + z}">SAD69 / UTM ${z}S (EPSG ${29170 + z})</option>`).join('')}
        <option value="5880">SIRGAS 2000 / Policônica Brasil (EPSG 5880)</option>
      </select></label>
      <label>Ou código EPSG / texto proj4<input name="custom" placeholder="ex.: 31983" autocomplete="off"></label>
      <div class="actions"><button class="btn primary" type="submit">Abrir mapa</button></div>
    </form>`);
  $('#crsform').onsubmit = e => {
    e.preventDefault();
    const f = e.target;
    const crs = parseCrs(f.custom.value.trim() || f.pick.value);
    if (!crs) return toast('Sistema não reconhecido. Tente um código EPSG.');
    importMapFile(file, crs);
  };
}

function containsGps(rec) {
  if (!S.gps) return false;
  if (rec.online) return false;
  const [px, py] = mapTransform(rec).toPix(S.gps.lon, S.gps.lat);
  return px >= 0 && py >= 0 && px <= rec.w && py <= rec.h;
}

function showMaps() { showLibrary('maps'); }

// ------------------------------------------------------------------ Lista de pontos

function showPoints() {
  const g = S.gps;
  const rows = [...S.points].sort((a, b) => a.created < b.created ? 1 : -1).map(p => {
    const d = g ? distance(g.lon, g.lat, p.lon, p.lat) : null;
    return `<li><div class="li-main" data-pt="${p.id}">
      <span class="sym">${markerSvg(p.type, 18, p)}</span>
      <b>${esc(p.name)}</b> <small>${TYPES[p.type]?.label || ''}${d != null ? ` · ${d >= 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d) + ' m'}` : ''}</small></div>
      <button class="icon" data-goto="${p.id}" title="Navegar até">➜</button></li>`;
  }).join('');
  openSheet(`
    <div class="sheet-head"><h2>Pontos (${S.points.length})</h2><button class="x" data-close>✕</button></div>
    <ul class="list">${rows || '<li class="muted">Nenhum ponto ainda. Toque em ＋ para marcar onde você está, ou segure o dedo no mapa.</li>'}</ul>`);
  const sheet = $('#sheet');
  sheet.querySelectorAll('[data-pt]').forEach(el => (el.onclick = () => {
    const p = S.points.find(x => x.id === el.dataset.pt);
    centerOn(p);
    editPoint(p);
  }));
  sheet.querySelectorAll('[data-goto]').forEach(el => (el.onclick = () => {
    const p = S.points.find(x => x.id === el.dataset.goto);
    setTarget(p); centerOn(p); closeSheet();
  }));
}

function centerOn(p) {
  if (!S.tf) return;
  const [px, py] = S.tf.toPix(p.lon, p.lat);
  if (!insideMap(px, py)) return toast('Este ponto fica fora do mapa aberto');
  setFollow(false);
  lmap.setView(pix2ll(px, py), Math.max(lmap.getZoom(), 0));
}

// ------------------------------------------------------------------ Exportação e backup

function showExport() {
  const last = S.settings.lastBackup ? new Date(S.settings.lastBackup).toLocaleString('pt-BR') : 'nunca';
  openSheet(`
    <div class="sheet-head"><h2>Exportar e backup</h2><button class="x" data-close>✕</button></div>
    <p class="note">O iPhone pode apagar dados de apps web se faltar espaço. Faça um backup ao fim de cada dia de campo e guarde no app Arquivos ou na nuvem.</p>
    <p><small>Último backup: ${last}</small></p>
    <button class="btn primary" id="ex-backup">Fazer backup completo (.json)</button>
    <h3>Tabela de pontos</h3>
    <button class="btn" id="ex-xlsx">Gerar tabela Excel (.xlsx)</button>
    <h3>Exportar pontos, linhas e polígonos</h3>
    <p class="hint">KMZ/KML abrem no Google Earth, Google Maps (Meus Mapas) e ArcGIS. GeoJSON e Shapefile (.zip com pontos, estruturas, linhas, polígonos e caminhamentos, em WGS 84) abrem no QGIS e ArcGIS. Linhas e polígonos vão no KMZ, KML e GeoJSON. A tabela Excel traz uma aba só com as medidas estruturais.</p>
    <div class="row2">
      <button class="btn" id="ex-kmz">KMZ</button>
      <button class="btn" id="ex-kml">KML</button>
      <button class="btn" id="ex-geojson">GeoJSON</button>
      <button class="btn" id="ex-csv">CSV</button>
      <button class="btn" id="ex-gpx">GPX</button>
      <button class="btn" id="ex-shp">Shapefile</button>
    </div>
    <h3>Restaurar</h3>
    <label class="btn file">Restaurar backup (.json)<input type="file" id="restore" accept=".json,application/json" hidden></label>`);
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  $('#ex-geojson').onclick = () => shareOrDownload(new Blob([toGeoJSON(S.points, TYPES, S.features)], { type: 'application/geo+json' }), `pontos-${stamp}.geojson`);
  $('#ex-kml').onclick = () => shareOrDownload(new Blob([toKML(S.points, TYPES, S.tracks, S.features)], { type: 'application/vnd.google-earth.kml+xml' }), `pontos-${stamp}.kml`);
  $('#ex-kmz').onclick = () => shareOrDownload(toKMZ(S.points, TYPES, S.tracks, S.features), `pontos-${stamp}.kmz`);
  $('#ex-xlsx').onclick = () => shareOrDownload(toXLSX(S.points, TYPES), `tabela-pontos-${stamp}.xlsx`);
  $('#ex-shp').onclick = () => shareOrDownload(toShapefile(S.points, TYPES, S.tracks, S.features), `appmap-shapefile-${stamp}.zip`);
  $('#ex-gpx').onclick = () => shareOrDownload(new Blob([toGPX(S.points, S.tracks)], { type: 'application/gpx+xml' }), `appmap-${stamp}.gpx`);
  $('#ex-csv').onclick = () => shareOrDownload(new Blob(['\ufeff' + toCSV(S.points, TYPES)], { type: 'text/csv' }), `pontos-${stamp}.csv`);
  $('#ex-backup').onclick = async () => {
    showBusy('Preparando backup…');
    const photos = [];
    for (const { blob, thumb, ...ph } of S.photos) photos.push({ ...ph, data: await blobToDataUrl(blob) });
    hideBusy();
    const data = { app: 'App Map', version: 2, exported: new Date().toISOString(), settings: S.settings, layers: S.layers, points: S.points, tracks: S.tracks.map(({ _ref, ...t }) => t), features: S.features, photos };
    const ok = await shareOrDownload(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), `backup-appmap-${stamp}.json`);
    if (ok) { S.settings.lastBackup = new Date().toISOString(); saveSettings(); showExport(); }
  };
  $('#restore').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!Array.isArray(data.points)) throw new Error('arquivo sem pontos');
      for (const l of data.layers || []) if (!S.layers.some(x => x.id === l.id)) S.layers.push(l);
      for (const p of data.points) if (!p.layer || !S.layers.some(l => l.id === p.layer)) p.layer = S.layers[0].id;
      await saveLayers();
      for (const ph of data.photos || []) {
        if (S.photos.some(x => x.id === ph.id) || !ph.data) continue;
        const blob = await (await fetch(ph.data)).blob();
        const { data: _d, ...rest } = ph;
        const rec = { ...rest, blob, thumb: await resizeImage(blob, 320, 0.75) };
        await db.put('photos', rec); S.photos.push(rec);
      }
      for (const t of data.tracks || []) if (!S.tracks.some(x => x.id === t.id)) { if (!S.layers.some(l => l.id === t.layer)) t.layer = S.layers[0].id; await db.put('tracks', t); S.tracks.push(t); }
      for (const f of data.features || []) {
        if (!S.layers.some(l => l.id === f.layer)) f.layer = S.layers[0].id;
        const cur = S.features.find(x => x.id === f.id);
        if (cur && cur.updated >= f.updated) continue;
        await db.put('features', f);
        if (cur) Object.assign(cur, f); else S.features.push(f);
      }
      renderFeatures();
      let added = 0, updated = 0;
      for (const p of data.points) {
        const cur = S.points.find(x => x.id === p.id);
        if (cur && cur.updated >= p.updated) continue;
        await db.put('points', p);
        if (cur) { Object.assign(cur, p); updated++; } else { S.points.push(p); added++; }
      }
      if (data.settings?.template && confirm('Restaurar também o modelo de descrição e as configurações do backup?')) {
        Object.assign(S.settings, data.settings, { lastMapId: S.settings.lastMapId });
        await saveSettings();
      }
      renderPoints();
      toast(`${added} pontos adicionados, ${updated} atualizados`);
      closeSheet();
    } catch (err) { alert('Backup inválido: ' + err.message); }
  };
}

// ------------------------------------------------------------------ Configurações

function showSettings() {
  const s = S.settings;
  openSheet(`
    <div class="sheet-head"><h2>Configurações</h2><button class="x" data-close>✕</button></div>
    <form id="sform">
      <button type="button" class="btn" id="edit-types">🎨 Tipos de marcador (cores, nomes e prefixos)</button>
      <label>Modelo de descrição da amostra<textarea name="template" rows="10">${esc(s.template)}</textarea></label>
      <button type="button" class="btn small" id="tpl-reset">Voltar ao modelo padrão</button>
      <label>Nome automático dos pontos<select name="naming">
        <option value="seq" ${s.naming !== 'dia' ? 'selected' : ''}>Sequencial (P001, P002…)</option>
        <option value="dia" ${s.naming === 'dia' ? 'selected' : ''}>Dia.ponto por cor do marcador (1.1, 1.2…)</option>
      </select></label>
      <label>Início do mapeamento (dia 1)<input name="startDate" type="date" value="${esc(s.startDate || new Date().toLocaleDateString('sv-SE'))}"></label>
      <p class="hint">No modo dia.ponto, cada cor de marcador tem sua própria contagem: o 3º ponto vermelho do dia 2 vira 2.3. Hoje é o dia <b id="day-now">${mappingDay()}</b>.</p>
      <div class="row2">
        <label>Prefixo (modo sequencial)<input name="prefix" value="${esc(s.prefix)}"></label>
        <label>Próximo número<input name="counter" type="number" min="1" value="${s.counter}"></label>
      </div>
      <label>Declinação magnética (°, oeste negativo)<input name="declination" type="number" step="0.1" value="${s.declination}"></label>
      <p class="hint">Usada para corrigir a direção da bússola do iPhone. Em boa parte do Brasil fica entre −20° e −24°.</p>
      <label class="check"><input type="checkbox" name="showLabels" ${s.showLabels ? 'checked' : ''}> Mostrar nomes dos pontos no mapa</label>
      <label class="check"><input type="checkbox" name="compassAlways" ${s.compassAlways ? 'checked' : ''}> Bússola sempre ligada (direção no mapa e visada das fotos)</label>
      <label class="check"><input type="checkbox" name="photoStamp" ${s.photoStamp ? 'checked' : ''}> Marcar nas fotos as direções das bordas (ex.: SW | W), no KMZ e ao compartilhar</label>
      <label>Qualidade dos mapas importados<select name="quality">
        <option value="8000000" ${s.quality == 8000000 ? 'selected' : ''}>Normal (8 MP, mais leve)</option>
        <option value="16000000" ${s.quality == 16000000 ? 'selected' : ''}>Alta (16 MP)</option>
      </select></label>
      <p class="hint">Vale para os próximos mapas importados.</p>
      <div class="actions"><button class="btn primary" type="submit">Salvar</button></div>
    </form>`);
  const f = $('#sform');
  f.startDate.onchange = () => { const old = s.startDate; s.startDate = f.startDate.value; $('#day-now').textContent = mappingDay(); s.startDate = old; };
  $('#edit-types').onclick = showTypes;
  $('#tpl-reset').onclick = () => { f.template.value = DEFAULT_TEMPLATE; };
  f.onsubmit = async e => {
    e.preventDefault();
    Object.assign(s, {
      template: f.template.value, prefix: f.prefix.value, naming: f.naming.value, startDate: f.startDate.value || null, counter: Math.max(1, parseInt(f.counter.value) || 1),
      declination: parseFloat(f.declination.value) || 0, showLabels: f.showLabels.checked, compassAlways: f.compassAlways.checked, photoStamp: f.photoStamp.checked, quality: Number(f.quality.value),
    });
    await saveSettings();
    if (s.compassAlways && !$('#btn-compass').classList.contains('on')) enableCompass(true);
    if (!s.compassAlways && $('#btn-compass').classList.contains('on')) compassListen(false);
    renderPoints();
    closeSheet();
    toast('Configurações salvas');
  };
}

function showTypes() {
  const list = (S.settings.types || DEFAULT_TYPES).map(t => ({ ...t }));
  const count = id => S.points.filter(p => p.type === id).length;
  const draw = () => {
    openSheet(`
      <div class="sheet-head"><h2>Tipos de marcador</h2><button class="x" data-close>✕</button></div>
      <p class="hint">Cada tipo tem cor, símbolo e contagem própria. No modo dia.ponto, o prefixo entra antes do número (PC2.1 = 1º ponto de controle do dia 2). Deixe o prefixo vazio para usar só o número.</p>
      <div id="types">${list.map((t, i) => `
        <div class="type-row" data-i="${i}">
          <span class="sym">${markerSvg2(t, 26)}</span>
          <input name="label" value="${esc(t.label)}" placeholder="Nome">
          <input name="color" type="color" value="${t.color}">
          <select name="shape">${Object.entries(SHAPES).map(([k, v]) => `<option value="${k}" ${k === t.shape ? 'selected' : ''}>${v}</option>`).join('')}</select>
          <input name="prefix" value="${esc(t.prefix || '')}" placeholder="Prefixo" maxlength="6">
          <button class="icon" data-del="${i}" aria-label="Excluir">🗑</button>
        </div>`).join('')}</div>
      <button class="btn" id="type-add">＋ Novo tipo</button>
      <div class="actions"><button class="btn" id="type-reset">Restaurar padrão</button><button class="btn primary" id="type-save">Salvar</button></div>`);
    const read = () => document.querySelectorAll('.type-row').forEach(r => {
      const t = list[r.dataset.i];
      t.label = r.querySelector('[name=label]').value.trim() || t.label;
      t.color = r.querySelector('[name=color]').value;
      t.shape = r.querySelector('[name=shape]').value;
      t.prefix = r.querySelector('[name=prefix]').value.trim();
    });
    document.querySelectorAll('.type-row').forEach(r => r.oninput = () => { read(); r.querySelector('.sym').innerHTML = markerSvg2(list[r.dataset.i], 26); });
    document.querySelectorAll('[data-del]').forEach(b => (b.onclick = () => {
      read();
      const t = list[b.dataset.del], n = count(t.id);
      if (list.length === 1) return toast('Mantenha pelo menos um tipo');
      if (n && !confirm(`${n} ponto(s) usam "${t.label}". Eles continuam salvos, mas aparecem em cinza até você trocar o tipo. Excluir mesmo?`)) return;
      list.splice(b.dataset.del, 1); draw();
    }));
    $('#type-add').onclick = () => { read(); list.push({ id: uid(), label: 'Novo tipo', color: '#00897b', shape: 'circle', prefix: '' }); draw(); };
    $('#type-reset').onclick = () => { list.splice(0, list.length, ...DEFAULT_TYPES.map(t => ({ ...t }))); draw(); };
    $('#type-save').onclick = async () => {
      read();
      S.settings.types = list;
      if (!list.some(t => t.id === S.settings.defaultType)) S.settings.defaultType = list[0].id;
      await saveSettings();
      rebuildTypes(); renderQuick(); renderPoints(); closeSheet(); toast('Tipos de marcador salvos');
    };
  };
  draw();
}

function markerSvg2(t, size) {
  // Pré-visualização de um tipo ainda não salvo.
  const saved = TYPES.__preview;
  TYPES.__preview = t;
  const svg = markerSvg('__preview', size);
  if (saved) TYPES.__preview = saved; else delete TYPES.__preview;
  return svg;
}

// ------------------------------------------------------------------ Menu, folhas, avisos

function showMenu() {
  openSheet(`
    <div class="sheet-head"><h2>App Map</h2><button class="x" data-close>✕</button></div>
    <ul class="menu">
      <li><button data-act="maps">🗺️ Biblioteca de mapas</button></li>
      <li><button data-act="layers">🗂️ Camadas</button></li>
      <li><button data-act="points">📍 Pontos</button></li>
      <li><button data-act="tracks">🥾 Caminhamentos</button></li>
      <li><button data-act="stereo">🌐 Estereograma</button></li>
      <li><button data-act="export">💾 Exportar e backup</button></li>
      <li><button data-act="wake">${S.wakeLock ? '🔆 Tela sempre ligada: ativada' : '🔅 Manter a tela ligada'}</button></li>
      <li><button data-act="settings">⚙️ Configurações</button></li>
      <li><button data-act="help">❔ Como usar</button></li>
    </ul>
    <p class="hint">Versão ${APP_VERSION} · ${fitHeight.info || ''}</p>`);
  $('#sheet').querySelectorAll('[data-act]').forEach(b => (b.onclick = () => {
    ({ maps: showMaps, layers: () => { closeSheet(); showLibrary('layers'); }, points: showPoints, tracks: showTracks, export: showExport, stereo: () => { closeSheet(); showStereo(null); }, settings: showSettings, help: showHelp, wake: toggleWake })[b.dataset.act]();
  }));
}

function showHelp() {
  openSheet(`
    <div class="sheet-head"><h2>Como usar</h2><button class="x" data-close>✕</button></div>
    <ol class="help">
      <li><b>Importe um mapa</b> em Menu › Mapas. Aceita GeoPDF e GeoTIFF. O mapa fica guardado no iPhone e funciona sem internet.</li>
      <li><b>GPS:</b> o ponto azul mostra onde você está, e o círculo mostra a precisão. O botão ◎ faz o mapa seguir você.</li>
      <li><b>Bússola:</b> o botão 🧭 mostra para onde o celular aponta. Ajuste a declinação em Configurações.</li>
      <li><b>Marcar ponto:</b> toque em ＋ para marcar onde você está, ou segure o dedo sobre o mapa para marcar outro lugar.</li>
      <li><b>Editar:</b> toque em um ponto para abrir nome, tipo e descrições. "Inserir modelo" preenche a descrição da amostra.</li>
      <li><b>Navegar até um ponto:</b> abra o ponto e toque em "Navegar até". Aparecem distância e rumo.</li>
      <li><b>Medidas estruturais:</b> no ponto, digite a medida (ex.: 120/35) ou toque em "Medir com o clinômetro". Planos: encoste o verso do celular na superfície. Linhas: encoste a borda comprida na linha, com o topo do celular para onde ela desce. Confira a declinação em Configurações.</li>
      <li><b>Linhas e polígonos:</b> toque no lápis ✏️, escolha linha ou polígono e acrescente vértices tocando no mapa, pela mira ou pelo GPS. Tocar sobre um ponto encaixa o vértice nele.</li>
      <li><b>Backup:</b> exporte ao fim do dia em Menu › Exportar e backup.</li>
    </ol>`);
}

async function toggleWake() {
  try {
    if (S.wakeLock) { await S.wakeLock.release(); S.wakeLock = null; toast('A tela pode apagar normalmente'); }
    else if ('wakeLock' in navigator) {
      S.wakeLock = await navigator.wakeLock.request('screen');
      S.wakeLock.addEventListener('release', () => { if (document.visibilityState !== 'visible') return; S.wakeLock = null; });
      toast('A tela vai ficar ligada enquanto o app estiver aberto');
    } else toast('Este iPhone não permite manter a tela ligada pelo app. Ajuste em Ajustes › Tela › Bloqueio Automático.');
  } catch (e) { toast('Não foi possível manter a tela ligada: ' + e.message); }
  closeSheet();
}
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && S.wakeLock && S.wakeLock.released && 'wakeLock' in navigator) {
    try { S.wakeLock = await navigator.wakeLock.request('screen'); } catch { S.wakeLock = null; }
  }
});

function openSheet(html) {
  const sh = $('#sheet');
  sh.innerHTML = `<div class="sheet-body">${html}</div>`;
  sh.hidden = false;
  $('#backdrop').hidden = false;
  sh.querySelectorAll('[data-close]').forEach(b => (b.onclick = closeSheet));
  sh.scrollTop = 0;
}
function closeSheet() { $('#sheet').hidden = true; $('#backdrop').hidden = true; $('#sheet').innerHTML = ''; if (S.pendingReload) location.reload(); }
$('#backdrop').onclick = closeSheet;

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3500);
}
function showBusy(html) { $('#busy-msg').innerHTML = html; $('#busy').hidden = false; }
function hideBusy() { $('#busy').hidden = true; }

// ------------------------------------------------------------------ Mira central, coordenadas e medida

function centerLonLat() {
  if (!S.tf) return null;
  const [px, py] = ll2pix(lmap.getCenter());
  return S.tf.toLonLat(px, py);
}
function fmtPill(lon, lat) {
  if (S.settings.coordFmt === 'dd') return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
  const u = lonLatToUtm(lon, lat);
  return `${u.zone}${u.south ? 'S' : 'N'} ${Math.round(u.e)} E ${Math.round(u.n)} N`;
}
function updateCoordPill() {
  const c = centerLonLat();
  $('#coordpill').textContent = c ? fmtPill(c[0], c[1]) : '—';
}
lmap.on('move', updateCoordPill);

function coordActions() {
  const c = centerLonLat();
  if (!c) return;
  const [lon, lat] = c;
  openSheet(`
    <div class="sheet-head"><h2>Mira</h2><button class="x" data-close>✕</button></div>
    <div class="coords">${fmtCoords(lon, lat)}</div>
    <ul class="menu">
      <li><button data-a="point">📍 Marcar ponto na mira</button></li>
      <li><button data-a="copy">📋 Copiar coordenada</button></li>
      <li><button data-a="fmt">🔁 Mostrar em ${S.settings.coordFmt === 'dd' ? 'UTM' : 'graus decimais'}</button></li>
    </ul>`);
  const act = {
    point: () => editPoint(newPoint(lon, lat), true),
    copy: async () => { try { await navigator.clipboard.writeText(fmtPill(lon, lat)); toast('Coordenada copiada'); } catch { toast(fmtPill(lon, lat)); } closeSheet(); },
    fmt: () => { S.settings.coordFmt = S.settings.coordFmt === 'dd' ? 'utm' : 'dd'; saveSettings(); updateCoordPill(); closeSheet(); },
  };
  $('#sheet').querySelectorAll('[data-a]').forEach(b => (b.onclick = act[b.dataset.a]));
}

// Régua: toque no mapa para acrescentar vértices.
const measureLine = L.polyline([], { color: '#c9ad74', weight: 3, dashArray: '6 5', interactive: false }).addTo(lmap);
const measureDots = L.layerGroup().addTo(lmap);
function setMeasure(on) {
  if (on && S.draw) return toast('Conclua o desenho antes de medir');
  S.measure = on ? [] : null;
  $('#measurebar').hidden = !on;
  $('#btn-measure').classList.toggle('on', on);
  measureLine.setLatLngs([]); measureDots.clearLayers();
  updateMeasure();
}
function updateMeasure() {
  if (!S.measure) return;
  let d = 0;
  for (let i = 1; i < S.measure.length; i++) d += distance(S.measure[i - 1][0], S.measure[i - 1][1], S.measure[i][0], S.measure[i][1]);
  measureLine.setLatLngs(S.measure.map(p => pix2ll(...S.tf.toPix(p[0], p[1]))));
  measureDots.clearLayers();
  S.measure.forEach(p => measureDots.addLayer(L.circleMarker(pix2ll(...S.tf.toPix(p[0], p[1])), { radius: 5, color: '#14213a', weight: 2, fillColor: '#e2cda0', fillOpacity: 1, interactive: false })));
  let txt = S.measure.length < 2 ? 'Toque no mapa para marcar os pontos da medida' : `Distância: ${fmtDist(d)}`;
  if (S.measure.length >= 2) {
    const a = S.measure[S.measure.length - 2], b = S.measure[S.measure.length - 1];
    txt += ` · último trecho rumo ${Math.round(bearing(a[0], a[1], b[0], b[1]))}°`;
  }
  $('#measure-total').textContent = txt;
}
lmap.on('click', () => {
  if (S.measure || S.draw) return;
  if (S.selected) { S.selected = null; renderPoints(); }
  if (S.selectedF) { S.selectedF = null; renderFeatures(); }
});
lmap.on('click', e => { if (S.draw && S.tf) drawAdd(S.tf.toLonLat(...ll2pix(e.latlng))); });
lmap.on('click', e => {
  if (!S.measure || !S.tf) return;
  S.measure.push(S.tf.toLonLat(...ll2pix(e.latlng)));
  updateMeasure();
});

function quickLayers() {
  openSheet(`
    <div class="sheet-head"><h2>Camadas</h2><button class="x" data-close>✕</button></div>
    <ul class="layers">${S.layers.map(l => {
      const n = S.points.filter(p => p.layer === l.id).length, nt = S.tracks.filter(t => t.layer === l.id).length, nf = S.features.filter(f => f.layer === l.id).length;
      return `<li><button class="eye ${l.visible ? 'on' : ''}" data-eye="${l.id}">${l.visible ? '👁' : '◌'}</button>
        <div class="li-main" data-act="${l.id}"><b>${esc(l.name)}</b>${l.id === activeLayerId() ? ' <span class="pill">ativa</span>' : ''}<small>${n} pontos${nf ? ` · ${nf} linhas/polígonos` : ''}${nt ? ` · ${nt} caminhamentos` : ''} · toque para ativar</small></div></li>`;
    }).join('')}</ul>
    <label class="check"><input type="checkbox" id="lbl-toggle" ${S.settings.showLabels ? 'checked' : ''}> Mostrar nomes dos pontos</label>
    <label class="check"><input type="checkbox" id="st-toggle" ${S.settings.showStructs ? 'checked' : ''}> Mostrar símbolos das medidas estruturais</label>
    <button class="btn" id="layers-manage">Gerenciar camadas de pontos</button>
    <h3>Mapas sobrepostos</h3>
    <p class="hint">Ligue um mapa (geofísica, geologia…) por cima do mapa de fundo e ajuste a transparência. Pontos e caminhamentos ficam sempre por cima.</p>
    <ul class="layers">${overlayCandidates().map(m => {
      const st = overlayState(m.id);
      return `<li class="ov"><button class="eye ${st.on ? 'on' : ''}" data-ov="${m.id}">${st.on ? '👁' : '◌'}</button>
        <div class="li-main"><b>${esc(m.name)}</b>
        <input type="range" min="0" max="100" value="${Math.round(st.opacity * 100)}" data-opa="${m.id}" ${st.on ? '' : 'disabled'}>
        <small>Opacidade <span data-opv="${m.id}">${Math.round(st.opacity * 100)}%</span></small></div></li>`;
    }).join('') || '<li class="muted">Importe outro GeoPDF ou GeoTIFF para sobrepor.</li>'}</ul>
    <h3>Mapa de fundo</h3>
    <ul class="list">${S.maps.map(m => `<li class="${S.current?.id === m.id ? 'active' : ''}"><div class="li-main" data-base="${m.id}"><b>${S.current?.id === m.id ? '● ' : ''}${esc(m.name)}</b><small>${m.source}</small></div></li>`).join('')}</ul>`);
  const sh = $('#sheet');
  sh.querySelectorAll('[data-ov]').forEach(b => (b.onclick = async () => {
    const st = overlayState(b.dataset.ov); st.on = !st.on;
    await saveSettings(); renderOverlays(); quickLayers();
  }));
  sh.querySelectorAll('[data-opa]').forEach(r => (r.oninput = () => {
    const st = overlayState(r.dataset.opa); st.opacity = r.value / 100;
    overlayLayers.get(r.dataset.opa)?.layer.setOpacity(st.opacity);
    sh.querySelector(`[data-opv="${r.dataset.opa}"]`).textContent = r.value + '%';
    clearTimeout(quickLayers.t); quickLayers.t = setTimeout(saveSettings, 500);
  }));
  sh.querySelectorAll('[data-base]').forEach(el => (el.onclick = () => {
    const m = S.maps.find(x => x.id === el.dataset.base);
    if (m.id === S.current?.id) return;
    closeSheet(); openMap(m, { keepView: true });
  }));
  sh.querySelectorAll('[data-eye]').forEach(b => (b.onclick = async () => {
    const l = S.layers.find(x => x.id === b.dataset.eye); l.visible = !l.visible;
    await saveLayers(); renderPoints(); renderTracks(); renderFeatures(); quickLayers();
  }));
  sh.querySelectorAll('[data-act]').forEach(b => (b.onclick = async () => {
    S.settings.activeLayer = b.dataset.act; await saveSettings(); quickLayers(); toast('Novos pontos vão para esta camada');
  }));
  $('#lbl-toggle').onchange = async e => { S.settings.showLabels = e.target.checked; await saveSettings(); renderPoints(); };
  $('#st-toggle').onchange = async e => { S.settings.showStructs = e.target.checked; await saveSettings(); renderPoints(); };
  $('#layers-manage').onclick = () => showLibrary('layers');
}

function quickMaps() {
  openSheet(`
    <div class="sheet-head"><h2>Trocar de mapa</h2><button class="x" data-close>✕</button></div>
    <ul class="list">${S.maps.map(m => `<li class="${S.current?.id === m.id ? 'active' : ''}"><div class="li-main" data-open="${m.id}"><b>${esc(m.name)}</b><small>${m.source}${containsGps(m) ? ' · <span class="here">📍 você está aqui</span>' : ''}</small></div></li>`).join('')}</ul>
    <button class="btn" id="maps-lib">Abrir a biblioteca</button>`);
  $('#sheet').querySelectorAll('[data-open]').forEach(el => (el.onclick = () => { closeSheet(); openMap(S.maps.find(m => m.id === el.dataset.open), { keepView: true }); }));
  $('#maps-lib').onclick = () => showLibrary('maps');
}

// ------------------------------------------------------------------ Caminhamento (trilhas)

const tracksLayer = L.layerGroup().addTo(lmap);
let liveLine = null;
const REC_MAX_ACC = 30; // ignora posições com precisão pior que isso (m)
const ELEV_STEP = 5; // histerese para ganho/perda de altitude (m)

function fmtDist(m) { return m >= 1000 ? `${(m / 1000).toFixed(2).replace('.', ',')} km` : `${Math.round(m)} m`; }
function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60;
  return `${h ? h + 'h' : ''}${String(m).padStart(h ? 2 : 1, '0')}min${h ? '' : ' ' + String(ss).padStart(2, '0') + 's'}`;
}

function trackStats(t) {
  // Recalcula tudo a partir dos pontos (usado ao parar e para trilhas restauradas).
  let dist = 0, gain = 0, loss = 0, ref = null, min = Infinity, max = -Infinity;
  for (let i = 0; i < t.pts.length; i++) {
    const [lon, lat, alt] = t.pts[i];
    if (i) dist += distance(t.pts[i - 1][0], t.pts[i - 1][1], lon, lat);
    if (alt != null) {
      min = Math.min(min, alt); max = Math.max(max, alt);
      if (ref == null) ref = alt;
      else if (alt - ref >= ELEV_STEP) { gain += alt - ref; ref = alt; }
      else if (ref - alt >= ELEV_STEP) { loss += ref - alt; ref = alt; }
    }
  }
  Object.assign(t, { dist, gain, loss, minAlt: Number.isFinite(min) ? min : null, maxAlt: Number.isFinite(max) ? max : null });
  return t;
}

function recordFix(g) {
  const t = S.rec;
  if (!t || g.acc > REC_MAX_ACC) return;
  const last = t.pts[t.pts.length - 1];
  const now = g.t || Date.now();
  if (last) {
    const d = distance(last[0], last[1], g.lon, g.lat);
    // Evita "andar parado": exige deslocamento maior que o ruído do GPS.
    if (d < Math.max(4, g.acc * 0.6)) return;
    t.dist += d;
  }
  const alt = g.alt != null ? Math.round(g.alt * 10) / 10 : null;
  t.pts.push([+g.lon.toFixed(7), +g.lat.toFixed(7), alt, Math.round(g.acc), now]);
  if (alt != null) {
    t.minAlt = t.minAlt == null ? alt : Math.min(t.minAlt, alt);
    t.maxAlt = t.maxAlt == null ? alt : Math.max(t.maxAlt, alt);
    if (t._ref == null) t._ref = alt;
    else if (alt - t._ref >= ELEV_STEP) { t.gain += alt - t._ref; t._ref = alt; }
    else if (t._ref - alt >= ELEV_STEP) { t.loss += t._ref - alt; t._ref = alt; }
  }
  t.ended = new Date(now).toISOString();
  if (t.pts.length % 5 === 0) db.put('tracks', t);
  if (S.tf) {
    const ll = pix2ll(...S.tf.toPix(g.lon, g.lat));
    if (!liveLine) liveLine = L.polyline([], { color: '#ff1744', weight: 4, opacity: .9, interactive: false }).addTo(lmap);
    liveLine.addLatLng(ll);
  }
}

function renderTracks() {
  tracksLayer.clearLayers();
  if (liveLine) { lmap.removeLayer(liveLine); liveLine = null; }
  if (!S.tf) return;
  const hidden = new Set(S.layers.filter(l => !l.visible).map(l => l.id));
  for (const t of S.tracks) {
    if (t.id === S.rec?.id || hidden.has(t.layer) || t.pts.length < 2) continue;
    const line = L.polyline(t.pts.map(p => pix2ll(...S.tf.toPix(p[0], p[1]))), { color: '#ff9800', weight: 4, opacity: .85 });
    line.on('click', () => showTrack(t));
    tracksLayer.addLayer(line);
  }
  if (S.rec) liveLine = L.polyline(S.rec.pts.map(p => pix2ll(...S.tf.toPix(p[0], p[1]))), { color: '#ff1744', weight: 4, opacity: .9, interactive: false }).addTo(lmap);
}

async function startRecording(resume) {
  if (!resume) {
    const now = new Date();
    S.rec = {
      id: uid(), name: `Caminhamento ${now.toLocaleDateString('pt-BR')} ${now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`,
      layer: activeLayerId(), created: now.toISOString(), ended: now.toISOString(), pts: [], dist: 0, gain: 0, loss: 0, minAlt: null, maxAlt: null,
    };
    S.tracks.push(S.rec);
    await db.put('tracks', S.rec);
    S.settings.recordingId = S.rec.id;
    await saveSettings();
    if (S.gps) recordFix(S.gps);
    toast('Gravando caminhamento. Mantenha o app aberto e a tela ligada.');
  }
  $('#btn-rec').classList.add('on');
  if (!S.wakeLock && 'wakeLock' in navigator) navigator.wakeLock.request('screen').then(w => (S.wakeLock = w)).catch(() => {});
  renderTracks();
  renderGps();
  if (!startRecording.timer) startRecording.timer = setInterval(() => S.rec && renderGps(), 1000);
}

async function stopRecording() {
  const t = S.rec;
  if (!t) return;
  if (!confirm(`Parar o caminhamento? Percorrido: ${fmtDist(t.dist)}.`)) return;
  S.rec = null;
  delete t._ref;
  trackStats(t);
  await db.put('tracks', t);
  S.settings.recordingId = null;
  await saveSettings();
  clearInterval(startRecording.timer); startRecording.timer = 0;
  $('#btn-rec').classList.remove('on');
  renderTracks(); renderGps();
  showTrack(t);
}

function recInfoHtml() {
  const t = S.rec;
  if (!t) return '';
  const dur = Date.now() - new Date(t.created).getTime();
  return `<div class="rec">● ${fmtDist(t.dist)} · ${fmtDur(dur)}${t.gain || t.loss ? ` · ↑${Math.round(t.gain)} ↓${Math.round(t.loss)} m` : ''} <button id="stop-rec">parar</button></div>`;
}

function profileSvg(t) {
  const pts = t.pts.filter(p => p[2] != null);
  if (pts.length < 2) return '<p class="hint">Sem dados de altitude suficientes para o perfil.</p>';
  const W = 340, H = 120, pad = 28;
  let d = 0;
  const xs = [0];
  for (let i = 1; i < pts.length; i++) { d += distance(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]); xs.push(d); }
  const min = Math.min(...pts.map(p => p[2])), max = Math.max(...pts.map(p => p[2]));
  const span = Math.max(10, max - min);
  const X = x => pad + x / (d || 1) * (W - pad - 6), Y = a => 8 + (1 - (a - min) / span) * (H - 28);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(p[2]).toFixed(1)}`).join('');
  return `<svg class="profile" viewBox="0 0 ${W} ${H}" width="100%">
    <path d="${path}L${X(d)},${H - 20}L${X(0)},${H - 20}Z" fill="rgba(255,152,0,.25)"/>
    <path d="${path}" fill="none" stroke="#ff9800" stroke-width="2"/>
    <text x="2" y="${Y(max) + 4}" class="ax">${Math.round(max)}</text><text x="2" y="${Y(min) + 4}" class="ax">${Math.round(min)}</text>
    <text x="${pad}" y="${H - 4}" class="ax">0</text><text x="${W - 6}" y="${H - 4}" class="ax" text-anchor="end">${fmtDist(d)}</text>
  </svg>`;
}

function showTrack(t) {
  const dur = new Date(t.ended).getTime() - new Date(t.created).getTime();
  const layer = S.layers.find(l => l.id === t.layer);
  openSheet(`
    <div class="sheet-head"><h2>${esc(t.name)}</h2><button class="x" data-close>✕</button></div>
    <div class="stats">
      <div><b>${fmtDist(t.dist)}</b><small>percorrido</small></div>
      <div><b>${fmtDur(dur)}</b><small>duração</small></div>
      <div><b>↑${Math.round(t.gain || 0)} m</b><small>subida</small></div>
      <div><b>↓${Math.round(t.loss || 0)} m</b><small>descida</small></div>
      <div><b>${t.minAlt != null ? Math.round(t.minAlt) + ' m' : '–'}</b><small>alt. mínima</small></div>
      <div><b>${t.maxAlt != null ? Math.round(t.maxAlt) + ' m' : '–'}</b><small>alt. máxima</small></div>
    </div>
    <h3>Perfil de altitude</h3>
    ${profileSvg(t)}
    <p class="hint">Camada: ${esc(layer?.name || '')} · ${new Date(t.created).toLocaleString('pt-BR')} · ${t.pts.length} posições. A altitude do GPS do iPhone costuma variar ±10–20 m.</p>
    <div class="row3">
      <button class="btn" data-a="gpx">GPX</button>
      <button class="btn" data-a="kmz">KMZ</button>
      <button class="btn" data-a="show">Ver no mapa</button>
    </div>
    <div class="actions">
      <button class="btn danger" data-a="del">Excluir</button>
      <button class="btn" data-a="rename">Renomear</button>
    </div>`);
  const fname = t.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '_');
  const act = {
    gpx: () => shareOrDownload(new Blob([toGPX([], [t])], { type: 'application/gpx+xml' }), `${fname}.gpx`),
    kmz: () => shareOrDownload(toKMZ([], TYPES, [t]), `${fname}.kmz`),
    show: () => {
      if (!S.tf) return toast('Abra um mapa primeiro');
      const b = L.latLngBounds(t.pts.map(p => pix2ll(...S.tf.toPix(p[0], p[1]))));
      closeSheet(); setFollow(false); lmap.fitBounds(b.pad(0.2));
    },
    rename: async () => { const n = prompt('Nome do caminhamento', t.name); if (!n) return; t.name = n.trim(); await db.put('tracks', t); showTrack(t); },
    del: async () => {
      if (!confirm(`Excluir "${t.name}"?`)) return;
      await db.del('tracks', t.id);
      S.tracks = S.tracks.filter(x => x.id !== t.id);
      renderTracks(); closeSheet();
    },
  };
  $('#sheet').querySelectorAll('[data-a]').forEach(b => (b.onclick = () => act[b.dataset.a]()));
}

function showTracks() {
  const rows = [...S.tracks].sort((a, b) => (a.created < b.created ? 1 : -1)).map(t => `
    <li><div class="li-main" data-tr="${t.id}"><b>${esc(t.name)}</b>${t.id === S.rec?.id ? ' <span class="pill rec-pill">gravando</span>' : ''}
      <small>${fmtDist(t.dist)} · ↑${Math.round(t.gain || 0)} ↓${Math.round(t.loss || 0)} m · ${esc(S.layers.find(l => l.id === t.layer)?.name || '')}</small></div></li>`).join('');
  openSheet(`
    <div class="sheet-head"><h2>Caminhamentos (${S.tracks.length})</h2><button class="x" data-close>✕</button></div>
    <ul class="list">${rows || '<li class="muted">Nenhum caminhamento. No mapa, toque em ⏺ para começar a gravar.</li>'}</ul>`);
  $('#sheet').querySelectorAll('[data-tr]').forEach(el => (el.onclick = () => showTrack(S.tracks.find(t => t.id === el.dataset.tr))));
}

// ------------------------------------------------------------------ Biblioteca (tela inicial)

const ICON_MAP = '<svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/></svg>';
const ICON_LAYERS = '<svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/></svg>';

async function makeThumb(blob) {
  const bmp = await createImageBitmap(blob);
  const w = 480, h = Math.max(1, Math.round(bmp.height * w / bmp.width));
  const c = document.createElement('canvas');
  c.width = w; c.height = Math.min(h, 360);
  const ctx = c.getContext('2d');
  // Recorte central para o cartão
  const sh = Math.min(bmp.height, bmp.width * c.height / w);
  ctx.drawImage(bmp, 0, (bmp.height - sh) / 2, bmp.width, sh, 0, 0, w, c.height);
  bmp.close?.();
  return new Promise(res => c.toBlob(b => { c.width = c.height = 1; res(b); }, 'image/jpeg', 0.8));
}

const thumbUrls = new Map();
function thumbUrl(m) {
  if (!m.thumb) return null;
  if (!thumbUrls.has(m.id)) thumbUrls.set(m.id, URL.createObjectURL(m.thumb));
  return thumbUrls.get(m.id);
}

function showLibrary(tab = S.libTab) {
  S.libTab = tab;
  S.libView = 'library';
  closeSheet();
  $('#library').hidden = false;
  $('#library').classList.remove('campo');
  $('#lib-title').textContent = 'Biblioteca';
  document.querySelectorAll('#library .tabbar button').forEach(b => b.classList.toggle('on', b.dataset.view === 'library'));
  document.querySelectorAll('#library .seg button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $('#lib-add').setAttribute('aria-label', tab === 'layers' ? 'Nova camada' : 'Importar mapa');
  tab === 'layers' ? renderLayersTab() : renderMapsTab();
}

function showCampo() {
  S.libView = 'campo';
  closeSheet();
  $('#library').classList.add('campo');
  $('#lib-title').textContent = 'Campo';
  document.querySelectorAll('#library .tabbar button').forEach(b => b.classList.toggle('on', b.dataset.view === 'campo'));
  const g = S.gps;
  const pts = sortPointsByName(S.points).map(p => {
    const d = g ? distance(g.lon, g.lat, p.lon, p.lat) : null;
    return `<li><div class="li-main" data-pt="${p.id}"><span class="sym">${markerSvg(p.type, 18, p)}</span><b>${esc(p.name)}</b>
      <small>${esc(TYPES[p.type]?.label || '')}${p.lithology ? ' · ' + esc(p.lithology) : ''}${d != null ? ' · ' + fmtDist(d) : ''}</small></div></li>`;
  }).join('');
  const trs = [...S.tracks].sort((a, b) => (a.created < b.created ? 1 : -1)).map(t => `
    <li><div class="li-main" data-tr="${t.id}"><b>🥾 ${esc(t.name)}</b><small>${fmtDist(t.dist)} · ↑${Math.round(t.gain || 0)} ↓${Math.round(t.loss || 0)} m</small></div></li>`).join('');
  const fts = [...S.features].sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR', { numeric: true })).map(f => `
    <li><div class="li-main" data-ft="${f.id}"><span class="sym"><svg width="18" height="18" viewBox="0 0 18 18">${f.geom === 'polygon' ? `<rect x="2" y="3" width="14" height="12" rx="2" fill="${featureStyle(f).color}" fill-opacity=".35" stroke="${featureStyle(f).color}" stroke-width="2"/>` : `<path d="M2 14C6 4 11 14 16 4" fill="none" stroke="${featureStyle(f).color}" stroke-width="2.5"/>`}</svg></span><b>${esc(f.name)}</b>
      <small>${esc(FEATURE_TYPES[f.ftype]?.label || '')} · ${featureSummary(f)}</small></div></li>`).join('');
  $('#lib-content').innerHTML = `
    <div class="campo-stats"><div><b>${S.points.length}</b><small>pontos</small></div><div><b>${S.tracks.length}</b><small>caminhamentos</small></div><div><b>Dia ${mappingDay()}</b><small>de mapeamento</small></div></div>
    <div class="row2"><button class="btn primary" id="campo-export">Exportar e backup</button><button class="btn" id="campo-stereo">🌐 Estereograma</button></div>
    <h3 class="lib-h3">Pontos</h3><ul class="list">${pts || '<li class="muted">Nenhum ponto ainda.</li>'}</ul>
    <h3 class="lib-h3">Linhas e polígonos</h3><ul class="list">${fts || '<li class="muted">Nenhum desenho. No mapa, toque no lápis ✏️ para desenhar.</li>'}</ul>
    <h3 class="lib-h3">Caminhamentos</h3><ul class="list">${trs || '<li class="muted">Nenhum caminhamento. No mapa, toque em ⏺ para gravar.</li>'}</ul>`;
  $('#campo-export').onclick = showExport;
  $('#campo-stereo').onclick = () => showStereo(null);
  document.querySelectorAll('#lib-content [data-pt]').forEach(el => (el.onclick = () => editPoint(S.points.find(p => p.id === el.dataset.pt))));
  document.querySelectorAll('#lib-content [data-ft]').forEach(el => (el.onclick = () => editFeature(S.features.find(f => f.id === el.dataset.ft))));
  document.querySelectorAll('#lib-content [data-tr]').forEach(el => (el.onclick = () => showTrack(S.tracks.find(t => t.id === el.dataset.tr))));
}

function sortPointsByName(points) {
  return [...points].sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR', { numeric: true }));
}

function fmtDate(iso) { return iso ? new Date(iso).toLocaleDateString('pt-BR') : ''; }

const STAR = '<svg viewBox="0 0 24 24" width="34" height="34"><path d="M12 1l2 9 9 2-9 2-2 9-2-9-9-2 9-2z" fill="#c9ad74"/><path d="M12 1l2 9-2 2zM23 12l-9 2-2-2zM12 23l-2-9 2-2zM1 12l9-2 2 2z" fill="#f3ecdc" opacity=".55"/></svg>';
const ICON_MAP_SM = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/></svg>';

function baseMapBanner() {
  const last = S.maps.find(m => m.id === S.settings.lastMapId) || [...S.maps].sort((a, b) => ((b.opened || b.created) > (a.opened || a.created) ? 1 : -1))[0];
  return `<div class="banner"><button class="banner-btn" id="open-base">${ICON_MAP_SM}<span>${last ? 'Abrir mapa base' : 'Importar mapa base'}</span><b>›</b></button>${last ? `<small class="banner-name">${esc(last.name)}</small>` : ''}</div>`;
}
function bindBanner() {
  $('#open-base').onclick = () => {
    const last = S.maps.find(m => m.id === S.settings.lastMapId) || S.maps[0];
    if (last) openMap(last); else chooseImport();
  };
}

function renderMapsTab() {
  const el = $('#lib-content');
  if (!S.maps.length) {
    el.innerHTML = `${baseMapBanner()}<div class="lib-empty"><img src="emptyart.png" alt="">
      <h2>Esta biblioteca está vazia</h2>
      <p>Toque no botão de ＋ para enviar mapas em GeoPDF ou GeoTIFF. Eles ficam guardados no iPhone e funcionam sem internet.</p>
      <div class="divider"><span></span>${STAR}<span></span></div></div>`;
    bindBanner();
    return;
  }
  const here = new Set(S.maps.filter(containsGps).map(m => m.id));
  const list = [...S.maps].sort((a, b) => (here.has(b.id) - here.has(a.id)) || ((b.opened || b.created) > (a.opened || a.created) ? 1 : -1));
  el.innerHTML = `${baseMapBanner()}<div class="cards">${list.map(m => {
    const url = thumbUrl(m);
    return `<article class="card" data-open="${m.id}">
      <div class="thumb" ${url ? `style="background-image:url(${url})"` : ''}>${url ? '' : ICON_MAP}
        ${here.has(m.id) ? '<span class="badge">📍 Você está aqui</span>' : ''}</div>
      <div class="card-body">
        <div class="card-text"><b>${esc(m.name)}</b><small>${m.source} · ${(c => `${c} ponto${c === 1 ? '' : 's'}`)(countPointsIn(m))} · ${fmtDate(m.created)}</small></div>
        <button class="icon" data-more="${m.id}" aria-label="Opções">⋯</button>
      </div></article>`;
  }).join('')}</div>`;
  el.querySelectorAll('[data-open]').forEach(c => (c.onclick = e => {
    if (e.target.closest('[data-more]')) return;
    const m = S.maps.find(x => x.id === c.dataset.open);
    m.opened = new Date().toISOString();
    db.put('maps', m);
    openMap(m);
  }));
  bindBanner();
  el.querySelectorAll('[data-more]').forEach(b => (b.onclick = () => mapActions(S.maps.find(x => x.id === b.dataset.more))));
  // Gera miniaturas que faltam (mapas importados antes desta versão)
  S.maps.filter(m => m.blob && !m.thumb && !m._thumbTried).forEach(async m => {
    m._thumbTried = true;
    try { m.thumb = await makeThumb(m.blob); await db.put('maps', { ...m, _thumbTried: undefined }); if (!$('#library').hidden && S.libTab === 'maps') renderMapsTab(); } catch { /* ignora */ }
  });
}

function countPointsIn(m) {
  if (m.online) return S.points.length;
  const tf = mapTransform(m);
  let n = 0;
  for (const p of S.points) {
    const [px, py] = tf.toPix(p.lon, p.lat);
    if (px >= 0 && py >= 0 && px <= m.w && py <= m.h) n++;
  }
  return n;
}

function mapActions(m) {
  openSheet(`
    <div class="sheet-head"><h2>${esc(m.name)}</h2><button class="x" data-close>✕</button></div>
    <ul class="menu">
      <li><button data-a="open">🗺️ Abrir mapa</button></li>
      <li><button data-a="rename">✎ Renomear</button></li>
      <li><button data-a="kmz">📤 Exportar pontos deste mapa (KMZ)</button></li>
      <li><button data-a="xlsx">📊 Tabela dos pontos deste mapa (Excel)</button></li>
      <li><button data-a="del" class="danger-text">🗑 Remover mapa</button></li>
    </ul>
    <p class="hint">${m.online ? 'Mapa online · ' + esc(ONLINE_SOURCES[m.online].attribution) : `${m.source} · ${m.w}×${m.h} px`} · criado em ${fmtDate(m.created)}</p>`);
  const pts = () => { if (m.online) return S.points; const tf = mapTransform(m); return S.points.filter(p => { const [x, y] = tf.toPix(p.lon, p.lat); return x >= 0 && y >= 0 && x <= m.w && y <= m.h; }); };
  const fname = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '_');
  const act = {
    open: () => openMap(m),
    rename: async () => {
      const n = prompt('Novo nome do mapa', m.name);
      if (!n) return;
      m.name = n.trim();
      await db.put('maps', m);
      if (S.current?.id === m.id) $('#map-title').textContent = m.name;
      showLibrary('maps');
    },
    kmz: () => shareOrDownload(toKMZ(pts(), TYPES), `${fname(m.name)}-pontos.kmz`),
    xlsx: () => shareOrDownload(toXLSX(pts(), TYPES), `${fname(m.name)}-tabela.xlsx`),
    del: async () => {
      if (!confirm(`Remover o mapa "${m.name}" do app? Os pontos não são apagados.`)) return;
      await db.del('maps', m.id);
      S.maps = S.maps.filter(x => x.id !== m.id);
      if (thumbUrls.has(m.id)) { URL.revokeObjectURL(thumbUrls.get(m.id)); thumbUrls.delete(m.id); }
      if (S.current?.id === m.id) await openMap(null);
      showLibrary('maps');
    },
  };
  $('#sheet').querySelectorAll('[data-a]').forEach(b => (b.onclick = () => act[b.dataset.a]()));
}

// ------------------------------------------------------------------ Camadas de pontos

async function saveLayers() { await db.put('settings', S.layers, 'layers'); }
function activeLayerId() {
  const id = S.settings.activeLayer;
  return S.layers.some(l => l.id === id) ? id : S.layers[0].id;
}

function renderLayersTab() {
  const el = $('#lib-content');
  const active = activeLayerId();
  el.innerHTML = `<p class="lib-hint">Os pontos novos entram na camada marcada como <b>ativa</b>. Cada camada pode ser exportada em KMZ ou em tabela.</p>
    <ul class="layers">${S.layers.map(l => {
      const n = S.points.filter(p => p.layer === l.id).length;
      const nt = S.tracks.filter(t => t.layer === l.id).length;
      const nf = S.features.filter(f => f.layer === l.id).length;
      return `<li>
        <button class="eye ${l.visible ? 'on' : ''}" data-eye="${l.id}" aria-label="Mostrar ou ocultar">${l.visible ? '👁' : '◌'}</button>
        <div class="li-main" data-lmore="${l.id}"><b>${esc(l.name)}</b>${l.id === active ? ' <span class="pill">ativa</span>' : ''}<small>${n} ponto${n === 1 ? '' : 's'}${nf ? ` · ${nf} linha${nf === 1 ? '' : 's'}/polígono${nf === 1 ? '' : 's'}` : ''}${nt ? ` · ${nt} caminhamento${nt === 1 ? '' : 's'}` : ''}</small></div>
        <button class="icon" data-lmore="${l.id}" aria-label="Opções">⋯</button></li>`;
    }).join('')}</ul>
    <button class="btn" id="layer-new">＋ Nova camada</button>`;
  $('#layer-new').onclick = newLayer;
  el.querySelectorAll('[data-eye]').forEach(b => (b.onclick = async () => {
    const l = S.layers.find(x => x.id === b.dataset.eye);
    l.visible = !l.visible;
    await saveLayers(); renderPoints(); renderTracks(); renderFeatures(); renderLayersTab();
  }));
  el.querySelectorAll('[data-lmore]').forEach(b => (b.onclick = () => layerActions(S.layers.find(x => x.id === b.dataset.lmore))));
}

async function newLayer() {
  const name = prompt('Nome da nova camada', `Campo ${new Date().toLocaleDateString('pt-BR')}`);
  if (!name) return;
  const l = { id: uid(), name: name.trim(), visible: true };
  S.layers.push(l);
  S.settings.activeLayer = l.id;
  await saveLayers(); await saveSettings();
  showLibrary('layers');
  toast(`Camada "${l.name}" criada e ativa`);
}

function layerActions(l) {
  const pts = () => S.points.filter(p => p.layer === l.id);
  const trs = () => S.tracks.filter(t => t.layer === l.id);
  const fts = () => S.features.filter(f => f.layer === l.id);
  const fname = l.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '_');
  openSheet(`
    <div class="sheet-head"><h2>${esc(l.name)}</h2><button class="x" data-close>✕</button></div>
    <ul class="menu">
      <li><button data-a="active">✅ Usar para os novos pontos</button></li>
      <li><button data-a="kmz">📤 Exportar camada (KMZ)</button></li>
      <li><button data-a="kml">📤 Exportar camada (KML)</button></li>
      <li><button data-a="shp">📤 Exportar camada (Shapefile)</button></li>
      <li><button data-a="gpx">📤 Exportar camada (GPX)</button></li>
      <li><button data-a="xlsx">📊 Tabela da camada (Excel)</button></li>
      <li><button data-a="rename">✎ Renomear</button></li>
      ${S.layers.length > 1 ? '<li><button data-a="del" class="danger-text">🗑 Excluir camada</button></li>' : ''}
    </ul>`);
  const act = {
    active: async () => { S.settings.activeLayer = l.id; await saveSettings(); showLibrary('layers'); toast(`Novos pontos vão para "${l.name}"`); },
    kmz: () => shareOrDownload(toKMZ(pts(), TYPES, trs(), fts()), `${fname}.kmz`),
    shp: () => shareOrDownload(toShapefile(pts(), TYPES, trs(), fts()), `${fname}-shapefile.zip`),
    gpx: () => shareOrDownload(new Blob([toGPX(pts(), trs())], { type: 'application/gpx+xml' }), `${fname}.gpx`),
    kml: () => shareOrDownload(new Blob([toKML(pts(), TYPES, trs(), fts())], { type: 'application/vnd.google-earth.kml+xml' }), `${fname}.kml`),
    xlsx: () => shareOrDownload(toXLSX(pts(), TYPES), `${fname}-tabela.xlsx`),
    rename: async () => { const n = prompt('Novo nome da camada', l.name); if (!n) return; l.name = n.trim(); await saveLayers(); showLibrary('layers'); },
    del: async () => {
      const n = pts().length;
      if (trs().some(t => t.id === S.rec?.id)) return toast('Pare o caminhamento antes de excluir esta camada');
      if (!confirm(n || trs().length || fts().length ? `Excluir a camada "${l.name}" com ${n} pontos, ${fts().length} linhas/polígonos e ${trs().length} caminhamentos? Faça um backup antes, se precisar.` : `Excluir a camada "${l.name}"?`)) return;
      for (const p of pts()) await db.del('points', p.id);
      for (const t of trs()) await db.del('tracks', t.id);
      for (const f of fts()) await db.del('features', f.id);
      S.features = S.features.filter(f => f.layer !== l.id);
      S.tracks = S.tracks.filter(t => t.layer !== l.id);
      S.points = S.points.filter(p => p.layer !== l.id);
      S.layers = S.layers.filter(x => x.id !== l.id);
      await saveLayers(); renderPoints(); renderFeatures(); showLibrary('layers');
    },
  };
  $('#sheet').querySelectorAll('[data-a]').forEach(b => (b.onclick = () => act[b.dataset.a]()));
}

// ------------------------------------------------------------------ Medidas estruturais

function structListHtml(list) {
  if (!list.length) return '<li class="muted">Nenhuma medida ainda.</li>';
  return list.map((s, i) => {
    const k = STRUCT_KINDS[s.kind] || { label: s.kind, geom: 'plane' };
    const extra = k.geom === 'plane' ? `dir. ${pad3(strikeOf(s.az))}°` : 'caimento/mergulho';
    return `<li><div class="li-main"><b>${esc(k.label)} · ${fmtStruct(s)}</b><small>${extra}${s.method === 'clino' ? ' · clinômetro' : ''}${s.notes ? ' · ' + esc(s.notes) : ''}</small></div>
      <button type="button" class="icon" data-sdel="${i}" aria-label="Excluir medida">✕</button></li>`;
  }).join('');
}
const pad3 = v => String(Math.round(v) % 360).padStart(3, '0');
const kindOptions = sel => Object.entries(STRUCT_KINDS).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v.label}</option>`).join('');

// Seção do formulário do ponto. `list` é uma cópia: só vai para o ponto ao salvar.
function bindStructSection(list) {
  const ul = $('#st-list');
  const draw = () => {
    ul.innerHTML = structListHtml(list);
    ul.querySelectorAll('[data-sdel]').forEach(b => (b.onclick = () => { list.splice(Number(b.dataset.sdel), 1); draw(); }));
  };
  draw();
  const clinoFor = geom => {
    const k = $('#st-kind').value;
    openClino(STRUCT_KINDS[k]?.geom === geom ? k : geom === 'line' ? 'ln' : 'sn', m => { list.push(m); draw(); });
  };
  $('#st-clino').onclick = () => clinoFor('plane');
  $('#st-clino-ln').onclick = () => clinoFor('line');
  $('#st-add').onclick = () => {
    const v = parseStruct($('#st-val').value);
    if (!v) return toast('Digite a medida como 120/35 (azimute/mergulho)');
    list.push({ id: uid(), kind: $('#st-kind').value, ...v, notes: $('#st-notes').value.trim(), method: 'manual', created: new Date().toISOString() });
    $('#st-val').value = ''; $('#st-notes').value = '';
    draw();
  };
}

// ------------------------------------------------------------------ Clinômetro

const CL = { on: false, offset: null, hasCompass: false, buf: [], last: null };
function onClinoOrientation(e) {
  if (e.beta == null) return;
  const now = performance.now();
  let alpha = e.alpha ?? 0;
  if (e.webkitCompassHeading != null) {
    // iOS: alpha é relativo; calibra pelo rumo da bússola enquanto o celular não está muito inclinado.
    CL.hasCompass = true;
    if (Math.abs(e.beta) < 40 && Math.abs(e.gamma) < 40) {
      const off = ((360 - e.webkitCompassHeading) - alpha + 720) % 360;
      if (CL.offset == null) CL.offset = off;
      else { const d = ((off - CL.offset + 540) % 360) - 180; CL.offset = (CL.offset + d * 0.1 + 360) % 360; }
    }
    alpha += CL.offset ?? 0;
  } else if (e.absolute) CL.hasCompass = true;
  const ax = deviceAxes(alpha, e.beta, e.gamma);
  CL.buf.push({ t: now, z: ax.z, y: ax.y, beta: e.beta, gamma: e.gamma });
  while (CL.buf.length && now - CL.buf[0].t > 1200) CL.buf.shift();
  if (!CL.raf) CL.raf = requestAnimationFrame(() => { CL.raf = 0; renderClino(); });
}

function clinoReading() {
  if (CL.buf.length < 3) return null;
  const geom = STRUCT_KINDS[CL.kind]?.geom || 'plane';
  const vs = CL.buf.map(b => (geom === 'plane' ? b.z : b.y));
  const m = meanVec(vs);
  // estabilidade: maior desvio angular em relação à média no último segundo
  let maxDev = 0;
  for (const v of vs) maxDev = Math.max(maxDev, Math.acos(Math.min(1, v[0] * m[0] + v[1] * m[1] + v[2] * m[2])) * 180 / Math.PI);
  const r = geom === 'plane' ? planeFromNormal(m) : lineFromAxis(m);
  r.az = (r.az + Number(S.settings.declination || 0) + 360) % 360;
  return { ...r, geom, stable: maxDev < 1.5, dev: maxDev };
}

async function openClino(kind, onSave) {
  // O pedido de permissão precisa acontecer direto no toque.
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r !== 'granted') return toast('Permissão dos sensores de movimento negada');
    }
  } catch (e) { /* segue: alguns aparelhos não pedem */ }
  CL.kind = kind || 'sn'; CL.onSave = onSave; CL.locked = null; CL.buf = [];
  const el = document.createElement('div');
  el.className = 'ph-view clino';
  el.id = 'clino';
  el.innerHTML = `
    <div class="cl-head"><b>Clinômetro</b><button class="x" id="cl-close">✕</button></div>
    <div class="cl-seg"><button id="cl-plane">Plano (Sn…)</button><button id="cl-line">Linha (Ln…)</button></div>
    <label class="cl-kind">Medida<select id="cl-kind">${kindOptions(CL.kind)}</select></label>
    <p class="cl-tip" id="cl-tip"></p>
    <div class="cl-level"><svg viewBox="-60 -60 120 120" width="150" height="150"><circle r="56" fill="#0d1626" stroke="#c9ad74" stroke-width="1.5"/><circle r="28" fill="none" stroke="#c9ad74" stroke-opacity=".4"/><path d="M-56 0H56M0-56V56" stroke="#c9ad74" stroke-opacity=".3"/><circle id="cl-bub" r="9" fill="#9ccc65" stroke="#fff" stroke-width="1.5"/></svg></div>
    <div class="cl-read" id="cl-read">—</div>
    <div class="cl-sub" id="cl-sub">Aguardando os sensores…</div>
    <div class="cl-state" id="cl-state"></div>
    <label class="cl-notes">Observação<input id="cl-notes" autocomplete="off" placeholder="opcional"></label>
    <div class="cl-btns"><button class="btn" id="cl-lock">Travar leitura</button><button class="btn primary" id="cl-save">Salvar medida</button></div>
    <button class="btn" id="cl-stereo">🌐 Ver estereograma</button>`;
  document.body.appendChild(el);
  const tip = () => {
    $('#cl-tip').textContent = STRUCT_KINDS[CL.kind].geom === 'plane'
      ? 'Encoste o verso do celular na superfície do plano e espere ficar estável. Leitura: azimute de mergulho / mergulho.'
      : 'Encoste a borda comprida do celular na linha, com o topo do celular apontando para onde a linha desce. Leitura: caimento / mergulho.';
  };
  const setKind = k => {
    CL.kind = k; CL.locked = null; CL.buf = []; $('#cl-kind').value = k; tip();
    const line = STRUCT_KINDS[k].geom === 'line';
    $('#cl-plane').classList.toggle('on', !line); $('#cl-line').classList.toggle('on', line);
    renderClino();
  };
  tip();
  $('#cl-kind').onchange = e => setKind(e.target.value);
  $('#cl-plane').onclick = () => STRUCT_KINDS[CL.kind].geom !== 'plane' && setKind('sn');
  $('#cl-line').onclick = () => STRUCT_KINDS[CL.kind].geom !== 'line' && setKind('ln');
  setKind(CL.kind);
  $('#cl-close').onclick = closeClino;
  $('#cl-stereo').onclick = () => showStereo(S.formCtx && $('#pform') ? S.formCtx : null);
  $('#cl-lock').onclick = () => { CL.locked = CL.locked ? null : clinoReading(); renderClino(); };
  $('#cl-save').onclick = () => {
    const r = CL.locked || clinoReading();
    if (!r) return toast('Sem leitura dos sensores ainda');
    CL.onSave?.({ id: uid(), kind: CL.kind, az: Math.round(r.az) % 360, dip: Math.round(r.dip), notes: $('#cl-notes').value.trim(), method: 'clino', created: new Date().toISOString() });
    toast(`${STRUCT_KINDS[CL.kind].short} ${fmtStruct({ az: r.az, dip: r.dip })} salva`);
    CL.locked = null; $('#cl-notes').value = ''; renderClino();
  };
  window.addEventListener('deviceorientation', onClinoOrientation);
  CL.on = true;
  renderClino();
}
function closeClino() {
  window.removeEventListener('deviceorientation', onClinoOrientation);
  CL.on = false;
  $('#clino')?.remove();
}
function renderClino() {
  if (!CL.on) return;
  const last = CL.buf[CL.buf.length - 1];
  if (last) {
    const bx = Math.max(-48, Math.min(48, last.gamma * 1.2)), by = Math.max(-48, Math.min(48, last.beta * 1.2));
    const b = $('#cl-bub'); b.setAttribute('cx', bx.toFixed(1)); b.setAttribute('cy', by.toFixed(1));
  }
  const r = CL.locked || clinoReading();
  const lockBtn = $('#cl-lock');
  lockBtn.textContent = CL.locked ? 'Destravar' : 'Travar leitura';
  lockBtn.classList.toggle('on', !!CL.locked);
  if (!r) return;
  $('#cl-read').textContent = fmtStruct(r);
  const plane = r.geom === 'plane';
  let sub = plane ? `Az. mergulho ${pad3(r.az)}° · mergulho ${Math.round(r.dip)}° · direção ${pad3(strikeOf(r.az))}°`
    : `Caimento ${pad3(r.az)}° · mergulho ${Math.round(r.dip)}°`;
  if (plane && r.flat) sub = 'Plano horizontal: o azimute não tem significado';
  if (!plane && r.vertical) sub = 'Linha vertical: o caimento não tem significado';
  $('#cl-sub').textContent = sub;
  $('#cl-state').innerHTML = CL.locked ? '🔒 Leitura travada' : !CL.hasCompass ? '⚠️ Sem bússola: o azimute pode estar errado'
    : r.stable ? '✅ Estável' : '⏳ Segure firme…';
}

// Símbolo estrutural no mapa (primeiro plano e primeira linha do ponto).
function structSymbolSvg(p, rot) {
  const sts = p.structures || [];
  const pl = sts.find(s => STRUCT_KINDS[s.kind]?.geom === 'plane'), ln = sts.find(s => STRUCT_KINDS[s.kind]?.geom === 'line');
  if (!pl && !ln) return null;
  const halo = 'stroke="#fff" stroke-width="5" stroke-linecap="round"';
  let g = '';
  if (pl) {
    const a = (pl.az + rot) * Math.PI / 180; // direção do mergulho, na tela
    const sx = Math.cos(a), sy = Math.sin(a); // vetor da direção (perpendicular ao mergulho)
    const dx = Math.sin(a), dy = -Math.cos(a);
    const L1 = 32, T = 13;
    const line = `M${(-sx * L1).toFixed(1)} ${(-sy * L1).toFixed(1)}L${(sx * L1).toFixed(1)} ${(sy * L1).toFixed(1)}M0 0L${(dx * T).toFixed(1)} ${(dy * T).toFixed(1)}`;
    g += `<path d="${line}" ${halo} fill="none"/><path d="${line}" stroke="#111" stroke-width="2.2" stroke-linecap="round" fill="none"/>`;
    const tx = dx * 26 - sx * 0, ty = dy * 26;
    g += `<text x="${tx.toFixed(1)}" y="${(ty + 4).toFixed(1)}" text-anchor="middle" class="st-lbl">${Math.round(pl.dip)}</text>`;
  }
  if (ln) {
    const a = (ln.az + rot) * Math.PI / 180;
    const dx = Math.sin(a), dy = -Math.cos(a), nx = -dy, ny = dx;
    const L2 = 36;
    const ex = dx * L2, ey = dy * L2;
    const path = `M0 0L${ex.toFixed(1)} ${ey.toFixed(1)}`;
    const head = `M${ex.toFixed(1)} ${ey.toFixed(1)}L${(ex - dx * 8 + nx * 4).toFixed(1)} ${(ey - dy * 8 + ny * 4).toFixed(1)}L${(ex - dx * 8 - nx * 4).toFixed(1)} ${(ey - dy * 8 - ny * 4).toFixed(1)}Z`;
    g += `<path d="${path}" ${halo}/><path d="${path}" stroke="#1565c0" stroke-width="2.2"/><path d="${head}" fill="#1565c0" stroke="#fff" stroke-width="1"/>`;
    g += `<text x="${(ex + dx * 9).toFixed(1)}" y="${(ey + dy * 9 + 4).toFixed(1)}" text-anchor="middle" class="st-lbl ln">${Math.round(ln.dip)}</text>`;
  }
  return `<svg width="120" height="120" viewBox="-60 -60 120 120">${g}</svg>`;
}

// ------------------------------------------------------------------ Linhas e polígonos

const FEATURE_TYPES = {
  contato: { label: 'Contato', geom: 'line', color: '#111111', w: 3 },
  contato_inf: { label: 'Contato inferido', geom: 'line', color: '#111111', w: 3, dash: '10 7' },
  falha: { label: 'Falha', geom: 'line', color: '#d32f2f', w: 4 },
  falha_inf: { label: 'Falha inferida', geom: 'line', color: '#d32f2f', w: 4, dash: '10 7' },
  lineamento: { label: 'Lineamento / fratura', geom: 'line', color: '#7b1fa2', w: 3, dash: '3 7' },
  dique: { label: 'Dique / veio', geom: 'line', color: '#ef6c00', w: 4 },
  drenagem: { label: 'Drenagem', geom: 'line', color: '#1e88e5', w: 3 },
  estrada: { label: 'Estrada / acesso', geom: 'line', color: '#8d6e63', w: 4, dash: '12 5 3 5' },
  linha: { label: 'Outra linha', geom: 'line', color: '#c9ad74', w: 3 },
  unidade: { label: 'Unidade / litologia', geom: 'polygon', color: '#737645' },
  aflor_area: { label: 'Área de afloramento', geom: 'polygon', color: '#ef6c00' },
  alteracao: { label: 'Zona de alteração', geom: 'polygon', color: '#ab47bc' },
  poligono: { label: 'Outro polígono', geom: 'polygon', color: '#c9ad74' },
};
const featureStyle = f => {
  const t = FEATURE_TYPES[f.ftype] || FEATURE_TYPES[f.geom === 'polygon' ? 'poligono' : 'linha'];
  return { color: f.color || t.color, weight: t.w || 3, dashArray: t.dash || null, fillColor: f.color || t.color, fillOpacity: f.geom === 'polygon' ? 0.22 : 0, opacity: 0.95 };
};
const featuresLayer = L.layerGroup().addTo(lmap);
const structLayer = L.layerGroup().addTo(lmap);

function featureLength(coords, closed) {
  let d = 0;
  for (let i = 1; i < coords.length; i++) d += distance(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
  if (closed && coords.length > 2) d += distance(coords.at(-1)[0], coords.at(-1)[1], coords[0][0], coords[0][1]);
  return d;
}
function featureArea(coords) {
  if (coords.length < 3) return 0;
  const z = lonLatToUtm(coords[0][0], coords[0][1]);
  const pts = coords.map(c => { const u = lonLatToUtm(c[0], c[1], z.zone, z.south); return [u.e, u.n]; });
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return Math.abs(a / 2);
}
const fmtArea = a => (a >= 10000 ? `${(a / 10000).toFixed(2).replace('.', ',')} ha` : `${Math.round(a)} m²`);
function featureSummary(f) {
  return f.geom === 'polygon' ? `${fmtArea(featureArea(f.coords))} · perímetro ${fmtDist(featureLength(f.coords, true))}` : fmtDist(featureLength(f.coords));
}

function renderFeatures() {
  featuresLayer.clearLayers();
  if (!S.tf) return;
  const hidden = new Set(S.layers.filter(l => !l.visible).map(l => l.id));
  for (const f of S.features) {
    if (hidden.has(f.layer) || f.id === S.draw?.feature?.id) continue;
    const lls = f.coords.map(c => pix2ll(...S.tf.toPix(c[0], c[1])));
    const sel = S.selectedF === f.id;
    const st = featureStyle(f);
    const shape = f.geom === 'polygon' ? L.polygon(lls, { ...st, interactive: false }) : L.polyline(lls, { ...st, interactive: false });
    if (sel) featuresLayer.addLayer(f.geom === 'polygon' ? L.polygon(lls, { color: '#fff', weight: st.weight + 5, fill: false, interactive: false }) : L.polyline(lls, { color: '#fff', weight: st.weight + 5, interactive: false }));
    featuresLayer.addLayer(shape);
    // faixa larga e invisível para facilitar o toque
    const hit = (f.geom === 'polygon' ? L.polygon : L.polyline)(lls, { color: '#000', opacity: 0, weight: 22, fill: f.geom === 'polygon', fillOpacity: 0 });
    hit.on('click', e => {
      L.DomEvent.stopPropagation(e);
      if (S.draw) return drawAdd(S.tf.toLonLat(...ll2pix(e.latlng)));
      if (S.measure) { S.measure.push(S.tf.toLonLat(...ll2pix(e.latlng))); return updateMeasure(); }
      if (S.selectedF === f.id) { S.selectedF = null; renderFeatures(); editFeature(f); }
      else { S.selectedF = f.id; S.selFAt = e.latlng; if (S.selected) { S.selected = null; renderPoints(); } renderFeatures(); }
    });
    if (sel) hit.bindTooltip(`<b>${esc(f.name)}</b> · ${esc(FEATURE_TYPES[f.ftype]?.label || '')}<br>${featureSummary(f)}<br><small>toque de novo para abrir</small>`, { permanent: true, direction: 'top', className: 'sel-tip', sticky: false });
    featuresLayer.addLayer(hit);
    if (sel) hit.openTooltip(S.selFAt || lls[Math.floor(lls.length / 2)]);
  }
}

async function saveFeature(f) {
  f.updated = new Date().toISOString();
  await db.put('features', f);
  const i = S.features.findIndex(x => x.id === f.id);
  if (i >= 0) S.features[i] = f; else S.features.push(f);
  renderFeatures();
}

function featureName(ftype) {
  const base = FEATURE_TYPES[ftype]?.label.split(' /')[0] || 'Feição';
  const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} (\\d+)$`);
  let max = 0;
  for (const f of S.features) { const m = String(f.name).match(re); if (m) max = Math.max(max, Number(m[1])); }
  return `${base} ${max + 1}`;
}

// Desenho: toques no mapa, a mira ou o GPS acrescentam vértices.
const drawLine = L.polyline([], { color: '#e2cda0', weight: 3, interactive: false }).addTo(lmap);
const drawDots = L.layerGroup().addTo(lmap);
function chooseDraw() {
  if (!S.tf) return toast('Abra um mapa primeiro');
  openSheet(`
    <div class="sheet-head"><h2>Desenhar</h2><button class="x" data-close>✕</button></div>
    <ul class="menu">
      <li><button data-g="line">〰️ Linha (contato, falha, drenagem…)</button></li>
      <li><button data-g="polygon">⬠ Polígono (unidade, área…)</button></li>
    </ul>
    <p class="hint">Acrescente vértices tocando no mapa, pela mira do centro da tela ou pela sua posição do GPS (bom para seguir um contato andando).</p>`);
  $('#sheet').querySelectorAll('[data-g]').forEach(b => (b.onclick = () => { closeSheet(); startDraw(b.dataset.g); }));
}
function startDraw(geom, feature = null) {
  if (S.measure) setMeasure(false);
  S.selected = null; S.selectedF = null;
  S.draw = { geom, feature, coords: feature ? feature.coords.map(c => [...c]) : [] };
  $('#drawbar').hidden = false;
  $('#btn-draw').classList.add('on');
  renderPoints(); renderFeatures(); updateDraw();
}
function endDraw() {
  S.draw = null;
  $('#drawbar').hidden = true;
  $('#btn-draw').classList.remove('on');
  drawLine.setLatLngs([]); drawDots.clearLayers();
  renderFeatures();
}
function updateDraw() {
  const d = S.draw;
  if (!d) return;
  const lls = d.coords.map(c => pix2ll(...S.tf.toPix(c[0], c[1])));
  drawLine.setLatLngs(d.geom === 'polygon' && lls.length > 2 ? [...lls, lls[0]] : lls);
  drawDots.clearLayers();
  lls.forEach((ll, i) => drawDots.addLayer(L.circleMarker(ll, { radius: i === lls.length - 1 ? 7 : 5, color: '#14213a', weight: 2, fillColor: i === lls.length - 1 ? '#ff1744' : '#e2cda0', fillOpacity: 1, interactive: false })));
  const n = d.coords.length;
  let txt = `${d.geom === 'polygon' ? 'Polígono' : 'Linha'} · ${n} vértice${n === 1 ? '' : 's'}`;
  if (n >= 2) txt += ` · ${d.geom === 'polygon' && n > 2 ? fmtArea(featureArea(d.coords)) : fmtDist(featureLength(d.coords))}`;
  if (!n) txt += ' · toque no mapa';
  $('#draw-total').textContent = txt;
}
function drawAdd(c) { if (!S.draw) return; S.draw.coords.push(c); updateDraw(); }
function drawFinish() {
  const d = S.draw;
  const min = d.geom === 'polygon' ? 3 : 2;
  if (d.coords.length < min) return toast(`Precisa de pelo menos ${min} vértices`);
  if (d.feature) {
    const f = d.feature;
    f.coords = d.coords;
    endDraw();
    saveFeature(f).then(() => toast(`${f.name}: vértices salvos`));
    return;
  }
  const ftype = d.geom === 'polygon' ? (S.settings.lastPolyType || 'unidade') : (S.settings.lastLineType || 'contato');
  const f = { id: uid(), geom: d.geom, ftype, name: featureName(ftype), coords: d.coords, layer: activeLayerId(), desc: '', lithology: '', color: '', created: new Date().toISOString() };
  endDraw();
  editFeature(f, true);
}

function editFeature(f, isNew = false) {
  const opts = Object.entries(FEATURE_TYPES).filter(([, t]) => t.geom === f.geom).map(([k, t]) => `<option value="${k}" ${k === f.ftype ? 'selected' : ''}>${t.label}</option>`).join('');
  const col = f.color || FEATURE_TYPES[f.ftype]?.color || '#c9ad74';
  openSheet(`
    <div class="sheet-head"><h2>${isNew ? 'Nova ' : ''}${f.geom === 'polygon' ? 'polígono' : 'linha'}</h2><button class="x" data-close>✕</button></div>
    <form id="fform">
      <div class="row2">
        <label>Nome<input name="name" value="${esc(f.name)}" autocomplete="off"></label>
        <label>Tipo<select name="ftype">${opts}</select></label>
      </div>
      <div class="row2">
        <label>Camada<select name="layer">${S.layers.map(l => `<option value="${l.id}" ${l.id === f.layer ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>
        <label>Cor<input name="color" type="color" value="${col}"></label>
      </div>
      <div class="coords">${f.coords.length} vértices · ${featureSummary(f)}</div>
      ${f.geom === 'polygon' ? `<label>Litologia / unidade<input name="lithology" value="${esc(f.lithology)}" autocomplete="off"></label>` : ''}
      <label>Descrição<textarea name="desc" rows="4">${esc(f.desc)}</textarea></label>
      <div class="actions">
        ${isNew ? '<button type="button" class="btn danger" id="f-discard">Descartar</button>' : '<button type="button" class="btn danger" id="f-del">Excluir</button><button type="button" class="btn" id="f-edit">Editar vértices</button>'}
        <button type="submit" class="btn primary">Salvar</button>
      </div>
    </form>`);
  const fm = $('#fform');
  let colorTouched = !!f.color;
  fm.color.oninput = () => { colorTouched = true; };
  fm.ftype.onchange = () => {
    if (!colorTouched) fm.color.value = FEATURE_TYPES[fm.ftype.value].color;
    if (isNew && /^\S+.* \d+$/.test(fm.name.value) && fm.name.value === featureName(f.ftype)) fm.name.value = featureName(fm.ftype.value);
  };
  if (isNew) $('#f-discard').onclick = () => { if (confirm('Descartar este desenho?')) closeSheet(); };
  else {
    $('#f-del').onclick = async () => {
      if (!confirm(`Excluir ${f.name}?`)) return;
      await db.del('features', f.id);
      S.features = S.features.filter(x => x.id !== f.id);
      S.selectedF = null;
      renderFeatures(); closeSheet();
    };
    $('#f-edit').onclick = () => { closeSheet(); if (!S.tf) return toast('Abra um mapa primeiro'); startDraw(f.geom, f); toast('Toque no mapa para acrescentar vértices; "Desfazer" apaga o último'); };
  }
  fm.onsubmit = async e => {
    e.preventDefault();
    const typeColor = FEATURE_TYPES[fm.ftype.value].color;
    Object.assign(f, {
      name: fm.name.value.trim() || f.name, ftype: fm.ftype.value, layer: fm.layer.value,
      color: colorTouched && fm.color.value.toLowerCase() !== typeColor.toLowerCase() ? fm.color.value : '',
      desc: fm.desc.value, lithology: fm.lithology ? fm.lithology.value.trim() : '',
    });
    S.settings[f.geom === 'polygon' ? 'lastPolyType' : 'lastLineType'] = f.ftype;
    saveSettings();
    await saveFeature(f);
    closeSheet();
    toast(`${f.name} salvo`);
  };
}

// ------------------------------------------------------------------ Estereograma

// ctx: { pointId, list } — medidas ainda não salvas do ponto aberto no formulário.
function stereoItems(src, ctx) {
  const out = [];
  for (const p of S.points) {
    if (src === 'point' && p.id !== ctx?.pointId) continue;
    if (src.startsWith('layer:') && p.layer !== src.slice(6)) continue;
    const list = ctx && p.id === ctx.pointId ? ctx.list : p.structures || [];
    for (const m of list) out.push({ ...m, point: p.name });
    // medidas digitadas nos campos de texto livre (ex.: "120/35; 130/40")
    const fr = ctx && p.id === ctx.pointId ? ctx.free?.() : { sn: p.sn, ln: p.ln };
    for (const k of ['sn', 'ln']) for (const part of String(fr?.[k] || '').split(/[;\n]+/)) {
      const v = parseStruct(part.replace(/\(.*?\)/g, ''));
      if (v) out.push({ kind: k, ...v, point: p.name });
    }
  }
  if ((src === 'point' || src === 'all') && ctx && !S.points.some(p => p.id === ctx.pointId)) {
    for (const m of ctx.list) out.push(m);
    const fr = ctx.free?.() || {};
    for (const k of ['sn', 'ln']) for (const part of String(fr[k] || '').split(/[;\n]+/)) { const v = parseStruct(part.replace(/\(.*?\)/g, '')); if (v) out.push({ kind: k, ...v }); }
  }
  return out.filter(m => m.az !== '' && m.dip !== '' && m.az != null && m.dip != null);
}
function showStereo(ctx, geomOnly = '') {
  const o = S.stereoOpts || (S.stereoOpts = { circles: true, poles: true, density: false, stats: true, off: {} });
  let src = ctx ? 'point' : 'all';
  const el = document.createElement('div');
  el.className = 'ph-view stereo';
  const srcOpts = () => `${ctx ? '<option value="point">Este ponto</option>' : ''}<option value="all">Todos os pontos</option>` +
    S.layers.map(l => `<option value="layer:${l.id}">Camada: ${esc(l.name)}</option>`).join('');
  el.innerHTML = `
    <div class="cl-head"><b>Estereograma</b><button class="x" id="sn-close">✕</button></div>
    <label>Medidas de<select id="sn-src">${srcOpts()}</select></label>
    <label>Mostrar<select id="sn-geom"><option value="">Planos e linhas</option><option value="line">Só linhas (Ln, eixos, estrias)</option><option value="plane">Só planos (Sn, S0, falhas…)</option></select></label>
    <div class="sn-kinds" id="sn-kinds"></div>
    <div class="sn-opts">
      <label class="check"><input type="checkbox" data-o="circles"> Planos (ciclográficas)</label>
      <label class="check"><input type="checkbox" data-o="poles"> Polos dos planos</label>
      <label class="check"><input type="checkbox" data-o="density"> Densidade (contorno)</label>
      <label class="check"><input type="checkbox" data-o="stats"> Plano médio e eixo π</label>
    </div>
    <div class="sn-svg" id="sn-svg"></div>
    <div class="cl-btns"><button class="btn" id="sn-svgdl">Salvar SVG</button><button class="btn primary" id="sn-png">Compartilhar imagem</button></div>`;
  document.body.appendChild(el);
  el.querySelector('#sn-src').value = src;
  let geom = geomOnly;
  el.querySelector('#sn-geom').value = geom;
  el.querySelector('#sn-geom').onchange = e => { geom = e.target.value; draw(); };
  el.querySelectorAll('[data-o]').forEach(c => { c.checked = !!o[c.dataset.o]; c.onchange = () => { o[c.dataset.o] = c.checked; draw(); }; });
  let svg = '';
  const title = () => (geom === 'line' ? 'Ln · ' : geom === 'plane' ? 'Sn · ' : '') + (src === 'point' ? `Ponto ${ctx?.name?.() || S.points.find(p => p.id === ctx?.pointId)?.name || ''}` : src === 'all' ? 'Todos os pontos' : `Camada ${S.layers.find(l => 'layer:' + l.id === src)?.name || ''}`);
  const draw = () => {
    const all = stereoItems(src, ctx).filter(m => !geom || STRUCT_KINDS[m.kind]?.geom === geom);
    const kinds = [...new Set(all.map(m => m.kind))];
    el.querySelector('#sn-kinds').innerHTML = kinds.length ? kinds.map(k => `<label class="chip"><input type="checkbox" data-k="${k}" ${o.off[k] ? '' : 'checked'}><span style="background:${KIND_COLORS[k] || '#555'}"></span>${STRUCT_KINDS[k]?.label || k}</label>`).join('') : '';
    el.querySelectorAll('[data-k]').forEach(c => (c.onchange = () => { o.off[c.dataset.k] = !c.checked; draw(); }));
    const items = all.filter(m => !o.off[m.kind]);
    svg = stereonetSvg(items, { ...o, title: title() });
    el.querySelector('#sn-svg').innerHTML = items.length ? svg : '<p class="hint">Nenhuma medida estrutural aqui ainda.</p>' + svg;
  };
  el.querySelector('#sn-src').onchange = e => { src = e.target.value; draw(); };
  el.querySelector('#sn-close').onclick = () => el.remove();
  const fname = () => `estereograma-${safeName(title())}`;
  el.querySelector('#sn-svgdl').onclick = () => shareOrDownload(new Blob([svg], { type: 'image/svg+xml' }), `${fname()}.svg`);
  el.querySelector('#sn-png').onclick = () => shareOrDownload(svgToPng(svg, 3), `${fname()}.png`);
  draw();
}
async function svgToPng(svg, scale) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
  const c = document.createElement('canvas');
  c.width = img.width * scale; c.height = img.height * scale;
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  return new Promise(res => c.toBlob(res, 'image/png'));
}

// ------------------------------------------------------------------ Início

const APP_VERSION = '0.16.1';

// Altura real da tela. No iOS 26, o app aberto pela Tela de Início recebe uma janela mais curta
// que a tela (falta a altura da barra de status) e corta o que é "fixed" no fim dessa janela.
// Quando isso acontece, o app passa a usar a altura física e posicionamento absoluto.
function fitHeight() {
  const portrait = window.matchMedia('(orientation: portrait)').matches;
  const phys = portrait ? Math.max(screen.height, screen.width) : Math.min(screen.height, screen.width);
  const gap = navigator.standalone ? phys - window.innerHeight : 0;
  const h = gap > 8 ? phys : window.innerHeight;
  document.documentElement.classList.toggle('ios-gap', gap > 8);
  document.documentElement.style.setProperty('--app-h', `${h}px`);
  fitHeight.info = `tela ${phys} · janela ${window.innerHeight}${navigator.standalone ? ' · app' : ''}`;
}
fitHeight();
window.addEventListener('resize', fitHeight);
window.addEventListener('orientationchange', () => setTimeout(fitHeight, 300));

async function init() {
  $('#btn-menu').onclick = showMenu;
  $('#btn-maps').onclick = quickMaps;
  $('#btn-layers').onclick = quickLayers;
  $('#coordpill').onclick = coordActions;
  $('#btn-measure').onclick = () => setMeasure(!S.measure);
  $('#measure-undo').onclick = () => { if (S.measure?.length) { S.measure.pop(); updateMeasure(); } };
  $('#measure-done').onclick = () => setMeasure(false);
  $('#btn-back').onclick = () => showLibrary();
  $('#map-title').onclick = () => showLibrary();
  $('#lib-menu').onclick = showMenu;
  document.querySelectorAll('#library .tabbar button').forEach(b => (b.onclick = () => {
    if (b.dataset.view === 'library') showLibrary();
    else if (b.dataset.view === 'campo') showCampo();
    else showSettings();
  }));
  $('#lib-add').onclick = () => (S.libTab === 'layers' ? newLayer() : chooseImport());
  $('#lib-file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importMapFile(f); };
  document.querySelectorAll('#library .seg button').forEach(b => (b.onclick = () => showLibrary(b.dataset.tab)));
  $('#btn-follow').onclick = () => setFollow(!S.follow);
  $('#info').addEventListener('click', e => {
    if (e.target.closest('#stop-rec')) stopRecording();
    else if (e.target.closest('#stop-target')) setTarget(null);
  });
  $('#btn-compass').onclick = toggleCompass;
  $('#btn-add').onclick = () => addPointAtGps();
  $('#btn-rec').onclick = () => (S.rec ? stopRecording() : startRecording());
  $('#btn-points').onclick = showPoints;
  $('#btn-draw').onclick = () => (S.draw ? drawFinish() : chooseDraw());
  $('#draw-gps').onclick = () => { if (!S.gps) return toast('Aguardando o sinal do GPS…'); drawAdd([S.gps.lon, S.gps.lat]); };
  $('#draw-cross').onclick = () => { const c = centerLonLat(); if (c) drawAdd(c); };
  $('#draw-undo').onclick = () => { if (S.draw?.coords.length) { S.draw.coords.pop(); updateDraw(); } };
  $('#draw-done').onclick = drawFinish;
  $('#draw-cancel').onclick = () => { if (!S.draw.coords.length || confirm('Cancelar o desenho?')) endDraw(); };

  const saved = await db.get('settings', 'main');
  if (saved) S.settings = { ...DEFAULT_SETTINGS, ...saved };
  if (!S.settings.namingV2) { S.settings.naming = 'dia'; S.settings.namingV2 = true; }
  rebuildTypes();
  renderQuick();
  S.maps = await db.getAll('maps');
  S.points = await db.getAll('points');
  S.layers = (await db.get('settings', 'layers')) || [{ id: 'default', name: 'Pontos de campo', visible: true }];
  for (const p of S.points) if (!p.layer || !S.layers.some(l => l.id === p.layer)) p.layer = S.layers[0].id;
  S.tracks = await db.getAll('tracks');
  S.features = await db.getAll('features');
  for (const f of S.features) if (!S.layers.some(l => l.id === f.layer)) f.layer = S.layers[0].id;
  S.photos = await db.getAll('photos');
  // Remove fotos de pontos que não chegaram a ser salvos.
  for (const ph of S.photos.filter(ph => !S.points.some(p => p.id === ph.pointId))) db.del('photos', ph.id);
  S.photos = S.photos.filter(ph => S.points.some(p => p.id === ph.pointId));
  if (S.settings.recordingId) {
    S.rec = S.tracks.find(t => t.id === S.settings.recordingId) || null;
    if (S.rec) { trackStats(S.rec); const a = S.rec.pts.filter(p => p[2] != null).pop(); S.rec._ref = a ? a[2] : null; startRecording(true); toast('Continuando o caminhamento que estava sendo gravado'); }
  }
  showLibrary('maps');
  startGps();
  autoCompass();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // Atualização: procura versão nova ao abrir e ao voltar para o app; quando a nova
    // versão assume, recarrega (ou espera fechar o formulário aberto).
    const hadCtrl = !!navigator.serviceWorker.controller;
    let reloading = false;
    const reloadNow = () => { if (!reloading) { reloading = true; location.reload(); } };
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadCtrl) return;
      if ($('#sheet').hidden) reloadNow();
      else { toast('Nova versão instalada — será aplicada ao fechar este formulário'); S.pendingReload = true; }
    });
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
      const check = () => reg.update().catch(() => {});
      check();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        if (S.pendingReload && $('#sheet').hidden) reloadNow(); else check();
      });
    }).catch(e => console.warn('SW', e));
  }
}

init().catch(e => { console.error(e); alert('Erro ao iniciar: ' + e.message); });

// Exposto para testes automatizados.
window.__appmap = { S, importMapFile, openMap, onPosition, lmap, showLibrary, onClinoOrientation, renderPoints, renderFeatures, editFeature, drawAdd, startDrawForTest: startDraw };
