/* This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. */
'use strict';

(() => {
  const KEY = 'freepaper_library_templates';
  const PLACEHOLDER = '{DOI}';
  const MAX_TEMPLATES = 20;

  // A library link is local configuration, not an automatic retrieval provider.
  // Disallow authority/fragment substitutions, credentials and non-HTTPS protocols.
  function parseTemplate(value) {
    const template = String(value || '').trim();
    if (template.length > 2048 || /\s|[\x00-\x1f\x7f\\]/u.test(template)) return null;
    if (template.split(PLACEHOLDER).length !== 2) return null;
    if (!/^https:\/\//i.test(template)) return null;
    const marker = 'freepaper-doi-marker-7f492de8';
    if (template.includes(marker)) return null;
    const substituted = template.replace(PLACEHOLDER, marker);
    let url;
    try { url = new URL(substituted); } catch (_) { return null; }
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
        url.host.includes(marker) || url.hash.includes(marker)) return null;
    const inPath = url.pathname.includes(marker);
    const inQueryValue = [...url.searchParams.values()].some(value => value.includes(marker));
    if (!inPath && !inQueryValue) return null;
    return { template, origin: url.origin, host: url.host };
  }

  function parseTemplates(text) {
    const results = [];
    const invalidLines = [];
    const seen = new Set();
    String(text || '').split(/\r?\n/u).forEach((line, index) => {
      if (!line.trim()) return;
      const parsed = parseTemplate(line);
      if (!parsed || (results.length >= MAX_TEMPLATES && !seen.has(parsed.template))) {
        invalidLines.push(index + 1);
      } else if (!seen.has(parsed.template)) {
        seen.add(parsed.template);
        results.push(parsed.template);
      }
    });
    return { templates: results, invalidLines };
  }

  function normalizeDoi(value) {
    const doi = String(value || '').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
    return /^10\.\d{4,9}\/[^\s<>"\x00-\x1f\x7f]+$/u.test(doi) && doi.length <= 1024 ? doi : '';
  }

  function buildUrl(template, doi) {
    const parsed = parseTemplate(template);
    const cleanDoi = normalizeDoi(doi);
    if (!parsed || !cleanDoi) return null;
    let url;
    try {
      const encoded = encodeURIComponent(cleanDoi).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
      url = new URL(parsed.template.replace(PLACEHOLDER, encoded));
    } catch (_) { return null; }
    if (url.origin !== parsed.origin || url.username || url.password) return null;
    return url.href;
  }

  function openPage(doi = '') {
    const url = new URL(chrome.runtime.getURL('library-search.html'));
    if (normalizeDoi(doi)) url.searchParams.set('doi', normalizeDoi(doi));
    return chrome.tabs.create({ url: url.href, active: true });
  }

  // Invoke only from a user-initiated click. Do not bind it to the active task.
  function openSearch(template, doi) {
    const url = buildUrl(template, doi);
    if (!url) return Promise.resolve(false);
    return chrome.tabs.create({ url, active: true }).then(() => true);
  }

  globalThis.FreepaperLibrary = { KEY, parseTemplate, parseTemplates, normalizeDoi, buildUrl, openPage, openSearch };
})();
