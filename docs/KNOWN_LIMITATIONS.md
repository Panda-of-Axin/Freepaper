# Known limitations / 已知限制

- Publisher pages may require institutional credentials, VPN access, or manual verification.
- Freepaper cannot download content the user is not authorized to access.
- Publisher page structures change and may require adapter updates.
- The browser download API saves under the browser Downloads directory and its subfolders.
- The in-app language setting controls Freepaper UI surfaces, while the browser extension-management name and description follow the browser locale.

- 出版商页面可能要求机构账号、VPN 或人工验证。
- Freepaper 不能下载用户没有访问权限的内容。
- 出版商页面结构可能变化，需要后续适配。
- 浏览器下载 API 只能保存到浏览器下载目录及其子目录。
- 程序内语言设置控制 Freepaper 界面；浏览器扩展管理页的名称和简短说明仍跟随浏览器语言。


## Main article versus supplementary PDF (issue #5)

The current patch defaults the automatic route to a declared main article PDF.
It checks explicit publisher metadata, bounded supplementary-material paths/link
labels, redirects, and available Content-Disposition filenames. An opaque PDF
without adequate main-article evidence is not a confirmed success: the batch
reports Needs document review. Files already downloaded by the user are kept.
It does not parse PDF pages yet; a supplement with completely misleading or
missing metadata may still need manual inspection. This patch also does not
implement the requested SI/Both batch and per-row selector or SI folder naming.
The tests use local publisher-pattern fixtures for the five reported DOI cases,
not live authenticated downloads. No authentication or access checking is changed.
