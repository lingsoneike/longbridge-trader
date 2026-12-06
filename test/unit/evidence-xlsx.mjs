import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { extractXlsxText } from '../../lib/evidence-xlsx.js';

// Generate ZIP fixtures in memory, including the streaming-writer descriptor variant.
function zip(parts, options = {}) {
  const local = [], central = [];
  let offset = 0, directorySize = 0;
  for (const [name, xml] of Object.entries(parts)) {
    const path = Buffer.from(name), bytes = Buffer.from(xml);
    const method = options.store ? 0 : 8;
    const data = method ? deflateRawSync(bytes) : bytes;
    const flags = 0x800 | (options.descriptor ? 8 : 0);
    const size = options.sizes?.[name] ?? bytes.length;
    let crc = -1;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    crc = (crc ^ -1) >>> 0;
    const hd = Buffer.alloc(30), cd = Buffer.alloc(46);
    hd.writeUInt32LE(0x04034b50);
    hd.writeUInt16LE(20, 4);
    hd.writeUInt16LE(flags, 6);
    hd.writeUInt16LE(method, 8);
    hd.writeUInt16LE(path.length, 26);
    if (!options.descriptor) {
      hd.writeUInt32LE(crc, 14);
      hd.writeUInt32LE(data.length, 18);
      hd.writeUInt32LE(size, 22);
    }
    const dd = Buffer.alloc(options.descriptor ? 16 : 0);
    if (options.descriptor) {
      dd.writeUInt32LE(0x08074b50);
      dd.writeUInt32LE(crc, 4);
      dd.writeUInt32LE(data.length, 8);
      dd.writeUInt32LE(size, 12);
    }
    cd.writeUInt32LE(0x02014b50);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(size, 24);
    cd.writeUInt16LE(path.length, 28);
    cd.writeUInt32LE(offset, 42);
    local.push(hd, path, data, dd);
    central.push(cd, path);
    offset += hd.length + path.length + data.length + dd.length;
    directorySize += cd.length + path.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const OPC = 'http://schemas.openxmlformats.org/package/2006';
const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
const types = '[Content_Types].xml', workflow = 'xl/_rels/workbook.xml.rels';
const sheet = 'xl/worksheets/data.xml', second = 'xl/worksheets/another.xml', sst = 'xl/sharedStrings.xml';
const rels = body => `<Relationships xmlns="${OPC}/relationships">${body}</Relationships>`;
const relationship = (id, type, target, extra = '') => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}" ${extra}/>`;
const worksheet = body => `<s:worksheet xmlns:s="${NS}" xmlns="${NS}"><sheetData><row>${body}</row></sheetData><headerFooter><oddHeader>not evidence</oddHeader></headerFooter></s:worksheet>`;
const cells = '<c><v>10.5</v></c><c t="s"><v>1</v></c><c t="inlineStr"><is><r><t>收益</t></r><r><t> &#8364;</t></r></is></c>' +
  '<c t="str"><v>fake cached text</v><f>formula text</f></c><c t="s"><f/><v>0</v></c><c t="str"><v><![CDATA[static <text>]]></v></c>' +
  '<c t="b"><v>1</v></c><c t="e"><v>#DIV/0!</v></c><c t="inlineStr"><is><t>_x005F_x0041_</t></is></c>' +
  '<c xmlns="urn:extension"><v>foreign cell text</v></c><ext><c t="str"><v>extension text</v></c></ext>';
const fixture = {
  [types]: `<Types xmlns="${OPC}/content-types"><Override PartName="/xl/workbook.xml" ContentType="${MIME}sheet.main+xml"/>` +
    `<Override PartName="/${sheet}" ContentType="${MIME}worksheet+xml"/><Override PartName="/${second}" ContentType="${MIME}worksheet+xml"/>` +
    `<Override PartName="/${sst}" ContentType="${MIME}sharedStrings+xml"/></Types>`,
  '_rels/.rels': rels(relationship('rId1', 'officeDocument', 'xl/workbook.xml')),
  'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>` +
    '<sheet name="sheet label is not evidence" sheetId="1" r:id="rId3"/><sheet name="Another" sheetId="2" r:id="rId1"/></sheets></workbook>',
  [workflow]: rels(relationship('rId1', 'worksheet', '/xl/worksheets/another.xml') + relationship('rId2', 'sharedStrings', 'sharedStrings.xml') +
    relationship('rId3', 'worksheet', 'worksheets/data.xml')),
  [second]: worksheet('<c t="inlineStr"><is><t>second sheet</t></is></c>'),
  [sheet]: worksheet(cells),
  [sst]: `<sst xmlns="${NS}"><si><t>unused string</t></si><si><r><t xml:space="preserve">Revenue &amp; </t></r>` +
    '<r><t>profit</t></r><rPh sb="0" eb="1"><t>phonetic metadata</t></rPh></si></sst>',
  'docProps/core.xml': '<root>not evidence</root>',
  'xl/worksheets/sheet99.xml': worksheet('<c t="inlineStr"><is><t>orphan cell</t></is></c>'),
};
const expected = '10.5\nRevenue & profit\n收益 €\nstatic <text>\n1\n_x0041_\nsecond sheet';
for (const options of [{}, { store: true }, { descriptor: true }]) {
  assert.equal(extractXlsxText(zip(fixture, options)), expected);
}

const arraySheet = worksheet('<c r="A1"><f t="array" ref="A1:B2">SUM(C1:C3)</f><v>80</v></c>' +
  '<c r="B1"><v>81</v></c><c r="C1"><v>10</v></c></row><row r="2"><c r="A2"><v>82</v></c>' +
  '<c r="B2"><v>83</v></c><c r="C2"><v>11</v></c></row><row r="3"><c r="A3"><v>12</v></c>');
assert.equal(extractXlsxText(zip({ ...fixture, [sheet]: arraySheet })), '10\n11\n12\nsecond sheet');

assert.throws(() => extractXlsxText(Buffer.from('not a zip')), /archive size/);
assert.throws(() => extractXlsxText(zip({ [sheet]: fixture[sheet] })), /missing part/);
assert.throws(() => extractXlsxText(zip({ ...fixture, 'xl/WORKBOOK.XML': '<copy/>' })), /duplicate/);
assert.throws(() => extractXlsxText(zip({ ...fixture, '../malicious.xml': '<root/>' })), /unsafe/);
assert.throws(() => extractXlsxText(zip({ ...fixture, 'xl/vbaProject.bin': 'bytes' })), /disallowed ZIP member/);
assert.throws(() => extractXlsxText(zip({ ...fixture, 'xl/externalLinks/externalLink1.xml': '<root/>' })), /disallowed ZIP member/);
assert.throws(() => extractXlsxText(zip({ ...fixture, [types]: fixture[types].replace(`${MIME}sheet.main+xml`, 'application/vnd.ms-excel.sheet.macroEnabled.main+xml') })), /disallowed package/);
assert.throws(() => extractXlsxText(zip({ ...fixture, 'xl/worksheets/_rels/data.xml.rels': rels(relationship('rId1', 'hyperlink', 'https://example.com', 'TargetMode="External"')) })), /external relationship/);
assert.throws(() => extractXlsxText(zip({ ...fixture, [sheet]: '<!DOCTYPE worksheet SYSTEM "file:///local"><worksheet/>' })), /XML tag/);
assert.throws(() => extractXlsxText(zip({ ...fixture, [sheet]: worksheet('<c t="inlineStr"><is><t>&fake;</t></is></c>') })), /XML entity/);
assert.throws(() => extractXlsxText(zip({ ...fixture, [sheet]: worksheet('<c t="s"><v>2</v></c>') })), /shared string index/);
assert.throws(() => extractXlsxText(zip(fixture, { sizes: { [sheet]: 1 } })), { code: 'ERR_BUFFER_TOO_LARGE' });
assert.throws(() => extractXlsxText(zip(fixture, { sizes: { [sheet]: 64 * 1024 * 1024 } })), /expansion limit/);
assert.throws(() => extractXlsxText(zip({ ...fixture, [sst]: `<sst xmlns="${NS}"><si><t>${'X'.repeat(700_000)}</t></si></sst>`,
  [sheet]: worksheet('<c t="s"><v>0</v></c>'.repeat(3)) })), /extracted text limit/);
const corrupted = zip(fixture, { store: true });
corrupted[30 + Buffer.byteLength(types)] ^= 1;
assert.throws(() => extractXlsxText(corrupted), /checksum mismatch/);
console.log('evidence-xlsx tests passed');
