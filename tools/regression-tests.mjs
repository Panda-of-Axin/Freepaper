import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const noopListener = { addListener() {} };
const storage = {};
let downloadCalls = 0;
const chrome = {
  runtime: {
    id: 'freepaper-test',
    getURL: (p) => `chrome-extension://freepaper-test/${p}`,
    onMessage: noopListener,
    onInstalled: noopListener,
    onStartup: noopListener,
  },
  storage: {
    local: {
      async get(keys) {
        if (typeof keys === 'string') return { [keys]: storage[keys] };
        if (Array.isArray(keys)) return Object.fromEntries(keys.map((k) => [k, storage[k]]));
        return { ...storage };
      },
      async set(values) { Object.assign(storage, values); },
      async remove(keys) { for (const key of (Array.isArray(keys) ? keys : [keys])) delete storage[key]; },
    },
  },
  action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
  tabs: {
    async get() { return null; }, async create() { return { id: 1 }; }, async update() {}, async remove() {},
    async sendMessage() {}, onUpdated: noopListener, onCreated: noopListener, onRemoved: noopListener,
  },
  scripting: { async executeScript() { return []; } },
  downloads: {
    async download() { downloadCalls += 1; return 1; }, async search() { return []; }, async cancel() {}, async erase() {}, async removeFile() {},
    onCreated: noopListener, onChanged: noopListener, onDeterminingFilename: noopListener,
  },
  windows: {
    async getAll() { return []; }, async create() { return { id: 1 }; }, async update() {}, async remove() {},
    onCreated: noopListener, onRemoved: noopListener,
  },
  alarms: { create() {}, onAlarm: noopListener },
  webNavigation: {
    onCreatedNavigationTarget: noopListener, onBeforeNavigate: noopListener, onCommitted: noopListener,
    onDOMContentLoaded: noopListener, onCompleted: noopListener,
  },
};
const context = vm.createContext({
  chrome, console, URL, URLSearchParams, TextDecoder, TextEncoder, Uint8Array, Blob, Response, DecompressionStream,
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
  getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  fetch: async () => { throw new Error('disabled in tests'); },
  location: { hostname: '', href: '', pathname: '', search: '', protocol: 'https:' },
  document: {
    title: '', readyState: 'complete', body: { innerText: '' },
    querySelector: () => null, querySelectorAll: () => [],
  },
});
context.importScripts = (...files) => {
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  }
};
vm.runInContext(source, context, { filename: 'background.js' });

assert.equal(context.isPublisherPdfEndpoint('https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=9282004', 'ieee'), true);

assert.equal(
  context.canonicalizePublisherPdfUrl('https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=&arnumber=9282004', 'ieee'),
  'https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=9282004',
  'IEEE viewer route must be canonicalized to the real getPDF endpoint',
);
assert.equal(context.isContextBoundPublisherPdfUrl(
  'https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=9282004', 'ieee'), true);
assert.equal(context.isContextBoundPublisherPdfUrl(
  'https://pdf.sciencedirectassets.com/x/main.pdf?token=1', 'sciencedirect'), true);
assert.equal(context.isSafeStandalonePdfUrl(
  'https://pdf.sciencedirectassets.com/x/main.pdf?token=1', 'sciencedirect'), false,
  'signed ScienceDirect assets must not be re-requested through downloads API',
);
const orderedSd = context.publisherContextDownloadCandidates({
  provider: 'sciencedirect',
  url: 'https://www.sciencedirect.com/science/article/pii/S0021999118307125',
  citationPdf: 'https://www.sciencedirect.com/science/article/pii/S0021999118307125/pdfft?download=true',
}, 'https://pdf.sciencedirectassets.com/x/main.pdf?token=1');
assert.match(orderedSd[0], /\/pdfft/i, 'ScienceDirect article-context pdfft endpoint must be preferred over signed main.pdf');

const beforeBlockedDownload = downloadCalls;
const blockedDynamic = await context.downloadVerifiedResource({
  url: 'https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=9282004',
  folder: 'freepaper', filename: 'paper.pdf',
});
assert.equal(blockedDynamic.ok, false);
assert.equal(blockedDynamic.reason, 'CONTEXT_BOUND_PDF_URL');
assert.equal(downloadCalls, beforeBlockedDownload,
  'context-bound publisher endpoints must never reach chrome.downloads.download directly');

const contextBlobTask = {
  provider: 'wiley', status: 'WAITING_BROWSER_DOWNLOAD', contextDownloadPending: true,
  title: 'Machine learning in materials science',
  url: 'https://onlinelibrary.wiley.com/doi/full/10.1002/inf2.12028',
  manualStateStartedAt: Date.now() - 1000,
};
const contextBlobItem = {
  id: 9,
  filename: 'Machine learning in materials science.pdf',
  url: 'blob:https://onlinelibrary.wiley.com/test',
  referrer: 'https://onlinelibrary.wiley.com/doi/full/10.1002/inf2.12028',
  mime: 'application/pdf',
  byExtensionId: 'freepaper-test',
  startTime: new Date().toISOString(),
};
assert.equal(context.downloadItemMatchesTask(contextBlobItem, contextBlobTask), true,
  'page-context Blob downloads must be claimable even when Chrome attributes them to the extension');
assert.equal(context.isPublisherPdfEndpoint('https://onlinelibrary.wiley.com/doi/pdfdirect/10.1002/inf2.12028', 'wiley'), true);
assert.equal(context.isPublisherPdfEndpoint('https://pdf.sciencedirectassets.com/x/main.pdf?token=1', 'sciencedirect'), true);
assert.equal(context.isPublisherPdfEndpoint('https://sdfestaticassets-us-east-1.sciencedirectassets.com/shared-assets/103/images/favSD.ico', 'sciencedirect'), false);

const baseTask = {
  provider: 'ieee', url: 'https://ieeexplore.ieee.org/document/9282004',
  verificationRound: 0, accessRecoveryRound: 0, manualRetryRound: 0,
  activeDocumentId: 'doc-a', pdfActionRound: 0,
};
const firstKey = context.autoPdfAttemptKey(baseTask);
assert.equal(context.autoPdfAttemptKey({ ...baseTask, activeDocumentId: 'doc-b', pdfActionRound: 4 }), firstKey,
  'navigation document IDs and PDF click count must not reopen the same IEEE action');
assert.notEqual(context.autoPdfAttemptKey({ ...baseTask, verificationRound: 1 }), firstKey);
assert.notEqual(context.autoPdfAttemptKey({ ...baseTask, accessRecoveryRound: 1 }), firstKey);

context.chrome.scripting.executeScript = async () => [{ result: 'edge-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html' }];
const viewerUrl = 'https://onlinelibrary.wiley.com/doi/pdfdirect/10.1002/inf2.12028';
assert.equal(await context.extractPdfUrlFromViewerTab(1, viewerUrl), viewerUrl,
  'browser PDF viewer wrapper URL must not replace the original HTTPS PDF URL');


assert.equal(context.shouldUseRecoverablePublisherHandoff({
  provider: 'cnki', pageType: 'UNKNOWN', pdfCandidateCount: 0,
}), true, 'CNKI must enter recoverable handoff even when the first scan finds no PDF candidate');

assert.equal(context.isDoiResolverUrl('https://doi.org/10.13250/j.cnki.wndz.25110501'), true,
  'DOI input must be recognized as a resolver URL rather than a paper page');
assert.equal(context.isDoiResolverUrl('https://chndoi.org/Resolution/Handler?doi=10.13250/j.cnki.wndz.25110501'), true,
  'CHNDOI multi-target pages must remain resolver pages rather than being scanned as articles');
assert.equal(context.isChnDoiMultipleResolverUrl('https://chndoi.org/Resolution/Handler?doi=10.13250/j.cnki.wndz.25110501'), true);
const chosenCnkiResolverTarget = context.chooseDoiResolverTarget([
  'https://link.oversea.cnki.net/doi/10.13250/j.cnki.wndz.25110501',
  'https://link.cnki.net/doi/10.13250/j.cnki.wndz.25110501',
  'https://bdtq.cbpt.cnki.net/portal/journal/portal/client/paper/fa8cf8bc67d2dbd70f33d3dbe657148b',
], '10.13250/j.cnki.wndz.25110501');
assert.match(chosenCnkiResolverTarget, /^https:\/\/link\.cnki\.net\//,
  'CHNDOI multi-target resolution must prefer the domestic CNKI DOI route');
assert.equal(context.getPublisherProvider(
  'https://bdtq.cbpt.cnki.net/portal/journal/portal/client/paper/fa8cf8bc67d2dbd70f33d3dbe657148b'
), 'cnki', 'CNKI journal portal pages must use the recoverable CNKI workflow');
assert.equal(context.getPublisherProvider(
  'https://kns.cnki.net/kcms2/article/abstract?v=test'
), 'cnki', 'CNKI KNS article pages must use the recoverable CNKI workflow');

const originalTabsGetForDoi = context.chrome.tabs.get;
storage.batch_state = { running: true, jobId: 'doi-resolution-test' };
let doiResolutionReads = 0;
context.chrome.tabs.get = async () => {
  doiResolutionReads += 1;
  if (doiResolutionReads <= 2) {
    return { id: 1, url: 'https://doi.org/10.13250/j.cnki.wndz.25110501', status: 'complete' };
  }
  return {
    id: 1,
    url: 'https://kns.cnki.net/kcms2/article/abstract?v=test',
    status: 'complete',
  };
};
const doiResolution = await context.waitForBatchDoiResolution(1, 'doi-resolution-test', 5000);
assert.equal(doiResolution.ok, true,
  'batch DOI handling must ignore a transient complete doi.org page and wait for the final CNKI page');
assert.match(doiResolution.url, /kns\.cnki\.net/);
context.chrome.tabs.get = originalTabsGetForDoi;
delete storage.batch_state;

const originalTabsGetForChnDoi = context.chrome.tabs.get;
const originalTabsUpdateForChnDoi = context.chrome.tabs.update;
const originalExecuteScriptForChnDoi = context.chrome.scripting.executeScript;
storage.batch_state = { running: true, jobId: 'chndoi-resolution-test' };
let chnCurrentUrl = 'https://chndoi.org/Resolution/Handler?doi=10.13250/j.cnki.wndz.25110501';
let chnUpdateTarget = '';
context.chrome.tabs.get = async () => ({ id: 1, url: chnCurrentUrl, status: 'complete' });
context.chrome.tabs.update = async (_tabId, update) => {
  chnUpdateTarget = update.url;
  chnCurrentUrl = update.url;
  return { id: 1, url: chnCurrentUrl, status: 'loading' };
};
context.chrome.scripting.executeScript = async () => [{ result: [
  'https://link.oversea.cnki.net/doi/10.13250/j.cnki.wndz.25110501',
  'https://link.cnki.net/doi/10.13250/j.cnki.wndz.25110501',
  'https://bdtq.cbpt.cnki.net/portal/journal/portal/client/paper/fa8cf8bc67d2dbd70f33d3dbe657148b',
] }];
const chnDoiResolution = await context.waitForBatchDoiResolution(
  1, 'chndoi-resolution-test', 5000, '10.13250/j.cnki.wndz.25110501');
assert.equal(chnDoiResolution.ok, true,
  'CHNDOI multi-target pages must navigate to a real CNKI target instead of being closed as a failed article');
assert.match(chnUpdateTarget, /^https:\/\/link\.cnki\.net\//);
assert.match(chnDoiResolution.url, /^https:\/\/link\.cnki\.net\//);
context.chrome.tabs.get = originalTabsGetForChnDoi;
context.chrome.tabs.update = originalTabsUpdateForChnDoi;
context.chrome.scripting.executeScript = originalExecuteScriptForChnDoi;
delete storage.batch_state;
assert.equal(context.shouldUseRecoverablePublisherHandoff({
  provider: 'generic', pageType: 'ARTICLE', pdfCandidateCount: 0,
}), false, 'generic pages without an auth signal should not hang the batch forever');

const countState = {
  papers: [
    { status: 'done' },
    { status: 'failed' },
    { status: 'waiting_login' },
    { status: 'waiting_user' },
    { status: 'needs_login' },
  ],
};
context.recalculateBatchCounts(countState);
assert.equal(countState.done, 1);
assert.equal(countState.failed, 1, 'login/waiting states must not be counted as failures');
assert.equal(countState.waiting, 2);
assert.equal(countState.needsLogin, 2, 'new waiting_login and legacy needs_login should remain distinguishable');

const cnkiTask = {
  provider: 'cnki', status: 'WAITING_BROWSER_DOWNLOAD',
  title: '基于物理信息神经网络的平面问题求解',
  url: 'https://kns.cnki.net/kcms/detail/detail.aspx?dbcode=CMFD&filename=1025096474.nh',
  manualStateStartedAt: Date.now() - 1000,
};
const cnkiItem = {
  id: 7, filename: '基于物理信息神经网络的平面问题求解.pdf',
  url: 'https://bar.cnki.net/bar/download.aspx?dflag=pdfdown&filename=1025096474.nh',
  finalUrl: 'https://bar.cnki.net/bar/download.aspx?dflag=pdfdown&filename=1025096474.nh',
  mime: 'application/pdf', startTime: new Date().toISOString(),
};
assert.ok(context.downloadItemMatchScore(cnkiItem, cnkiTask) >= 70);
assert.equal(context.downloadItemMatchesTask(cnkiItem, cnkiTask), true);

context.location = {
  hostname: 'ieeexplore.ieee.org', href: 'https://ieeexplore.ieee.org/document/9282004',
  pathname: '/document/9282004', search: '', protocol: 'https:',
};
context.document = {
  title: 'Physics-Informed Neural Networks for Power Systems | IEEE Xplore', readyState: 'complete',
  body: { innerText: 'Institutional Sign In Need Full-Text access for your organization? CONTACT IEEE TO SUBSCRIBE' },
  querySelector: (selector) => selector.includes('a[href*="institution"') ? {} : null,
  querySelectorAll: () => [],
};
assert.equal(context.detectSdPageState('ieee').type, 'INSTITUTION_AUTH_REQUIRED');

const visiblePassword = {
  getBoundingClientRect: () => ({ width: 240, height: 36 }),
};
context.location = {
  hostname: 'kns.cnki.net', href: 'https://kns.cnki.net/kcms2/article/abstract?v=test',
  pathname: '/kcms2/article/abstract', search: '?v=test', protocol: 'https:',
};
context.document = {
  title: '双面化学机械抛光工艺中磨料分布仿真分析 - 中国知网', readyState: 'complete',
  body: { innerText: '摘要 关键词 PDF下载 用户登录' },
  querySelector: (selector) => selector.includes('input[type="password"]') ? visiblePassword : null,
  querySelectorAll: (selector) => {
    if (selector === 'input[type="password"]') return [visiblePassword];
    return [];
  },
};
assert.equal(context.detectSdPageState('cnki').type, 'ACCOUNT_AUTH_REQUIRED',
  'a visible CNKI login form must pause for login instead of ending the batch');

// Issue #5: ACS main papers can contain an "S Supporting Information" badge.
assert.equal(context.FreepaperPdfInspector.classifyFirstPageText(
  'S Supporting Information\nA Main Article Title\nACS Materials Au'
), 'unknown', 'an ACS header badge must not be treated as an SI first-page heading');
assert.equal(context.FreepaperPdfInspector.classifyFirstPageText(
  '\n Supporting Information\nExperimental procedures'
), 'si');
assert.equal(context.FreepaperPdfInspector.classifyFirstPageText(
  'Supplementary Material\nAppendix A'
), 'si');
assert.equal(context.FreepaperPdfInspector.classifyFirstPageText(
  'Supplementary Materials for\nA Study of Something'
), 'si', 'Science-style "Supplementary Materials for" must be recognized');
assert.equal(context.FreepaperPdfInspector.classifyFirstPageText(
  'Electronic Supplementary Material (ESI) for Chemical Science\nThis journal is © The Royal Society of Chemistry 2023'
), 'si', 'RSC electronic SI headers must be recognized');
assert.equal(context.FreepaperPdfInspector.candidateKind(
  'https://acs.figshare.com/ndownloader/files/123456', 'Supporting Information', 'A'
), 'si');
assert.equal(context.FreepaperPdfInspector.candidateKind(
  'https://www.sciencedirect.com/science/article/pii/S0001/pdfft?download=true', 'View PDF', 'A'
), 'main');
assert.equal(context.FreepaperPdfInspector.candidateKind(
  'https://ars.els-cdn.com/content/image/1-s2.0-S0001-mmc1.pdf', '', 'A'
), 'si');
// Real URL shapes from the papers reported in issue #5.
assert.equal(context.FreepaperPdfInspector.candidateKind(
  'https://www.science.org/doi/suppl/10.1126/science.aar5169/suppl_file/aar5169_sm.pdf', 'Supplementary Materials', 'A'
), 'si');
assert.equal(context.FreepaperPdfInspector.candidateKind(
  'https://www.rsc.org/suppdata/d2/dd/d2dd00015f/d2dd00015f1.pdf', '', 'A'
), 'si');
assert.equal(context.FreepaperPdfInspector.candidateKind(
  'https://pubs.acs.org/doi/suppl/10.1021/acs.jcim.7b00622/suppl_file/ci7b00622_si_001.pdf', '', 'A'
), 'si');
assert.equal(context.FreepaperPdfInspector.candidateKind(
  'https://static-content.springer.com/esm/art%3A10.1038%2Fs41586-020-2649-2/MediaObjects/41586_2020_2649_MOESM1_ESM.pdf', '', 'A'
), 'si');
assert.equal(context.FreepaperPdfInspector.candidateKind(
  'https://pubs.rsc.org/en/content/articlepdf/2023/sc/d3sc01604h', 'PDF', 'A'
), 'main', 'the RSC article PDF is main text even when the paper also has suppdata');
assert.equal(context.FreepaperPdfInspector.candidateKind(
  'https://pubs.acs.org/doi/pdf/10.1021/acs.jcim.7b00622', '', 'A'
), 'main');

const siPdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<< >>\nstream\nBT (Supporting Information) Tj ET\nendstream\nendobj\n%%EOF');
const acsMainPdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<< >>\nstream\nBT (S Supporting Information) Tj ET\nendstream\nendobj\n%%EOF');
const inspectedSi = await context.FreepaperPdfInspector.inspectPdfBlob(new Blob([siPdf]));
assert.equal(inspectedSi.isPdf, true);
assert.equal(inspectedSi.kindHint, 'si', 'uncompressed first-page text streams must be inspected');
assert.equal((await context.FreepaperPdfInspector.inspectPdfBlob(new Blob([acsMainPdf]))).kindHint, 'unknown');
assert.equal(context.taskPdfFilename({ title: 'A paper', contentMode: 'main' }), 'A paper.pdf');
assert.equal(context.taskPdfFilename({ title: 'A paper', contentMode: 'both', contentPhase: 'si' }), 'SI/A paper_SI.pdf');
assert.equal(context.buildDownloadRelativePath('freepaper', 'SI/A paper_SI.pdf'), 'freepaper/SI/A paper_SI.pdf');

const originalFetchForKind = context.fetch;
context.fetch = async () => new Response(siPdf, { status: 200, headers: { 'Content-Type': 'application/pdf' } });
assert.equal((await context.verifyRemotePdfHeader('https://example.org/si.pdf', 'main')).reason, 'UNEXPECTED_SI',
  'a detected SI PDF must be rejected before a main-only download starts');
context.fetch = async () => new Response(acsMainPdf, { status: 200, headers: { 'Content-Type': 'application/pdf' } });
assert.equal((await context.verifyRemotePdfHeader('https://example.org/main.pdf', 'main')).ok, true,
  'an ACS main PDF with an SI badge must remain downloadable');
context.fetch = originalFetchForKind;

const originalBothTabsGet = context.chrome.tabs.get;
const originalBothExecute = context.chrome.scripting.executeScript;
context.chrome.tabs.get = async () => ({ id: 8, url: 'https://example.org/article', status: 'complete' });
context.chrome.scripting.executeScript = async () => [];
storage.sd_state = {
  taskId: 'both-test', batchJobId: 'batch-both', batchIndex: 0,
  title: 'Both paper', doi: '10.1000/test', contentMode: 'both', contentPhase: 'main',
  provider: 'generic', status: 'PDF_READY', articleTabId: 8, activeTabId: 8,
};
const advanced = await context.completeSdDownload(storage.sd_state, { filename: 'freepaper/Both paper.pdf', fileSize: 100 });
assert.equal(advanced.advancedToSi, true);
assert.equal(storage.sd_state.contentPhase, 'si');
assert.notEqual(storage.sd_state.status, 'DONE', 'Both must not finish after only the main PDF');
await context.completeSdDownload(storage.sd_state, { filename: 'freepaper/SI/Both paper_SI.pdf', fileSize: 50 });
assert.equal(storage.sd_state.status, 'DONE');
assert.equal(storage.sd_state.filename, 'freepaper/Both paper.pdf | freepaper/SI/Both paper_SI.pdf');
assert.equal(storage.sd_state.fileSize, 150);
context.chrome.tabs.get = originalBothTabsGet;
context.chrome.scripting.executeScript = originalBothExecute;
delete storage.sd_state;

// Issue #6: configured templates are ordered, DOI-encoded, and opened without form automation.
assert.deepEqual(Array.from(context.normalizeFallbackTemplates([
  'https://lib.example.edu/openurl?doi={DOI}',
  'javascript:alert({DOI})',
  'https://portal.example.org/search?q={DOI}',
])), [
  'https://lib.example.edu/openurl?doi={DOI}',
  'https://portal.example.org/search?q={DOI}',
]);
assert.equal(context.buildFallbackUrl(
  'https://lib.example.edu/openurl?doi={DOI}', '10.1002/inf2.12028'
), 'https://lib.example.edu/openurl?doi=10.1002%2Finf2.12028');
// Publisher path-style URLs need the DOI slash preserved: /doi/10.1002/...
// {DOI} would produce /doi/10.1002%2F..., which Wiley rejects.
assert.deepEqual(Array.from(context.normalizeFallbackTemplates([
  'https://publisher.example.org/doi/{DOI_PATH}',
  'https://no-placeholder.example.org/search',
])), ['https://publisher.example.org/doi/{DOI_PATH}']);
assert.equal(context.buildFallbackUrl(
  'https://publisher.example.org/doi/{DOI_PATH}', '10.1002/inf2.12028'
), 'https://publisher.example.org/doi/10.1002/inf2.12028');
assert.equal(context.buildFallbackUrl(
  'https://publisher.example.org/doi/{DOI}', '10.1002/inf2.12028'
), 'https://publisher.example.org/doi/10.1002%2Finf2.12028');
const originalFallbackCreate = context.chrome.tabs.create;
const openedFallbacks = [];
context.chrome.tabs.create = async (options) => { openedFallbacks.push(options); return { id: 42 }; };
storage.freepaper_settings = { fallbackUrlTemplates: [
  'https://one.example.org/?doi={DOI}', 'https://two.example.org/?q={DOI}',
] };
storage.sd_state = { taskId: 'fallback-test', status: 'ACCESS_DENIED', doi: '10.1002/inf2.12028' };
assert.equal((await context.openNextFallback()).ok, true);
assert.equal((await context.openNextFallback()).ok, true);
assert.equal((await context.openNextFallback()).reason, 'no_fallback_remaining');
assert.deepEqual(openedFallbacks.map((item) => item.url), [
  'https://one.example.org/?doi=10.1002%2Finf2.12028',
  'https://two.example.org/?q=10.1002%2Finf2.12028',
]);
assert.equal(storage.sd_state.fallbackIndex, 2);
// A 200 paywall landing page (e.g. Wiley "Get access") may never be classified
// as ACCESS_DENIED. The human can mark it from the page assistant, which must
// flip the task into the fallback flow and open the next template.
storage.freepaper_settings = { fallbackUrlTemplates: ['https://manual.example.org/?doi={DOI}'] };
storage.sd_state = { taskId: 'manual-fallback-test', status: 'WAITING_MANUAL_PDF', doi: '10.1002/inf2.12028' };
assert.equal((await context.openNextFallback()).reason, 'no_access_denied_task');
const manualFallbackState = await context.getFallbackState(storage.sd_state);
assert.equal(manualFallbackState.available, true);
assert.equal(manualFallbackState.manual, true);
assert.equal((await context.openNextFallback({ manual: true })).ok, true);
assert.equal(storage.sd_state.status, 'ACCESS_DENIED');
assert.equal(storage.sd_state.stage, 'PURCHASE');
assert.equal(storage.sd_state.manualFallback, true);
assert.equal(storage.sd_state.fallbackIndex, 1);
context.chrome.tabs.create = originalFallbackCreate;
delete storage.sd_state;
delete storage.freepaper_settings;

// Issue #4: only failed rows are copied, in input order, without duplicate DOIs.
const popupSource = fs.readFileSync(path.join(root, 'popup.js'), 'utf8');
const copyHelperSource = [
  popupSource.slice(popupSource.indexOf('function normalizeDoiValue('), popupSource.indexOf('function extractDoiFromText(')),
  popupSource.slice(popupSource.indexOf('function extractDoiFromText('), popupSource.indexOf('function normalizeArxivId(')),
  popupSource.slice(popupSource.indexOf('function failedBatchDois()'), popupSource.indexOf('async function copyFailedDois()')),
].join('\n');
const copyContext = vm.createContext({
  batchPapers: [
    { status: 'failed', doi: 'https://doi.org/10.1000/B' },
    { status: 'done', doi: '10.1000/A' },
    { status: 'needs_login', doi: '10.1000/C' },
    { status: 'failed', doi: '10.1000/b' },
    { status: 'failed', url: 'https://doi.org/10.1000/D' },
  ],
});
vm.runInContext(`${copyHelperSource}\nthis.copiedDois = failedBatchDois();`, copyContext);
assert.deepEqual(Array.from(copyContext.copiedDois), ['10.1000/b', '10.1000/d']);

console.log('Freepaper targeted regression tests passed.');
