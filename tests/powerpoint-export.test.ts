import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { PDFDocument, rgb } from 'pdf-lib';

const require = createRequire(import.meta.url);
const { createOfficeExport } = require('../electron/office-export.cjs');
const { PNG } = require('pngjs');

test('PowerPoint prompts first, validates the path and preserves the source PDF', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'aster-pptx-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'Original.pdf');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([1920,1080]);
  page.drawRectangle({x:55,y:50,width:250,height:200,color:rgb(.25,.6,.3)});
  page.drawText('First & <editable>\nSecond line',{x:80,y:900,size:32,lineHeight:44});
  // A two-column table with a merged header.
  for (const x of [100,350,600]) page.drawLine({start:{x,y:400},end:{x,y:x===350?500:600}});
  for (const y of [400,500,600]) page.drawLine({start:{x:100,y},end:{x:600,y}});
  page.drawText('Values',{x:120,y:530,size:20});
  page.drawText('007',{x:120,y:430,size:20});
  page.drawText('1,234.50',{x:380,y:430,size:20});
  const portrait = pdf.addPage([300,600]);
  const png = new PNG({width:30,height:60});
  png.data.fill(255);
  const picture = await pdf.embedPng(PNG.sync.write(png));
  portrait.drawImage(picture,{x:0,y:0,width:300,height:600});
  pdf.addPage([960,540]);
  const bytes = await pdf.save();
  await writeFile(file,bytes);
  let target = '', reads = 0;
  const exporter = createOfficeExport({
    mode:'powerpoint', getWindow:()=>null, getCurrentPath:()=>file,
    dialog:{showSaveDialog:async (_:unknown, options:{defaultPath:string})=>{
      assert.equal(options.defaultPath,path.join(dir,'Original.pptx'));
      return { canceled: !target, filePath: target };
    }},
    listInstalledFonts:async()=>{ reads++; return []; },
    sameFile:(a:string,b:string)=>a===b, validatePdfBytes:(value:Uint8Array)=>value
  });
  assert.equal(await exporter.prepare(file),null);
  target = file;
  await assert.rejects(exporter.prepare(file),/pptx/);
  target = path.join(dir,'Slides');
  const job = await exporter.prepare(file);
  assert.equal(job.path,target+'.pptx');
  assert.equal(reads,0);
  const progress:string[] = [];
  await assert.rejects(exporter.convert(bytes,'bad token',file,()=>{}),/no longer valid/);
  const result = await exporter.convert(bytes,job.token,file,(s:string)=>progress.push(s));
  assert.equal(result.pages,3);
  assert.equal(result.tables,1);
  assert.ok(progress.includes('Converting slide 3 of 3…'));
  assert.ok(result.warnings.some((w:string)=>w.includes('Image-only slides: 2')));
  assert.deepEqual(new Uint8Array(await readFile(file)),bytes);
  assert.deepEqual((await readdir(dir)).sort(),['Original.pdf','Slides.pptx']);
  const zip = await JSZip.loadAsync(await readFile(result.path));
  const xml = (name:string)=>zip.file('ppt/'+name+'.xml')!.async('string');
  assert.match(await xml('presentation'),/<p:sldSz cx="12192000" cy="6858000"/);
  const first = await xml('slides/slide1');
  assert.match(first,/First &amp; &lt;editable&gt;/);
  assert.equal((first.match(/<p:txBody>/g)||[]).length,1);
  assert.match(first,/<a:custGeom>/);
  assert.match(first,/<a:tbl>/);
  assert.match(first,/gridSpan="2"/);
  assert.match(first,/hMerge="1"/);
  assert.match(first,/<a:t>007<\/a:t>/);
  assert.match(first,/<a:t>1,234\.50<\/a:t>/);
  assert.equal((first.match(/<a:t>Values<\/a:t>/g)||[]).length,1);
  const second = await xml('slides/slide2');
  assert.match(second,/<p:pic>/);
  assert.match(second,/<a:off x="4381500" y="0"/);
  assert.match(second,/<a:ext cx="3429000" cy="6858000"/);
  assert.ok(zip.file('ppt/media/image1.png'));
  assert.doesNotMatch(await xml('slides/slide3'),/<p:pic>|<p:sp>/);
});
