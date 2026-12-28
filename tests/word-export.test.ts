import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { PDFDict, PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import JSZip from 'jszip';

const require = createRequire(import.meta.url);
const { positionedLines, textFrames } = require('../electron/word-positioning.cjs');
const { detectTables } = require('../electron/word-layout.cjs');

function run(text: string, x: number, y: number, width: number) {
  return { text, box: [x, y - 10, x + width, y + 2], baseline: [x, y], size: 12, font: 'Arial', color: '000000' };
}

test('aligned lines form editable frames without merging adjacent columns or figures', () => {
  const lines = positionedLines([
    run('Left paragraph', 20, 30, 100), run('Right paragraph', 140, 30, 100),
    run('Second line', 20, 45, 80), run('Second line', 140, 45, 80),
    run('1,234,567', 20, 60, 75), run('9,876,543', 20, 75, 75)
  ]);
  const frames = textFrames(lines);
  assert.deepEqual(frames.map((frame: { lines: unknown[] }) => frame.lines.length), [2, 2, 1, 1]);
});

test('mixed Arabic lines keep split dates in visual numeric order and use logical brackets', () => {
  const [line] = positionedLines([
    run('هـ(', 10, 40, 15), run('1441', 26, 40, 25), run('/', 52, 40, 3),
    run('08', 56, 40, 12), run('/', 69, 40, 3), run('13', 73, 40, 12), run(')', 86, 40, 3)
  ]);
  assert.equal(line.rtl, true);
  assert.equal(line.runs.map((item: { text: string }) => item.text).join(''), '(1441/08/13هـ)');
});

test('neighboring values in an Arabic row never turn into a single number', () => {
  const [line] = positionedLines([run('12', 10, 30, 12), run('34', 26, 30, 12), run('قيم', 42, 30, 20)]);
  assert.equal(line.runs[1].text, '12 34');
});

test('a page border with decorative ticks does not become a page-sized table', () => {
  const segments = [[0,0,500,0],[0,0,0,400],[500,0,500,400],[0,400,500,400],
    [0,100,20,100],[120,0,120,20]];
  assert.deepEqual(detectTables(segments, [run('Heading', 100, 80, 100)]), []);
});

test('Arabic fragments with overlapping joining strokes make one centered editable label', () => {
  const lines = positionedLines([
    run('عقد شراكة ب', 888, 719, 193), run('ين ', 852, 719, 38),
    run(' القطاع', 732, 719, 106), run('ين ', 696, 719, 38),
    run('العام والخاص ', 784, 763, 209)
  ].map(item => ({ ...item, size: 38 })));
  assert.deepEqual(lines.map((line: { runs: {text:string}[] }) => line.runs.map(r => r.text)),
    [['عقد شراكة بين القطاعين'], ['العام والخاص']]);
  const frames = textFrames(lines);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].edges, [1]);
});

test('detached Arabic tanween stays on its letter and keeps the first line in the paragraph', () => {
  const lines = positionedLines([
    { ...run('مرجع ', 80, 30, 40), spans: [[.75,1],[.5,.75],[.25,.5],[0,.25]] },
    { ...run('ـا موثوق', 30, 30, 50), spans: [null,null,null,null,null,null,null,[0,.2]] },
    run('ـا', 20, 30, 10),
    { ...run('ً ', 83, 28, 4), box: [83,19,87,21] },
    { ...run('ً ', 33, 27, 4), box: [33,18,37,20] },
    run('السطر التالي', 20, 48, 100)
  ]);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0].runs.map((item: {text:string}) => item.text), ['مرجعًـا موثوقًـا']);
  assert.equal(textFrames(lines).length, 1);
});

test('a detached Arabic mark outside the letter bounds is not reassigned', () => {
  const lines = positionedLines([
    { ...run('عن', 80, 30, 20), spans: [[.5,1],[0,.5]] },
    { ...run('ً', 10, 25, 4), box: [10,19,14,21] }
  ]);
  assert.equal(lines.length, 2);
  assert.equal(lines[1].runs[0].text, 'عن');
});

async function convert(pdf: PDFDocument, fontCatalog: unknown[] = []) {
  const worker = new Worker(require.resolve('../electron/pdf-to-word.worker.cjs'), {
    workerData: { bytes: await pdf.save(), fonts: {}, fontCatalog, title: 'Layout test' }
  });
  try {
    const result = await new Promise<{ bytes: Uint8Array; tables: number; warnings: string[] }>((resolve, reject) => {
      worker.on('message', message => {
        if (message.error) reject(new Error(message.error));
        else if (message.bytes) resolve(message);
      });
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error('Worker stopped with ' + code)));
    });
    const zip = await JSZip.loadAsync(result.bytes);
    return { ...result, xml: await zip.file('word/document.xml')!.async('string') };
  } finally { await worker.terminate(); }
}

test('Word recovers missing Arabic finals from the ink and leaves genuine shorter words alone', async t => {
  const { listInstalledFonts } = require('../electron/installed-fonts.cjs');
  const fontkit = require('@pdf-lib/fontkit');
  const cairo = (await listInstalledFonts()).find((f: {family:string;style:string}) =>
    f.family === 'Cairo' && f.style === 'Regular');
  if (!cairo) return t.skip('Requires the Cairo typeface');
  const bytes = await require('node:fs/promises').readFile(cairo.file);
  const face = fontkit.create(bytes);
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(bytes);
  const page = pdf.addPage([600, 400]);
  const words = ['بـين', 'حـتى', 'بـن', 'عـلى'];
  // Reproduce an incomplete ToUnicode map without changing the printed glyph.
  // Preserve the fourth ligature's complete mapping to catch overcorrection.
  const codes = new Map<number, string>();
  const hex = (n:number) => n.toString(16).padStart(4, '0');
  words.forEach((word, i) => {
    page.drawText(word, { font, size: 28, x: 100, y: 320 - i * 50 });
    const glyphs = face.layout(word).glyphs;
    assert.equal(glyphs.length, 3);
    codes.set(glyphs[0].id, i === 3 ? '06440649' : hex(word.charCodeAt(word.length-1)));
    codes.set(glyphs[1].id, '0640');
    codes.set(glyphs[2].id, hex(word.charCodeAt(0)));
  });
  await pdf.flush();
  const cmap = [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Test def /CMapType 2 def',
    '1 begincodespacerange <0000> <FFFF> endcodespacerange',
    codes.size + ' beginbfchar',
    ...Array.from(codes, ([id, text]) => '<' + hex(id) + '> <' + text + '>'),
    'endbfchar endcmap CMapName currentdict /CMap defineresource pop end end'
  ].join('\n');
  pdf.context.lookup(font.ref, PDFDict).set(PDFName.of('ToUnicode'), pdf.context.register(pdf.context.flateStream(cmap)));
  const { xml } = await convert(pdf, [cairo]);
  const actual = Array.from(xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g), m => m[1]);
  assert.deepEqual(actual, words);
});

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAYAAACzzX7wAAAAI0lEQVR4AaTKMQ0AAAwCwQZXrX9FNQAOYOCT3w5/Szcm1AMBAAD//6pXaswAAAAGSURBVAMAo+gTKW0QhWMAAAAASUVORK5CYII=';

test('Word restores multi-letter Arabic glyphs without reversing separately drawn letters', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  // Synthetic ToUnicode mapping in visual order. D and E each expand to two
  // letters, while F and G are two ordinary letters in a separate word.
  pdf.addPage([600,300]).drawText('ABCD EH FG', { font, x: 30, y: 140, size: 28 });
  await pdf.flush();
  const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Test def /CMapType 2 def
1 begincodespacerange <00> <FF> endcodespacerange
9 beginbfchar
<20> <0020>
<41> <0629>
<42> <0643>
<43> <0627>
<44> <06340631>
<45> <064A0646>
<46> <064A>
<47> <0646>
<48> <0628>
endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
  pdf.context.lookup(font.ref, PDFDict).set(PDFName.of('ToUnicode'), pdf.context.register(pdf.context.flateStream(cmap)));
  const { xml } = await convert(pdf);
  assert.ok(xml.includes('ني بين شراكة'));
});

test('Word keeps shapes, photos, multiline text and native table cells separate', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([500, 400]);
  page.drawRectangle({ x: 10, y: 250, width: 410, height: 110, color: rgb(.2,.5,.6) });
  page.drawImage(await pdf.embedPng(png), { x: 300, y: 275, width: 80, height: 50 });
  page.drawText('First line\nSecond line', { x: 30, y: 330, size: 12, lineHeight: 16 });
  for (const x of [20, 150, 280]) page.drawLine({ start: { x, y: 60 }, end: { x, y: 140 } });
  for (const y of [60, 100, 140]) page.drawLine({ start: { x: 20, y }, end: { x: 280, y } });
  page.drawText('Revenue', { x: 35, y: 115, size: 12 });
  page.drawText('123,456', { x: 160, y: 75, size: 12 });
  const { xml, tables } = await convert(pdf);
  assert.equal(tables, 1);
  assert.match(xml, /<w:trHeight[^>]+exact/);
  assert.equal(xml.match(/123,456/g)?.length, 1);
  assert.equal(xml.match(/<wps:txbx>/g)?.length, 1);
  assert.match(xml, /First line.*Second line/);
  assert.equal(xml.match(/<a:custGeom>/g)?.length, 1);
  assert.equal(xml.match(/<pic:pic\b/g)?.length, 1);
  assert.match(xml, /<wp:posOffset>127000<\/wp:posOffset>/);
});

test('image-only PDFs still export pictures and flag the lack of editable text', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]).drawImage(await pdf.embedPng(png), { width: 200, height: 200 });
  const { xml, warnings } = await convert(pdf);
  assert.match(xml, /<pic:pic\b/);
  assert.ok(warnings.some(warning => warning.includes('OCR')));
});

test('oversized Word sections scale text, paths, pictures and tables together without shrinking normal pages', async () => {
  const pdf = await PDFDocument.create();
  const wide = pdf.addPage([3168, 1782]);
  wide.drawRectangle({ x: 100, y: 1422, width: 2400, height: 200, borderWidth: 4, borderColor: rgb(0,0,0) });
  wide.drawText('Wide poster', { x: 120, y: 1500, size: 48 });
  wide.drawImage(await pdf.embedPng(png), { x: 2400, y: 400, width: 400, height: 200 });
  for (const x of [100, 500, 900]) wide.drawLine({ start: { x, y: 200 }, end: { x, y: 600 } });
  for (const y of [200, 400, 600]) wide.drawLine({ start: { x: 100, y }, end: { x: 900, y } });
  wide.drawText('1,234,567.89', { x: 120, y: 450, size: 40 });
  pdf.addPage([2160, 3840]).drawText('Tall poster', { size: 80, x: 100, y: 150 });
  pdf.addPage([612, 792]).drawText('Letter', { size: 12 });
  pdf.addPage([1584, 1008]).drawText('Exact limit', { size: 12 });
  const { xml, tables, warnings } = await convert(pdf);
  const sizes = [...xml.matchAll(/<w:pgSz w:w="(\d+)" w:h="(\d+)"/g)].map(m => [+m[1], +m[2]]);
  assert.deepEqual(sizes, [[31680, 17820], [17820, 31680], [12240, 15840], [31680, 20160]]);
  assert.equal(tables, 1);
  assert.ok(xml.includes('1,234,567.89') && xml.includes('<w:gridCol w:w="4000"'));
  assert.ok(xml.includes('<w:sz w:val="48"') && xml.includes('<w:sz w:val="24"'));
  assert.ok(xml.includes('<wp:extent cx="15240000" cy="1270000"') && xml.includes('<a:ln w="25400"'));
  const picture = xml.match(/<wp:anchor\b(?:(?!<\/wp:anchor>).)*<pic:pic\b/)?.[0] ?? '';
  const offset = Number(picture.match(/<wp:posOffset>(\d+)/)?.[1]);
  assert.ok(Math.abs(offset / 12700 - 1200) < 1);
  assert.ok(warnings.some(warning => warning.includes('2 oversized pages')));
});
