import L from 'leaflet';
import { db, uid } from './db.js';
import { loadMapFile, CrsNeeded } from './loaders.js';
import { mapTransform, lonLatToUtm, distance, bearing, parseCrs } from './georef.js';
import { toGeoJSON, toCSV, toKML, toKMZ, toXLSX, shareOrDownload } from './export.js';

// ------------------------------------------------------------------ Estado

const DEFAULT_TEMPLATE = `Código da amostra:
Cor:
Granulação:
Textura / estrutura:
Alteração / intemperismo:
Magnetismo:
Reação com HCl:
Observações:`;

const TYPES = {
  afloramento: { label: 'Afloramento', color: '#e53935', shape: 'circle' },
  amostra: { label: 'Amostra', color: '#1e88e5', shape: 'square' },
  contato: { label: 'Contato', color: '#43a047', shape: 'triangle' },
  estrutura: { label: 'Estrutura', color: '#fb8c00', shape: 'diamond' },
  foto: { label: 'Foto', color: '#8e24aa', shape: 'circle' },
  outro: { label: 'Outro', color: '#616161', shape: 'star' },
};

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
};

const S = {
  settings: { ...DEFAULT_SETTINGS },
  maps: [],
  current: null, // registro do mapa aberto
  tf: null, // transformação do mapa aberto
  overlay: null,
  overlayUrl: null,
  points: [],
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
});
const pointsLayer = L.layerGroup().addTo(lmap);
const gpsLayer = L.layerGroup().addTo(lmap);
const targetLine = L.polyline([], { color: '#ff1744', weight: 3, dashArray: '8 6', interactive: false }).addTo(lmap);

const pix2ll = (px, py) => L.latLng(-py, px);
const ll2pix = ll => [ll.lng, -ll.lat];

function insideMap(px, py, margin = 0) {
  return S.current && px >= -margin && py >= -margin && px <= S.current.w + margin && py <= S.current.h + margin;
}

async function openMap(rec) {
  if (S.overlay) { lmap.removeLayer(S.overlay); S.overlay = null; }
  if (S.overlayUrl) { URL.revokeObjectURL(S.overlayUrl); S.overlayUrl = null; }
  S.current = rec;
  S.tf = rec ? mapTransform(rec) : null;
  $('#empty').hidden = !!rec;
  $('#map-title').textContent = rec ? rec.name : 'App Map';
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
  renderPoints();
  renderGps();
  updateScale();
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

// ------------------------------------------------------------------ Pontos

function markerSvg(type, size = 22) {
  const t = TYPES[type] || TYPES.outro;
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

function pointIcon(p) {
  const label = S.settings.showLabels ? `<span class="plabel">${esc(p.name)}</span>` : '';
  return L.divIcon({ className: 'pmarker', html: markerSvg(p.type) + label, iconSize: [22, 22], iconAnchor: [11, 11] });
}

function renderPoints() {
  pointsLayer.clearLayers();
  if (!S.tf) return;
  for (const p of S.points) {
    const [px, py] = S.tf.toPix(p.lon, p.lat);
    if (!insideMap(px, py, 50)) continue;
    const m = L.marker(pix2ll(px, py), { icon: pointIcon(p), keyboard: false });
    m.on('click', () => editPoint(p));
    pointsLayer.addLayer(m);
  }
}

function nextName() {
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
  return {
    id: uid(), name: nextName(), type: S.settings.defaultType || 'afloramento',
    lon, lat, alt: null, acc: null, source: 'mapa',
    outcropType: '', lithology: '', mineralogy: '', ln: '', sn: '',
    outcrop: '', sample: '', notes: '',
    created: new Date().toISOString(), ...extra,
  };
}

function addPointAtGps() {
  if (!S.gps) return toast('Aguardando o sinal do GPS…');
  const g = S.gps;
  editPoint(newPoint(g.lon, g.lat, { alt: g.alt, acc: g.acc, source: 'gps' }), true);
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

function editPoint(p, isNew = false) {
  const typeOpts = Object.entries(TYPES).map(([k, t]) => `<option value="${k}" ${k === p.type ? 'selected' : ''}>${t.label}</option>`).join('');
  openSheet(`
    <div class="sheet-head"><h2>${isNew ? 'Novo ponto' : 'Ponto'}</h2><button class="x" data-close>✕</button></div>
    <form id="pform">
      <div class="row2">
        <label>Nome<input name="name" value="${esc(p.name)}" autocomplete="off"></label>
        <label>Tipo<select name="type">${typeOpts}</select></label>
      </div>
      <div class="coords" id="pcoords">${fmtCoords(p.lon, p.lat)}${p.acc != null ? `<br>Precisão ±${Math.round(p.acc)} m` : ''}${p.alt != null ? ` · Alt. ${Math.round(p.alt)} m` : ''}</div>
      <button type="button" class="btn small" id="use-gps">Usar posição atual do GPS</button>
      <div class="row2">
        <label>Tipo de afloramento<input name="outcropType" list="outcrop-types" value="${esc(p.outcropType)}" autocomplete="off"></label>
        <label>Litologia<input name="lithology" value="${esc(p.lithology)}" autocomplete="off"></label>
      </div>
      <datalist id="outcrop-types">${OUTCROP_TYPES.map(t => `<option value="${t}">`).join('')}</datalist>
      <label>Descrição do afloramento<textarea name="outcrop" rows="4">${esc(p.outcrop)}</textarea></label>
      <div class="row2">
        <label>Medidas Ln<textarea name="ln" rows="2" placeholder="ex.: 120/35">${esc(p.ln)}</textarea></label>
        <label>Medidas Sn<textarea name="sn" rows="2" placeholder="ex.: 210/45">${esc(p.sn)}</textarea></label>
      </div>
      <label>Mineralogia<input name="mineralogy" value="${esc(p.mineralogy)}" autocomplete="off"></label>
      <label>Descrição da amostra
        <textarea name="sample" rows="6">${esc(p.sample)}</textarea></label>
      <button type="button" class="btn small" id="use-template">Inserir modelo de descrição</button>
      <label>Observações<textarea name="notes" rows="3">${esc(p.notes)}</textarea></label>
      <div class="actions">
        ${isNew ? '' : '<button type="button" class="btn danger" id="del">Excluir</button>'}
        ${isNew ? '' : '<button type="button" class="btn" id="goto">Navegar até</button>'}
        <button type="submit" class="btn primary">Salvar</button>
      </div>
    </form>`);
  const f = $('#pform');
  $('#use-gps').onclick = () => {
    if (!S.gps) return toast('Sem sinal de GPS ainda');
    Object.assign(p, { lon: S.gps.lon, lat: S.gps.lat, alt: S.gps.alt, acc: S.gps.acc, source: 'gps' });
    $('#pcoords').innerHTML = `${fmtCoords(p.lon, p.lat)}<br>Precisão ±${Math.round(p.acc)} m${p.alt != null ? ` · Alt. ${Math.round(p.alt)} m` : ''}`;
  };
  $('#use-template').onclick = () => {
    const ta = f.sample;
    ta.value = ta.value.trim() ? `${ta.value.trimEnd()}\n\n${S.settings.template}` : S.settings.template;
    ta.focus();
  };
  if (!isNew) {
    $('#del').onclick = async () => {
      if (!confirm(`Excluir o ponto ${p.name}?`)) return;
      await db.del('points', p.id);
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
      ln: f.ln.value.trim(), sn: f.sn.value.trim(),
      outcrop: f.outcrop.value, sample: f.sample.value, notes: f.notes.value,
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

function onPosition(pos) {
  const c = pos.coords;
  S.gps = { lon: c.longitude, lat: c.latitude, acc: c.accuracy, alt: c.altitude, speed: c.speed, gpsHeading: c.heading, t: pos.timestamp };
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
  if (!g) { info.innerHTML = '<span class="muted">Aguardando GPS…</span>'; return; }
  let html = `${fmtCoords(g.lon, g.lat)}<br>±${Math.round(g.acc)} m${g.alt != null ? ` · Alt. ${Math.round(g.alt)} m` : ''}`;
  if (S.target) {
    const d = distance(g.lon, g.lat, S.target.lon, S.target.lat);
    const b = bearing(g.lon, g.lat, S.target.lon, S.target.lat);
    html += `<div class="target">→ ${esc(S.target.name)}: ${d >= 1000 ? (d / 1000).toFixed(2) + ' km' : Math.round(d) + ' m'} · rumo ${Math.round(b)}° <button id="stop-target">parar</button></div>`;
  }
  if (!S.tf) { info.innerHTML = html; bindTargetStop(); return; }
  const [px, py] = S.tf.toPix(g.lon, g.lat);
  const inside = insideMap(px, py);
  if (!inside) html = `<div class="warn">Você está fora da área deste mapa</div>${html}`;
  info.innerHTML = html;
  bindTargetStop();

  const ll = pix2ll(px, py);
  const rad = g.acc / S.tf.mPerPx;
  let hdg = S.heading != null ? S.heading : (g.speed > 1 && g.gpsHeading != null ? g.gpsHeading : null);
  const rot = hdg != null ? hdg + northAngle(g.lon, g.lat) : null;
  const html2 = `<div class="gps-dot">${rot != null ? `<div class="gps-cone" style="transform:rotate(${rot}deg)"></div>` : ''}<div class="gps-core"></div></div>`;
  if (!gpsMarker) {
    accCircle = L.circle(ll, { radius: rad, color: '#1e88e5', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(gpsLayer);
    gpsMarker = L.marker(ll, { zIndexOffset: 1000, icon: L.divIcon({ className: 'gps-wrap', html: html2, iconSize: [60, 60], iconAnchor: [30, 30] }), interactive: false, keyboard: false }).addTo(gpsLayer);
  } else {
    accCircle.setLatLng(ll).setRadius(rad);
    gpsMarker.setLatLng(ll);
    const el = gpsMarker.getElement();
    if (el) el.innerHTML = html2;
  }
  if (S.target) {
    const [tx, ty] = S.tf.toPix(S.target.lon, S.target.lat);
    targetLine.setLatLngs([ll, pix2ll(tx, ty)]);
  }
  if (S.follow && inside) lmap.panTo(ll, { animate: true });
}

function bindTargetStop() {
  const b = $('#stop-target');
  if (b) b.onclick = () => setTarget(null);
}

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
  if (!onOrientation.raf) onOrientation.raf = requestAnimationFrame(() => { onOrientation.raf = 0; renderGps(); });
}
async function toggleCompass() {
  const btn = $('#btn-compass');
  if (btn.classList.contains('on')) {
    window.removeEventListener('deviceorientation', onOrientation);
    window.removeEventListener('deviceorientationabsolute', onOrientation);
    btn.classList.remove('on'); S.heading = null; renderGps(); return;
  }
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r !== 'granted') return toast('Permissão da bússola negada');
    }
  } catch (e) { return toast('Bússola indisponível: ' + e.message); }
  window.addEventListener('deviceorientation', onOrientation);
  window.addEventListener('deviceorientationabsolute', onOrientation);
  btn.classList.add('on');
}

// ------------------------------------------------------------------ Mapas (lista / importação)

async function importMapFile(file, crsOverride) {
  showBusy(`Processando ${file.name}…<br><small>Mapas grandes podem levar alguns segundos.</small>`);
  try {
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    const r = await loadMapFile(file, { maxPx: Number(S.settings.quality) || DEFAULT_SETTINGS.quality, crsOverride });
    const rec = { id: uid(), name: file.name.replace(/\.(pdf|tiff?)$/i, ''), created: new Date().toISOString(), ...r };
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
  const [px, py] = mapTransform(rec).toPix(S.gps.lon, S.gps.lat);
  return px >= 0 && py >= 0 && px <= rec.w && py <= rec.h;
}

function showMaps() {
  const items = S.maps.map(m => `
    <li data-id="${m.id}" class="${S.current?.id === m.id ? 'active' : ''}">
      <div class="li-main" data-open="${m.id}">
        <b>${esc(m.name)}</b>
        <small>${m.source} · ${new Date(m.created).toLocaleDateString('pt-BR')}${containsGps(m) ? ' · <span class="here">📍 você está aqui</span>' : ''}</small>
      </div>
      <button class="icon" data-rename="${m.id}" title="Renomear">✎</button>
      <button class="icon" data-del="${m.id}" title="Excluir">🗑</button>
    </li>`).join('');
  openSheet(`
    <div class="sheet-head"><h2>Mapas</h2><button class="x" data-close>✕</button></div>
    <label class="btn primary file">Importar mapa (GeoPDF ou GeoTIFF)
      <input type="file" id="mapfile" accept=".pdf,.tif,.tiff,application/pdf,image/tiff" hidden></label>
    <ul class="list">${items || '<li class="muted">Nenhum mapa ainda.</li>'}</ul>`);
  $('#mapfile').onchange = e => { const f = e.target.files[0]; if (f) importMapFile(f); };
  const sheet = $('#sheet');
  sheet.querySelectorAll('[data-open]').forEach(el => (el.onclick = () => { openMap(S.maps.find(m => m.id === el.dataset.open)); closeSheet(); }));
  sheet.querySelectorAll('[data-rename]').forEach(el => (el.onclick = async () => {
    const m = S.maps.find(x => x.id === el.dataset.rename);
    const n = prompt('Novo nome do mapa', m.name);
    if (!n) return;
    m.name = n.trim();
    await db.put('maps', m);
    if (S.current?.id === m.id) $('#map-title').textContent = m.name;
    showMaps();
  }));
  sheet.querySelectorAll('[data-del]').forEach(el => (el.onclick = async () => {
    const m = S.maps.find(x => x.id === el.dataset.del);
    if (!confirm(`Remover o mapa "${m.name}" do app? Os pontos não são apagados.`)) return;
    await db.del('maps', m.id);
    S.maps = S.maps.filter(x => x.id !== m.id);
    if (S.current?.id === m.id) await openMap(S.maps[0] || null);
    showMaps();
  }));
}

// ------------------------------------------------------------------ Lista de pontos

function showPoints() {
  const g = S.gps;
  const rows = [...S.points].sort((a, b) => a.created < b.created ? 1 : -1).map(p => {
    const d = g ? distance(g.lon, g.lat, p.lon, p.lat) : null;
    return `<li><div class="li-main" data-pt="${p.id}">
      <span class="sym">${markerSvg(p.type, 18)}</span>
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
    <h3>Exportar pontos com descrições</h3>
    <p class="hint">KMZ/KML abrem no Google Earth, Google Maps (Meus Mapas) e ArcGIS. GeoJSON abre no QGIS e ArcGIS.</p>
    <div class="row2">
      <button class="btn" id="ex-kmz">KMZ</button>
      <button class="btn" id="ex-kml">KML</button>
      <button class="btn" id="ex-geojson">GeoJSON</button>
      <button class="btn" id="ex-csv">CSV</button>
    </div>
    <h3>Restaurar</h3>
    <label class="btn file">Restaurar backup (.json)<input type="file" id="restore" accept=".json,application/json" hidden></label>`);
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  $('#ex-geojson').onclick = () => shareOrDownload(new Blob([toGeoJSON(S.points, TYPES)], { type: 'application/geo+json' }), `pontos-${stamp}.geojson`);
  $('#ex-kml').onclick = () => shareOrDownload(new Blob([toKML(S.points, TYPES)], { type: 'application/vnd.google-earth.kml+xml' }), `pontos-${stamp}.kml`);
  $('#ex-kmz').onclick = () => shareOrDownload(toKMZ(S.points, TYPES), `pontos-${stamp}.kmz`);
  $('#ex-xlsx').onclick = () => shareOrDownload(toXLSX(S.points, TYPES), `tabela-pontos-${stamp}.xlsx`);
  $('#ex-csv').onclick = () => shareOrDownload(new Blob(['\ufeff' + toCSV(S.points, TYPES)], { type: 'text/csv' }), `pontos-${stamp}.csv`);
  $('#ex-backup').onclick = async () => {
    const data = { app: 'App Map', version: 1, exported: new Date().toISOString(), settings: S.settings, points: S.points };
    const ok = await shareOrDownload(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), `backup-appmap-${stamp}.json`);
    if (ok) { S.settings.lastBackup = new Date().toISOString(); saveSettings(); showExport(); }
  };
  $('#restore').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!Array.isArray(data.points)) throw new Error('arquivo sem pontos');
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
      <label>Modelo de descrição da amostra<textarea name="template" rows="10">${esc(s.template)}</textarea></label>
      <button type="button" class="btn small" id="tpl-reset">Voltar ao modelo padrão</button>
      <div class="row2">
        <label>Prefixo dos pontos<input name="prefix" value="${esc(s.prefix)}"></label>
        <label>Próximo número<input name="counter" type="number" min="1" value="${s.counter}"></label>
      </div>
      <label>Declinação magnética (°, oeste negativo)<input name="declination" type="number" step="0.1" value="${s.declination}"></label>
      <p class="hint">Usada para corrigir a direção da bússola do iPhone. Em boa parte do Brasil fica entre −20° e −24°.</p>
      <label class="check"><input type="checkbox" name="showLabels" ${s.showLabels ? 'checked' : ''}> Mostrar nomes dos pontos no mapa</label>
      <label>Qualidade dos mapas importados<select name="quality">
        <option value="8000000" ${s.quality == 8000000 ? 'selected' : ''}>Normal (8 MP, mais leve)</option>
        <option value="16000000" ${s.quality == 16000000 ? 'selected' : ''}>Alta (16 MP)</option>
      </select></label>
      <p class="hint">Vale para os próximos mapas importados.</p>
      <div class="actions"><button class="btn primary" type="submit">Salvar</button></div>
    </form>`);
  const f = $('#sform');
  $('#tpl-reset').onclick = () => { f.template.value = DEFAULT_TEMPLATE; };
  f.onsubmit = async e => {
    e.preventDefault();
    Object.assign(s, {
      template: f.template.value, prefix: f.prefix.value, counter: Math.max(1, parseInt(f.counter.value) || 1),
      declination: parseFloat(f.declination.value) || 0, showLabels: f.showLabels.checked, quality: Number(f.quality.value),
    });
    await saveSettings();
    renderPoints();
    closeSheet();
    toast('Configurações salvas');
  };
}

// ------------------------------------------------------------------ Menu, folhas, avisos

function showMenu() {
  openSheet(`
    <div class="sheet-head"><h2>App Map</h2><button class="x" data-close>✕</button></div>
    <ul class="menu">
      <li><button data-act="maps">🗺️ Mapas</button></li>
      <li><button data-act="points">📍 Pontos</button></li>
      <li><button data-act="export">💾 Exportar e backup</button></li>
      <li><button data-act="wake">${S.wakeLock ? '🔆 Tela sempre ligada: ativada' : '🔅 Manter a tela ligada'}</button></li>
      <li><button data-act="settings">⚙️ Configurações</button></li>
      <li><button data-act="help">❔ Como usar</button></li>
    </ul>
    <p class="hint">Versão ${APP_VERSION}</p>`);
  $('#sheet').querySelectorAll('[data-act]').forEach(b => (b.onclick = () => {
    ({ maps: showMaps, points: showPoints, export: showExport, settings: showSettings, help: showHelp, wake: toggleWake })[b.dataset.act]();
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
function closeSheet() { $('#sheet').hidden = true; $('#backdrop').hidden = true; $('#sheet').innerHTML = ''; }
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

// ------------------------------------------------------------------ Início

const APP_VERSION = '0.2.0';

async function init() {
  $('#btn-menu').onclick = showMenu;
  $('#map-title').onclick = showMaps;
  $('#btn-follow').onclick = () => setFollow(!S.follow);
  $('#btn-compass').onclick = toggleCompass;
  $('#btn-add').onclick = addPointAtGps;
  $('#btn-points').onclick = showPoints;
  $('#empty-import').onclick = showMaps;

  const saved = await db.get('settings', 'main');
  if (saved) S.settings = { ...DEFAULT_SETTINGS, ...saved };
  S.maps = await db.getAll('maps');
  S.points = await db.getAll('points');
  const last = S.maps.find(m => m.id === S.settings.lastMapId) || S.maps[0] || null;
  await openMap(last);
  startGps();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(e => console.warn('SW', e));
  }
}

init().catch(e => { console.error(e); alert('Erro ao iniciar: ' + e.message); });

// Exposto para testes automatizados.
window.__appmap = { S, importMapFile, openMap, onPosition, lmap };
