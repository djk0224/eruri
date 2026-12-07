// Course material downloads (pluginfile, ubfile, csmsdoc viewer).

import { isBinaryResponse } from "./lib/classify.js";
import {
  normalizeDownloadUrl,
  buildCsmsdocOpenUrlFromUbfileUrl,
  resolveActivityWeekFolder,
  resolveMaterialLeafName,
  isAssignSubmissionFileUrl,
  isDirectPluginfileUrl,
  materialPluginfileCandidates,
  mergeMaterialDownloadInfo,
  filenameFromDisposition,
  extensionFromDisposition,
  extensionFromContentType,
  sanitizeFilename,
  parseFolderFileLinks,
  unique
} from "./lib/paths.js";
import { downloadAssignSubmissionFile, downloadAssign } from "./assign.js";
import {
  disarmMaterialDownloadSession,
  armMaterialDownloadSession,
  queueExplicitDownloadFilename,
  downloadUrl,
  shouldAcceptPendingMaterialDownload,
  findRecentCompletedDownloadForActivity,
  installMaterialDownloadIntercept,
  waitForDownloadComplete
} from "./downloads.js";
import { downloadQuiz } from "./quiz.js";
import {
  activeRun,
  resolveCourseRoot,
  updateActivityProgress,
  sleep,
  assertNotCancelled,
  trackRunTab,
  untrackRunTab
} from "./state.js";
import {
  getTabSafe,
  executeScriptInTab,
  snapshotTabUrls,
  waitForTabComplete,
  ensureDiagnosticContentScript
} from "./tabs.js";

export async function buildMaterialFolderPath(activity) {
  if (activity.targetFolder) return activity.targetFolder;
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const courseRoot = await resolveCourseRoot({
    preferredRoot: activity.courseRoot,
    preferredCourseName: activity.courseName,
    diagnostic: lastDiagnostic
  });
  return `${courseRoot}/${resolveActivityWeekFolder(activity)}`;
}

export async function buildMaterialDownloadPath(activity, options = {}) {
  const folderPath = await buildMaterialFolderPath(activity);
  const leafName = resolveMaterialLeafName(activity, options);
  const url = options.url || activity.url || "";

  if (/\.[A-Za-z0-9]{2,8}$/i.test(leafName)) {
    return `${folderPath}/${leafName}`;
  }

  let extension = options.extension || "";
  if (!extension && url) {
    extension = await inferMaterialExtension(url);
  }
  if (!extension) extension = ".pdf";

  return `${folderPath}/${leafName}${extension}`;
}

export async function filenameHintFromDownloadUrl(url) {
  if (!url) return "";

  try {
    const response = await fetch(url, {
      method: "HEAD",
      credentials: "include",
      redirect: "follow"
    });
    const name = filenameFromDisposition(response.headers.get("content-disposition") || "");
    if (name) return name;
  } catch {
    /* ignore */
  }

  try {
    const leaf = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
    if (leaf && /\.[A-Za-z0-9]{2,8}$/i.test(leaf)) return leaf;
  } catch {
    /* ignore */
  }

  return "";
}

export async function readDirectMaterialUrlFromTab(tabId) {
  const tab = await getTabSafe(tabId);
  if (!tab?.url) return "";
  const url = normalizeDownloadUrl(tab.url);
  return isDirectPluginfileUrl(url) ? url : "";
}

export async function tryDirectPluginfileDownloadFromTab(tabId, activity) {
  const directTabUrl = await readDirectMaterialUrlFromTab(tabId);
  if (directTabUrl && isDirectPluginfileUrl(directTabUrl) && (await isLikelyBinaryDownload(directTabUrl))) {
    return downloadMaterialFileToFolder(activity, directTabUrl);
  }

  const material = await readMaterialDownloadFromTab(tabId);
  const pluginfileUrls = materialPluginfileCandidates(material);
  if (!pluginfileUrls.length) return null;

  const downloadUrl = await pickWorkingMaterialDownloadUrl(pluginfileUrls);
  if (!downloadUrl || !(await isLikelyBinaryDownload(downloadUrl))) return null;

  return downloadMaterialFileToFolder(activity, downloadUrl);
}

export async function tryDirectPluginfileDownloadWithRetry(tabId, activity, maxMs = 5000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < maxMs) {
    const result = await tryDirectPluginfileDownloadFromTab(tabId, activity);
    if (result) return result;

    const tab = await getTabSafe(tabId);
    if (!tab) break;
    await sleep(250);
  }

  return null;
}

export async function readUbfileFileDownloadUrlFromTab(tabId, options = {}) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return null;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: async (payload) => globalThis.__eruriResolveUbfileFileDownloadUrl?.(payload) || null,
    args: [options]
  });

  return results.map((entry) => entry.result).find((item) => item?.hasHref && item.downloadUrl) || null;
}

export async function tryUbfileFileDownloadLinkFromTab(tabId, activity) {
  const tab = await getTabSafe(tabId);
  if (!tab?.url?.includes("/mod/ubfile/")) return null;

  const link = await readUbfileFileDownloadUrlFromTab(tabId, { maxAttempts: 10, intervalMs: 200 });
  if (!link?.downloadUrl) return null;

  const downloadUrl = await pickWorkingMaterialDownloadUrl([link.downloadUrl]);
  if (!downloadUrl || !(await isLikelyBinaryDownload(downloadUrl))) return null;

  return downloadMaterialFileToFolder(activity, downloadUrl);
}

export async function pageHasCsmsdocOpenHint(tabId) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return false;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: () => globalThis.__eruriPageHasCsmsdocOpenHint?.() || false
  });

  return results.some((entry) => entry.result === true);
}

export async function readCsmsdocOpenUrlFromTab(tabId) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return "";
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: () => globalThis.__eruriResolveCsmsdocOpenUrl?.() || ""
  });

  return results.map((entry) => entry.result).find((url) => typeof url === "string" && url.includes("csmsdoc")) || "";
}

export async function waitForCsmsdocDownloadReadyInTab(tabId, maxMs = 4000) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return false;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: async (timeoutMs) => globalThis.__eruriWaitForCsmsdocDownloadReady?.({
      maxAttempts: Math.ceil(timeoutMs / 200),
      intervalMs: 200
    }) || false,
    args: [maxMs]
  });

  return results.some((entry) => entry.result === true);
}

export async function downloadMaterialFileToFolder(activity, downloadUrl, options = {}) {
  const filenameHint = options.filenameHint || (await filenameHintFromDownloadUrl(downloadUrl));
  const filename = await buildMaterialDownloadPath(
    { ...activity, url: downloadUrl },
    { url: downloadUrl, filenameHint }
  );
  queueExplicitDownloadFilename(filename);
  const downloadId = await chrome.downloads.download({
    url: downloadUrl,
    filename,
    saveAs: false,
    conflictAction: "uniquify"
  });
  const completed = await waitForDownloadComplete(downloadId);
  return {
    downloadId,
    downloadUrl: completed.finalUrl || completed.url || downloadUrl,
    filename
  };
}

export async function downloadMaterial(activity) {
  const url = normalizeDownloadUrl(activity.url || "");
  if (isAssignSubmissionFileUrl(url)) {
    const file = await downloadAssignSubmissionFile(activity, url);
    return {
      activity,
      ok: true,
      kind: "assign",
      method: "submission-file",
      ...file,
      finishedAt: new Date().toISOString()
    };
  }
  if (/\/mod\/quiz\//i.test(url)) {
    return downloadQuiz(activity);
  }
  if (/\/mod\/assign\//i.test(url)) {
    return downloadAssign(activity);
  }
  if (/\/mod\/ubfile\//i.test(url)) {
    return downloadUbfileMaterial(activity);
  }
  if (/\/mod\/folder\/view\.php/i.test(url)) {
    return downloadFolderMaterial(activity);
  }

  assertNotCancelled();
  await updateActivityProgress(activity, { label: "학습자료 다운로드 중", percent: 20, indeterminate: true });
  const downloadUrl = await pickWorkingMaterialDownloadUrl([url]);
  const file = await downloadMaterialFileToFolder(activity, downloadUrl);

  return {
    activity,
    ok: true,
    kind: "material",
    ...file,
    finishedAt: new Date().toISOString()
  };
}

// A folder activity: every file it lists goes into the week folder (keeping any
// subfolders the course folder has).
export async function downloadFolderMaterial(activity) {
  assertNotCancelled();
  await updateActivityProgress(activity, { label: "폴더 파일 목록 읽는 중", percent: 10, indeterminate: true });
  const pageUrl = normalizeDownloadUrl(activity.url);
  const response = await fetch(pageUrl, { credentials: "include" });
  if (!response.ok) throw new Error(`폴더를 열지 못했어요 (${response.status})`);
  const files = parseFolderFileLinks(await response.text(), pageUrl);
  if (!files.length) throw new Error("폴더에 받을 파일이 없어요.");

  const folderPath = await buildMaterialFolderPath(activity);
  const saved = [];
  for (const [index, file] of files.entries()) {
    assertNotCancelled();
    await updateActivityProgress(activity, {
      label: `폴더 파일 받는 중 (${index + 1}/${files.length})`,
      percent: 15 + (80 * index) / files.length,
      indeterminate: false
    });
    const filename = `${folderPath}/${file.relativePath}`;
    queueExplicitDownloadFilename(filename);
    const downloadId = await chrome.downloads.download({
      url: file.url,
      filename,
      saveAs: false,
      conflictAction: "uniquify"
    });
    await waitForDownloadComplete(downloadId);
    saved.push({ downloadId, filename });
  }

  return {
    activity,
    ok: true,
    kind: "material",
    method: "folder",
    files: saved,
    finishedAt: new Date().toISOString()
  };
}

export async function downloadUbfileMaterial(activity) {
  assertNotCancelled();
  await updateActivityProgress(activity, { label: "학습자료 페이지 여는 중", percent: 15, indeterminate: true });

  let tab = null;
  let viewerTabId = null;
  let intercept = null;
  const startedAt = Date.now();

  try {
    const folderPath = await buildMaterialFolderPath(activity);
    tab = await chrome.tabs.create({ url: normalizeDownloadUrl(activity.url), active: false });
    trackRunTab(tab.id);
    intercept = installMaterialDownloadIntercept(tab.id, activity, folderPath);

    await waitForTabComplete(tab.id);

    const directFileEarly = await tryDirectPluginfileDownloadWithRetry(tab.id, activity);
    if (directFileEarly) {
      intercept.cleanup();
      intercept = null;
      return {
        activity,
        ok: true,
        kind: "material",
        method: "pluginfile",
        ...directFileEarly,
        finishedAt: new Date().toISOString()
      };
    }

    await updateActivityProgress(activity, {
      label: "파일 다운로드 링크 확인 중",
      percent: 20,
      indeterminate: true
    });
    const ubfileFileDownload = await tryUbfileFileDownloadLinkFromTab(tab.id, activity);
    if (ubfileFileDownload) {
      intercept.cleanup();
      intercept = null;
      return {
        activity,
        ok: true,
        kind: "material",
        method: "ubfile-file-download",
        ...ubfileFileDownload,
        finishedAt: new Date().toISOString()
      };
    }

    const intercepted = await intercept.waitForInterceptedDownload(5000);
    if (intercepted) {
      return {
        activity,
        ok: true,
        kind: "material",
        method: "intercept",
        ...intercepted,
        finishedAt: new Date().toISOString()
      };
    }

    const directFile = await tryDirectPluginfileDownloadWithRetry(tab.id, activity);
    if (directFile) {
      intercept.cleanup();
      intercept = null;
      return {
        activity,
        ok: true,
        kind: "material",
        method: "pluginfile",
        ...directFile,
        finishedAt: new Date().toISOString()
      };
    }

    intercept.cleanup();
    intercept = null;

    viewerTabId = await ensureCsmsdocViewerTab(tab.id, activity);

    let tabInfo = await getTabSafe(viewerTabId);
    if (tabInfo?.url?.includes("/mod/ubfile/")) {
      const fallbackOpenUrl = buildCsmsdocOpenUrlFromUbfileUrl(activity.url || tabInfo.url);
      if (fallbackOpenUrl) {
        await chrome.tabs.update(viewerTabId, { url: normalizeDownloadUrl(fallbackOpenUrl) });
        trackRunTab(viewerTabId);
        await waitForTabComplete(viewerTabId);
        await sleep(1500);
        tabInfo = await getTabSafe(viewerTabId);
      }
    }

    if (!tabInfo) {
      throw new Error("학습자료 탭을 찾지 못했습니다.");
    }

    if (tabInfo.url?.includes("/local/csmsdoc/")) {
      await updateActivityProgress(activity, { label: "PDF 다운로드 중", percent: 45, indeterminate: true });
      const buttonDownload = await downloadViaCsmsdocButton(viewerTabId, activity);
      return {
        activity,
        ok: true,
        kind: "material",
        method: "csmsdoc-button",
        ...buttonDownload,
        finishedAt: new Date().toISOString()
      };
    }

    await updateActivityProgress(activity, { label: "PDF 링크 확인 중", percent: 35, indeterminate: true });
    let resolved = await resolveMaterialDownloadFromTab(viewerTabId);
    if (!resolved?.downloadUrl && !resolved?.material) {
      const material = await readMaterialDownloadFromTab(viewerTabId);
      if (material) {
        resolved = {
          downloadUrl: material.downloadUrl,
          downloadCandidates: material.downloadCandidates,
          material
        };
      }
    }

    const candidateUrls = (resolved?.downloadCandidates || [])
      .map((item) => item.url)
      .concat(resolved?.downloadUrl || [])
      .filter(Boolean);

    if (!candidateUrls.length) {
      throw new Error("PDF 다운로드 URL을 찾지 못했습니다.");
    }

    await updateActivityProgress(activity, { label: "학습자료 다운로드 중", percent: 55, indeterminate: true });
    const downloadUrl = await pickWorkingMaterialDownloadUrl(candidateUrls);
    const file = await downloadMaterialFileToFolder(activity, downloadUrl);

    return {
      activity,
      ok: true,
      kind: "material",
      method: "url",
      ...file,
      finishedAt: new Date().toISOString()
    };
  } catch (error) {
    const recovered = await findRecentCompletedDownloadForActivity(activity, startedAt);
    if (recovered) {
      return {
        activity,
        ok: true,
        kind: "material",
        method: "recovered-after-error",
        ...recovered,
        finishedAt: new Date().toISOString()
      };
    }
    throw error;
  } finally {
    intercept?.cleanup();
    intercept = null;
    for (const tabId of unique([tab?.id, viewerTabId].filter((id) => typeof id === "number"))) {
      if (await getTabSafe(tabId)) {
        await chrome.tabs.remove(tabId).catch(() => null);
      }
      untrackRunTab(tabId);
    }
  }
}

export async function triggerUbfileOpenInTab(tabId, options = {}) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return null;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: async (payload) => globalThis.__eruriOpenUbfileViewer?.(payload) || null,
    args: [options]
  });

  return results.map((entry) => entry.result).find((item) => item?.ok) || null;
}

export async function ensureCsmsdocViewerTab(tabId, activity) {
  let tab = await getTabSafe(tabId);
  if (!tab) return tabId;
  if (tab.url?.includes("/local/csmsdoc/")) return tabId;

  if (!tab.url?.includes("/mod/ubfile/")) {
    return tabId;
  }

  await updateActivityProgress(activity, { label: "PDF 뷰어 여는 중", percent: 25, indeterminate: true });

  let openUrl = await readCsmsdocOpenUrlFromTab(tabId);
  if (!openUrl.includes("/local/csmsdoc/")) {
    openUrl = buildCsmsdocOpenUrlFromUbfileUrl(activity?.url || tab.url || "");
  }
  if (openUrl.includes("/local/csmsdoc/")) {
    await chrome.tabs.update(tabId, { url: normalizeDownloadUrl(openUrl) });
    trackRunTab(tabId);
    await waitForTabComplete(tabId);
    await sleep(1500);
    return tabId;
  }

  const beforeTabs = await snapshotTabUrls();

  const openResult = await triggerUbfileOpenInTab(tabId, { maxAttempts: 12, intervalMs: 250 });
  if (!openResult?.ok) {
    return tabId;
  }

  if (openResult.url?.includes("/local/csmsdoc/")) {
    tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab && !tab.url?.includes("/local/csmsdoc/")) {
      await chrome.tabs.update(tabId, { url: normalizeDownloadUrl(openResult.url) });
      trackRunTab(tabId);
      await waitForTabComplete(tabId);
      return tabId;
    }
  }

  const sameTabViewer = await waitForCsmsdocViewer(tabId, 8000);
  if (sameTabViewer) return tabId;

  const viewerTabId = await waitForCsmsdocTab(beforeTabs, tabId, 8000);
  if (viewerTabId) {
    trackRunTab(viewerTabId);
    return viewerTabId;
  }

  return tabId;
}

export async function waitForCsmsdocTab(beforeTabs, preferredTabId, maxMs = 15000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < maxMs) {
    assertNotCancelled();

    const preferred = await chrome.tabs.get(preferredTabId).catch(() => null);
    if (preferred?.url?.includes("/local/csmsdoc/")) return preferredTabId;

    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.url?.includes("/local/csmsdoc/")) continue;
      const previousUrl = beforeTabs.get(tab.id) || "";
      if (!previousUrl.includes("/local/csmsdoc/")) return tab.id;
    }

    await sleep(150);
  }

  return null;
}

export async function waitForCsmsdocViewer(tabId, maxMs = 8000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < maxMs) {
    assertNotCancelled();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return null;
    if (tab.url?.includes("/local/csmsdoc/")) return tab.url;
    await sleep(150);
  }

  return null;
}

export async function readCsmsdocDownloadContextFromTab(tabId) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return null;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: () => globalThis.__eruriReadCsmsdocDownloadContext?.() || null
  });

  return results.map((entry) => entry.result).find(Boolean) || null;
}

export async function triggerCsmsdocDownloadInTab(tabId, options = {}) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return null;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: async (payload) => globalThis.__eruriTriggerCsmsdocDownload?.(payload) || null,
    args: [options]
  });

  return results.map((entry) => entry.result).find((item) => item?.ok) || null;
}

export async function downloadViaCsmsdocButton(tabId, activity) {
  await waitForCsmsdocDownloadReadyInTab(tabId, 8000);
  const context = await readCsmsdocDownloadContextFromTab(tabId);
  const originalFilename = context?.originalFilename || "";
  const folderPath = await buildMaterialFolderPath(activity);
  return downloadViaCsmsdocButtonClick(tabId, activity, folderPath, originalFilename);
}

export async function downloadViaCsmsdocButtonClick(tabId, activity, folderPath, originalFilename) {
  activeRun.pendingMaterialDownload = {
    tabId,
    folderPath,
    originalFilename,
    acceptedId: null
  };

  try {
    return await new Promise((resolve, reject) => {
      let settled = false;

      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("csmsdoc 뷰어에서 다운로드 버튼을 찾지 못했거나 다운로드가 시작되지 않았습니다."));
      }, 35000);

      function cleanup() {
        clearTimeout(timeout);
        disarmMaterialDownloadSession(session);
      }

      function finishOk(payload) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(payload);
      }

      function finishError(error) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      }

      function handleCreated(item) {
        const pending = activeRun.pendingMaterialDownload;
        if (!pending || settled) return;

        if (pending.acceptedId === null) {
          if (shouldAcceptPendingMaterialDownload(item, pending)) {
            pending.acceptedId = item.id;
          }
          return;
        }

        if (pending.acceptedId !== item.id) {
          chrome.downloads.cancel(item.id).catch(() => null);
        }
      }

      function handleFilename(item, suggest) {
        const pending = activeRun.pendingMaterialDownload;
        if (settled || !pending || !shouldAcceptPendingMaterialDownload(item, pending)) return;

        pending.acceptedId = item.id;
        const leaf = sanitizeFilename(item.filename || pending.originalFilename || "download.pdf");
        const filename = `${pending.folderPath}/${leaf}`;

        suggest({ filename, conflictAction: "uniquify" });
        waitForDownloadComplete(item.id)
          .then((completed) => {
            finishOk({
              downloadId: item.id,
              downloadUrl: completed.finalUrl || completed.url || item.url || "",
              filename,
              method: "csmsdoc-button",
              trigger: { action: "click" }
            });
          })
          .catch(finishError);
      }

      const session = { onCreated: handleCreated, onFilename: handleFilename };
      armMaterialDownloadSession(session);

      triggerCsmsdocDownloadInTab(tabId, { maxAttempts: 18, intervalMs: 200 })
        .then((trigger) => {
          if (settled) return;
          if (!trigger?.ok) {
            finishError(new Error("csmsdoc 뷰어에서 다운로드 버튼을 찾지 못했습니다."));
          }
        })
        .catch(finishError);
    });
  } finally {
    activeRun.pendingMaterialDownload = null;
  }
}

export async function readMaterialDownloadFromTab(tabId) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return null;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: () => globalThis.__eruriCollectMaterialDownload?.() || null
  });

  let merged = null;
  for (const item of results.map((entry) => entry.result).filter(Boolean)) {
    merged = mergeMaterialDownloadInfo(merged, item);
  }
  return merged;
}

export async function resolveMaterialDownloadFromTab(tabId) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return null;
  await sleep(1500);

  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: async () => {
      if (typeof globalThis.__eruriResolveCsmsdocPdfDownloadUrl === "function") {
        return globalThis.__eruriResolveCsmsdocPdfDownloadUrl({ maxAttempts: 12, intervalMs: 500 });
      }

      const material = globalThis.__eruriCollectMaterialDownload?.() || null;
      return material
        ? {
            downloadUrl: material.downloadUrl,
            downloadCandidates: material.downloadCandidates,
            material
          }
        : null;
    }
  });

  let best = null;
  for (const item of results.map((entry) => entry.result).filter(Boolean)) {
    if (!best) {
      best = item;
      continue;
    }
    if (item.downloadUrl && !best.downloadUrl) {
      best = item;
    }
  }

  if (!best) return null;

  return {
    downloadUrl: best.downloadUrl || best.material?.downloadUrl || "",
    downloadCandidates: best.downloadCandidates || best.material?.downloadCandidates || [],
    material: best.material || null
  };
}

export async function pickWorkingMaterialDownloadUrl(candidates) {
  const unique = [];
  const seen = new Set();

  for (const rawUrl of candidates) {
    const normalized = normalizeDownloadUrl(rawUrl);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push(normalized);

    if (normalized.includes("csmsdoc") && normalized.includes("tp=m")) {
      const downloadVariant = normalized.replace(/([?&])tp=m(?=&|$)/, "$1tp=d");
      if (!seen.has(downloadVariant)) {
        seen.add(downloadVariant);
        unique.push(downloadVariant);
      }
    }
  }

  for (const url of unique) {
    if (await isLikelyBinaryDownload(url)) return url;
  }

  return unique[0];
}

export async function isLikelyBinaryDownload(url) {
  try {
    const headResponse = await fetch(url, {
      method: "HEAD",
      credentials: "include",
      redirect: "follow"
    });
    if (isBinaryResponse(headResponse)) return true;

    const getResponse = await fetch(url, {
      method: "GET",
      credentials: "include",
      redirect: "follow",
      headers: { Range: "bytes=0-4" }
    });
    return isBinaryResponse(getResponse, { checkPdfMagic: true });
  } catch {
    return false;
  }
}

export async function buildMaterialFilename(activity, options = {}) {
  return buildMaterialDownloadPath(activity, { url: activity.url, ...options });
}

export async function inferMaterialExtension(url) {
  try {
    const response = await fetch(url, {
      method: "HEAD",
      credentials: "include"
    });
    const disposition = response.headers.get("content-disposition") || "";
    const contentType = response.headers.get("content-type") || "";
    return extensionFromDisposition(disposition) || extensionFromContentType(contentType);
  } catch {
    return "";
  }
}
