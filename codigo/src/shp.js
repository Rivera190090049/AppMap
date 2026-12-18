// Shapefile (ESRI) mínimo: pontos, linhas e polígonos em WGS 84, com tabela .dbf em UTF-8.
const PRJ_WGS84 = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const enc = new TextEncoder();

// fields: [{ name (até 10 letras), type: 'C' | 'N', len, dec }]
function dbf(fields, records) {
  const recLen = 1 + fields.reduce((a, f) => a + f.len, 0);
  const headLen = 32 + fields.length * 32 + 1;
  const buf = new Uint8Array(headLen + recLen * records.length + 1);
  const dv = new DataView(buf.buffer);
  const now = new Date();
  buf[0] = 0x03; buf[1] = now.getFullYear() - 1900; buf[2] = now.getMonth() + 1; buf[3] = now.getDate();
  dv.setUint32(4, records.length, true); dv.setUint16(8, headLen, true); dv.setUint16(10, recLen, true);
  buf[29] = 0x00;
  fields.forEach((f, i) => {
    const o = 32 + i * 32;
    buf.set(enc.encode(f.name.slice(0, 10).toUpperCase()), o);
    buf[o + 11] = f.type.charCodeAt(0); buf[o + 16] = f.len; buf[o + 17] = f.dec || 0;
  });
  buf[headLen - 1] = 0x0d;
  let o = headLen;
  for (const r of records) {
    buf[o] = 0x20;
    let fo = o + 1;
    fields.forEach((f, i) => {
      const v = r[i];
      let bytes;
      if (f.type === 'N') {
        const s = v === '' || v == null || !Number.isFinite(Number(v)) ? '' : Number(v).toFixed(f.dec || 0);
        bytes = enc.encode(s.padStart(f.len).slice(-f.len));
        buf.set(bytes, fo);
      } else {
        bytes = enc.encode(String(v ?? '').replace(/\r?\n/g, ' '));
        if (bytes.length > f.len) {
          // corta sem quebrar um caractere UTF-8 no meio
          let n = f.len;
          while (n > 0 && (bytes[n] & 0xc0) === 0x80) n--;
          bytes = bytes.slice(0, n);
        }
        buf.fill(0x20, fo, fo + f.len);
        buf.set(bytes, fo);
      }
      fo += f.len;
    });
    o += recLen;
  }
  buf[o] = 0x1a;
  return buf;
}

const signedArea = ring => { let a = 0; for (let i = 0; i < ring.length - 1; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]; return a / 2; };

// geoms: lista de [[x,y],...] (linhas/polígonos) ou [x,y] (pontos)
function shpShx(type, geoms) {
  const contents = geoms.map(g => {
    if (type === 1) {
      const b = new DataView(new ArrayBuffer(20));
      b.setInt32(0, 1, true); b.setFloat64(4, g[0], true); b.setFloat64(12, g[1], true);
      return new Uint8Array(b.buffer);
    }
    let pts = g;
    if (type === 5) {
      pts = [...g];
      if (pts[0][0] !== pts.at(-1)[0] || pts[0][1] !== pts.at(-1)[1]) pts.push(pts[0]);
      if (signedArea(pts) > 0) pts.reverse(); // anel externo em sentido horário
    }
    const n = pts.length;
    const b = new DataView(new ArrayBuffer(44 + 4 + 16 * n));
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    b.setInt32(0, type, true);
    [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].forEach((v, i) => b.setFloat64(4 + i * 8, v, true));
    b.setInt32(36, 1, true); b.setInt32(40, n, true); b.setInt32(44, 0, true);
    pts.forEach((p, i) => { b.setFloat64(48 + i * 16, p[0], true); b.setFloat64(56 + i * 16, p[1], true); });
    return new Uint8Array(b.buffer);
  });
  const all = geoms.flatMap(g => (type === 1 ? [g] : g));
  const bbox = all.length ? [Math.min(...all.map(p => p[0])), Math.min(...all.map(p => p[1])), Math.max(...all.map(p => p[0])), Math.max(...all.map(p => p[1]))] : [0, 0, 0, 0];
  const shpLen = 100 + contents.reduce((a, c) => a + 8 + c.length, 0);
  const shp = new Uint8Array(shpLen), shx = new Uint8Array(100 + 8 * geoms.length);
  const header = (u8, len) => {
    const dv = new DataView(u8.buffer);
    dv.setInt32(0, 9994, false); dv.setInt32(24, len / 2, false); dv.setInt32(28, 1000, true); dv.setInt32(32, type, true);
    bbox.forEach((v, i) => dv.setFloat64(36 + i * 8, v, true));
  };
  header(shp, shpLen); header(shx, shx.length);
  const sdv = new DataView(shp.buffer), xdv = new DataView(shx.buffer);
  let o = 100;
  contents.forEach((c, i) => {
    xdv.setInt32(100 + i * 8, o / 2, false); xdv.setInt32(104 + i * 8, c.length / 2, false);
    sdv.setInt32(o, i + 1, false); sdv.setInt32(o + 4, c.length / 2, false);
    shp.set(c, o + 8);
    o += 8 + c.length;
  });
  return { shp, shx };
}

// layer: { name, type: 1 | 3 | 5, fields, geoms, records }
export function shapefileFiles(layer) {
  const { shp, shx } = shpShx(layer.type, layer.geoms);
  return [
    { name: `${layer.name}.shp`, data: shp },
    { name: `${layer.name}.shx`, data: shx },
    { name: `${layer.name}.dbf`, data: dbf(layer.fields, layer.records) },
    { name: `${layer.name}.prj`, data: PRJ_WGS84 },
    { name: `${layer.name}.cpg`, data: 'UTF-8' },
  ];
}
