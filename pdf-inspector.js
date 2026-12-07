/* This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
 * If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/. */
// Focused PDF candidate and first-page text inspection. No network or DOM access.
'use strict';

(() => {
  const SI_HEADING = /^(?:electronic\s+)?(?:supporting|supplementary)\s*(?:information|materials?)\b/i;
  const MAX_INSPECTED_BYTES = 12 * 1024 * 1024;

  function normalizeContentMode(value) {
    const mode = String(value || '').trim().toLowerCase();
    if (['si', 'supp', 'suppl', 'supplement', 'supplementary', 'supporting'].includes(mode)) return 'si';
    if (['both', 'all', 'main+si', 'si+main'].includes(mode)) return 'both';
    return 'main';
  }

  function classifyFirstPageText(value) {
    const text = String(value || '').replace(/^\uFEFF/, '').replace(/[\u0000-\u0020]+/g, ' ').trimStart();
    return SI_HEADING.test(text) ? 'si' : 'unknown';
  }

  function candidateKind(url, text = '', source = '') {
    let decodedUrl = String(url || '');
    try { decodedUrl = decodeURIComponent(decodedUrl); } catch (_) {}
    const urlText = decodedUrl.toLowerCase();
    const label = `${String(text || '')} ${String(source || '')}`.toLowerCase();
    if (/(?:supporting|supplementary)\s*(?:information|material)|\bsupplement(?:ary)?\b|\bsi\s*(?:pdf|download|file)\b/.test(label) ||
        /\/(?:suppl?|supplement|supplementary|supinfo|supporting|suppdata)(?:[._\/-]|$)|(?:[._\/-])si(?:[._\/-])|(?:[\/_-])mmc\d*\.pdf(?:$|[?#])|moesm\d*|_esm\.pdf(?:$|[?#])/i.test(urlText)) {
      return 'si';
    }
    return 'main';
  }

  function bytesToLatin1(bytes) {
    let result = '';
    const chunkSize = 32768;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize));
      result += String.fromCharCode(...chunk);
    }
    return result;
  }

  function decodeLiteral(raw) {
    let out = '';
    for (let index = 0; index < raw.length; index++) {
      const char = raw[index];
      if (char !== '\\') {
        out += char;
        continue;
      }
      const next = raw[++index];
      if (next === undefined) break;
      if (next === '\r') {
        if (raw[index + 1] === '\n') index++;
        continue;
      }
      if (next === '\n') continue;
      if (/[0-7]/.test(next)) {
        let octal = next;
        while (octal.length < 3 && /[0-7]/.test(raw[index + 1] || '')) octal += raw[++index];
        out += String.fromCharCode(parseInt(octal, 8));
        continue;
      }
      out += ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' })[next] ?? next;
    }
    return out;
  }

  function decodeHex(raw) {
    const cleaned = String(raw || '').replace(/\s+/g, '');
    if (!cleaned || !/^[0-9a-f]+$/i.test(cleaned)) return '';
    const padded = cleaned.length % 2 ? `${cleaned}0` : cleaned;
    const bytes = new Uint8Array(padded.length / 2);
    for (let index = 0; index < bytes.length; index++) bytes[index] = parseInt(padded.slice(index * 2, index * 2 + 2), 16);
    const utf16 = (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) ||
      (bytes.length >= 4 && bytes[0] === 0 && bytes[2] === 0);
    try {
      return new TextDecoder(utf16 ? 'utf-16be' : 'windows-1252').decode(bytes).replace(/^\uFEFF/, '');
    } catch (_) {
      return bytesToLatin1(bytes);
    }
  }

  function extractTextOperators(content) {
    let output = '';
    const blocks = String(content || '').match(/BT[\s\S]*?ET/g) || [];
    for (const block of blocks) {
      let index = 0;
      while (index < block.length && output.length < 32768) {
        const char = block[index];
        if (char === '(') {
          let raw = '';
          let depth = 1;
          index++;
          while (index < block.length && depth > 0) {
            const current = block[index++];
            if (current === '\\') {
              raw += current;
              if (index < block.length) raw += block[index++];
              continue;
            }
            if (current === '(') depth++;
            if (current === ')') depth--;
            if (depth > 0) raw += current;
          }
          output += decodeLiteral(raw);
          continue;
        }
        if (char === '<' && block[index + 1] !== '<') {
          const end = block.indexOf('>', index + 1);
          if (end < 0) break;
          output += decodeHex(block.slice(index + 1, end));
          index = end + 1;
          continue;
        }
        if (char === 'T' && /(?:Td|TD|T\*)/.test(block.slice(index, index + 2))) output += '\n';
        index++;
      }
      output += '\n';
      if (output.length >= 32768) break;
    }
    return output.slice(0, 32768);
  }

  async function inflate(bytes) {
    if (typeof DecompressionStream !== 'function') return new Uint8Array();
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function extractTextSample(bytes) {
    const source = bytesToLatin1(bytes);
    const streamPattern = /stream\r?\n/g;
    let match;
    let inspected = 0;
    let text = '';
    while ((match = streamPattern.exec(source)) && inspected < 256 && text.length < 8192) {
      const start = streamPattern.lastIndex;
      const end = source.indexOf('endstream', start);
      if (end < 0) break;
      streamPattern.lastIndex = end + 9;
      const dictionary = source.slice(Math.max(0, match.index - 1800), match.index);
      if (/\/Subtype\s*\/Image\b/.test(dictionary)) continue;
      inspected++;
      let streamBytes = bytes.subarray(start, end);
      try {
        if (/\/FlateDecode\b/.test(dictionary)) streamBytes = await inflate(streamBytes);
        const content = bytesToLatin1(streamBytes);
        if (!/BT[\s\S]*?ET/.test(content)) continue;
        text += `${extractTextOperators(content)}\n`;
      } catch (_) {
        // A damaged or unsupported stream must not turn into an SI classification.
      }
    }
    return text.slice(0, 8192);
  }

  async function inspectPdfBlob(blob) {
    const signature = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
    const isPdf = signature.length >= 5 && signature[0] === 0x25 && signature[1] === 0x50 &&
      signature[2] === 0x44 && signature[3] === 0x46 && signature[4] === 0x2d;
    if (!isPdf) return { isPdf: false, kindHint: 'unknown', textSample: '' };
    const bytes = new Uint8Array(await blob.slice(0, MAX_INSPECTED_BYTES).arrayBuffer());
    const textSample = await extractTextSample(bytes);
    return { isPdf: true, kindHint: classifyFirstPageText(textSample), textSample };
  }

  function rejectsContentMode(kindHint, contentMode) {
    return normalizeContentMode(contentMode) !== 'si' && kindHint === 'si';
  }

  globalThis.FreepaperPdfInspector = {
    candidateKind,
    classifyFirstPageText,
    extractTextOperators,
    extractTextSample,
    inspectPdfBlob,
    normalizeContentMode,
    rejectsContentMode,
  };
})();
