const { _electron } = require('playwright');
const { createServer } = require('vite');
const { PDFDocument } = require('pdf-lib');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  const root = path.join(__dirname, '..');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'aster-review-'));
  const file = path.join(temp, 'Review.pdf');
  const fixture = await PDFDocument.create();
  const page = fixture.addPage([600, 680]);
  // The neighboring column and third line intervene in PDF storage order.
  for(const [text,x,y] of [['First original line',40,550],['Unrelated words',340,550],
    ['Last original line',40,506],['Other column',340,528],['Next original line',40,528]])
    page.drawText(text,{x,y,size:16});
  for (const text of ['Middle two','Middle three','Final page']) {
    const next=fixture.addPage([600,680]);
    next.drawText(text,{x:40,y:550,size:16});
  }
  const original=await fixture.save();
  await fs.writeFile(file,original);
  await fs.writeFile(path.join(temp,'settings.json'),JSON.stringify({authorName:'Review test'}));
  const server = await createServer({configFile:false, root, server:{host:'127.0.0.1',port:0}});
  await server.listen();
  const env = {...process.env, ASTERPDF_DEV_URL:'http://127.0.0.1:'+server.httpServer.address().port};
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  try {
    app = await _electron.launch({executablePath:require('electron'),args:[root,'--user-data-dir='+temp,file],env});
    let doc;
    for(let i=0;i<160;i++) {
      doc = app.context().pages().find(p => p.url().startsWith(env.ASTERPDF_DEV_URL) && !p.url().includes('workspace=1'));
      if(doc && await doc.locator('.rail-page-number').count()) break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    doc.setDefaultTimeout(10000);
    const errors=[];
    doc.on('pageerror',e=>errors.push(e.message));
    const button = name => doc.getByRole('button',{name,exact:true});
    await button('Edit').click();
    await doc.locator('.paragraph-hit').first().click();
    await button('Comments').click();
    const layer=doc.locator('.review-page .pdf-selection-layer').first();
    await layer.locator('span').first().waitFor();
    await doc.waitForTimeout(250);
    assert.equal(await doc.locator('.review-page :is(.text-frame-outline,.paragraph-hit,.edit-selection-frame,.original-text-editor)').count(),0);
    const point=async (word,index)=>layer.evaluate((el,[word,index])=>{
      const text=Array.from(el.querySelectorAll('span')).find(s=>s.textContent.startsWith(word)).firstChild;
      const range=document.createRange();
      range.setStart(text,index);range.collapse(true);
      const r=range.getBoundingClientRect();return {x:r.left,y:r.top+r.height/2};
    },[word,index]);
    const drag=async (a,b)=>{
      await doc.mouse.move(a.x,a.y);await doc.mouse.down();
      await doc.mouse.move(b.x,b.y,{steps:7});await doc.mouse.up();
    };
    const copied=async()=>{
      // Capture the payload at the OS boundary so this also runs in headless CI.
      await doc.evaluate(()=>{
        window.reviewCopy=null;
        window.addEventListener('copy',event=>{
          window.reviewCopy=event.clipboardData.getData('text/plain');
          event.preventDefault();
        },{once:true});
      });
      await doc.keyboard.press('Control+c');
      await doc.waitForFunction(()=>window.reviewCopy!==null);
      return doc.evaluate(()=>window.reviewCopy);
    };
    const a=await point('First',6),b=await point('First',14),c=await point('Next',4);
    await drag(b,a);
    assert.equal(await copied(),'original');
    assert.equal(await doc.locator('.review-selection span').count(),1);
    await drag(a,c);
    assert.equal(await copied(),'original line\nNext');
    assert.equal(await doc.locator('.review-selection span').count(),2);
    await doc.keyboard.press('Escape');
    assert.equal(await doc.locator('.review-selection').count(),0);
    const left=await point('First',0),last=await point('Last',18);
    const margin={x:left.x-40,y:left.y};
    await drag(margin,{x:last.x+55,y:last.y});
    assert.equal(await copied(),'First original line\nNext original line\nLast original line');
    const above={x:a.x,y:a.y-60},below={x:a.x,y:last.y+60};
    await drag(below,above);
    const entire='First original line\nUnrelated words\nNext original line\nOther column\nLast original line';
    assert.equal(await copied(),entire);
    const viewer=doc.locator('.viewer-scroll');
    const bounds=await viewer.boundingBox();
    const edge=async (start,forward)=>{
      await doc.mouse.move(start.x,start.y);
      await doc.mouse.down();
      await doc.mouse.move(start.x,bounds.y+(forward ? bounds.height-1 : 1),{steps:3});
      await doc.waitForFunction(forward=>{
        const v=document.querySelector('.viewer-scroll');
        return forward ? v.scrollTop>300 : v.scrollTop<v.scrollHeight-v.clientHeight-300;
      },forward);
    };
    await edge(above,true);
    const final=doc.locator('[data-page-number="4"] .pdf-selection-layer span').first();
    await final.waitFor();
    await doc.waitForFunction(()=>document.querySelector('[data-page-number="4"] .pdf-selection-layer span')?.getBoundingClientRect().top<innerHeight-120);
    const finalBox=await final.boundingBox();
    const end={x:finalBox.x+finalBox.width+35,y:finalBox.y+finalBox.height/2};
    await doc.mouse.move(end.x,end.y);
    await doc.mouse.up();
    const all=entire+'\nMiddle two\nMiddle three\nFinal page';
    assert.equal(await copied(),all);
    assert.equal(await doc.locator('.review-selection').count(),4);
    await edge(end,false);
    await doc.waitForFunction(()=>document.querySelector('.viewer-scroll').scrollTop===0);
    await doc.mouse.move(above.x,above.y);
    await doc.mouse.up();
    assert.equal(await copied(),all);
    await doc.keyboard.press('Escape');
    // Simulate an RTL fallback font that paints narrower than the PDF.
    const run=await layer.locator('span').filter({hasText:'First original line'}).first().elementHandle();
    const box=await run.boundingBox();
    const originalRun=await run.evaluate(el=>{
      const data={text:el.textContent,dir:el.dir,transform:el.style.transform};
      el.textContent='مدخل إلى النص';
      el.dir='rtl';
      el.style.transform=getComputedStyle(el).transform.replace(/^none$/,'')+' scaleX(.72)';
      return data;
    });
    const right={x:box.x+box.width+30,y:box.y+box.height/2};
    await drag(right,{x:box.x+box.width*.68,y:right.y});
    assert.match(await copied(),/^مد/);
    const partial=await doc.locator('.review-selection span').first().boundingBox();
    assert.ok(Math.abs(partial.x+partial.width-box.x-box.width)<2);
    await drag(margin,right);
    assert.equal(await copied(),'مدخل إلى النص');
    const full=await doc.locator('.review-selection span').first().boundingBox();
    assert.ok(Math.abs(full.width-box.width)<2);
    await run.evaluate((el,data)=>{
      el.textContent=data.text;el.dir=data.dir;el.style.transform=data.transform;
    },originalRun);
    await doc.keyboard.press('Escape');
    await doc.mouse.dblclick((a.x+b.x)/2,a.y);
    assert.equal(await copied(),'original');
    await button('Highlight text').click();
    const mark=doc.locator('.comment-markup-hit');
    await mark.first().waitFor();
    assert.equal(await mark.count(),1);
    assert.equal(await mark.first().getAttribute('stroke'),'none');
    assert.ok(Math.abs((await mark.first().boundingBox()).width-(b.x-a.x))<2);
    assert.equal(await doc.locator('.review-selection').count(),0);
    await doc.keyboard.press('Control+z');
    await mark.waitFor({state:'detached'});
    await drag(a,b);
    await mark.first().waitFor();
    assert.equal(await mark.count(),1);
    assert.ok(Math.abs((await mark.first().boundingBox()).width-(b.x-a.x))<2);
    assert.deepEqual(errors,[]);
    assert.deepEqual(new Uint8Array(await fs.readFile(file)),original);
    console.log('PASS Comments selection, RTL line starts, columns, whole page, four-page edge scrolling in both directions, word selection, copy, direct and selection-first highlight, undo and border-free review.');
  } finally {
    if (app) {
      await app.evaluate(({app})=>app.exit(0)).catch(()=>{});
      await app.close().catch(()=>{});
    }
    await server.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
