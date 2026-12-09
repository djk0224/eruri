// Run state, cancellation, progress, and serialized chrome.storage access.

import { isCourseHomeDiagnostic, pickKoreanSubtitleUrl, isSiteRelated } from "./lib/classify.js";
import { inferCourseNameFromLinks, extractCourseName, sanitizePathPart, buildCourseRoot, resolveTermLabel, courseRootForDiagnostic } from "./lib/paths.js";
import {
  materialDownloadListenerBridge,
  disarmMaterialDownloadSession,
  explicitDownloadFilenameQueue
} from "./downloads.js";

export const PROGRESS_STAGE = {
  TAB_OPEN: 8,
  PAGE_LOAD: 15,
  AUTOPLAY: 22,
  CAPTURE_MIN: 25,
  CAPTURE_MAX: 34,
  FFMPEG_MIN: 35,
  FFMPEG_MAX: 95,
  SUBTITLE_SAVE: 96,
  META_SAVE: 98
};

export class DownloadCancelledError extends Error {
  constructor(message = "다운로드가 취소되었습니다.") {
    super(message);
    this.name = "DownloadCancelledError";
  }
}

export const activeRun = {
  cancelled: false,
  tabIds: new Set(),
  nativePort: null,
  pendingMaterialDownload: null
};

// Serializes read-modify-write cycles on a chrome.storage.local key. Without this,
// two webRequest events finishing together (e.g. the m3u8 and the vtt) both read
// the same array and the second write silently drops the first record.
export const storageLocks = new Map();

export function withStorageLock(key, task) {
  const previous = storageLocks.get(key) || Promise.resolve();
  const next = previous.catch(() => null).then(task);
  storageLocks.set(key, next);
  next.finally(() => {
    if (storageLocks.get(key) === next) storageLocks.delete(key);
  }).catch(() => null);
  return next;
}

export function updateCapturedRequests(mutate) {
  return withStorageLock("capturedRequests", async () => {
    const { capturedRequests = [] } = await chrome.storage.local.get("capturedRequests");
    const next = mutate(capturedRequests);
    await chrome.storage.local.set({ capturedRequests: next });
    return next;
  });
}

export async function recoverInterruptedRun() {
  const { runState = null } = await chrome.storage.local.get("runState");
  if (runState?.status !== "running") return;
  const interruptedAt = new Date().toISOString();
  await chrome.storage.local.set({
    runState: {
      ...runState,
      status: "interrupted",
      current: "",
      error: "확장 프로그램이 다시 시작되어 다운로드가 중단되었습니다. 다시 실행하세요.",
      progress: {
        label: "중단됨",
        percent: runState.progress?.percent || 0,
        indeterminate: false,
        updatedAt: interruptedAt
      },
      finishedAt: interruptedAt,
      updatedAt: interruptedAt
    }
  });
}

export async function getState() {
  const stored = await chrome.storage.local.get([
    "capturedRequests",
    "lastDiagnostic",
    "pageDiagnostic",
    "runState",
    "savedIndex"
  ]);
  const { capturedRequests = [], pageDiagnostic = null, runState = null, savedIndex = {} } = stored;
  // lastDiagnostic is the course list. Versions before 0.2.1 saved any scanned page
  // there, so a list built from another page (e.g. the main dashboard) is dropped.
  const lastDiagnostic = stored.lastDiagnostic && isCourseHomeDiagnostic(stored.lastDiagnostic) ? stored.lastDiagnostic : null;
  const courseRoot = lastDiagnostic ? courseRootForDiagnostic(lastDiagnostic) : "";
  return { capturedRequests, lastDiagnostic, pageDiagnostic, runState, savedIndex, courseRoot };
}

export async function saveDiagnostic(payload, tab) {
  const diagnostic = {
    ...payload,
    tab: tab
      ? {
          id: tab.id,
          title: tab.title,
          url: tab.url
        }
      : null,
    savedAt: new Date().toISOString()
  };
  await rememberWatchedTab(tab?.id);

  // Tabs opened by a download run report their own page diagnostic. Saving it
  // would replace the course home's week list the popup is showing.
  if (typeof tab?.id === "number" && activeRun.tabIds.has(tab.id)) {
    return diagnostic;
  }

  // pageDiagnostic is whatever page was scanned last (quiz review, assignment...);
  // lastDiagnostic, the course list, changes only when a course home is scanned.
  // A course read from another page (the main page's picker) is not that page.
  const storageUpdate = diagnostic.readFrom ? {} : { pageDiagnostic: diagnostic };
  if (isCourseHomeDiagnostic(diagnostic)) {
    storageUpdate.lastDiagnostic = diagnostic;
    storageUpdate.courseHomeContext = {
      courseName: extractCourseName(diagnostic.title),
      termStart: diagnostic.courseMap?.termStart || "",
      termLabel: diagnostic.courseMap?.termLabel || "",
      url: diagnostic.url || tab?.url || "",
      capturedAt: diagnostic.capturedAt || diagnostic.savedAt
    };
  }

  await chrome.storage.local.set(storageUpdate);
  return diagnostic;
}

export async function getCourseHomeName() {
  const { courseHomeContext = null } = await chrome.storage.local.get("courseHomeContext");
  return courseHomeContext?.courseName || "";
}

export async function resolveCourseFolderName({
  preferredCourseName = null,
  diagnostic = null,
  breadcrumbCourseName = null
} = {}) {
  const courseHomeName = await getCourseHomeName();
  // extractCourseName("") falls back to "강의", so only feed it real values:
  // otherwise the first empty candidate wins and every course is "강의".
  const candidate = [preferredCourseName, courseHomeName, diagnostic?.title, breadcrumbCourseName].find(
    (value) => String(value || "").trim()
  );
  return sanitizePathPart(
    (candidate && extractCourseName(candidate)) || inferCourseNameFromLinks(diagnostic?.links) || "강의"
  );
}

// The term comes from the course home's week dates (first week's start), or failing
// that from when the course home was read.
export async function resolveCourseTermLabel(diagnostic = null) {
  const { courseHomeContext = null } = await chrome.storage.local.get("courseHomeContext");
  const explicit = diagnostic?.courseMap?.termLabel || courseHomeContext?.termLabel;
  if (explicit) return explicit;
  return resolveTermLabel({
    termStart: diagnostic?.courseMap?.termStart || courseHomeContext?.termStart || "",
    fallbackDate: courseHomeContext?.capturedAt || diagnostic?.savedAt || null
  });
}

// "<site>/<term>/<course>": the folder every file of one course is saved under.
export async function resolveCourseRoot({ preferredRoot = null, ...options } = {}) {
  if (preferredRoot) return preferredRoot;
  const courseName = await resolveCourseFolderName(options);
  return buildCourseRoot(courseName, await resolveCourseTermLabel(options.diagnostic), options.diagnostic?.url);
}

export async function updateActivityProgress(activity, { label, percent, indeterminate = false, stage = "", seconds = 0, speed = "" }) {
  const { runState = null } = await chrome.storage.local.get("runState");
  if (!runState || runState.status !== "running") return;
  runState.current = activity.title;
  runState.updatedAt = new Date().toISOString();
  runState.progress = {
    percent: Math.max(0, Math.min(100, Math.round(percent))),
    label,
    stage,
    seconds,
    speed,
    indeterminate,
    updatedAt: runState.updatedAt
  };
  await chrome.storage.local.set({ runState });
}

export async function updateRunProgress(activity, progress) {
  const localPercent = progress.percent ?? 0;
  const overallPercent = mapFfmpegPercent(localPercent);
  await updateActivityProgress(activity, {
    label: progress.label || "영상 다운로드 중",
    percent: overallPercent,
    indeterminate: false,
    stage: progress.stage || "ffmpeg",
    seconds: progress.seconds || 0,
    speed: progress.speed || ""
  });
}

export function mapFfmpegPercent(localPercent) {
  const clamped = Math.max(0, Math.min(100, localPercent));
  return PROGRESS_STAGE.FFMPEG_MIN + (clamped / 100) * (PROGRESS_STAGE.FFMPEG_MAX - PROGRESS_STAGE.FFMPEG_MIN);
}

export async function clearCapturedRequestsForTab(tabId) {
  await updateCapturedRequests((capturedRequests) =>
    capturedRequests.filter((item) => item.tabId !== tabId)
  );
}

export async function readCapturedStreamUrls(tabId) {
  const { capturedRequests = [] } = await chrome.storage.local.get("capturedRequests");
  const tabRequests = capturedRequests.filter((item) => item.tabId === tabId);
  return {
    hlsUrl: tabRequests.find((item) => item.kind === "video" && item.url.includes(".m3u8"))?.url || "",
    koSubtitleUrl: pickKoreanSubtitleUrl(
      tabRequests.filter((item) => item.kind === "subtitle").map((item) => item.url)
    ),
    tabRequests
  };
}

export async function shouldCaptureRequest(details) {
  const { watchedTabIds = [] } = await chrome.storage.local.get("watchedTabIds");
  if (watchedTabIds.includes(details.tabId)) return true;
  return isSiteRelated(details);
}

export async function rememberWatchedTab(tabId) {
  if (typeof tabId !== "number" || tabId < 0) return;
  await withStorageLock("watchedTabIds", async () => {
    const { watchedTabIds = [] } = await chrome.storage.local.get("watchedTabIds");
    const next = [tabId, ...watchedTabIds.filter((id) => id !== tabId)].slice(0, 20);
    await chrome.storage.local.set({ watchedTabIds: next });
  });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function resetActiveRun() {
  activeRun.cancelled = false;
  activeRun.tabIds.clear();
  activeRun.nativePort = null;
  activeRun.pendingMaterialDownload = null;
  explicitDownloadFilenameQueue.length = 0;
  disarmMaterialDownloadSession(materialDownloadListenerBridge.session);
}

export function isDownloadCancelled() {
  return activeRun.cancelled;
}

export function isDownloadCancelledError(error) {
  return error instanceof DownloadCancelledError || error?.name === "DownloadCancelledError";
}

export function assertNotCancelled() {
  if (activeRun.cancelled) throw new DownloadCancelledError();
}

export function trackRunTab(tabId) {
  if (typeof tabId === "number" && tabId >= 0) activeRun.tabIds.add(tabId);
}

export function untrackRunTab(tabId) {
  activeRun.tabIds.delete(tabId);
}

export async function cancellableSleep(ms) {
  const step = 200;
  let remaining = ms;
  while (remaining > 0) {
    assertNotCancelled();
    const chunk = Math.min(step, remaining);
    await sleep(chunk);
    remaining -= chunk;
  }
}
