import { lonLatToUtm } from './georef.js';
import { makeZip } from './zip.js';
import { shapefileFiles } from './shp.js';
import { STRUCT_KINDS, fmtStruct, strikeOf, structText, otherStructText } from './structs.js';

const xmlEsc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  // remove caracteres de controle que invalidam XML
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

// Ordem natural: P1, P2, … P10 (e não P1, P10, P2).
export function sortPoints(points) {
  return [...points].sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR', { numeric: true, sensitivity: 'base' }));
}

const utmText = u => `${u.zone}${u.south ? 'S' : 'N'} ${Math.round(u.e)} E ${Math.round(u.n)} N`;

// Colunas da tabela, na ordem pedida. `key` vira o nome do campo no KML/GeoJSON.
export function pointColumns(TYPES) {
  return [
    { key: 'ponto', label: 'Ponto', get: p => p.name },
    { key: 'coordenada', label: 'Coordenada (UTM SIRGAS 2000)', get: (p, u) => utmText(u) },
    { key: 'tipo_afloramento', label: 'Tipo de afloramento', get: p => p.outcropType },
    { key: 'litologia', label: 'Litologia', get: p => p.lithology },
    { key: 'descricao', label: 'Descrição do afloramento', get: p => p.outcrop },
    { key: 'medidas_ln', label: 'Medidas Ln', get: p => structText(p, ['ln']) },
    { key: 'medidas_sn', label: 'Medidas Sn', get: p => structText(p, ['sn']) },
    { key: 'mineralogia', label: 'Mineralogia', get: p => p.mineralogy },
    { key: 'outras_estruturas', label: 'Outras medidas estruturais', get: p => otherStructText(p) },
    { key: 'desc_amostra', label: 'Descrição da amostra', get: p => p.sample },
    { key: 'observacoes', label: 'Observações', get: p => p.notes },
    { key: 'fotos', label: 'Fotos (visada)', get: p => p._fotos || '' },
    { key: 'marcador', label: 'Marcador', get: p => TYPES[p.type]?.label || p.type },
    { key: 'cor', label: 'Cor do marcador', get: p => p.color || TYPES[p.type]?.color || '' },
    { key: 'latitude', label: 'Latitude', get: p => Number(p.lat.toFixed(7)) },
    { key: 'longitude', label: 'Longitude', get: p => Number(p.lon.toFixed(7)) },
    { key: 'utm_zona', label: 'Zona UTM', get: (p, u) => `${u.zone}${u.south ? 'S' : 'N'}` },
    { key: 'utm_e', label: 'UTM E', get: (p, u) => Math.round(u.e) },
    { key: 'utm_n', label: 'UTM N', get: (p, u) => Math.round(u.n) },
    { key: 'altitude_m', label: 'Altitude (m)', get: p => (p.alt != null ? Math.round(p.alt) : '') },
    { key: 'precisao_m', label: 'Precisão GPS (m)', get: p => (p.acc != null ? Math.round(p.acc) : '') },
    { key: 'data', label: 'Data', get: p => (p.created ? new Date(p.created).toLocaleString('pt-BR') : '') },
  ];
}

function rows(points, TYPES) {
  const cols = pointColumns(TYPES);
  return {
    cols,
    rows: sortPoints(points).map(p => {
      const u = lonLatToUtm(p.lon, p.lat);
      return { p, values: cols.map(c => c.get(p, u) ?? '') };
    }),
  };
}

export function toGeoJSON(points, TYPES, features = []) {
  const { cols, rows: rs } = rows(points, TYPES);
  return JSON.stringify({
    type: 'FeatureCollection',
    features: [...rs.map(({ p, values }) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: p.alt != null ? [p.lon, p.lat, p.alt] : [p.lon, p.lat] },
      properties: Object.fromEntries(cols.map((c, i) => [c.key, values[i]])),
    })), ...features.map(f => ({
      type: 'Feature',
      geometry: f.geom === 'polygon' ? { type: 'Polygon', coordinates: [[...f.coords, f.coords[0]]] } : { type: 'LineString', coordinates: f.coords },
      properties: Object.fromEntries(featureInfo(f).map(([k, v], i) => [FEATURE_KEYS[i], v])),
    }))],
  }, null, 1);
}

// Linhas e polígonos desenhados no app
const FEATURE_KEYS = ['nome', 'tipo', 'litologia', 'descricao', 'medida', 'cor'];
export function featureInfo(f) {
  return [
    ['Nome', f.name], ['Tipo', f._typeLabel || f.ftype], ['Litologia / unidade', f.lithology || ''],
    ['Descrição', f.desc || ''], ['Medida', f._summary || ''], ['Cor', f._color || f.color || ''],
  ];
}

export function toCSV(points, TYPES) {
  const { cols, rows: rs } = rows(points, TYPES);
  const q = v => {
    const s = String(v ?? '');
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // Ponto e vírgula: abre direto no Excel em português.
  return [cols.map(c => q(c.label)).join(';'), ...rs.map(r => r.values.map(q).join(';'))].join('\r\n');
}

export function toKML(points, TYPES, tracks = [], features = []) {
  const { cols, rows: rs } = rows(points, TYPES);
  const colorKml = hex => 'ff' + hex.slice(5, 7) + hex.slice(3, 5) + hex.slice(1, 3);
  const styles = Object.entries(TYPES).map(([k, t]) =>
    `<Style id="${k}"><IconStyle><color>${colorKml(t.color)}</color><scale>1.1</scale><Icon><href>http://maps.google.com/mapfiles/kml/paddle/wht-blank.png</href></Icon></IconStyle><LabelStyle><scale>0.9</scale></LabelStyle></Style>`).join('\n');
  const pms = rs.map(({ p, values }) => {
    // Descrição em tabela HTML: aparece no balão do Google Earth/Maps e no pop-up do ArcGIS.
    const table = cols.map((c, i) => values[i] === '' ? '' :
      `<tr><td style="font-weight:bold;vertical-align:top;padding-right:8px">${xmlEsc(c.label)}</td><td>${xmlEsc(values[i]).replace(/\n/g, '<br>')}</td></tr>`).join('');
    const ext = cols.map((c, i) => `<Data name="${c.key}"><displayName>${xmlEsc(c.label)}</displayName><value>${xmlEsc(values[i])}</value></Data>`).join('');
    const imgs = (p._photoFiles || []).map(f => `<div style="margin-top:6px"><img src="${f.file}" width="320"><br>${xmlEsc(f.label)}</div>`).join('');
    const own = p.color ? `<Style><IconStyle><color>${colorKml(p.color)}</color><scale>1.1</scale><Icon><href>http://maps.google.com/mapfiles/kml/paddle/wht-blank.png</href></Icon></IconStyle><LabelStyle><scale>0.9</scale></LabelStyle></Style>` : `<styleUrl>#${TYPES[p.type] ? p.type : 'outro'}</styleUrl>`;
    return `<Placemark><name>${xmlEsc(p.name)}</name>${own}` +
      `<description><![CDATA[<table>${table.replace(/]]>/g, ']] >')}</table>${imgs}]]></description>` +
      `<ExtendedData>${ext}</ExtendedData>` +
      `<Point><coordinates>${p.lon},${p.lat}${p.alt != null ? ',' + p.alt : ''}</coordinates></Point></Placemark>`;
  }).join('\n');
  const trk = tracks.filter(t => t.pts.length > 1).map(t => {
    const info = trackInfo(t);
    const table = info.map(([k, v]) => `<tr><td style="font-weight:bold;padding-right:8px">${xmlEsc(k)}</td><td>${xmlEsc(v)}</td></tr>`).join('');
    const ext = info.map(([k, v], i) => `<Data name="${TRACK_KEYS[i]}"><displayName>${xmlEsc(k)}</displayName><value>${xmlEsc(v)}</value></Data>`).join('');
    return `<Placemark><name>${xmlEsc(t.name)}</name><styleUrl>#trilha</styleUrl><description><![CDATA[<table>${table}</table>]]></description><ExtendedData>${ext}</ExtendedData>` +
      `<LineString><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode><coordinates>${t.pts.map(p => `${p[0]},${p[1]}${p[2] != null ? ',' + p[2] : ''}`).join(' ')}</coordinates></LineString></Placemark>`;
  }).join('\n');
  const trkStyle = '<Style id="trilha"><LineStyle><color>ff0098ff</color><width>4</width></LineStyle></Style>';
  const fts = features.filter(f => f.coords.length > (f.geom === 'polygon' ? 2 : 1)).map((f, i) => {
    const col = colorKml(f._color || '#c9ad74');
    const style = `<Style><LineStyle><color>${col}</color><width>${f.geom === 'polygon' ? 2 : 3}</width></LineStyle><PolyStyle><color>59${col.slice(2)}</color></PolyStyle></Style>`;
    const info = featureInfo(f);
    const table = info.map(([k, v]) => v === '' ? '' : `<tr><td style="font-weight:bold;vertical-align:top;padding-right:8px">${xmlEsc(k)}</td><td>${xmlEsc(v).replace(/\n/g, '<br>')}</td></tr>`).join('');
    const ext = info.map(([k, v], j) => `<Data name="${FEATURE_KEYS[j]}"><displayName>${xmlEsc(k)}</displayName><value>${xmlEsc(v)}</value></Data>`).join('');
    const cs = (f.geom === 'polygon' ? [...f.coords, f.coords[0]] : f.coords).map(c => `${c[0]},${c[1]}`).join(' ');
    const geom = f.geom === 'polygon'
      ? `<Polygon><tessellate>1</tessellate><outerBoundaryIs><LinearRing><coordinates>${cs}</coordinates></LinearRing></outerBoundaryIs></Polygon>`
      : `<LineString><tessellate>1</tessellate><coordinates>${cs}</coordinates></LineString>`;
    return `<Placemark><name>${xmlEsc(f.name)}</name>${style}<description><![CDATA[<table>${table.replace(/]]>/g, ']] >')}</table>]]></description><ExtendedData>${ext}</ExtendedData>${geom}</Placemark>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>App Map</name>\n${styles}\n${trkStyle}\n` +
    (pms ? `<Folder><name>Pontos</name>\n${pms}\n</Folder>` : '') + (fts ? `<Folder><name>Linhas e polígonos</name>\n${fts}\n</Folder>` : '') + (trk ? `<Folder><name>Caminhamentos</name>\n${trk}\n</Folder>` : '') + `</Document></kml>`;
}

export function toKMZ(points, TYPES, tracks = [], features = []) {
  return makeZip([{ name: 'doc.kml', data: toKML(points, TYPES, tracks, features) }], 'application/vnd.google-earth.kmz');
}

const TRACK_KEYS = ['distancia_m', 'duracao', 'subida_m', 'descida_m', 'alt_min_m', 'alt_max_m', 'inicio', 'fim'];
function trackInfo(t) {
  const ms = new Date(t.ended) - new Date(t.created);
  const h = Math.floor(ms / 3600000), m = Math.round(ms % 3600000 / 60000);
  return [
    ['Distância percorrida (m)', Math.round(t.dist || 0)],
    ['Duração', `${h}h${String(m).padStart(2, '0')}`],
    ['Subida acumulada (m)', Math.round(t.gain || 0)],
    ['Descida acumulada (m)', Math.round(t.loss || 0)],
    ['Altitude mínima (m)', t.minAlt != null ? Math.round(t.minAlt) : ''],
    ['Altitude máxima (m)', t.maxAlt != null ? Math.round(t.maxAlt) : ''],
    ['Início', new Date(t.created).toLocaleString('pt-BR')],
    ['Fim', new Date(t.ended).toLocaleString('pt-BR')],
  ];
}

// GPX 1.1: pontos como waypoints e caminhamentos como trilhas (com altitude e horário).
export function toGPX(points, tracks = []) {
  const wpts = sortPoints(points).map(p => {
    const desc = [p.lithology && `Litologia: ${p.lithology}`, p.outcrop && `Afloramento: ${p.outcrop}`, structText(p, ['ln']) && `Ln: ${structText(p, ['ln'])}`, structText(p, ['sn']) && `Sn: ${structText(p, ['sn'])}`, otherStructText(p) && `Estruturas: ${otherStructText(p)}`, p.mineralogy && `Mineralogia: ${p.mineralogy}`, p.sample && `Amostra: ${p.sample}`, p.notes && `Obs.: ${p.notes}`].filter(Boolean).join('\n');
    return `<wpt lat="${p.lat}" lon="${p.lon}">${p.alt != null ? `<ele>${p.alt}</ele>` : ''}${p.created ? `<time>${p.created}</time>` : ''}<name>${xmlEsc(p.name)}</name>${desc ? `<desc>${xmlEsc(desc)}</desc>` : ''}</wpt>`;
  }).join('\n');
  const trks = tracks.filter(t => t.pts.length > 1).map(t =>
    `<trk><name>${xmlEsc(t.name)}</name><desc>${xmlEsc(trackInfo(t).map(([k, v]) => `${k}: ${v}`).join('; '))}</desc><trkseg>` +
    t.pts.map(p => `<trkpt lat="${p[1]}" lon="${p[0]}">${p[2] != null ? `<ele>${p[2]}</ele>` : ''}${p[4] ? `<time>${new Date(p[4]).toISOString()}</time>` : ''}</trkpt>`).join('') +
    '</trkseg></trk>').join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="App Map" xmlns="http://www.topografix.com/GPX/1/1">\n${wpts}\n${trks}\n</gpx>`;
}

// Planilha Excel (.xlsx): aba "Pontos" e aba "Estruturas" (uma linha por medida).
export function structRows(points) {
  const out = [];
  for (const p of sortPoints(points)) {
    const u = lonLatToUtm(p.lon, p.lat);
    for (const st of p.structures || []) {
      const k = STRUCT_KINDS[st.kind] || { label: st.kind, geom: 'plane' };
      const plane = k.geom === 'plane';
      out.push([p.name, k.label, plane ? 'Plano' : 'Linha', fmtStruct(st), Math.round(st.az), Math.round(st.dip),
        plane ? Math.round(strikeOf(st.az)) : '', st.method === 'clino' ? 'Clinômetro' : 'Digitada', st.notes || '',
        utmText(u), Number(p.lat.toFixed(7)), Number(p.lon.toFixed(7))]);
    }
  }
  return out;
}
const STRUCT_HEAD = ['Ponto', 'Estrutura', 'Tipo', 'Medida', 'Az. mergulho / caimento (°)', 'Mergulho (°)', 'Direção RHR (°)', 'Método', 'Observação', 'Coordenada (UTM SIRGAS 2000)', 'Latitude', 'Longitude'];

export function toXLSX(points, TYPES) {
  const { cols, rows: rs } = rows(points, TYPES);
  const colName = i => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  const cell = (v, r, c, style) => {
    const ref = `${colName(c)}${r}`;
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}" s="${style}"><v>${v}</v></c>`;
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
  };
  const sheetXml = (head, data, widths) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" xSplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>
<cols>${head.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${widths[i] || 14}" customWidth="1"/>`).join('')}</cols>
<sheetData>${[`<row r="1">${head.map((c, i) => cell(c, 1, i, 1)).join('')}</row>`,
    ...data.map((vals, j) => `<row r="${j + 2}">${vals.map((v, i) => cell(v, j + 2, i, 2)).join('')}</row>`)].join('')}</sheetData>
<autoFilter ref="A1:${colName(head.length - 1)}${data.length + 1}"/>
</worksheet>`;
  const sheets = [
    { name: 'Pontos', head: cols.map(c => c.label), data: rs.map(r => r.values), widths: [8, 26, 18, 18, 45, 22, 22, 28, 30, 45, 30, 16, 14, 10, 12, 12, 9, 10, 10, 10, 10, 18] },
    { name: 'Estruturas', head: STRUCT_HEAD, data: structRows(points), widths: [8, 20, 8, 10, 14, 10, 12, 12, 30, 26, 12, 12] },
  ];
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E2F3"/></patternFill></fill></fills>
<borders count="2"><border/><border><left style="thin"><color rgb="FFBFBFBF"/></left><right style="thin"><color rgb="FFBFBFBF"/></right><top style="thin"><color rgb="FFBFBFBF"/></top><bottom style="thin"><color rgb="FFBFBFBF"/></bottom></border></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="3"><xf/><xf fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf><xf borderId="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
  const ct = sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
  const wbSheets = sheets.map((sh, i) => `<sheet name="${sh.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
  const defs = sheets.map((sh, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${sh.name}!$A$1:$${colName(sh.head.length - 1)}$${sh.data.length + 1}</definedName>`).join('');
  const rels = sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('');
  return makeZip([
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${ct}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${wbSheets}</sheets><definedNames>${defs}</definedNames></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    ...sheets.map((sh, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(sh.head, sh.data, sh.widths) })),
    { name: 'xl/styles.xml', data: styles },
  ], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

// No iPhone, a folha de compartilhar permite salvar no Arquivos, mandar por e-mail, AirDrop etc.
export async function shareOrDownload(blob, filename) {
  blob = await blob;
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return true;
    } catch (e) {
      if (e.name === 'AbortError') return false;
      if (e.name === 'NotAllowedError') {
        // O iPhone exige um toque logo antes de compartilhar: oferece um botão.
        return new Promise(res => {
          const b = document.createElement('button');
          b.className = 'share-again';
          b.textContent = `Compartilhar ${filename}`;
          b.onclick = async () => { b.remove(); try { await navigator.share({ files: [file], title: filename }); res(true); } catch { res(false); } };
          document.body.appendChild(b);
          setTimeout(() => { if (b.isConnected) { b.remove(); res(false); } }, 15000);
        });
      }
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  return true;
}

// Shapefile (.zip): uma camada para cada tipo de geometria, em WGS 84.
const SHP_NAMES = {
  ponto: 'PONTO', coordenada: 'COORD_UTM', tipo_afloramento: 'TIPO_AFLOR', litologia: 'LITOLOGIA', descricao: 'DESCRICAO',
  medidas_ln: 'MEDIDAS_LN', medidas_sn: 'MEDIDAS_SN', mineralogia: 'MINERALOG', outras_estruturas: 'OUTRAS_EST',
  desc_amostra: 'DESC_AMOST', observacoes: 'OBS', fotos: 'FOTOS', marcador: 'MARCADOR', latitude: 'LAT', longitude: 'LON',
  cor: 'COR', utm_zona: 'ZONA_UTM', utm_e: 'UTM_E', utm_n: 'UTM_N', altitude_m: 'ALT_M', precisao_m: 'PRECISAO_M', data: 'DATA',
};
const NUMERIC = { latitude: 7, longitude: 7, utm_e: 0, utm_n: 0, altitude_m: 0, precisao_m: 0 };
export function toShapefile(points, TYPES, tracks = [], features = []) {
  const files = [];
  const { cols, rows: rs } = rows(points, TYPES);
  if (rs.length) files.push(...shapefileFiles({
    name: 'pontos', type: 1, geoms: rs.map(r => [r.p.lon, r.p.lat]),
    fields: cols.map(c => (c.key in NUMERIC ? { name: SHP_NAMES[c.key], type: 'N', len: 18, dec: NUMERIC[c.key] } : { name: SHP_NAMES[c.key] || c.key.slice(0, 10), type: 'C', len: 254 })),
    records: rs.map(r => r.values),
  }));
  const st = [];
  for (const p of sortPoints(points)) for (const m of p.structures || []) st.push({ p, m });
  if (st.length) files.push(...shapefileFiles({
    name: 'estruturas', type: 1, geoms: st.map(({ p }) => [p.lon, p.lat]),
    fields: [{ name: 'PONTO', type: 'C', len: 40 }, { name: 'ESTRUTURA', type: 'C', len: 40 }, { name: 'GEOMETRIA', type: 'C', len: 6 }, { name: 'MEDIDA', type: 'C', len: 8 },
      { name: 'AZIMUTE', type: 'N', len: 5, dec: 0 }, { name: 'MERGULHO', type: 'N', len: 4, dec: 0 }, { name: 'DIRECAO', type: 'N', len: 5, dec: 0 },
      { name: 'METODO', type: 'C', len: 12 }, { name: 'OBS', type: 'C', len: 254 }],
    records: st.map(({ p, m }) => {
      const k = STRUCT_KINDS[m.kind] || { label: m.kind, geom: 'plane' };
      return [p.name, k.label, k.geom === 'plane' ? 'Plano' : 'Linha', fmtStruct(m), Math.round(m.az), Math.round(m.dip), k.geom === 'plane' ? Math.round(strikeOf(m.az)) : '', m.method === 'clino' ? 'Clinometro' : 'Digitada', m.notes || ''];
    }),
  }));
  const fFields = [{ name: 'NOME', type: 'C', len: 80 }, { name: 'TIPO', type: 'C', len: 40 }, { name: 'LITOLOGIA', type: 'C', len: 120 }, { name: 'DESCRICAO', type: 'C', len: 254 }, { name: 'MEDIDA', type: 'C', len: 60 }, { name: 'COR', type: 'C', len: 7 }];
  for (const [geom, name, type] of [['line', 'linhas', 3], ['polygon', 'poligonos', 5]]) {
    const fs = features.filter(f => f.geom === geom && f.coords.length >= (geom === 'polygon' ? 3 : 2));
    if (fs.length) files.push(...shapefileFiles({ name, type, geoms: fs.map(f => f.coords.map(c => [c[0], c[1]])), fields: fFields, records: fs.map(f => featureInfo(f).map(x => x[1])) }));
  }
  const trs = tracks.filter(t => t.pts.length > 1);
  if (trs.length) files.push(...shapefileFiles({
    name: 'caminhamentos', type: 3, geoms: trs.map(t => t.pts.map(p => [p[0], p[1]])),
    fields: [{ name: 'NOME', type: 'C', len: 80 }, ...TRACK_KEYS.map(k => ({ name: k.replace('distancia_m', 'DIST_M').replace('subida_m', 'SUBIDA_M').replace('descida_m', 'DESCIDA_M').replace('alt_min_m', 'ALT_MIN_M').replace('alt_max_m', 'ALT_MAX_M').toUpperCase().slice(0, 10), type: 'C', len: 30 }))],
    records: trs.map(t => [t.name, ...trackInfo(t).map(x => x[1])]),
  }));
  return makeZip(files, 'application/zip');
}
