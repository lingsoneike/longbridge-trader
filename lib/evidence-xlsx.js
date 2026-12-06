import { inflateRawSync } from 'node:zlib';
import { posix } from 'node:path';

const MiB = 1024 * 1024;
const MAX_ARCHIVE = 16 * MiB;
const MAX_PART = 16 * MiB;
const MAX_TOTAL = 64 * MiB;
const MAX_ENTRIES = 2048;
const MAX_OUTPUT = 2 * MiB;
const MAX_CELLS = 250_000;
const decoder = new TextDecoder('utf-8', { fatal: true });
const OPC = 'http://schemas.openxmlformats.org/package/2006/';
const MAIN = ['http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'http://purl.oclc.org/ooxml/spreadsheetml/main'];
const REL = ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships'];
const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const forbidden = /macroenabled|macrosheet|vbaproject|vbadata|externallinks?/i;

function requireXlsx(ok, reason) {
  if (!ok) throw new Error(`Invalid XLSX: ${reason}`);
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ -1) >>> 0;
}

function checkExtra(bytes) {
  for (let p = 0; p < bytes.length;) {
    requireXlsx(p + 4 <= bytes.length, 'ZIP extra field');
    const id = bytes.readUInt16LE(p);
    requireXlsx(id !== 1, 'ZIP64 unsupported');
    p += 4 + bytes.readUInt16LE(p + 2);
    requireXlsx(p <= bytes.length, 'ZIP extra field');
  }
}

function openZip(b) {
  requireXlsx(Buffer.isBuffer(b) && b.length >= 22 && b.length <= MAX_ARCHIVE, 'archive size');
  const u16 = p => b.readUInt16LE(p);
  const u32 = p => b.readUInt32LE(p);
  let end = b.length - 22;
  while (end >= Math.max(0, b.length - 22 - 65535) &&
    (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== b.length)) end--;
  requireXlsx(end >= Math.max(0, b.length - 22 - 65535), 'missing ZIP directory');
  const count = u16(end + 10);
  const base = u32(end + 16);
  requireXlsx(u16(end + 4) === 0 && u16(end + 6) === 0 && u16(end + 8) === count &&
    count > 0 && count <= MAX_ENTRIES && base + u32(end + 12) === end, 'ZIP directory bounds');
  const entries = new Map();
  const names = new Set();
  const ranges = [];
  let total = 0;
  let p = base;
  for (let i = 0; i < count; i++) {
    requireXlsx(p + 46 <= end && u32(p) === 0x02014b50, 'ZIP directory entry');
    const flags = u16(p + 8), method = u16(p + 10), crc = u32(p + 16);
    const compressed = u32(p + 20), size = u32(p + 24);
    const nameLen = u16(p + 28), extraLen = u16(p + 30), commentLen = u16(p + 32), local = u32(p + 42);
    const next = p + 46 + nameLen + extraLen + commentLen;
    requireXlsx(next <= end && u16(p + 34) === 0 && (method === 0 || method === 8) &&
      !(flags & ~(method === 8 ? 0x80e : 0x808)), 'unsupported ZIP entry');
    total += size;
    requireXlsx(size <= MAX_PART && total <= MAX_TOTAL && (method !== 0 || compressed === size), 'ZIP expansion limit');
    const raw = b.subarray(p + 46, p + 46 + nameLen);
    const name = decoder.decode(raw);
    const folder = name.endsWith('/');
    const key = (folder ? name.slice(0, -1) : name).toLowerCase();
    requireXlsx(key && !/[%?#\\:\x00-\x20\x7f]/.test(name) && key.split('/').every(s => s && s !== '.' && s !== '..') &&
      !names.has(key) && !forbidden.test(name), 'unsafe, duplicate, or disallowed ZIP member');
    names.add(key);
    checkExtra(b.subarray(p + 46 + nameLen, next - commentLen));
    requireXlsx(local + 30 <= base && u32(local) === 0x04034b50 && u16(local + 6) === flags &&
      u16(local + 8) === method && u16(local + 26) === nameLen, 'local ZIP header');
    const start = local + 30 + nameLen + u16(local + 28);
    let finish = start + compressed;
    requireXlsx(finish <= base && raw.equals(b.subarray(local + 30, local + 30 + nameLen)), 'ZIP member bounds');
    checkExtra(b.subarray(local + 30 + nameLen, start));
    const descriptor = (flags & 8) !== 0;
    requireXlsx([[14, crc], [18, compressed], [22, size]].every(([offset, expected]) =>
      u32(local + offset) === expected || (descriptor && u32(local + offset) === 0)), 'local ZIP size or checksum');
    if (descriptor) {
      const matches = q => q + 12 <= base && u32(q) === crc && u32(q + 4) === compressed && u32(q + 8) === size;
      if (matches(finish)) finish += 12;
      else {
        requireXlsx(finish + 16 <= base && u32(finish) === 0x08074b50 && matches(finish + 4), 'ZIP data descriptor');
        finish += 16;
      }
    }
    ranges.push([local, finish]);
    if (folder) requireXlsx(size === 0, 'directory data');
    else entries.set(name, { start, compressed, size, method, crc });
    p = next;
  }
  requireXlsx(p === end, 'ZIP directory length');
  ranges.sort((a, z) => a[0] - z[0]);
  requireXlsx(ranges.every(([start], i) => start === (i ? ranges[i - 1][1] : 0)) && ranges.at(-1)[1] === base,
    'overlapping or unindexed ZIP data');
  return {
    names: entries.keys(),
    read(name) {
      const e = entries.get(name);
      requireXlsx(e, `missing part ${name}`);
      const bytes = b.subarray(e.start, e.start + e.compressed);
      let out = bytes;
      if (e.method === 8) {
        const result = inflateRawSync(bytes, { maxOutputLength: Math.max(1, e.size), info: true });
        requireXlsx(result.engine.bytesWritten === e.compressed, 'trailing compressed data');
        out = result.buffer;
      }
      requireXlsx(out.length === e.size && crc32(out) === e.crc, 'ZIP size or checksum mismatch');
      return out;
    },
  };
}

const xmlChars = /^[\x09\x0a\x0d\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]*$/u;
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(value) {
  return value.replace(/&(?:([a-z]+|#\d+|#x[0-9a-fA-F]+);)?/g, (_, entity) => {
    if (Object.hasOwn(entities, entity)) return entities[entity];
    requireXlsx(entity?.startsWith('#') && entity.length <= 12, 'XML entity');
    const code = entity[1] === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    requireXlsx(code <= 0x10ffff, 'XML code point');
    const text = String.fromCodePoint(code);
    requireXlsx(xmlChars.test(text), 'XML code point');
    return text;
  });
}

// Non-validating, namespace-aware XML reader; DTDs and custom entities are never interpreted.
function parseXml(bytes, visit) {
  const xml = decoder.decode(bytes).replace(/\r\n?/g, '\n');
  requireXlsx(xmlChars.test(xml), 'XML characters');
  const stack = [];
  const base = Object.assign(Object.create(null), { xml: XML_NS, '': '' });
  const tag = /<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)/y;
  const attr = /[\t\n ]+([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)[\t\n ]*=[\t\n ]*(?:"([^"<]*)"|'([^'<]*)')/y;
  const endTag = /<\/([A-Za-z_][\w.:-]*)[\t\n ]*>/y;
  const finish = /[\t\n ]*(\/?)>/y;
  let p = 0, roots = 0;
  function emitText(value) {
    if (stack.length) visit('text', stack, value);
    else requireXlsx(/^[\t\n ]*$/.test(value), 'text outside XML root');
  }
  function qname(raw, ns, attribute = false) {
    const split = raw.indexOf(':');
    if (split < 0) return [attribute ? '' : ns[''], raw];
    const uri = ns[raw.slice(0, split)];
    requireXlsx(uri, 'unbound XML prefix');
    return [uri, raw.slice(split + 1)];
  }
  while (p < xml.length) {
    if (xml[p] !== '<') {
      const next = xml.indexOf('<', p);
      const value = xml.slice(p, next < 0 ? xml.length : next);
      requireXlsx(!value.includes(']]>'), 'XML text terminator');
      emitText(decodeEntities(value));
      p += value.length;
    } else if (xml.startsWith('<!--', p)) {
      const end = xml.indexOf('--', p + 4);
      requireXlsx(end >= 0 && xml[end + 2] === '>', 'XML comment');
      p = end + 3;
    } else if (xml.startsWith('<![CDATA[', p)) {
      const end = xml.indexOf(']]>', p + 9);
      requireXlsx(stack.length && end >= 0, 'XML CDATA');
      emitText(xml.slice(p + 9, end));
      p = end + 3;
    } else if (xml.startsWith('<?', p)) {
      const end = xml.indexOf('?>', p + 2);
      requireXlsx(end >= 0, 'XML processing instruction');
      const data = xml.slice(p + 2, end);
      const target = /^[A-Za-z_][\w.:-]*(?=[\t\n ]|$)/.exec(data)?.[0];
      requireXlsx(target && (target.toLowerCase() !== 'xml' || (p === 0 && target === 'xml' &&
        /^xml\s+version\s*=\s*(['"])1\.0\1(?:\s+encoding\s*=\s*(['"])UTF-8\2)?(?:\s+standalone\s*=\s*(['"])(?:yes|no)\3)?\s*$/i.test(data))), 'XML declaration');
      p = end + 2;
    } else if (xml.startsWith('</', p)) {
      endTag.lastIndex = p;
      const match = endTag.exec(xml);
      requireXlsx(match && stack.at(-1)?.raw === match[1], 'unmatched XML close tag');
      visit('close', stack);
      stack.pop();
      p = endTag.lastIndex;
    } else {
      tag.lastIndex = p;
      const match = tag.exec(xml);
      requireXlsx(match && stack.length < 48, 'XML tag or nesting limit');
      if (!stack.length) requireXlsx(++roots === 1, 'multiple XML roots');
      p = tag.lastIndex;
      const ns = Object.create(stack.at(-1)?.ns ?? base);
      const props = new Map();
      while (true) {
        attr.lastIndex = p;
        const a = attr.exec(xml);
        if (!a) break;
        requireXlsx(props.size < 128 && !props.has(a[1]), 'XML attributes');
        const value = decodeEntities((a[2] ?? a[3]).replace(/[\t\n]/g, ' '));
        props.set(a[1], value);
        if (a[1] === 'xmlns') ns[''] = value;
        else if (a[1].startsWith('xmlns:')) {
          const prefix = a[1].slice(6);
          requireXlsx(value && prefix !== 'xmlns' && (prefix === 'xml') === (value === XML_NS), 'XML namespace');
          ns[prefix] = value;
        }
        p = attr.lastIndex;
      }
      finish.lastIndex = p;
      const closing = finish.exec(xml);
      requireXlsx(closing, 'unterminated XML tag');
      p = finish.lastIndex;
      const [uri, name] = qname(match[1], ns);
      const attrs = new Map();
      for (const [key, value] of props) {
        if (key === 'xmlns' || key.startsWith('xmlns:')) continue;
        const [ans, local] = qname(key, ns, true);
        const id = `${ans}\0${local}`;
        requireXlsx(!attrs.has(id), 'duplicate XML attribute');
        attrs.set(id, value);
      }
      stack.push({ raw: match[1], ns, uri, name, get: (key, ans = '') => attrs.get(`${ans}\0${key}`) });
      visit('open', stack);
      if (closing[1]) {
        visit('close', stack);
        stack.pop();
      }
    }
  }
  requireXlsx(roots === 1 && stack.length === 0, 'incomplete XML');
}

function flatPart(zip, part, root, uri, visit) {
  parseXml(zip.read(part), (event, path) => {
    if (event !== 'open') return;
    const node = path.at(-1);
    requireXlsx(node.uri === uri && (path.length === 1 ? node.name === root : path.length === 2), 'invalid package XML');
    if (path.length === 2) visit(node);
  });
}

function resolveTarget(source, target) {
  requireXlsx(target && !/[%?#\\:\x00-\x20\x7f]/.test(target) && !target.startsWith('//'), 'unsafe relationship target');
  const resolved = target.startsWith('/') ? posix.normalize(target.slice(1)) : posix.normalize(posix.join(posix.dirname(source), target));
  requireXlsx(resolved !== '.' && !resolved.startsWith('../') && !resolved.endsWith('/'), 'relationship outside package');
  return resolved;
}

function isRel(type, name) {
  return REL.some(uri => type === `${uri}/${name}`);
}

const relPart = part => posix.join(posix.dirname(part), '_rels', `${posix.basename(part)}.rels`);

function pathIs(path, uri, ...names) {
  return path.length === names.length && names.every((name, i) => path[i].name === name && path[i].uri === uri);
}

// OOXML escape sequences are decoded once; e.g. _x005F_x0041_ is literal _x0041_.
const unescapeXstring = value => value.replace(/_x([0-9a-fA-F]{4})_/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
const staticValue = text => ({ text, size: text.trim() ? Buffer.byteLength(text) : 0 });

function cellAddress(ref) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref);
  requireXlsx(match, 'invalid cell reference');
  let col = 0;
  for (const letter of match[1]) col = col * 26 + letter.charCodeAt(0) - 64;
  const row = Number(match[2]);
  requireXlsx(row <= 1048576 && col <= 16384, 'cell reference bounds');
  return [row, col];
}

// Array and what-if data table formulas may cache cells other than the anchor.
// Sweep ranges by row, maintaining active column coverage with a Fenwick tree.
function removeFormulaCaches(values, events) {
  if (!events.length) return;
  events.sort((a, b) => a[0] - b[0]);
  const coverage = new Int32Array(16386);
  function add(col, delta) {
    for (let i = col; i < coverage.length; i += i & -i) coverage[i] += delta;
  }
  let i = 0;
  for (const value of [...values].sort((a, b) => a.row - b.row)) {
    while (i < events.length && events[i][0] <= value.row) {
      const [, start, end, delta] = events[i++];
      add(start, delta);
      add(end + 1, -delta);
    }
    let covered = 0;
    for (let j = value.col; j > 0; j -= j & -j) covered += coverage[j];
    if (covered) value.cached = true;
  }
}

/** Extract newline-separated static cell values from a bounded XLSX package. Throws on invalid input. */
export function extractXlsxText(buffer) {
  const zip = openZip(buffer);
  const types = new Map(), defaults = new Map();
  flatPart(zip, '[Content_Types].xml', 'Types', `${OPC}content-types`, node => {
    const type = node.get('ContentType');
    requireXlsx(type && !forbidden.test(type), 'disallowed package content type');
    requireXlsx(node.name === 'Override' || node.name === 'Default', 'content type entry');
    const map = node.name === 'Override' ? types : defaults;
    const name = node.name === 'Override' ? node.get('PartName') : node.get('Extension');
    requireXlsx(name && (map === defaults || name.startsWith('/')) && !map.has(name), 'duplicate or invalid content type');
    map.set(name, type);
  });
  const typeOf = part => types.get(`/${part}`) ?? defaults.get(posix.extname(part).slice(1));
  const rootRels = new Map(), relevantRels = new Map();
  let workbook;
  function readRelationships(name, save) {
    const ids = new Set();
    flatPart(zip, name, 'Relationships', `${OPC}relationships`, node => {
      const id = node.get('Id'), type = node.get('Type'), target = node.get('Target'), mode = node.get('TargetMode');
      requireXlsx(node.name === 'Relationship' && id && !ids.has(id) && type && target &&
        (mode === undefined || mode === 'Internal') && !/^[\s]*([a-z][a-z\d+.-]*:|[/\\]{2})/i.test(target) &&
        !forbidden.test(type) && !forbidden.test(target), 'invalid or external relationship');
      ids.add(id);
      save?.(id, type, target);
    });
  }
  readRelationships('_rels/.rels', (id, type, target) => rootRels.set(id, { type, target }));
  for (const { type, target } of rootRels.values()) {
    if (!isRel(type, 'officeDocument')) continue;
    requireXlsx(!workbook, 'multiple workbook parts');
    workbook = resolveTarget('', target);
  }
  requireXlsx(workbook && typeOf(workbook) === `${MIME}sheet.main+xml`, 'not an XLSX workbook');
  const workbookRels = relPart(workbook);
  let sharedPart;
  for (const name of zip.names) {
    if (name === '_rels/.rels' || !(/\.rels$/i.test(name) || typeOf(name) === 'application/vnd.openxmlformats-package.relationships+xml')) continue;
    readRelationships(name, name === workbookRels ? (id, type, target) => {
      if (isRel(type, 'sharedStrings')) {
        requireXlsx(!sharedPart, 'multiple shared string tables');
        sharedPart = resolveTarget(workbook, target);
      }
      relevantRels.set(id, { type, target });
    } : undefined);
  }
  let uri;
  const sheets = new Set(), sheetIds = new Set();
  parseXml(zip.read(workbook), (event, path) => {
    if (event !== 'open') return;
    const node = path.at(-1);
    if (path.length === 1) {
      requireXlsx(node.name === 'workbook' && MAIN.includes(node.uri), 'workbook root');
      uri = node.uri;
    }
    requireXlsx(node.uri !== uri || !['externalReferences', 'externalReference', 'macrosheet'].includes(node.name), 'external or macro workbook references');
    if (!pathIs(path, uri, 'workbook', 'sheets', 'sheet')) return;
    const id = node.get('id', REL[MAIN.indexOf(uri)]);
    const rel = relevantRels.get(id);
    requireXlsx(id && rel && !sheetIds.has(id), 'missing or duplicate sheet relationship');
    sheetIds.add(id);
    if (isRel(rel.type, 'chartsheet') || isRel(rel.type, 'dialogsheet')) return;
    requireXlsx(isRel(rel.type, 'worksheet'), 'unsupported sheet relationship');
    const name = resolveTarget(workbook, rel.target);
    requireXlsx(typeOf(name) === `${MIME}worksheet+xml` && !sheets.has(name), 'invalid or duplicate worksheet');
    sheets.add(name);
  });
  requireXlsx(sheetIds.size, 'no workbook sheets');

  const shared = [];
  if (sharedPart) {
    requireXlsx(typeOf(sharedPart) === `${MIME}sharedStrings+xml`, 'invalid shared string content type');
    let runs;
    parseXml(zip.read(sharedPart), (event, path, value) => {
      if (path.length === 1 && event === 'open') requireXlsx(pathIs(path, uri, 'sst'), 'shared strings root');
      if (event === 'open' && pathIs(path, uri, 'sst', 'si')) runs = [];
      if (event === 'text' && (pathIs(path, uri, 'sst', 'si', 't') || pathIs(path, uri, 'sst', 'si', 'r', 't'))) runs.push(value);
      if (event === 'close' && pathIs(path, uri, 'sst', 'si')) {
        requireXlsx(shared.length < MAX_CELLS, 'shared strings limit');
        shared.push(staticValue(unescapeXstring(runs.join(''))));
      }
    });
  }

  let cells = 0, outputSize = 0;
  const output = [];
  for (const sheet of sheets) {
    let cell, row = 0, col = 0;
    const values = [], formulaEvents = [];
    const cp = ['worksheet', 'sheetData', 'row', 'c'];
    parseXml(zip.read(sheet), (event, path, value) => {
      const node = path.at(-1);
      if (path.length === 1 && event === 'open') requireXlsx(pathIs(path, uri, 'worksheet'), 'worksheet root');
      if (event === 'open' && pathIs(path, uri, 'worksheet', 'sheetData', 'row')) {
        const explicit = node.get('r');
        row = explicit === undefined ? row + 1 : cellAddress(`A${explicit}`)[0];
        requireXlsx(row <= 1048576, 'row bounds');
        col = 0;
      } else if (pathIs(path, uri, ...cp)) {
        if (event === 'open') {
          requireXlsx(++cells <= MAX_CELLS, 'cell count limit');
          const explicit = node.get('r');
          let cellRow = row;
          if (explicit === undefined) col++;
          else [cellRow, col] = cellAddress(explicit);
          requireXlsx(col <= 16384, 'column bounds');
          cell = { row: cellRow, col, type: node.get('t') ?? 'n', formula: false, seenValue: false, seenInline: false, raw: [], inline: [] };
        } else if (event === 'close' && !cell.formula) {
          let text = cell.raw.join(''), extracted;
          requireXlsx((!cell.seenInline || cell.type === 'inlineStr') && (!cell.seenValue || cell.type !== 'inlineStr'), 'invalid inline cell');
          switch (cell.type) {
            case 's': {
              if (!cell.seenValue) break;
              const index = text.trim();
              requireXlsx(/^\d{1,10}$/.test(index) && Number(index) < shared.length, 'invalid shared string index');
              extracted = shared[Number(index)];
              break;
            }
            case 'inlineStr': text = unescapeXstring(cell.inline.join('')); break;
            case 'str': text = unescapeXstring(text); break;
            case 'n':
              requireXlsx(!text || /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim()), 'invalid numeric cell');
              break;
            case 'b': requireXlsx(!text || /^[01]$/.test(text.trim()), 'invalid boolean cell'); break;
            case 'd': requireXlsx(!text || /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(text.trim()), 'invalid date cell'); break;
            case 'e': text = ''; break;
            default: requireXlsx(false, 'unknown cell type');
          }
          extracted ??= staticValue(text);
          if (extracted.size) values.push({ ...extracted, row: cell.row, col: cell.col });
        }
      } else if (event === 'open' && pathIs(path, uri, ...cp, 'f')) {
        requireXlsx(!cell.formula, 'duplicate formula');
        cell.formula = true;
        const ref = node.get('ref'), type = node.get('t');
        if (ref && (type === 'array' || type === 'dataTable')) {
          const [first, last = first, ...rest] = ref.split(':');
          const [r1, c1] = cellAddress(first), [r2, c2] = cellAddress(last);
          requireXlsx(!rest.length && r1 <= r2 && c1 <= c2, 'invalid formula range');
          formulaEvents.push([r1, c1, c2, 1], [r2 + 1, c1, c2, -1]);
        }
      } else if (pathIs(path, uri, ...cp, 'v')) {
        if (event === 'open') {
          requireXlsx(!cell.seenValue, 'duplicate cell value');
          cell.seenValue = true;
        }
        if (event === 'text') cell.raw.push(value);
      } else if (event === 'open' && pathIs(path, uri, ...cp, 'is')) {
        requireXlsx(!cell.seenInline, 'duplicate inline value');
        cell.seenInline = true;
      } else if (event === 'text' && (pathIs(path, uri, ...cp, 'is', 't') || pathIs(path, uri, ...cp, 'is', 'r', 't'))) {
        cell.inline.push(value);
      }
    });
    removeFormulaCaches(values, formulaEvents);
    for (const { text, size, cached } of values) {
      if (cached) continue;
      outputSize += size + (output.length ? 1 : 0);
      requireXlsx(outputSize <= MAX_OUTPUT, 'extracted text limit');
      output.push(text);
    }
  }
  return output.join('\n');
}
