// chrome.downloads plumbing: filename routing, waiting for completion, text downloads.

import { isAssignSubmissionFileUrl, buildDownloadFilename, sanitizeFilename } from "./lib/paths.js";
import { buildMaterialFolderPath } from "./materials.js";
import { activeRun, sleep, assertNotCancelled } from "./state.js";

export const materialDownloadListenerBridge = {
  armed: false,
  session: null
};

export function ensureMaterialDownloadListenerBridge() {
  if (materialDownloadListenerBridge.armed) return;
  materialDownloadListenerBridge.armed = true;
  chrome.downloads.onCreated.addListener(handleBridgedMaterialDownloadCreated);
  chrome.downloads.onDeterminingFilename.addListener(handleBridgedMaterialDownloadFilename);
}

export function disarmMaterialDownloadSession(session) {
  if (materialDownloadListenerBridge.session === session) {
    materialDownloadListenerBridge.session = null;
  }
}

export function armMaterialDownloadSession(session) {
  ensureMaterialDownloadListenerBridge();
  disarmMaterialDownloadSession(materialDownloadListenerBridge.session);
  materialDownloadListenerBridge.session = session;
}

export function handleBridgedMaterialDownloadCreated(item) {
  materialDownloadListenerBridge.session?.onCreated?.(item);
}

export function passThroughDownloadFilename(item, suggest) {
  const filename = String(item.filename || "").trim();
  if (filename.includes("/") || filename.includes("\\")) {
    suggest({ filename, conflictAction: "uniquify" });
    return;
  }

  const queued = takeQueuedExplicitDownloadFilename();
  if (queued) {
    suggest({ filename: queued, conflictAction: "uniquify" });
    return;
  }

  suggest();
}

export const explicitDownloadFilenameQueue = [];

export function queueExplicitDownloadFilename(filename) {
  const normalized = String(filename || "").trim();
  if (normalized) explicitDownloadFilenameQueue.push(normalized);
}

export function takeQueuedExplicitDownloadFilename() {
  return explicitDownloadFilenameQueue.shift() || "";
}

export function handleBridgedMaterialDownloadFilename(item, suggest) {
  const session = materialDownloadListenerBridge.session;
  if (!session?.onFilename) {
    passThroughDownloadFilename(item, suggest);
    return;
  }

  let handled = false;
  const wrappedSuggest = (options) => {
    handled = true;
    if (options) {
      suggest(options);
    } else {
      passThroughDownloadFilename(item, suggest);
    }
  };

  session.onFilename(item, wrappedSuggest);
  if (!handled) {
    passThroughDownloadFilename(item, suggest);
  }
}

export async function downloadUrl(payload) {
  if (!payload?.url) throw new Error("Download URL is required.");

  const filename = buildDownloadFilename(payload.url, payload.filename);
  const downloadId = await chrome.downloads.download({
    url: payload.url,
    filename,
    saveAs: false,
    conflictAction: "uniquify"
  });

  return { downloadId, filename };
}

export function shouldAcceptPendingMaterialDownload(item, pending) {
  if (!pending) return false;
  if (pending.acceptedId !== null && pending.acceptedId !== item.id) return false;

  const url = `${item.finalUrl || ""} ${item.url || ""} ${item.referrer || ""}`.toLowerCase();
  if (isAssignSubmissionFileUrl(url)) return false;

  if (typeof pending.tabId === "number" && pending.tabId >= 0 && item.tabId === pending.tabId) return true;
  if (pending.acceptedId !== null) return pending.acceptedId === item.id;

  return /eruri\.kangwon\.ac\.kr|lms\.gwlrs\.ac\.kr/.test(url);
}

export function disarmMaterialDownloadInterceptState() {
  disarmMaterialDownloadSession(materialDownloadListenerBridge.session);
  activeRun.pendingMaterialDownload = null;
}

export async function findRecentCompletedDownloadForActivity(activity, startedAt) {
  const folderPath = await buildMaterialFolderPath(activity);
  const folderNeedle = `/${folderPath}/`;
  const items = await chrome.downloads.search({
    state: "complete",
    orderBy: ["-startTime"],
    limit: 40
  });

  for (const item of items) {
    const startTime = item.startTime || 0;
    if (startTime < startedAt - 3000) continue;

    const filename = String(item.filename || "").replace(/\\/g, "/");
    if (!filename.includes(folderNeedle)) continue;

    return {
      downloadId: item.id,
      downloadUrl: item.finalUrl || item.url || "",
      filename
    };
  }

  return null;
}

export function installMaterialDownloadIntercept(tabId, activity, folderPath) {
  const pending = {
    tabId,
    folderPath,
    originalFilename: "",
    acceptedId: null
  };
  activeRun.pendingMaterialDownload = pending;

  let resolveIntercept = null;
  let rejectIntercept = null;
  const intercepted = new Promise((resolve, reject) => {
    resolveIntercept = resolve;
    rejectIntercept = reject;
  });

  function cleanup() {
    disarmMaterialDownloadSession(session);
    if (activeRun.pendingMaterialDownload === pending) {
      activeRun.pendingMaterialDownload = null;
    }
  }

  function handleCreated(item) {
    if (activeRun.pendingMaterialDownload !== pending) return;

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
    if (activeRun.pendingMaterialDownload !== pending) return;
    if (!shouldAcceptPendingMaterialDownload(item, pending)) return;

    pending.acceptedId = item.id;
    const leaf = sanitizeFilename(item.filename || pending.originalFilename || "download.pdf");
    const filename = `${pending.folderPath}/${leaf}`;

    suggest({ filename, conflictAction: "uniquify" });
    waitForDownloadComplete(item.id)
      .then((completed) => {
        cleanup();
        resolveIntercept({
          downloadId: item.id,
          downloadUrl: completed.finalUrl || completed.url || item.url || "",
          filename
        });
      })
      .catch((error) => {
        cleanup();
        rejectIntercept(error);
      });
  }

  const session = { onCreated: handleCreated, onFilename: handleFilename };
  armMaterialDownloadSession(session);

  return {
    cleanup,
    waitForInterceptedDownload: (maxMs = 8000) =>
      Promise.race([
        intercepted,
        sleep(maxMs).then(() => null)
      ])
  };
}

export async function waitForDownloadComplete(downloadId, maxMs = 120000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < maxMs) {
    assertNotCancelled();
    const [item] = await chrome.downloads.search({ id: downloadId });
    if (!item) throw new Error("다운로드 항목을 찾지 못했습니다.");
    if (item.state === "complete") return item;
    if (item.state === "interrupted") {
      throw new Error(item.error || "다운로드가 중단되었습니다.");
    }
    await sleep(400);
  }

  throw new Error("다운로드 시간이 초과되었습니다.");
}

export function downloadTextFile(filename, body, mimeType, saveAs = true) {
  disarmMaterialDownloadInterceptState();
  const dataUrl = `data:${mimeType};charset=utf-8,${encodeURIComponent(body)}`;
  return chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs,
    conflictAction: "uniquify"
  });
}
