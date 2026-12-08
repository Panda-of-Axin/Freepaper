/* This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. */
'use strict';

(async () => {
  await FreepaperI18n.init();
  FreepaperI18n.applyDocument(document);
  const t = (key, vars) => FreepaperI18n.t(key, vars);
  const $ = id => document.getElementById(id);
  const helper = FreepaperLibrary;
  let saved = [];
  async function load() {
    const result = await chrome.storage.local.get(helper.KEY);
    saved = helper.parseTemplates(Array.isArray(result[helper.KEY]) ? result[helper.KEY].join('\n') : '').templates;
    $('templates').value = saved.join('\n');
    render();
  }
  function render() {
    $('portals').replaceChildren();
    if (!saved.length) {
      $('portals').textContent = t('libraryNoTemplates');
      return;
    }
    for (const [index, template] of saved.entries()) {
      const parsed = helper.parseTemplate(template);
      if (!parsed) continue;
      const row = document.createElement('div');
      row.className = 'portal';
      const info = document.createElement('small');
      info.textContent = parsed.template;
      const button = document.createElement('button');
      button.textContent = t('libraryOpenHost', { number: index + 1, host: parsed.host });
      button.disabled = !helper.buildUrl(template, $('doi').value);
      button.addEventListener('click', async () => {
        try {
          if (await helper.openSearch(template, $('doi').value)) {
            $('notice').textContent = t('libraryOpened');
          }
        } catch (_) {
          $('notice').textContent = t('libraryOpenFailed');
        }
      });
      row.append(info, button);
      $('portals').appendChild(row);
    }
  }
  $('doi').value = helper.normalizeDoi(new URL(location.href).searchParams.get('doi') || '');
  $('doi').addEventListener('input', render);
  $('save').addEventListener('click', async () => {
    const parsed = helper.parseTemplates($('templates').value);
    if (parsed.invalidLines.length) {
      $('notice').textContent = t('libraryInvalidLines', { lines: parsed.invalidLines.join(', ') });
      return;
    }
    try {
      await chrome.storage.local.set({ [helper.KEY]: parsed.templates });
      saved = parsed.templates;
      $('templates').value = saved.join('\n');
      $('notice').textContent = t('librarySaved');
      render();
    } catch (_) {
      $('notice').textContent = t('librarySaveFailed');
    }
  });
  await load();
})();
