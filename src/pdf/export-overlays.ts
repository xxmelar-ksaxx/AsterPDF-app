import type { PageViewport } from 'pdfjs-dist';
import type { InstalledFont } from '../components/FontPicker';
import { prepareTextForExport } from '../components/text-overlay-size';
import { embedOverlays, needsShaping, textSize, type OverlayObject, type OverlayPage } from './overlays';
import { textLineImage, textLineLeft } from './overlay-render';

function placement(item: OverlayObject, target: OverlayPage) {
  const view = target.viewport;
  const size = textSize(item);
  const left = textLineLeft(item, view.width);
  const [x, y] = view.convertToPdfPoint(left, item.y * view.height + size);
  const [rightX, rightY] = view.convertToPdfPoint(left + 10, item.y * view.height + size);
  const angle = Math.atan2(rightY - y, rightX - x);
  const color = [1, 3, 5].map(offset => Number.parseInt(item.color.slice(offset, offset + 2), 16));
  const shear = item.italic ? Math.tan(Math.PI / 15) : 0;
  return { pageIndex: target.index, text: item.text!, size, fontChoice: item.fontChoice, bold: item.bold,
    matrix: [Math.cos(angle), Math.sin(angle), -Math.sin(angle) + shear * Math.cos(angle), Math.cos(angle) + shear * Math.sin(angle), x, y],
    color, opacity: item.opacity };
}

export async function exportOverlays(base: Uint8Array, objects: OverlayObject[], pages: OverlayPage[], fonts: InstalledFont[]) {
  const targets = new Map(pages.map(page => [page.pageId, page]));
  const originals = new Map(objects.map(item => [item.id, item]));
  const lines = objects.flatMap(item => {
    const view = targets.get(item.pageId)?.viewport;
    if (!view) return [];
    // Hidden videos still need their embedded assets when the layers reopen.
    return item.hidden ? [item] : prepareTextForExport(item, fonts, view.width, view.height);
  });
  function appearance(line: OverlayObject, view: PageViewport) {
    // Use the editor's styles, before resolving bold/italic to specific PDF font files.
    const source = originals.get(line.id)!;
    return textLineImage({ ...line, fontChoice: source.fontChoice, bold: source.bold, italic: source.italic },
      view.width, view.height, fonts);
  }
  const annotated = await embedOverlays(base, lines, pages, appearance);
  const shaped = lines.filter(line => !line.hidden && needsShaping(line));
  if (!shaped.length) return annotated;

  let bytes = annotated;
  let fallbackIndices: number[];
  try {
    const result = await window.aster.embedShapedText(annotated, shaped.map(line => placement(line, targets.get(line.pageId)!)));
    bytes = result.bytes;
    fallbackIndices = result.fallbackIndices;
  } catch {
    // The native writer works on a separate copy. If it aborts, discard that
    // copy and recover every shaped line on the untouched input to that stage.
    fallbackIndices = shaped.map((_, index) => index);
  }
  if (!fallbackIndices.length) return bytes;
  const images = fallbackIndices.map(index => {
    const line = shaped[index];
    return appearance(line, targets.get(line.pageId)!.viewport);
  });
  return embedOverlays(bytes, images, pages);
}
