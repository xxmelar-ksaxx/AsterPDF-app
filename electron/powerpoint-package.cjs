const JSZip = require('jszip');
const { createHash } = require('node:crypto');

const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const ns = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="${drawing}" xmlns:r="${office}"`;
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const colorMap = '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>';
const tree = content => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${content}</p:spTree></p:cSld>`;

function theme() {
  const colors = { dk1:'172333', lt1:'FFFFFF', dk2:'294333', lt2:'F5F6F3', accent1:'587C26',
    accent2:'397782', accent3:'CB8740', accent4:'7179A8', accent5:'AD5370', accent6:'5E8F62',
    hlink:'1265AF', folHlink:'784693' };
  const palette = Object.entries(colors).map(([k,v])=>`<a:${k}><a:srgbClr val="${v}"/></a:${k}>`).join('');
  const fonts = ['majorFont','minorFont'].map(k=>`<a:${k}><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface="Arial"/></a:${k}>`).join('');
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const lines = [1,2,3].map(n=>`<a:ln w="${n*12700}">${fill}</a:ln>`).join('');
  return `<a:theme xmlns:a="${drawing}" name="AsterPDF"><a:themeElements>
    <a:clrScheme name="AsterPDF">${palette}</a:clrScheme><a:fontScheme name="Office">${fonts}</a:fontScheme>
    <a:fmtScheme name="AsterPDF"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${lines}</a:lnStyleLst>
    <a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst>
    <a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

// One shared blank master. Keep each slide's relationships local and reuse
// identical PNGs (logos and backgrounds) throughout the presentation.
function presentation(width, height) {
  const zip = new JSZip(), media = new Map(), types = [], slides = [];
  const master = ['rMaster','slideMaster','slideMasters/slideMaster1.xml'];
  const layout = ['rLayout','slideLayout','../slideLayouts/slideLayout1.xml'];
  const rels = [master];
  function xml(path, body, type) {
    zip.file(path, header + body, { compression: 'DEFLATE' });
    if (type) types.push(`<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`);
  }
  function relationships(path, items) {
    const records = items.map(([id, type, target]) =>
      `<Relationship Id="${id}" Type="${office}/${type}" Target="${target}"/>`).join('');
    xml(path, `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${records}</Relationships>`);
  }
  relationships('_rels/.rels', [['rDoc','officeDocument','ppt/presentation.xml']]);
  xml('ppt/theme/theme1.xml', theme(), 'theme');
  xml('ppt/slideMasters/slideMaster1.xml', `<p:sldMaster ${ns}>${tree('')}
    <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
    <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rLayout"/></p:sldLayoutIdLst></p:sldMaster>`, 'presentationml.slideMaster');
  relationships('ppt/slideMasters/_rels/slideMaster1.xml.rels', [layout,['rTheme','theme','../theme/theme1.xml']]);
  xml('ppt/slideLayouts/slideLayout1.xml', `<p:sldLayout ${ns} type="blank" preserve="1">${tree('')}${colorMap}</p:sldLayout>`, 'presentationml.slideLayout');
  relationships('ppt/slideLayouts/_rels/slideLayout1.xml.rels', [['rMaster','slideMaster','../'+master[2]]]);
  return {
    addSlide(render) {
      const n = slides.length + 1, file = `slide${n}.xml`;
      const local = [layout];
      const picture = bytes => {
        const key = createHash('sha256').update(bytes).digest('hex');
        if (!media.has(key)) {
          const name = `image${media.size+1}.png`;
          zip.file('ppt/media/' + name, bytes, { compression: 'STORE' });
          media.set(key, name);
        }
        const id = 'rImage' + local.length;
        local.push([id,'image','../media/'+media.get(key)]);
        return id;
      };
      const content = render(picture);
      xml('ppt/slides/'+file, `<p:sld ${ns}>${tree(content)}${colorMap}</p:sld>`, 'presentationml.slide');
      relationships('ppt/slides/_rels/'+file+'.rels', local);
      rels.push(['rSlide'+n,'slide','slides/'+file]);
      slides.push(`<p:sldId id="${255+n}" r:id="rSlide${n}"/>`);
    },
    async bytes() {
      xml('ppt/presentation.xml', `<p:presentation ${ns} autoCompressPictures="0">
        <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rMaster"/></p:sldMasterIdLst>
        <p:sldIdLst>${slides.join('')}</p:sldIdLst><p:sldSz cx="${Math.round(width*12700)}" cy="${Math.round(height*12700)}"/>
        <p:notesSz cx="6858000" cy="9144000"/></p:presentation>`, 'presentationml.presentation.main');
      relationships('ppt/_rels/presentation.xml.rels', rels);
      xml('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${types.join('')}</Types>`);
      return zip.generateAsync({ type: 'uint8array' });
    }
  };
}

module.exports = { presentation };
