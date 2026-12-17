// Leitura de GeoTIFF e GeoPDF, gerando uma imagem e o georreferenciamento.
import { fromBlob } from 'geotiff';
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFString, PDFHexString } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import proj4 from 'proj4';
import { epsgToProj4, parseCrs, fitAffine, invertAffine } from './georef.js';

pdfjs.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs';

export class CrsNeeded extends Error {
  constructor(msg, retry) { super(msg); this.retry = retry; }
}

function targetSize(w, h, maxPx, upscale = false) {
  const maxDim = 8192;
  const s = Math.min(upscale ? 8 : 1, Math.sqrt(maxPx / (w * h)), maxDim / w, maxDim / h);
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}

function canvasToBlob(canvas) {
  return new Promise((res, rej) =>
    canvas.toBlob(b => (b ? res(b) : rej(new Error('Não foi possível gerar a imagem do mapa (memória insuficiente?)'))), 'image/jpeg', 0.9));
}

function releaseCanvas(c) { c.width = 1; c.height = 1; }

// ---------------------------------------------------------------- GeoTIFF

const ELLIPSOID_BY_GEOG = { 4326: '+datum=WGS84', 4674: '+ellps=GRS80 +towgs84=0,0,0', 4618: '+ellps=aust_SA +towgs84=-57,1,-41', 4225: '+ellps=intl +towgs84=-206,172,-6' };

function crsFromGeoKeys(k) {
  if (!k) return undefined;
  const pcs = k.ProjectedCSTypeGeoKey;
  if (pcs && pcs !== 32767) return epsgToProj4(pcs) || undefined;
  const ell = ELLIPSOID_BY_GEOG[k.GeographicTypeGeoKey] ||
    (k.GeogEllipsoidGeoKey === 7019 ? '+ellps=GRS80 +towgs84=0,0,0' : '+datum=WGS84');
  if (pcs === 32767 || k.GTModelTypeGeoKey === 1) {
    const p = k.ProjectionGeoKey;
    if (p >= 16001 && p <= 16060) return `+proj=utm +zone=${p - 16000} ${ell} +units=m +no_defs`;
    if (p >= 16101 && p <= 16160) return `+proj=utm +zone=${p - 16100} +south ${ell} +units=m +no_defs`;
    const ct = k.ProjCoordTransGeoKey;
    const params = `+lat_0=${k.ProjNatOriginLatGeoKey || 0} +lon_0=${k.ProjNatOriginLongGeoKey ?? k.ProjCenterLongGeoKey ?? 0} +x_0=${k.ProjFalseEastingGeoKey || 0} +y_0=${k.ProjFalseNorthingGeoKey || 0}`;
    if (ct === 1) return `+proj=tmerc ${params} +k=${k.ProjScaleAtNatOriginGeoKey ?? 1} ${ell} +units=m +no_defs`;
    if (ct === 22) return `+proj=poly ${params} ${ell} +units=m +no_defs`;
    const cit = `${k.PCSCitationGeoKey || ''} ${k.GTCitationGeoKey || ''}`;
    const m = cit.match(/UTM\s*zone\s*(\d{1,2})\s*([NS])/i);
    if (m) return `+proj=utm +zone=${m[1]}${m[2].toUpperCase() === 'S' ? ' +south' : ''} ${ell} +units=m +no_defs`;
    return undefined;
  }
  if (k.GTModelTypeGeoKey === 2 || k.GeographicTypeGeoKey) {
    return epsgToProj4(k.GeographicTypeGeoKey) || `+proj=longlat ${ell} +no_defs`;
  }
  return undefined;
}

function stretchTo8(arr) {
  // Estica valores (16 bits, float) para 0–255 usando percentis 2–98.
  const n = arr.length, step = Math.max(1, Math.floor(n / 20000));
  const sample = [];
  for (let i = 0; i < n; i += step) if (Number.isFinite(arr[i])) sample.push(arr[i]);
  sample.sort((a, b) => a - b);
  const lo = sample[Math.floor(sample.length * 0.02)] ?? 0, hi = sample[Math.floor(sample.length * 0.98)] ?? 1;
  const out = new Uint8ClampedArray(n), k = 255 / ((hi - lo) || 1);
  for (let i = 0; i < n; i++) out[i] = (arr[i] - lo) * k;
  return out;
}

export async function loadGeoTIFF(file, { maxPx, crsOverride } = {}) {
  const tiff = await fromBlob(file);
  const img0 = await tiff.getImage(0);
  const W0 = img0.getWidth(), H0 = img0.getHeight();
  let origin, res;
  try { origin = img0.getOrigin(); res = img0.getResolution(); }
  catch { throw new Error('Este TIFF não tem georreferenciamento interno (GeoTIFF). Arquivos com .tfw separado ainda não são aceitos.'); }
  const keys = img0.getGeoKeys();
  const crs = crsOverride || crsFromGeoKeys(keys);
  if (!crs) throw new CrsNeeded('Não reconheci o sistema de coordenadas deste GeoTIFF.', true);

  let [ox, oy] = origin;
  const [rx, ry] = res;
  if (keys && keys.GTRasterTypeGeoKey === 2) { ox -= rx / 2; oy -= ry / 2; } // PixelIsPoint

  const [tw, th] = targetSize(W0, H0, maxPx);
  // Escolhe a menor visão geral (overview) que ainda tenha a resolução desejada.
  const count = await tiff.getImageCount();
  let src = img0;
  for (let i = 1; i < count; i++) {
    const im = await tiff.getImage(i);
    if ((im.fileDirectory.NewSubfileType || 0) & 4) continue; // máscara
    if (im.getWidth() >= tw && im.getWidth() < src.getWidth()) src = im;
  }

  const rgba = new Uint8ClampedArray(tw * th * 4);
  const bps = src.getBitsPerSample();
  const fmt = src.getSampleFormat();
  const spp = src.getSamplesPerPixel();
  const photometric = src.fileDirectory.PhotometricInterpretation;
  const simple8 = bps === 8 && fmt === 1;
  if (simple8 && (photometric === 2 || photometric === 3 || photometric === 6 || photometric === 0 || photometric === 1)) {
    const rgb = await src.readRGB({ width: tw, height: th, interleave: true, enableAlpha: spp === 4 || spp === 2 });
    const ch = rgb.length / (tw * th);
    for (let i = 0, j = 0; i < tw * th; i++, j += ch) {
      const a = ch === 4 ? rgb[j + 3] / 255 : 1;
      rgba[i * 4] = rgb[j] * a + 255 * (1 - a);
      rgba[i * 4 + 1] = rgb[j + 1] * a + 255 * (1 - a);
      rgba[i * 4 + 2] = rgb[j + 2] * a + 255 * (1 - a);
      rgba[i * 4 + 3] = 255;
    }
  } else {
    const bands = Math.min(3, spp);
    const rasters = await src.readRasters({ width: tw, height: th, samples: [...Array(bands).keys()] });
    const nodata = src.getGDALNoData();
    const st = rasters.map(r => stretchTo8(r));
    for (let i = 0; i < tw * th; i++) {
      const isNo = nodata != null && rasters[0][i] === nodata;
      for (let c = 0; c < 3; c++) rgba[i * 4 + c] = isNo ? 255 : st[Math.min(c, bands - 1)][i];
      rgba[i * 4 + 3] = 255;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = tw; canvas.height = th;
  canvas.getContext('2d').putImageData(new ImageData(rgba, tw, th), 0, 0);
  const blob = await canvasToBlob(canvas);
  releaseCanvas(canvas);

  const sx = W0 / tw, sy = H0 / th;
  const pix2xy = [ox, rx * sx, 0, oy, 0, ry * sy];
  return { w: tw, h: th, blob, crs, pix2xy, xy2pix: invertAffine(pix2xy), source: 'GeoTIFF' };
}

// ---------------------------------------------------------------- GeoPDF

const num = o => (o instanceof PDFNumber ? o.asNumber() : Number(o?.toString?.()));
const nums = arr => (arr instanceof PDFArray ? arr.asArray().map(x => num(arr.context.lookup(x))) : null);
const str = o => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : o ? o.toString().replace(/^\//, '') : null);

function readIsoViewports(page, ctx) {
  const vps = ctx.lookup(page.node.get(PDFName.of('VP')));
  if (!(vps instanceof PDFArray)) return [];
  const out = [];
  for (const ref of vps.asArray()) {
    const vp = ctx.lookup(ref);
    if (!(vp instanceof PDFDict)) continue;
    const measure = ctx.lookup(vp.get(PDFName.of('Measure')));
    if (!(measure instanceof PDFDict)) continue;
    if (str(measure.get(PDFName.of('Subtype'))) !== 'GEO') continue;
    const bbox = nums(ctx.lookup(vp.get(PDFName.of('BBox'))));
    const gpts = nums(ctx.lookup(measure.get(PDFName.of('GPTS'))));
    let lpts = nums(ctx.lookup(measure.get(PDFName.of('LPTS'))));
    const bounds = nums(ctx.lookup(measure.get(PDFName.of('Bounds')))) || [0, 0, 0, 1, 1, 1, 1, 0];
    if (!bbox || !gpts) continue;
    if (!lpts) lpts = bounds;
    let crs = null;
    const gcs = ctx.lookup(measure.get(PDFName.of('GCS')));
    if (gcs instanceof PDFDict) {
      const epsg = ctx.lookup(gcs.get(PDFName.of('EPSG')));
      if (epsg) crs = epsgToProj4(num(epsg));
      if (!crs) {
        const wkt = str(ctx.lookup(gcs.get(PDFName.of('WKT'))));
        if (wkt) crs = parseCrs(wkt);
      }
    }
    const area = Math.abs((bbox[2] - bbox[0]) * (bbox[3] - bbox[1]));
    out.push({ kind: 'iso', bbox, gpts, lpts, crs, area });
  }
  return out;
}

function readOgcLgi(page, ctx) {
  let lgi = ctx.lookup(page.node.get(PDFName.of('LGIDict')));
  if (lgi instanceof PDFArray) lgi = ctx.lookup(lgi.asArray()[0]);
  if (!(lgi instanceof PDFDict)) return null;
  const ctm = nums(ctx.lookup(lgi.get(PDFName.of('CTM'))));
  const proj = ctx.lookup(lgi.get(PDFName.of('Projection')));
  if (!ctm || !(proj instanceof PDFDict)) return null;
  const type = str(ctx.lookup(proj.get(PDFName.of('ProjectionType'))));
  const datum = str(ctx.lookup(proj.get(PDFName.of('Datum')))) || 'WGE';
  const ell = /^(WGE|WGS84)$/i.test(datum) ? '+datum=WGS84' : '+ellps=GRS80 +towgs84=0,0,0';
  let crs = null;
  if (type === 'UT') {
    const zone = num(ctx.lookup(proj.get(PDFName.of('Zone'))));
    const hemi = str(ctx.lookup(proj.get(PDFName.of('Hemisphere')))) || 'N';
    crs = `+proj=utm +zone=${zone}${hemi === 'S' ? ' +south' : ''} ${ell} +units=m +no_defs`;
  } else if (type === 'GEOGRAPHIC' || type === 'GEODETIC') {
    crs = `+proj=longlat ${ell} +no_defs`;
  } else return null;
  return { kind: 'ogc', ctm, crs };
}

export async function inspectPdf(buffer) {
  const doc = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const pages = doc.getPages();
  const found = [];
  pages.forEach((page, i) => {
    const vps = readIsoViewports(page, doc.context);
    if (vps.length) {
      vps.sort((a, b) => b.area - a.area);
      found.push({ page: i + 1, geo: vps[0] });
      return;
    }
    const ogc = readOgcLgi(page, doc.context);
    if (ogc) found.push({ page: i + 1, geo: ogc });
  });
  return { pageCount: pages.length, found };
}

export async function loadGeoPDF(file, { maxPx, crsOverride } = {}) {
  const buffer = await file.arrayBuffer();
  const info = await inspectPdf(buffer.slice(0));
  if (!info.found.length) throw new Error('Não encontrei georreferenciamento neste PDF. Ele precisa ser um GeoPDF (exportado do QGIS, ArcGIS ou similar com a opção "geoespacial").');
  const { page: pageNo, geo } = info.found[0];

  const pdf = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false }).promise;
  try {
    const page = await pdf.getPage(pageNo);
    const vp1 = page.getViewport({ scale: 1 });
    const [tw] = targetSize(vp1.width, vp1.height, maxPx, true);
    const viewport = page.getViewport({ scale: tw / vp1.width });
    const w = Math.floor(viewport.width), h = Math.floor(viewport.height);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    await page.render({ canvasContext: ctx, viewport }).promise;
    const blob = await canvasToBlob(canvas);
    releaseCanvas(canvas);

    let crs, xy2pix;
    if (geo.kind === 'iso') {
      crs = crsOverride || geo.crs || null; // null = ajuste direto em lon/lat
      const [x0, y0, x1, y1] = geo.bbox;
      const xy = [], pix = [];
      for (let i = 0; i + 1 < geo.gpts.length && i + 1 < geo.lpts.length; i += 2) {
        const lat = geo.gpts[i], lon = geo.gpts[i + 1];
        const u = geo.lpts[i], v = geo.lpts[i + 1];
        const pdfX = x0 + u * (x1 - x0), pdfY = y0 + v * (y1 - y0);
        pix.push(viewport.convertToViewportPoint(pdfX, pdfY));
        // GPTS estão no datum do próprio sistema do mapa: projeta sem troca de datum.
        xy.push(crs ? proj4(crs).forward([lon, lat]) : [lon, lat]);
      }
      if (xy.length < 3) throw new Error('O GeoPDF tem poucos pontos de controle.');
      xy2pix = fitAffine(xy, pix);
    } else {
      crs = crsOverride || geo.crs;
      // CTM: ponto do PDF -> coordenada projetada. Usa 3 cantos para montar o ajuste.
      const [a, b, c, d, e, f] = geo.ctm;
      const corners = [[0, 0], [vp1.width, 0], [0, vp1.height], [vp1.width, vp1.height]].map(([px, py]) => {
        const [X, Y] = vp1.convertToPdfPoint(px, py);
        return [X, Y];
      });
      const xy = corners.map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
      const pix = corners.map(([x, y]) => viewport.convertToViewportPoint(x, y));
      xy2pix = fitAffine(xy, pix);
    }
    return { w, h, blob, crs, xy2pix, pix2xy: invertAffine(xy2pix), source: 'GeoPDF', page: pageNo };
  } finally {
    pdf.destroy();
  }
}

export async function loadMapFile(file, opts) {
  const name = file.name.toLowerCase();
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const isPdf = name.endsWith('.pdf') || (head[0] === 0x25 && head[1] === 0x50);
  const isTiff = /\.tiff?$/.test(name) || (head[0] === 0x49 && head[1] === 0x49) || (head[0] === 0x4d && head[1] === 0x4d);
  if (isPdf) return loadGeoPDF(file, opts);
  if (isTiff) return loadGeoTIFF(file, opts);
  throw new Error('Formato não suportado. Use GeoPDF (.pdf) ou GeoTIFF (.tif).');
}
