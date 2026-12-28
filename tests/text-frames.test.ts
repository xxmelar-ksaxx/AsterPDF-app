import assert from 'node:assert/strict';
import test from 'node:test';
import type { PageViewport } from 'pdfjs-dist';
import type { OriginalPdfText } from '../src/types';
import { detectParagraphs } from '../src/pdf/paragraphs';
import { textRange } from '../src/pdf/text-range';

function run(index:number, text:string, x:number, y:number, width:number): OriginalPdfText {
  return {index, text, fontName:'ABCDEF+Cairo-Medium', fontSize:1, color:[115,119,121,255],
    box:[x,800-y-2,x+width,800-y+9], matrix:[12,0,0,12,x,800-y]};
}

function frames(objects:OriginalPdfText[],scale=1) {
  const viewport = {width:600*scale,height:800*scale,
    convertToViewportPoint:(x:number,y:number)=>[x*scale,(800-y)*scale]} as PageViewport;
  return detectParagraphs(objects, viewport, scale, 'page', [
    {id:'cairo',family:'Cairo',style:'Regular',postscriptName:'Cairo-Regular'}]);
}

test('a two-line centered Arabic label retains its split words and installed base family', () => {
  const [frame] = frames([run(1,'ين ',20,30,12),run(2,' القطاع',31.4,30,34),
    run(3,'ين ',69,30,12),run(4,'عقد شراكة ب',80.4,30,60),run(5,'العام والخاص ',45,44,70)]);
  assert.equal(frame.sources.length,5);
  assert.equal(frame.object.text,'عقد شراكة بين القطاعين العام والخاص');
  assert.equal(frame.object.fontChoice,'system:cairo');
  assert.equal(frame.object.textAlign,'center');
  assert.equal(textRange(frame,{x:141,y:25})!({x:19,y:25}).text,'عقد شراكة بين القطاعين');
});

test('adjacent columns and standalone table amounts remain separate', () => {
  const blocks=frames([run(1,'First',10,20,40),run(2,'Next',10,35,38),
    run(3,'Other',70,20,40),run(4,'Column',70,35,47),run(5,'12,300',10,52,40),run(6,'13,200',10,67,40)]);
  assert.deepEqual(blocks.map(b=>b.object.text),['First Next','Other Column','12,300','13,200']);
});

test('selection follows variable-width glyphs, both directions and across lines, at any zoom', () => {
  const first = run(1,'WiFi',10,20,40);
  first.spans=[[0,.5],[.5,.6],[.6,.9],[.9,1]];
  for (const zoom of [.5,1,2.25]) {
    const [frame]=frames([first,run(2,'Next',10,36,40)],zoom);
    const from={x:30,y:16}, to={x:34,y:16};
    assert.equal(textRange(frame,from)!(to).text,'i');
    assert.equal(textRange(frame,to)!(from).text,'i');
    const result=textRange(frame,from)!({x:30,y:33});
    assert.equal(result.text,'iFi\nNe');
    assert.equal(result.rects.length,2);
  }
});
