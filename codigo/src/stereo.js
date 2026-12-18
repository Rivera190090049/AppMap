// Estereograma de igual área (rede de Schmidt), hemisfério inferior, em SVG.
import { STRUCT_KINDS } from './structs.js';

const D = Math.PI / 180;
export const KIND_COLORS = {
  sn: '#1f4e9c', s0: '#2e7d32', falha: '#c62828', fratura: '#6a1b9a', veio: '#ef6c00', pa: '#00838f',
  contato: '#37474f', plano: '#5d4037', ln: '#d81b60', eixo: '#f9a825', estria: '#8e24aa', linha: '#455a64',
};

// trend/plunge -> vetor (x leste, y norte, z para cima), apontando para baixo
const vec = (trend, plunge) => [Math.sin(trend * D) * Math.cos(plunge * D), Math.cos(trend * D) * Math.cos(plunge * D), -Math.sin(plunge * D)];
function toTP(v) {
  let [x, y, z] = v;
  if (z > 0) { x = -x; y = -y; z = -z; }
  const h = Math.hypot(x, y);
  return [((Math.atan2(x, y) / D) + 360) % 360, Math.atan2(-z, h) / D];
}
export const poleOf = (dd, dip) => [(dd + 180) % 360, 90 - dip];
const planeFromPole = (t, p) => [(t + 180) % 360, 90 - p];

// Projeção: raio R, centro (0,0), norte para cima.
function proj(trend, plunge, R) {
  const r = R * Math.SQRT2 * Math.sin((90 - plunge) * D / 2);
  return [r * Math.sin(trend * D), -r * Math.cos(trend * D)];
}

function greatCircle(dd, dip, R) {
  const s = [Math.sin((dd - 90) * D), Math.cos((dd - 90) * D), 0];
  const v = vec(dd, dip);
  const pts = [];
  for (let a = 0; a <= 180; a += 3) {
    const c = Math.cos(a * D), sn = Math.sin(a * D);
    const u = [c * s[0] + sn * v[0], c * s[1] + sn * v[1], c * s[2] + sn * v[2]];
    pts.push(proj(...toTP(u), R));
  }
  return 'M' + pts.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L');
}

// Rede de fundo: círculos máximos N-S e círculos menores em torno do eixo N-S, de 10 em 10°.
function netGrid(R) {
  let d = '';
  for (let dip = 10; dip < 90; dip += 10) d += greatCircle(90, dip, R) + greatCircle(270, dip, R);
  for (let c = 10; c < 90; c += 10) {
    for (const ax of [1, -1]) {
      const pts = [];
      for (let f = 0; f <= 180; f += 5) {
        const u = [Math.sin(c * D) * Math.cos(f * D), ax * Math.cos(c * D), -Math.sin(c * D) * Math.sin(f * D)];
        pts.push(proj(...toTP(u), R));
      }
      d += 'M' + pts.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L');
    }
  }
  return d;
}

// Autovetores de matriz simétrica 3x3 (Jacobi).
function eigen3(A) {
  const a = A.map(r => [...r]);
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let it = 0; it < 50; it++) {
    let p = 0, q = 1;
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) if (Math.abs(a[i][j]) > Math.abs(a[p][q])) { p = i; q = j; }
    if (Math.abs(a[p][q]) < 1e-12) break;
    const th = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]);
    const c = Math.cos(th), s = Math.sin(th);
    for (let k = 0; k < 3; k++) {
      const akp = a[k][p], akq = a[k][q];
      a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
    }
    for (let k = 0; k < 3; k++) {
      const apk = a[p][k], aqk = a[q][k];
      a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
    }
    for (let k = 0; k < 3; k++) {
      const vkp = V[k][p], vkq = V[k][q];
      V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq;
    }
  }
  return [0, 1, 2].map(i => ({ val: a[i][i], vec: [V[0][i], V[1][i], V[2][i]] })).sort((x, y) => y.val - x.val);
}

// Estatística de um conjunto de vetores (polos ou linhas): média (maior autovetor)
// e, para polos, o eixo π (menor autovetor) = eixo da dobra.
export function orientationStats(tps) {
  if (tps.length < 2) return null;
  const T = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const [t, p] of tps) {
    const v = vec(t, p);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) T[i][j] += v[i] * v[j] / tps.length;
  }
  const e = eigen3(T);
  return { mean: toTP(e[0].vec), pi: toTP(e[2].vec), e: e.map(x => x.val) };
}

// Densidade (Kamb exponencial / Fisher), em grade, para colorir o fundo.
function densityCells(tps, R, n = 80) {
  const k = 2 * (1 + tps.length / 9); // suavização como no Stereonet (Vollmer 1995)
  const vs = tps.map(([t, p]) => vec(t, p));
  const cells = [];
  let max = 0;
  const step = (2 * R) / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const x = -R + (i + 0.5) * step, y = -R + (j + 0.5) * step;
    const r = Math.hypot(x, y);
    if (r > R) continue;
    // inversa da projeção de igual área
    const plunge = 90 - 2 * Math.asin(Math.min(1, r / (R * Math.SQRT2))) / D;
    const trend = (Math.atan2(x, -y) / D + 360) % 360;
    const u = vec(trend, plunge);
    let d = 0;
    for (const v of vs) d += Math.exp(k * (Math.abs(u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) - 1));
    cells.push([x, y, d]); max = Math.max(max, d);
  }
  return { cells, max, step };
}
const ramp = t => {
  // branco -> amarelo -> laranja -> vermelho -> roxo
  const stops = [[255, 255, 255], [255, 236, 160], [253, 174, 97], [215, 48, 39], [120, 20, 90]];
  const x = Math.min(0.999, Math.max(0, t)) * (stops.length - 1), i = Math.floor(x), f = x - i;
  const c = stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
  return `rgb(${c.join(',')})`;
};

const fmt = (t, p) => `${String(Math.round(t) % 360).padStart(3, '0')}/${String(Math.round(p)).padStart(2, '0')}`;

// items: [{ kind, az, dip }]; opts: { circles, poles, lines, density, stats, title }
export function stereonetSvg(items, opts = {}) {
  const R = 150, W = 420, H = 425;
  const planes = items.filter(s => STRUCT_KINDS[s.kind]?.geom === 'plane');
  const lines = items.filter(s => STRUCT_KINDS[s.kind]?.geom === 'line');
  const poles = planes.map(s => poleOf(s.az, s.dip));
  let g = '';
  g += `<circle r="${R}" fill="#fff"/>`;
  if (opts.density) {
    const data = [...(opts.poles !== false ? poles : []), ...lines.map(s => [s.az, s.dip])];
    if (data.length >= 3) {
      const { cells, max, step } = densityCells(data, R);
      g += `<g clip-path="url(#clip)">${cells.map(([x, y, d]) => `<rect x="${(x - step / 2).toFixed(1)}" y="${(y - step / 2).toFixed(1)}" width="${(step + 0.6).toFixed(1)}" height="${(step + 0.6).toFixed(1)}" fill="${ramp(d / max)}"/>`).join('')}</g>`;
    }
  }
  g += `<path d="${netGrid(R)}" fill="none" stroke="#b0b7c3" stroke-width=".5"/>`;
  g += `<circle r="${R}" fill="none" stroke="#111" stroke-width="1.6"/>`;
  g += `<path d="M-6 0H6M0-6V6" stroke="#111" stroke-width="1"/>`;
  for (let a = 0; a < 360; a += 10) {
    const s = Math.sin(a * D), c = -Math.cos(a * D), l = a % 90 === 0 ? 10 : 5;
    g += `<path d="M${(s * R).toFixed(1)} ${(c * R).toFixed(1)}L${(s * (R + l)).toFixed(1)} ${(c * (R + l)).toFixed(1)}" stroke="#111"/>`;
  }
  g += `<text x="0" y="${-R - 16}" text-anchor="middle" font-size="16" font-weight="700">N</text>`;
  if (opts.circles !== false) for (const s of planes) g += `<path d="${greatCircle(s.az, s.dip, R)}" fill="none" stroke="${KIND_COLORS[s.kind] || '#333'}" stroke-width="1.3" opacity=".9"/>`;
  if (opts.poles !== false) for (const s of planes) {
    const [x, y] = proj(...poleOf(s.az, s.dip), R);
    g += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.6" fill="${KIND_COLORS[s.kind] || '#333'}" stroke="#fff" stroke-width=".8"/>`;
  }
  for (const s of lines) {
    const [x, y] = proj(s.az, s.dip, R);
    g += `<rect x="${(x - 3.6).toFixed(1)}" y="${(y - 3.6).toFixed(1)}" width="7.2" height="7.2" fill="${KIND_COLORS[s.kind] || '#333'}" stroke="#fff" stroke-width=".8" transform="rotate(45 ${x.toFixed(1)} ${y.toFixed(1)})"/>`;
  }
  const notes = [];
  if (opts.stats) {
    const st = orientationStats(poles);
    if (st) {
      const [mt, mp] = st.mean, [pd, pdip] = planeFromPole(mt, mp);
      g += `<path d="${greatCircle(pd, pdip, R)}" fill="none" stroke="#000" stroke-width="2.4" stroke-dasharray="7 4"/>`;
      notes.push(`Plano médio ${fmt(pd, pdip)}`);
      if (planes.length >= 3) {
        const [pt, pp] = st.pi;
        const [px, py] = proj(pt, pp, R);
        g += `<path d="${greatCircle(...planeFromPole(pt, pp), R)}" fill="none" stroke="#2e7d32" stroke-width="1.6" stroke-dasharray="2 4"/>`;
        g += `<path d="M${px - 8} ${py}L${px} ${py - 8}L${px + 8} ${py}L${px} ${py + 8}Z" fill="#fff" stroke="#2e7d32" stroke-width="2.4"/>`;
        notes.push(`Eixo π (dobra) ${fmt(pt, pp)}`);
      }
    }
    const sl = orientationStats(lines.map(s => [s.az, s.dip]));
    if (sl) {
      const [x, y] = proj(...sl.mean, R);
      g += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="7" fill="none" stroke="#000" stroke-width="2.4"/>`;
      notes.push(`Linha média ${fmt(...sl.mean)}`);
    }
  }
  // legenda
  const kinds = [...new Set(items.map(s => s.kind))];
  const leg = kinds.map((k, i) => {
    const kk = STRUCT_KINDS[k] || { label: k, geom: 'plane' };
    const n = items.filter(s => s.kind === k).length;
    const y = 18 + i * 17;
    const sym = kk.geom === 'line' ? `<rect x="-3.4" y="-3.4" width="6.8" height="6.8" transform="translate(8 ${y - 4}) rotate(45)" fill="${KIND_COLORS[k]}"/>` : `<circle cx="8" cy="${y - 4}" r="4" fill="${KIND_COLORS[k]}"/>`;
    return `${sym}<text x="18" y="${y}" font-size="12">${kk.label} (${n})</text>`;
  }).join('');
  const title = opts.title ? `<text x="${W / 2}" y="${H - 52}" text-anchor="middle" font-size="13" font-weight="700">${opts.title.replace(/[<&]/g, '')}</text>` : '';
  const foot = `<text x="${W / 2}" y="${H - 33}" text-anchor="middle" font-size="12" font-weight="600">${notes.join(' · ')}</text>` +
    `<text x="${W / 2}" y="${H - 15}" text-anchor="middle" font-size="11" fill="#444">Igual área (Schmidt), hemisfério inferior · ${planes.length} planos · ${lines.length} linhas</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="-apple-system, Helvetica, Arial, sans-serif">
<rect width="${W}" height="${H}" fill="#fff"/><defs><clipPath id="clip"><circle r="${R}"/></clipPath></defs>
<g transform="translate(${W / 2} ${R + 46})">${g}</g><g>${leg}</g>${title}${foot}</svg>`;
}
