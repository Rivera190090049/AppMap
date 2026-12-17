// Medidas estruturais: tipos, formatação e cálculo do clinômetro a partir da orientação do aparelho.

// plane: medida de plano (azimute de mergulho / mergulho); line: linha (caimento / mergulho da linha).
export const STRUCT_KINDS = {
  sn: { label: 'Foliação (Sn)', short: 'Sn', geom: 'plane' },
  s0: { label: 'Acamamento (S0)', short: 'S0', geom: 'plane' },
  falha: { label: 'Plano de falha', short: 'Falha', geom: 'plane' },
  fratura: { label: 'Fratura / junta', short: 'Fratura', geom: 'plane' },
  veio: { label: 'Veio / dique', short: 'Veio', geom: 'plane' },
  pa: { label: 'Plano axial', short: 'PA', geom: 'plane' },
  contato: { label: 'Contato', short: 'Contato', geom: 'plane' },
  plano: { label: 'Outro plano', short: 'Plano', geom: 'plane' },
  ln: { label: 'Lineação (Ln)', short: 'Ln', geom: 'line' },
  eixo: { label: 'Eixo de dobra', short: 'Eixo', geom: 'line' },
  estria: { label: 'Estria de falha', short: 'Estria', geom: 'line' },
  linha: { label: 'Outra linha', short: 'Linha', geom: 'line' },
};

const pad = (v, n) => String(Math.round(v)).padStart(n, '0');
export const norm360 = a => ((a % 360) + 360) % 360;

// "120/35" (planos: azimute de mergulho/mergulho; linhas: caimento/mergulho)
export function fmtStruct(s) {
  if (s.az == null || s.dip == null || s.az === '' || s.dip === '') return '';
  return `${pad(norm360(Number(s.az)) % 360, 3)}/${pad(Number(s.dip), 2)}`;
}
// Direção pela regra da mão direita (strike = azimute de mergulho − 90°)
export const strikeOf = az => norm360(Number(az) - 90);

export function fmtStructFull(s) {
  const k = STRUCT_KINDS[s.kind] || { short: s.kind };
  return `${k.short} ${fmtStruct(s)}${s.notes ? ` (${s.notes})` : ''}`;
}

// Junta as medidas digitadas no campo de texto antigo com as medidas organizadas.
export function structText(p, kinds) {
  const list = (p.structures || []).filter(s => kinds.includes(s.kind)).map(s => fmtStruct(s) + (s.notes ? ` (${s.notes})` : ''));
  const free = kinds.includes('sn') ? p.sn : kinds.includes('ln') ? p.ln : '';
  return [free, ...list].filter(Boolean).join('; ');
}
export function otherStructText(p) {
  return (p.structures || []).filter(s => s.kind !== 'sn' && s.kind !== 'ln').map(fmtStructFull).join('; ');
}

// Interpreta "120/35", "120 35", "120,35" etc.
export function parseStruct(txt) {
  const m = String(txt).trim().match(/^(\d{1,3}(?:[.,]\d+)?)\s*[/\s;,-]\s*(\d{1,2}(?:[.,]\d+)?)$/);
  if (!m) return null;
  const az = Number(m[1].replace(',', '.')), dip = Number(m[2].replace(',', '.'));
  if (az > 360 || dip > 90) return null;
  return { az: norm360(az), dip };
}

// ---------------------------------------------------------------- Clinômetro
// Orientação W3C (alpha, beta, gamma em graus), com alpha referenciado ao norte.
// Referencial da Terra: x = leste, y = norte, z = para cima.
const D = Math.PI / 180;
export function deviceAxes(alpha, beta, gamma) {
  const a = alpha * D, b = beta * D, g = gamma * D;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
  return {
    // eixo y do aparelho (para o topo da tela)
    y: [-sa * cb, ca * cb, sb],
    // eixo z do aparelho (saindo da tela)
    z: [ca * sg + sa * sb * cg, sa * sg - ca * sb * cg, cb * cg],
  };
}

const azOf = (x, y) => norm360(Math.atan2(x, y) / D);

// Plano: verso do celular encostado na superfície. A normal (eixo z) apontando para cima
// tem a componente horizontal no sentido do mergulho.
export function planeFromNormal(n) {
  let [x, y, z] = n;
  if (z < 0) { x = -x; y = -y; z = -z; }
  const h = Math.hypot(x, y);
  return { az: azOf(x, y), dip: Math.atan2(h, z) / D, flat: h < 0.02 };
}

// Linha: borda comprida do celular sobre a linha; a medida é o sentido que desce.
export function lineFromAxis(v) {
  let [x, y, z] = v;
  if (z > 0) { x = -x; y = -y; z = -z; }
  const h = Math.hypot(x, y);
  return { az: azOf(x, y), dip: Math.atan2(-z, h) / D, vertical: h < 0.02 };
}

export function meanVec(vs) {
  const s = [0, 0, 0];
  for (const v of vs) { s[0] += v[0]; s[1] += v[1]; s[2] += v[2]; }
  const l = Math.hypot(...s) || 1;
  return s.map(c => c / l);
}
