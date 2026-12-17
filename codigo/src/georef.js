// Georreferenciamento: sistemas de coordenadas, transformações afins e conversões.
import proj4 from 'proj4';

const WGS84 = 'EPSG:4326';
proj4.defs(WGS84, '+proj=longlat +datum=WGS84 +no_defs');

const ELLPS = {
  wgs84: '+datum=WGS84',
  sirgas: '+ellps=GRS80 +towgs84=0,0,0',
  sad69: '+ellps=aust_SA +towgs84=-57,1,-41',
  corrego: '+ellps=intl +towgs84=-206,172,-6',
};

const utm = (zone, south, datum) =>
  `+proj=utm +zone=${zone}${south ? ' +south' : ''} ${ELLPS[datum]} +units=m +no_defs`;

// Definições dos códigos EPSG mais usados no Brasil (e UTM WGS84 em geral).
export function epsgToProj4(code) {
  code = Number(code);
  if (code === 4326) return '+proj=longlat +datum=WGS84 +no_defs';
  if (code === 4674) return `+proj=longlat ${ELLPS.sirgas} +no_defs`;
  if (code === 4618) return `+proj=longlat ${ELLPS.sad69} +no_defs`;
  if (code === 4225) return `+proj=longlat ${ELLPS.corrego} +no_defs`;
  if (code === 3857 || code === 900913)
    return '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs';
  if (code === 5880)
    return `+proj=poly +lat_0=0 +lon_0=-54 +x_0=5000000 +y_0=10000000 ${ELLPS.sirgas} +units=m +no_defs`;
  if (code >= 32601 && code <= 32660) return utm(code - 32600, false, 'wgs84');
  if (code >= 32701 && code <= 32760) return utm(code - 32700, true, 'wgs84');
  // SIRGAS 2000 / UTM 11N–22N (31965–31976) e 17S–25S (31977–31985)
  if (code >= 31965 && code <= 31976) return utm(code - 31954, false, 'sirgas');
  if (code >= 31977 && code <= 31985) return utm(code - 31960, true, 'sirgas');
  // SAD69 / UTM 18N–22N (29168–29172) e 17S–25S (29187–29195)
  if (code >= 29168 && code <= 29172) return utm(code - 29150, false, 'sad69');
  if (code >= 29187 && code <= 29195) return utm(code - 29170, true, 'sad69');
  // Córrego Alegre 1970-72 / UTM 21S–25S
  if (code >= 22521 && code <= 22525) return utm(code - 22500, true, 'corrego');
  return null;
}

// Aceita "31983", "EPSG:31983", uma string proj4 ou um WKT.
export function parseCrs(text) {
  if (!text) return null;
  const t = String(text).trim();
  const m = t.match(/^(?:epsg:)?\s*(\d{4,6})$/i);
  if (m) return epsgToProj4(m[1]);
  if (t.startsWith('+')) {
    try { proj4(t); return t; } catch { return null; }
  }
  // WKT: procura um código EPSG de autoridade no fim e tenta o próprio WKT.
  const auth = [...t.matchAll(/AUTHORITY\s*\[\s*"EPSG"\s*,\s*"(\d+)"\s*\]/gi)].pop();
  if (auth) {
    const p = epsgToProj4(auth[1]);
    if (p) return p;
  }
  try { proj4(t); return t; } catch { return null; }
}

export function isLonLat(crs) {
  return !crs || /\+proj=longlat/.test(crs) || /^GEOGCS/i.test(crs);
}

export function toCrs(crs, lon, lat) {
  if (!crs) return [lon, lat];
  return proj4(WGS84, crs, [lon, lat]);
}
export function fromCrs(crs, x, y) {
  if (!crs) return [x, y];
  return proj4(crs, WGS84, [x, y]);
}

// Ajuste por mínimos quadrados: (X, Y) -> (px, py), afim.
export function fitAffine(xy, pix) {
  const n = xy.length;
  const mx = xy.reduce((s, p) => s + p[0], 0) / n;
  const my = xy.reduce((s, p) => s + p[1], 0) / n;
  let s11 = 0, s12 = 0, s22 = 0, s1 = 0, s2 = 0;
  const bx = [0, 0, 0], by = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const X = xy[i][0] - mx, Y = xy[i][1] - my;
    s11 += X * X; s12 += X * Y; s22 += Y * Y; s1 += X; s2 += Y;
    bx[0] += pix[i][0]; bx[1] += X * pix[i][0]; bx[2] += Y * pix[i][0];
    by[0] += pix[i][1]; by[1] += X * pix[i][1]; by[2] += Y * pix[i][1];
  }
  const A = [[n, s1, s2], [s1, s11, s12], [s2, s12, s22]];
  const gx = solve3(A, bx), gy = solve3(A, by);
  // Desfaz a centralização: px = g0 + g1 (X-mx) + g2 (Y-my)
  return [
    gx[0] - gx[1] * mx - gx[2] * my, gx[1], gx[2],
    gy[0] - gy[1] * mx - gy[2] * my, gy[1], gy[2],
  ];
}

function solve3(A, b) {
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-300) throw new Error('Pontos de controle degenerados');
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
    }
  }
  return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
}

export function invertAffine([a, b, c, d, e, f]) {
  // u = a + b X + c Y ; v = d + e X + f Y
  const det = b * f - c * e;
  if (!det) throw new Error('Transformação não inversível');
  const ib = f / det, ic = -c / det, ie = -e / det, iff = b / det;
  return [-(ib * a + ic * d), ib, ic, -(ie * a + iff * d), ie, iff];
}

export function applyAffine(t, x, y) {
  return [t[0] + t[1] * x + t[2] * y, t[3] + t[4] * x + t[5] * y];
}

// Distância em metros (haversine).
export function distance(lon1, lat1, lon2, lat2) {
  const R = 6371008.8, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function bearing(lon1, lat1, lon2, lat2) {
  const r = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lon2 - lon1) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

// Conversões de um mapa: lon/lat <-> pixel da imagem guardada.
export function mapTransform(map) {
  const crs = map.crs || null;
  const toPix = (lon, lat) => {
    const [X, Y] = toCrs(crs, lon, lat);
    return applyAffine(map.xy2pix, X, Y);
  };
  const toLonLat = (px, py) => {
    const [X, Y] = applyAffine(map.pix2xy, px, py);
    return fromCrs(crs, X, Y);
  };
  const [cl, ct] = toLonLat(map.w / 2, map.h / 2);
  const [cl2, ct2] = toLonLat(map.w / 2 + 100, map.h / 2);
  const mPerPx = distance(cl, ct, cl2, ct2) / 100;
  return { toPix, toLonLat, mPerPx };
}

// Coordenadas UTM (SIRGAS 2000 ≈ WGS84) para exibição.
export function lonLatToUtm(lon, lat, forceZone, forceSouth) {
  const zone = forceZone || Math.min(60, Math.floor((lon + 180) / 6) + 1);
  const south = forceSouth ?? lat < 0;
  const [e, n] = proj4(WGS84, utm(zone, south, 'sirgas'), [lon, lat]);
  return { zone, south, e, n, band: 'CDEFGHJKLMNPQRSTUVWXX'[Math.floor((lat + 80) / 8)] || '' };
}

export function utmToLonLat(zone, south, e, n) {
  return proj4(utm(zone, south, 'sirgas'), WGS84, [e, n]);
}
