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
const runtimeHandlers = {};
const openedTabs = [];
const chrome = {
  runtime: {
    id: 'freepaper-test',
    getManifest: () => ({ version: '2.0.6' }),
    getURL: (p) => `chrome-extension://freepaper-test/${p}`,
    onMessage: { addListener(fn) { runtimeHandlers.message = fn; } },
    onInstalled: { addListener(fn) { runtimeHandlers.installed = fn; } },
    onStartup: { addListener(fn) { runtimeHandlers.startup = fn; } },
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
    async get() { return null; }, async create(options) { openedTabs.push(options.url); return { id: 1 }; }, async update() {}, async remove() {},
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
  chrome, console, URL, URLSearchParams, TextDecoder, TextEncoder, Uint8Array, Blob,
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
  getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  fetch: async () => { throw new Error('disabled in tests'); },
  location: { hostname: '', href: '', pathname: '', search: '', protocol: 'https:' },
  document: {
    title: '', readyState: 'complete', body: { innerText: '' },
    querySelector: () => null, querySelectorAll: () => [],
  },
});
vm.runInContext(source, context, { filename: 'background.js' });

await runtimeHandlers.startup();
assert.deepEqual(openedTabs, [], 'normal browser startup must not open a tab');
for (const reason of ['update', 'chrome_update', 'shared_module_update']) {
  await runtimeHandlers.installed({ reason });
}
await runtimeHandlers.installed({});
assert.deepEqual(openedTabs, [], 'startup and non-install events must never open onboarding');
assert.equal(storage.freepaper_build_info.version, '2.0.6', 'still initializes on update');
assert.equal(storage.freepaper_onboarding_auto_opened, undefined);

storage.freepaper_onboarding_completed_v202 = true;
await runtimeHandlers.installed({ reason: 'install' });
assert.deepEqual(openedTabs, [], 'respect completion saved by the existing tutorial');
delete storage.freepaper_onboarding_completed_v202;
await runtimeHandlers.installed({ reason: 'install' });
await runtimeHandlers.startup();
await runtimeHandlers.installed({ reason: 'install' });
assert.deepEqual(openedTabs, ['chrome-extension://freepaper-test/onboarding.html?mode=install'],
  'a fresh install opens onboarding once, even if the user never completes it');
const help = await new Promise((resolve) => runtimeHandlers.message({ type: 'OPEN_HELP' }, {}, resolve));
assert.equal(help.ok, true);
assert.equal(openedTabs.at(-1), 'chrome-extension://freepaper-test/onboarding.html?mode=help',
  'manual help remains available');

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

console.log('Freepaper targeted regression tests passed.');


// Issue #5: a well-formed PDF may not be the main article.
// Representative URL/metadata fixtures corresponding to the issue's publisher patterns;
// these are synthetic fixtures, not claims that the five live DOIs were retrieved.
const examplesOfSi = [
  'https://www.science.org/doi/suppl/10.1126/science.aar5169/suppl_file/science.aar5169_sm.pdf',
  'https://www.rsc.org/suppdata/c9/sc/c9sc04944d/c9sc04944d1.pdf',
  'https://www.rsc.org/suppdata/d2/dd/d2dd00015f/d2dd00015f1.pdf',
  'https://www.rsc.org/suppdata/d3/sc/d3sc01604h/d3sc01604h1.pdf',
  'https://acs.figshare.com/articles/journal_contribution/example/1/file/ci7b00622_si_001.pdf',
];
for (const url of examplesOfSi) {
  assert.equal(context.classifyPdfDocumentHints({ url }), 'supplement', url);
}
assert.equal(context.classifyPdfDocumentHints({
  url: 'https://publisher.example/file/opaque.pdf',
  mainUrls: ['https://publisher.example/file/opaque.pdf'],
  disposition: "attachment; filename*=UTF-8''ci7b00622_si_001.pdf",
}), 'supplement', 'attachment SI evidence overrides a declared main URL');
assert.equal(context.classifyPdfDocumentHints({
  url: 'https://pubs.acs.org/doi/pdf/10.1021/acs.jcim.7b00622',
  firstPageText: 'S Supporting Information\nArticle about chemistry\nAbstract',
}), 'main', 'ACS main article mentioning Supporting Information is not SI');
assert.equal(context.classifyPdfDocumentHints({ firstPageText: 'Supporting Information\nArticle Title' }), 'supplement');
assert.equal(context.classifyPdfDocumentHints({ filename: 'Semiconductors in Si.pdf' }), 'uncertain');
assert.equal(context.classifyPdfDocumentHints({ url: 'https://publisher.example/opaque.pdf' }), 'uncertain');
assert.equal(context.classifyPdfDocumentHints({
  url: 'https://publisher.example/opaque.pdf', mainUrls: ['https://publisher.example/opaque.pdf'],
}), 'main');
assert.equal(context.classifyPdfDocumentHints({
  url: 'https://publisher.example/articlepdf/123', finalUrl: 'https://publisher.example/suppdata/a.pdf',
}), 'supplement');
const beforeSiDownloads = downloadCalls;
for (const url of examplesOfSi) {
  const result = await context.downloadPagePdf(1, url, 'freepaper', 'paper.pdf');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'PDF_IS_SUPPLEMENT');
}
assert.equal(downloadCalls, beforeSiDownloads, 'known SI must never enter main download path');
const originalPageVerify = context.verifyPdfCandidateInTab;
context.verifyPdfCandidateInTab = async () => ({
  ok: true, finalUrl: 'https://publisher.example/opaque.pdf', blobUrl: 'blob:https://publisher.example/test', fileSize: 1024
});
const unknownPdf = await context.downloadPagePdf(1, 'https://publisher.example/opaque.pdf', 'freepaper', 'paper.pdf');
assert.equal(unknownPdf.reason, 'PDF_KIND_UNVERIFIED');
assert.equal(downloadCalls, beforeSiDownloads, 'a valid PDF with no content-kind evidence is not success');
context.verifyPdfCandidateInTab = async () => ({
  ok: true, finalUrl: 'https://publisher.example/opaque.pdf', disposition: 'attachment; filename="supporting-information.pdf"'
});
const redirectedSi = await context.downloadPagePdf(1, 'https://publisher.example/articlepdf/123', 'freepaper', 'paper.pdf');
assert.equal(redirectedSi.reason, 'PDF_IS_SUPPLEMENT');
assert.equal(downloadCalls, beforeSiDownloads);
context.verifyPdfCandidateInTab = originalPageVerify;
const reviewCount = context.recalculateBatchCounts({ papers: [
  { status: 'done' }, { status: 'needs_review' }, { status: 'failed' },
] });
assert.equal(reviewCount.done, 1);
assert.equal(reviewCount.review, 1);
assert.equal(reviewCount.failed, 1);
console.log('Freepaper issue #5 document-kind regressions passed.');

assert.equal(context.classifyPdfDocumentHints({ url: 'https://pubs.acs.org/jacsat/article-pdf/144/11/4819/4780794/ja1c12005.pdf' }), 'main');
assert.equal(context.classifyPdfDocumentHints({ url: 'https://example.org/article-pdf/123/file.pdf' }), 'uncertain');
