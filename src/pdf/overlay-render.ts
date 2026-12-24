import type { InstalledFont } from '../components/FontPicker';
import { resolveTextFont } from '../components/OriginalTextEditor';
import { positionedTextLines } from '../components/text-overlay-size';
import { shapePath } from './draw-geometry';
import { textSize, type OverlayObject } from './overlays';

function textStyle(object: OverlayObject, fonts: InstalledFont[]) {
  const face = resolveTextFont(object.fontChoice || 'helvetica', '', object.text || '', fonts, object);
  return { font: `${face.fontStyle} ${face.fontWeight} ${textSize(object)}px ${face.family}`, rtl: face.arabic };
}

export async function loadOverlayFonts(objects: OverlayObject[], fonts: InstalledFont[]) {
  const specs = new Set(objects.filter(item => item.kind === 'text' && !item.hidden).map(item => textStyle(item, fonts).font));
  // An unavailable face falls back through Chromium just as it does in the editor.
  await Promise.allSettled(Array.from(specs, spec => document.fonts.load(spec)));
}

function setTextStyle(context: CanvasRenderingContext2D, line: OverlayObject, fonts: InstalledFont[]) {
  const style = textStyle(line, fonts);
  context.font = style.font;
  context.direction = style.rtl ? 'rtl' : 'ltr';
  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  context.fillStyle = line.color;
}

export function textLineLeft(line: OverlayObject, pageWidth: number) {
  const extra = line.width * pageWidth - (line.textAdvance ?? line.width * pageWidth);
  return line.x * pageWidth + extra * (line.textAlign === 'center' ? .5 : line.textAlign === 'right' ? 1 : 0);
}

// A fallback is only the line's appearance. The editable package keeps the
// exact source string, its font selection, and the original PDF separately.
export function textLineImage(line: OverlayObject, width: number, height: number, fonts: InstalledFont[]): OverlayObject {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  const size = textSize(line);
  setTextStyle(context, line, fonts);
  const metrics = context.measureText(line.text!);
  const padding = Math.max(2, size * .1);
  const left = Math.max(0, metrics.actualBoundingBoxLeft) + padding;
  const ascent = Math.max(size, metrics.actualBoundingBoxAscent) + padding;
  const w = left + Math.max(metrics.width, metrics.actualBoundingBoxRight) + padding;
  const h = ascent + Math.max(0, metrics.actualBoundingBoxDescent) + padding;
  const scale = Math.min(5, 8192 / w, 8192 / h, Math.sqrt(8000000 / (w * h)));
  canvas.width = Math.ceil(w * scale);
  canvas.height = Math.ceil(h * scale);
  context.scale(scale, scale);
  setTextStyle(context, line, fonts);
  context.fillText(line.text!, left, ascent);
  const image = canvas.toDataURL('image/png');
  const result: OverlayObject = { ...line, kind: 'image', image,
    x: (textLineLeft(line, width) - left) / width, y: line.y + (size - ascent) / height,
    width: canvas.width / scale / width, height: canvas.height / scale / height };
  canvas.width = canvas.height = 0;
  return result;
}

// Print from the displayed layers in stacking order, without asking either
// PDF font writer to encode the new text.
export async function paintPrintOverlays(context: CanvasRenderingContext2D, width: number, height: number,
  objects: OverlayObject[], fonts: InstalledFont[]) {
  for (const object of objects) {
    if (object.hidden) continue;
    const x = object.x * width, y = object.y * height;
    const w = object.width * width, h = object.height * height;
    context.save();
    context.globalAlpha = object.opacity ?? 1;
    if (object.kind === 'text') {
      for (const line of positionedTextLines(object, fonts, width, height)) {
        const size = textSize(line);
        const left = textLineLeft(line, width), top = line.y * height;
        setTextStyle(context, line, fonts);
        context.fillText(line.text!, left, top + size);
        const thickness = Math.max(.5, size / 18);
        if (line.underline) context.fillRect(left, top + size * 1.12, line.textAdvance!, thickness);
        if (line.strikeThrough) context.fillRect(left, top + size * .68, line.textAdvance!, thickness);
      }
    } else if (object.kind === 'image' || object.kind === 'video') {
      if (object.image) {
        const image = new Image();
        image.src = object.image;
        await image.decode();
        context.drawImage(image, x, y, w, h);
      }
    } else {
      context.translate(x, y);
      let path: Path2D;
      if (object.kind === 'rectangle' || object.kind === 'ellipse') {
        path = new Path2D(shapePath(object.kind, w, h, object.radius ?? 0, object.radiusCorners));
        if (object.fill && !object.fillHidden) {
          context.fillStyle = object.fill;
          context.fill(path);
        }
      } else {
        path = new Path2D();
        const points = object.points ?? [{x:0,y:0}, {x:1,y:1}];
        for (const point of points) path.lineTo(point.x * w, point.y * h);
      }
      if (object.lineWidth > 0) {
        context.lineWidth = object.lineWidth;
        context.strokeStyle = object.color;
        context.stroke(path);
      }
    }
    context.restore();
  }
}
