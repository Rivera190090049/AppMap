import { lonLatToUtm } from './georef.js';
import { makeZip } from './zip.js';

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
    { key: 'medidas_ln', label: 'Medidas Ln', get: p => p.ln },
    { key: 'medidas_sn', label: 'Medidas Sn', get: p => p.sn },
    { key: 'mineralogia', label: 'Mineralogia', get: p => p.mineralogy },
    { key: 'desc_amostra', label: 'Descrição da amostra', get: p => p.sample },
    { key: 'observacoes', label: 'Observações', get: p => p.notes },
    { key: 'fotos', label: 'Fotos (visada)', get: p => p._fotos || '' },
    { key: 'marcador', label: 'Marcador', get: p => TYPES[p.type]?.label || p.type },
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

export function toGeoJSON(points, TYPES) {
  const { cols, rows: rs } = rows(points, TYPES);
  return JSON.stringify({
    type: 'FeatureCollection',
    features: rs.map(({ p, values }) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: p.alt != null ? [p.lon, p.lat, p.alt] : [p.lon, p.lat] },
      properties: Object.fromEntries(cols.map((c, i) => [c.key, values[i]])),
    })),
  }, null, 1);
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

export function toKML(points, TYPES, tracks = []) {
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
    return `<Placemark><name>${xmlEsc(p.name)}</name><styleUrl>#${TYPES[p.type] ? p.type : 'outro'}</styleUrl>` +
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
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>App Map</name>\n${styles}\n${trkStyle}\n` +
    (pms ? `<Folder><name>Pontos</name>\n${pms}\n</Folder>` : '') + (trk ? `<Folder><name>Caminhamentos</name>\n${trk}\n</Folder>` : '') + `</Document></kml>`;
}

export function toKMZ(points, TYPES, tracks = []) {
  return makeZip([{ name: 'doc.kml', data: toKML(points, TYPES, tracks) }], 'application/vnd.google-earth.kmz');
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
    const desc = [p.lithology && `Litologia: ${p.lithology}`, p.outcrop && `Afloramento: ${p.outcrop}`, p.ln && `Ln: ${p.ln}`, p.sn && `Sn: ${p.sn}`, p.mineralogy && `Mineralogia: ${p.mineralogy}`, p.sample && `Amostra: ${p.sample}`, p.notes && `Obs.: ${p.notes}`].filter(Boolean).join('\n');
    return `<wpt lat="${p.lat}" lon="${p.lon}">${p.alt != null ? `<ele>${p.alt}</ele>` : ''}${p.created ? `<time>${p.created}</time>` : ''}<name>${xmlEsc(p.name)}</name>${desc ? `<desc>${xmlEsc(desc)}</desc>` : ''}</wpt>`;
  }).join('\n');
  const trks = tracks.filter(t => t.pts.length > 1).map(t =>
    `<trk><name>${xmlEsc(t.name)}</name><desc>${xmlEsc(trackInfo(t).map(([k, v]) => `${k}: ${v}`).join('; '))}</desc><trkseg>` +
    t.pts.map(p => `<trkpt lat="${p[1]}" lon="${p[0]}">${p[2] != null ? `<ele>${p[2]}</ele>` : ''}${p[4] ? `<time>${new Date(p[4]).toISOString()}</time>` : ''}</trkpt>`).join('') +
    '</trkseg></trk>').join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="App Map" xmlns="http://www.topografix.com/GPX/1/1">\n${wpts}\n${trks}\n</gpx>`;
}

// Planilha Excel (.xlsx) com a tabela de pontos.
export function toXLSX(points, TYPES) {
  const { cols, rows: rs } = rows(points, TYPES);
  const colName = i => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  const cell = (v, r, c, style) => {
    const ref = `${colName(c)}${r}`;
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}" s="${style}"><v>${v}</v></c>`;
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
  };
  const widths = [8, 26, 18, 18, 45, 22, 22, 28, 45, 30, 12, 12, 12, 9, 10, 10, 10, 10, 18];
  const sheetRows = [
    `<row r="1">${cols.map((c, i) => cell(c.label, 1, i, 1)).join('')}</row>`,
    ...rs.map((r, j) => `<row r="${j + 2}">${r.values.map((v, i) => cell(v, j + 2, i, 2)).join('')}</row>`),
  ];
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" xSplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>
<cols>${cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${widths[i] || 14}" customWidth="1"/>`).join('')}</cols>
<sheetData>${sheetRows.join('')}</sheetData>
<autoFilter ref="A1:${colName(cols.length - 1)}${rs.length + 1}"/>
</worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E2F3"/></patternFill></fill></fills>
<borders count="2"><border/><border><left style="thin"><color rgb="FFBFBFBF"/></left><right style="thin"><color rgb="FFBFBFBF"/></right><top style="thin"><color rgb="FFBFBFBF"/></top><bottom style="thin"><color rgb="FFBFBFBF"/></bottom></border></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="3"><xf/><xf fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf><xf borderId="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
  return makeZip([
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Pontos" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Pontos!$A$1:$${colName(cols.length - 1)}$${rs.length + 1}</definedName></definedNames></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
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
