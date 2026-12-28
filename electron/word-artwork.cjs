const { PNG } = require('pngjs');

// Only promote paths Word can paint without losing clipping or stroke details.
// Keep coordinates in displayed PDF points until the DrawingML is written.
function vectorPath(engine, object, commands, scale, ptr) {
  const memory = engine.pdfium;
  const int = offset => memory.getValue(ptr + offset, 'i32');
  const clip = engine.FPDFPageObj_GetClipPath(object);
  if (!commands.length || commands.length > 512 || (clip && engine.FPDFClipPath_CountPaths(clip) > 0) ||
      !engine.FPDFPath_GetDrawMode(object, ptr, ptr + 4)) return null;
  const filled = int(0), stroked = int(4);
  if ((!filled && !stroked) || (stroked && engine.FPDFPageObj_GetDashCount(object) !== 0)) return null;
  const color = stroke => {
    const fn = stroke ? 'FPDFPageObj_GetStrokeColor' : 'FPDFPageObj_GetFillColor';
    if (!engine[fn](object, ptr, ptr + 4, ptr + 8, ptr + 12)) return null;
    return { rgb: [0, 4, 8].map(n => int(n).toString(16).padStart(2, '0')).join(''), alpha: int(12) };
  };
  const fill = filled && color(false), stroke = stroked && color(true);
  if ((filled && !fill) || (stroked && !stroke)) return null;
  let weight = 0;
  if (stroke) {
    if (!engine.FPDFPageObj_GetStrokeWidth(object, ptr)) return null;
    weight = Math.max(.25, memory.getValue(ptr, 'float') * scale);
    if (!(weight <= 1584)) return null;
  }
  const points = commands.flatMap(command => command.points);
  if (points.length < 2 || points.some(p => p.some(n => !Number.isFinite(n) || Math.abs(n) > 32000))) return null;
  const x = Math.min(...points.map(p => p[0])), y = Math.min(...points.map(p => p[1]));
  const width = Math.max(.01, Math.max(...points.map(p => p[0])) - x);
  const height = Math.max(.01, Math.max(...points.map(p => p[1])) - y);
  if (width > 1584 || height > 1584) return null;
  return { x, y, width, height, commands, fill, stroke, weight, cap: engine.FPDFPageObj_GetLineCap(object),
    join: engine.FPDFPageObj_GetLineJoin(object) };
}

function bitmap(engine, page, width, height, region, annotations = false) {
  const scale = Math.min(200 / 72, Math.sqrt(12000000 / (width * height)), 8192 / Math.max(width, height));
  const fullW = Math.max(1, Math.round(width * scale)), fullH = Math.max(1, Math.round(height * scale));
  const sx = fullW / width, sy = fullH / height;
  const left = Math.max(0, Math.floor(region[0] * sx) - 1), top = Math.max(0, Math.floor(region[1] * sy) - 1);
  const w = Math.min(fullW, Math.ceil(region[2] * sx) + 1) - left;
  const h = Math.min(fullH, Math.ceil(region[3] * sy) + 1) - top;
  if (w <= 0 || h <= 0) return null;
  const handle = engine.FPDFBitmap_Create(w, h, 1);
  if (!handle) throw new Error('Could not allocate the Word artwork preview.');
  try {
    engine.FPDFBitmap_FillRect(handle, 0, 0, w, h, 0);
    engine.FPDF_RenderPageBitmap(handle, page, -left, -top, fullW, fullH, 0, annotations ? 1 : 0);
    const address = engine.FPDFBitmap_GetBuffer(handle), stride = engine.FPDFBitmap_GetStride(handle);
    const pixels = engine.pdfium.HEAPU8, png = new PNG({ width: w, height: h });
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const from = address + y * stride + x * 4, to = (y * w + x) * 4;
      if (!pixels[from + 3]) { png.data[to + 3] = 0; continue; }
      png.data[to] = pixels[from + 2]; png.data[to + 1] = pixels[from + 1];
      png.data[to + 2] = pixels[from]; png.data[to + 3] = pixels[from + 3];
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
    if (maxX < 0) return null;
    // Remove transparent padding. It makes handles hard to select and Word
    // can interpolate a dark seam at the crop when printing the document.
    const cropW = maxX - minX + 1, cropH = maxY - minY + 1;
    const crop = cropW === w && cropH === h ? png : new PNG({ width: cropW, height: cropH });
    if (crop !== png) PNG.bitblt(png, crop, minX, minY, cropW, cropH, 0, 0);
    return { data: PNG.sync.write(crop), x: (left + minX) / sx, y: (top + minY) / sy,
      width: cropW / sx, height: cropH / sy };
  } finally { engine.FPDFBitmap_Destroy(handle); }
}

// A transparent form can use the color of a matching backing shape (e.g.
// Luminosity). Word can't reproduce this effect on two independent pictures.
function artworkGroups(engine, graphics, width, height) {
  const groups = [];
  // A full-page blend needs every preceding layer as its backdrop.
  const backdrop = graphics.findLastIndex(({ object, box: [l,t,r,b] }) =>
    l <= 1 && t <= 1 && r >= width - 1 && b >= height - 1 &&
    engine.FPDFPageObj_GetType(object) === 5 && engine.FPDFPageObj_HasTransparency(object));
  if (backdrop > 0) groups.push({ items: graphics.slice(0, backdrop + 1), box: [0,0,width,height] });
  for (const item of graphics.slice(backdrop > 0 ? backdrop + 1 : 0)) {
    const prior = groups.at(-1);
    if (prior && !item.shape && engine.FPDFPageObj_GetType(item.object) === 5 &&
        engine.FPDFPageObj_HasTransparency(item.object)) {
      const [l,t,r,b] = prior.box;
      const [x,y,right,bottom] = item.box;
      const sameFrame = prior.shape?.fill && item.box.every((v, i) => Math.abs(v - prior.box[i]) <= 2);
      const child = prior.items.length > 1 && x >= l && y >= t && right <= r && bottom <= b;
      if (sameFrame || child) {
        prior.items.push(item);
        prior.box = [Math.min(l,x), Math.min(t,y), Math.max(r,right), Math.max(b,bottom)];
        prior.shape = null;
        continue;
      }
    }
    groups.push({ items: [item], box: item.box, shape: item.shape });
  }
  return groups;
}

// Render each placed picture (or clipped group) in isolation. PDFium handles
// masks, transforms and cropping. Never expose pixels outside a PDF crop.
function pageArtwork(engine, page, width, height, graphics) {
  const whole = [0, 0, width, height];
  const annotations = engine.FPDFPage_GetAnnotCount(page) > 0;
  const fallback = () => [bitmap(engine, page, width, height, whole, annotations)].filter(Boolean);
  // Bound repeated page renders on very dense illustrations.
  if (graphics.length > 450 || graphics.filter(item => !item.shape).length > 80 ||
      graphics.reduce((sum, item) => sum + (!item.shape ? item.area : 0), 0) > width * height * 10) return fallback();
  const active = (item, value) => engine.FPDFPageObj_SetIsActive(item.object, value);
  const layers = [];
  let complete = true;
  try {
    for (const item of graphics) if (!active(item, false)) complete = false;
    if (complete) {
      for (const group of artworkGroups(engine, graphics, width, height)) {
        if (group.shape) { layers.push(group.shape); continue; }
        if (!group.items.every(item => active(item, true))) { complete = false; break; }
        const layer = bitmap(engine, page, width, height, group.box);
        if (layer) layers.push(layer);
        if (!group.items.every(item => active(item, false))) { complete = false; break; }
      }
      if (complete && annotations) {
        const marks = bitmap(engine, page, width, height, whole, true);
        if (marks) layers.push(marks);
      }
    }
  } finally {
    for (const item of graphics) active(item, true);
  }
  return complete ? layers : fallback();
}
module.exports = { vectorPath, pageArtwork };
