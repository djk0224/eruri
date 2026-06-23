const VIDEO_EXTENSIONS = [".mp4", ".m4v", ".webm", ".mov", ".m3u8", ".mpd"];
const SUBTITLE_EXTENSIONS = [".vtt", ".srt", ".smi", ".ttml", ".dfxp"];
const TRANSCRIPT_HINTS = ["caption", "subtitle", "transcript", "typescript", "자막", "대본"];
const NATIVE_HOST_NAME = "com.eruri.downloader";

const PROGRESS_STAGE = {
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

class DownloadCancelledError extends Error {
  constructor(message = "다운로드가 취소되었습니다.") {
    super(message);
    this.name = "DownloadCancelledError";
  }
}

const activeRun = {
  cancelled: false,
  tabIds: new Set(),
  nativePort: null,
  pendingMaterialDownload: null
};

const materialDownloadListenerBridge = {
  armed: false,
  session: null
};

function isMissingTabError(error) {
  return /No tab with id/i.test(`${error?.message || error || ""}`);
}

function isRemovedFrameError(error) {
  return /Frame with ID .* was removed|No frame with id|The frame was removed|Frame does not exist/i.test(
    `${error?.message || error || ""}`
  );
}

function isTransientScriptTargetError(error) {
  return isMissingTabError(error) || isRemovedFrameError(error);
}

async function getTabSafe(tabId) {
  if (typeof tabId !== "number" || tabId < 0) return null;
  return chrome.tabs.get(tabId).catch(() => null);
}

async function executeScriptInTab(tabId, details, options = {}) {
  if (!(await getTabSafe(tabId))) return [];

  const useAllFrames = !options.mainFrameOnly && details.target?.allFrames === true;
  const target = useAllFrames ? { tabId, allFrames: true } : { tabId };

  try {
    if (details.files) {
      return await chrome.scripting.executeScript({ target, files: details.files });
    }
    return await chrome.scripting.executeScript({
      target,
      func: details.func,
      args: details.args
    });
  } catch (error) {
    if (isTransientScriptTargetError(error)) {
      if (useAllFrames) {
        return executeScriptInTab(tabId, details, { mainFrameOnly: true });
      }
      return [];
    }
    throw error;
  }
}

function ensureMaterialDownloadListenerBridge() {
  if (materialDownloadListenerBridge.armed) return;
  materialDownloadListenerBridge.armed = true;
  chrome.downloads.onCreated.addListener(handleBridgedMaterialDownloadCreated);
  chrome.downloads.onDeterminingFilename.addListener(handleBridgedMaterialDownloadFilename);
}

function disarmMaterialDownloadSession(session) {
  if (materialDownloadListenerBridge.session === session) {
    materialDownloadListenerBridge.session = null;
  }
}

function armMaterialDownloadSession(session) {
  ensureMaterialDownloadListenerBridge();
  disarmMaterialDownloadSession(materialDownloadListenerBridge.session);
  materialDownloadListenerBridge.session = session;
}

function handleBridgedMaterialDownloadCreated(item) {
  materialDownloadListenerBridge.session?.onCreated?.(item);
}

function passThroughDownloadFilename(item, suggest) {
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

const explicitDownloadFilenameQueue = [];

function queueExplicitDownloadFilename(filename) {
  const normalized = String(filename || "").trim();
  if (normalized) explicitDownloadFilenameQueue.push(normalized);
}

function takeQueuedExplicitDownloadFilename() {
  return explicitDownloadFilenameQueue.shift() || "";
}

function handleBridgedMaterialDownloadFilename(item, suggest) {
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

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.set({
    capturedRequests: [],
    lastDiagnostic: null,
    watchedTabIds: [],
    runState: null
  });
});

chrome.webRequest.onCompleted.addListener(
  async (details) => {
    if (details.tabId < 0 || !details.url) return;

    const kind = classifyResource(details.url);
    if (!kind) return;
    if (!(await shouldCaptureRequest(details))) return;

    const record = {
      id: crypto.randomUUID(),
      kind,
      url: details.url,
      method: details.method,
      statusCode: details.statusCode,
      tabId: details.tabId,
      timeStamp: details.timeStamp,
      capturedAt: new Date().toISOString()
    };

    const { capturedRequests = [] } = await chrome.storage.local.get("capturedRequests");
    const deduped = capturedRequests.filter((item) => item.url !== record.url);
    deduped.unshift(record);
    await chrome.storage.local.set({ capturedRequests: deduped.slice(0, 500) });
  },
  { urls: ["https://*/*", "http://*/*"] }
);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "GET_STATE":
      return getState();
    case "SAVE_DIAGNOSTIC":
      return saveDiagnostic(message.payload, sender.tab);
    case "CLEAR_CAPTURED":
      await chrome.storage.local.set({ capturedRequests: [] });
      return getState();
    case "DOWNLOAD_URL":
      return downloadUrl(message.payload);
    case "EXPORT_JSON":
      return exportJson();
    case "EXPORT_TRANSCRIPTS":
      return exportTranscripts();
    case "EXPORT_QUIZ_REVIEW":
      return exportQuizReview();
    case "EXPORT_ASSIGN":
      return exportAssign();
    case "EXPORT_DOWNLOAD_PLAN":
      return exportDownloadPlan();
    case "EXPORT_COURSE_MAP":
      return exportCourseMap();
    case "EXPORT_SELECTED_COURSE_PLAN":
      return exportSelectedCoursePlan(message.payload);
    case "RUN_SELECTED_DOWNLOADS":
      return startSelectedDownloads(message.payload);
    case "CANCEL_DOWNLOAD_RUN":
      return cancelActiveDownloadRun();
    case "RUN_PAGE_DIAGNOSTIC":
      return runPageDiagnosticForTab(message.payload?.tabId);
    default:
      throw new Error(`Unknown message type: ${message?.type}`);
  }
}

async function getState() {
  const { capturedRequests = [], lastDiagnostic = null, runState = null } = await chrome.storage.local.get([
    "capturedRequests",
    "lastDiagnostic",
    "runState"
  ]);
  return { capturedRequests, lastDiagnostic, runState };
}

async function saveDiagnostic(payload, tab) {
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

  const storageUpdate = { lastDiagnostic: diagnostic };
  if (isCourseHomeDiagnostic(diagnostic)) {
    storageUpdate.courseHomeContext = {
      courseName: extractCourseName(diagnostic.title),
      url: diagnostic.url || tab?.url || "",
      capturedAt: diagnostic.capturedAt || diagnostic.savedAt
    };
  }

  await chrome.storage.local.set(storageUpdate);
  return diagnostic;
}

function isCourseHomeDiagnostic(diagnostic) {
  const url = diagnostic.url || diagnostic.tab?.url || "";
  if (!/\/course\/view\.php/.test(url)) return false;
  return Boolean(diagnostic.courseMap?.weeks?.length || diagnostic.courseMap?.activities?.length);
}

async function getCourseHomeName() {
  const { courseHomeContext = null } = await chrome.storage.local.get("courseHomeContext");
  return courseHomeContext?.courseName || "";
}

async function downloadUrl(payload) {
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

async function exportJson() {
  const state = await getState();
  const body = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      ...state
    },
    null,
    2
  );

  return downloadTextFile("eruri-collector/diagnostic-export.json", body, "application/json");
}

async function exportTranscripts() {
  const { lastDiagnostic } = await chrome.storage.local.get("lastDiagnostic");
  const transcripts = lastDiagnostic?.transcripts || [];

  if (!transcripts.length) {
    throw new Error("No transcript candidates found on the last scanned page.");
  }

  const markdown = transcripts
    .map((item, index) => {
      const title = item.label || item.url || `Transcript ${index + 1}`;
      return [`# ${title}`, "", `- Source: ${item.url || "inline DOM"}`, "", item.text || ""].join("\n");
    })
    .join("\n\n---\n\n");

  return downloadTextFile("eruri-collector/transcripts.md", markdown, "text/markdown");
}

async function exportQuizReview() {
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const quizReview = lastDiagnostic?.quizReview;

  if (!quizReview?.questions?.length) {
    throw new Error("퀴즈 응시 검토 페이지에서 「다운로드 리스트 생성」을 먼저 실행하세요.");
  }

  const markdown = buildQuizReviewMarkdown(quizReview, lastDiagnostic);
  const filename = await buildQuizReviewExportPath(quizReview, lastDiagnostic);

  return saveTextToDownloads(filename, markdown);
}

async function exportAssign() {
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const assignPage = lastDiagnostic?.assignPage;

  if (!assignPage) {
    throw new Error("과제 페이지에서 「다운로드 리스트 생성」을 먼저 실행하세요.");
  }

  return saveAssignArtifacts(assignPage, lastDiagnostic);
}

async function saveAssignArtifacts(assignPage, diagnostic, activityWeek = null, preferredCourseName = null) {
  disarmMaterialDownloadInterceptState();
  const basePath = await buildAssignExportBasePath(assignPage, diagnostic, activityWeek, preferredCourseName);
  const results = [];

  if (assignPage.description) {
    const markdown = buildAssignDescriptionMarkdown(assignPage, diagnostic);
    const assignName = sanitizePathPart(assignPage.title || "과제");
    const descriptionPath = `${basePath}/${assignName}_설명.md`;
    await saveTextToDownloads(descriptionPath, markdown);
    results.push({ kind: "description", filename: descriptionPath });
  }

  for (const submission of assignPage.submissions || []) {
    const filename = `${basePath}/${sanitizePathPart(submission.filename)}`;
    queueExplicitDownloadFilename(filename);
    const downloadId = await chrome.downloads.download({
      url: normalizeDownloadUrl(submission.url),
      filename,
      saveAs: false,
      conflictAction: "uniquify"
    });
    await waitForDownloadComplete(downloadId);
    results.push({ kind: "submission", filename, downloadId });
  }

  if (!results.length) {
    throw new Error("저장할 과제 설명 또는 제출 파일을 찾지 못했습니다.");
  }

  return { basePath, results };
}

function isPlausibleCourseWeek(week) {
  return Number.isFinite(week) && week > 0 && week <= 16;
}

function resolveAssignWeekFolder(assignPage, activityWeek = null) {
  const fromBreadcrumb = formatWeekFolder(assignPage.weekLabel);
  if (fromBreadcrumb) return fromBreadcrumb;

  if (isPlausibleCourseWeek(activityWeek)) {
    return `${String(activityWeek).padStart(2, "0")}주차`;
  }

  return "미분류";
}

async function buildAssignExportBasePath(assignPage, diagnostic, activityWeek = null, preferredCourseName = null) {
  const courseName = await resolveCourseFolderName({
    preferredCourseName,
    diagnostic,
    breadcrumbCourseName: assignPage.courseName
  });
  const weekFolder = resolveAssignWeekFolder(assignPage, activityWeek);

  return `${courseName}/${weekFolder}/과제`;
}

function buildAssignDescriptionMarkdown(assignPage, diagnostic) {
  const lines = [
    `# ${assignPage.title || "과제"}`,
    "",
    `- 강의: ${assignPage.courseName || inferCourseNameFromLinks(diagnostic?.links) || extractCourseName(diagnostic?.title) || "-"}`,
    `- 주차: ${formatWeekFolder(assignPage.weekLabel) || "-"}`,
    `- URL: ${assignPage.url || diagnostic?.url || ""}`,
    `- assign id: ${assignPage.assignId || "-"}`,
    `- 추출 시각: ${diagnostic?.capturedAt || new Date().toISOString()}`,
    "",
    "## 과제 설명",
    "",
    assignPage.description || ""
  ];

  return lines.join("\n");
}

function normalizeDownloadUrl(url) {
  return String(url || "").replace(/&amp;/g, "&");
}

function extractUbfileModuleId(url) {
  if (!/\/mod\/ubfile\//i.test(String(url || ""))) return "";
  const match = normalizeDownloadUrl(url).match(/[?&]id=(\d+)/i);
  return match?.[1] || "";
}

function buildCsmsdocOpenUrlFromUbfileUrl(url) {
  const id = extractUbfileModuleId(url);
  if (!id) return "";
  return `https://eruri.kangwon.ac.kr/local/csmsdoc/?id=${encodeURIComponent(id)}&tp=m&pg=ubfile`;
}

async function buildQuizReviewExportPath(quizReview, diagnostic, activityWeek = null, preferredCourseName = null) {
  const courseName = await resolveCourseFolderName({
    preferredCourseName,
    diagnostic,
    breadcrumbCourseName: quizReview.courseName
  });
  const weekFolder =
    formatWeekFolder(quizReview.weekLabel) ||
    (activityWeek ? `${String(activityWeek).padStart(2, "0")}주차` : "") ||
    "미분류";
  const quizName = sanitizePathPart(quizReview.title || "quiz");
  const attemptSuffix = quizReview.attemptId ? `-attempt${quizReview.attemptId}` : "";

  return `${courseName}/${weekFolder}/시험/${quizName}${attemptSuffix}.md`;
}

async function resolveCourseFolderName({
  preferredCourseName = null,
  diagnostic = null,
  breadcrumbCourseName = null
} = {}) {
  const courseHomeName = await getCourseHomeName();
  return sanitizePathPart(
    extractCourseName(preferredCourseName) ||
      extractCourseName(courseHomeName) ||
      extractCourseName(diagnostic?.title) ||
      extractCourseName(breadcrumbCourseName) ||
      inferCourseNameFromLinks(diagnostic?.links) ||
      "강의"
  );
}

function formatWeekFolder(weekLabel) {
  if (!weekLabel) return "";
  const match = String(weekLabel).match(/(\d{1,2})\s*주차/);
  if (match) return `${match[1].padStart(2, "0")}주차`;
  return sanitizePathPart(weekLabel);
}

function inferWeekFromActivityTitle(title) {
  const source = String(title || "").normalize("NFKC");
  const weekLabelMatch = source.match(/(?:^|\s|[\[【(（])(\d{1,2})\s*주차/u);
  if (weekLabelMatch) {
    const week = Number(weekLabelMatch[1]);
    return isPlausibleCourseWeek(week) ? week : null;
  }

  const sessionMatch = source.match(/(?:^|\s|[\[【(（])(\d{1,2})\s*[-_.]\s*\d+\s*차시/u);
  if (sessionMatch) {
    const week = Number(sessionMatch[1]);
    return isPlausibleCourseWeek(week) ? week : null;
  }

  return null;
}

function stripMaterialTitleSuffix(title) {
  return String(title || "")
    .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\s*~\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/g, "")
    .replace(/(?:마감|완료|미완료)/g, "")
    .replace(/\s+\d+(?:\.\d+)?\s*(KB|MB|GB)\s*(?:PDF\s*)?(?:문서)?\s*$/i, "")
    .replace(/\s+PDF\s+문서\s*$/i, "")
    .replace(/\s+문서\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveActivityWeekFolder(activity) {
  const week = activity.week || inferWeekFromActivityTitle(activity.title);
  return week ? `${String(week).padStart(2, "0")}주차` : "미분류";
}

async function buildAssignSubmissionDownloadPath(activity, downloadUrl) {
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const courseName = await resolveCourseFolderName({
    preferredCourseName: activity.courseName,
    diagnostic: lastDiagnostic
  });
  const weekFolder = resolveActivityWeekFolder(activity);
  const leaf = sanitizePathPart(
    filenameFromAssignSubmissionUrl(downloadUrl) ||
      stripMaterialTitleSuffix(activity.title || "") ||
      "submission"
  );

  return `${courseName}/${weekFolder}/과제/${leaf}`;
}

async function downloadAssignSubmissionFile(activity, downloadUrl) {
  disarmMaterialDownloadInterceptState();
  const filename = await buildAssignSubmissionDownloadPath(activity, downloadUrl);
  queueExplicitDownloadFilename(filename);
  const downloadId = await chrome.downloads.download({
    url: normalizeDownloadUrl(downloadUrl),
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

async function buildMaterialFolderPath(activity) {
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const courseName = await resolveCourseFolderName({
    preferredCourseName: activity.courseName,
    diagnostic: lastDiagnostic
  });
  const weekFolder = resolveActivityWeekFolder(activity);
  return `${courseName}/${weekFolder}/학습자료`;
}

function resolveMaterialLeafName(activity, options = {}) {
  const hint = String(options.filenameHint || "").trim();
  if (hint) {
    const leaf = hint.replace(/^.*[\\/]/, "");
    const sanitized = sanitizePathPart(leaf);
    if (sanitized) return sanitized;
  }
  return sanitizePathPart(stripMaterialTitleSuffix(activity.title || activity.id || "untitled"));
}

async function buildMaterialDownloadPath(activity, options = {}) {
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

function shouldAcceptPendingMaterialDownload(item, pending) {
  if (!pending) return false;
  if (pending.acceptedId !== null && pending.acceptedId !== item.id) return false;

  const url = `${item.finalUrl || ""} ${item.url || ""} ${item.referrer || ""}`.toLowerCase();
  if (isAssignSubmissionFileUrl(url)) return false;

  if (typeof pending.tabId === "number" && pending.tabId >= 0 && item.tabId === pending.tabId) return true;
  if (pending.acceptedId !== null) return pending.acceptedId === item.id;

  return /eruri\.kangwon\.ac\.kr/.test(url);
}

function isAssignSubmissionFileUrl(url) {
  return /assignsubmission_file\/submission_files/i.test(String(url || ""));
}

function filenameFromAssignSubmissionUrl(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "submission");
  } catch {
    return "submission";
  }
}

function disarmMaterialDownloadInterceptState() {
  disarmMaterialDownloadSession(materialDownloadListenerBridge.session);
  activeRun.pendingMaterialDownload = null;
}

async function filenameHintFromDownloadUrl(url) {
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

function isDirectPluginfileUrl(url) {
  return /pluginfile\.php/i.test(String(url || ""));
}

function materialHasCsmsdocCandidate(material) {
  const urls = (material?.downloadCandidates || [])
    .map((item) => item.url)
    .concat(material?.downloadUrl || [])
    .filter(Boolean);
  return urls.some((url) => url.includes("csmsdoc"));
}

function materialPluginfileCandidates(material) {
  return (material?.downloadCandidates || [])
    .map((item) => item.url)
    .concat(material?.downloadUrl || [])
    .filter((url) => isDirectPluginfileUrl(url));
}

async function readDirectMaterialUrlFromTab(tabId) {
  const tab = await getTabSafe(tabId);
  if (!tab?.url) return "";
  const url = normalizeDownloadUrl(tab.url);
  return isDirectPluginfileUrl(url) ? url : "";
}

async function tryDirectPluginfileDownloadFromTab(tabId, activity) {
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

async function tryDirectPluginfileDownloadWithRetry(tabId, activity, maxMs = 5000) {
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

async function readUbfileFileDownloadUrlFromTab(tabId, options = {}) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return null;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: async (payload) => globalThis.__eruriResolveUbfileFileDownloadUrl?.(payload) || null,
    args: [options]
  });

  return results.map((entry) => entry.result).find((item) => item?.hasHref && item.downloadUrl) || null;
}

async function tryUbfileFileDownloadLinkFromTab(tabId, activity) {
  const tab = await getTabSafe(tabId);
  if (!tab?.url?.includes("/mod/ubfile/")) return null;

  const link = await readUbfileFileDownloadUrlFromTab(tabId, { maxAttempts: 10, intervalMs: 200 });
  if (!link?.downloadUrl) return null;

  const downloadUrl = await pickWorkingMaterialDownloadUrl([link.downloadUrl]);
  if (!downloadUrl || !(await isLikelyBinaryDownload(downloadUrl))) return null;

  return downloadMaterialFileToFolder(activity, downloadUrl);
}

async function pageHasCsmsdocOpenHint(tabId) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return false;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: () => globalThis.__eruriPageHasCsmsdocOpenHint?.() || false
  });

  return results.some((entry) => entry.result === true);
}

async function readCsmsdocOpenUrlFromTab(tabId) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return "";
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: () => globalThis.__eruriResolveCsmsdocOpenUrl?.() || ""
  });

  return results.map((entry) => entry.result).find((url) => typeof url === "string" && url.includes("csmsdoc")) || "";
}

async function waitForCsmsdocDownloadReadyInTab(tabId, maxMs = 4000) {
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

async function downloadMaterialFileToFolder(activity, downloadUrl, options = {}) {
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

async function findRecentCompletedDownloadForActivity(activity, startedAt) {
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

function installMaterialDownloadIntercept(tabId, activity, folderPath) {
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

function inferCourseNameFromLinks(links) {
  const courseLink = (links || []).find(
    (item) =>
      /\/course\/view\.php/.test(item.url || "") &&
      item.label &&
      !/\d{1,2}\s*주차/.test(item.label) &&
      item.label !== "홈"
  );
  return courseLink?.label || "";
}

function buildQuizReviewMarkdown(quizReview, diagnostic) {
  const lines = [
    `# ${quizReview.title || "퀴즈 응시 검토"}`,
    "",
    `- 강의: ${quizReview.courseName || inferCourseNameFromLinks(diagnostic?.links) || extractCourseName(diagnostic?.title) || "-"}`,
    `- 주차: ${formatWeekFolder(quizReview.weekLabel) || "-"}`,
    `- URL: ${quizReview.url || diagnostic?.url || ""}`,
    `- attempt: ${quizReview.attemptId || "-"}`,
    `- cmid: ${quizReview.cmid || "-"}`,
    `- 문항 수: ${quizReview.questionCount || quizReview.questions.length}`,
    `- 추출 시각: ${diagnostic?.capturedAt || new Date().toISOString()}`,
    ""
  ];

  const summaryEntries = Object.entries(quizReview.summary || {});
  if (summaryEntries.length) {
    lines.push("## 응시 요약", "");
    for (const [label, value] of summaryEntries) {
      lines.push(`- **${label}**: ${value}`);
    }
    lines.push("");
  }

  for (const question of quizReview.questions) {
    lines.push(`## 문제 ${question.number}`);
    if (question.status) lines.push(`- **상태**: ${question.status}`);
    if (question.grade) lines.push(`- **점수**: ${question.grade}`);
    if (question.type) lines.push(`- **유형**: ${question.type}`);
    lines.push("");

    if (question.questionText) {
      lines.push("### 지문", "", question.questionText, "");
    }

    if (question.options?.length) {
      lines.push("### 선택지", "");
      for (const option of question.options) {
        const mark = option.selected ? "x" : " ";
        lines.push(`- [${mark}] ${option.text}`);
      }
      lines.push("");
    }

    if (question.selectedAnswers?.length) {
      lines.push("### 내 답", "", ...question.selectedAnswers.map((item) => `- ${item}`), "");
    }

    if (question.essayText) {
      lines.push("### 내 답 (서술형)", "", question.essayText, "");
    }

    if (question.rightAnswer) {
      lines.push("### 정답", "", question.rightAnswer, "");
    }

    if (question.feedback) {
      lines.push("### 피드백", "", question.feedback, "");
    }
  }

  return lines.join("\n").trim() + "\n";
}

async function exportDownloadPlan() {
  const { capturedRequests = [], lastDiagnostic = null } = await chrome.storage.local.get([
    "capturedRequests",
    "lastDiagnostic"
  ]);
  const videoUrls = unique(capturedRequests.filter((item) => item.kind === "video").map((item) => item.url));
  const subtitleUrls = unique(capturedRequests.filter((item) => item.kind === "subtitle").map((item) => item.url));
  const hlsUrls = videoUrls.filter((url) => url.includes(".m3u8"));
  const segmentUrls = videoUrls.filter((url) => /\.ts(?:$|\?)/i.test(url));
  const directVideoUrls = videoUrls.filter((url) => !url.includes(".m3u8") && !/\.ts(?:$|\?)/i.test(url));
  const koreanSubtitleUrls = subtitleUrls.filter((url) => /(?:ko-kr|\/ko\/|[-_]ko[-_.]|korean|hangul|kr)/i.test(url));

  const lines = [
    "# Eruri Download Plan",
    "",
    `- Exported: ${new Date().toISOString()}`,
    `- Page: ${lastDiagnostic?.url || ""}`,
    `- Title: ${lastDiagnostic?.title || ""}`,
    "",
    "## HLS Video",
    "",
    ...formatUrlList(hlsUrls),
    "",
    "## Direct Video",
    "",
    ...formatUrlList(directVideoUrls),
    "",
    "## Korean Subtitle",
    "",
    ...formatUrlList(koreanSubtitleUrls),
    "",
    "## Other Subtitles",
    "",
    ...formatUrlList(subtitleUrls.filter((url) => !koreanSubtitleUrls.includes(url))),
    "",
    "## Segment Samples",
    "",
    ...formatUrlList(segmentUrls.slice(0, 10)),
    "",
    "## ffmpeg Examples",
    "",
    ...hlsUrls.map((url, index) => {
      const filename = sanitizeFilename(`${lastDiagnostic?.title || `lecture-${index + 1}`}.mp4`);
      return `ffmpeg -headers \"Referer: https://eruri.kangwon.ac.kr/\" -i \"${url}\" -c copy \"${filename}\"`;
    })
  ];

  return downloadTextFile("eruri-collector/download-plan.md", lines.join("\n"), "text/markdown");
}

async function exportCourseMap() {
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const courseMap = lastDiagnostic?.courseMap;
  if (!courseMap) throw new Error("No course map found. Run page diagnostic on a course home page first.");

  const body = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      source: {
        url: lastDiagnostic.url,
        title: lastDiagnostic.title
      },
      courseMap
    },
    null,
    2
  );

  return downloadTextFile("eruri-collector/course-map.json", body, "application/json");
}

async function exportSelectedCoursePlan(payload) {
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const courseMap = lastDiagnostic?.courseMap;
  if (!courseMap) throw new Error("No course map found. Run page diagnostic on a course home page first.");

  const selectedUrls = new Set(payload?.activityUrls || []);
  const selectedActivities = courseMap.activities.filter((activity) => {
    return selectedUrls.size > 0 && selectedUrls.has(activity.url);
  }).map((activity) => enrichPlannedActivity(activity, lastDiagnostic.title));

  const selectedByWeek = groupActivitiesByWeek(selectedActivities);
  const body = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      source: {
        url: lastDiagnostic.url,
        title: lastDiagnostic.title
      },
      selection: {
        activityUrls: Array.from(selectedUrls)
      },
      summary: {
        total: selectedActivities.length,
        vods: selectedActivities.filter((item) => item.type === "vod").length,
        materials: selectedActivities.filter((item) => item.type === "material" || item.type === "file").length
      },
      weeks: selectedByWeek,
      activities: selectedActivities
    },
    null,
    2
  );

  return downloadTextFile("eruri-collector/selected-download-plan.json", body, "application/json");
}

async function startSelectedDownloads(payload) {
  const { runState = null } = await chrome.storage.local.get("runState");
  if (runState?.status === "running") {
    throw new Error("이미 다운로드가 실행 중입니다.");
  }

  runSelectedDownloads(payload).catch(async (error) => {
    if (isDownloadCancelledError(error)) return;

    await chrome.storage.local.set({
      runState: {
        status: "failed",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        total: 0,
        done: 0,
        failed: 1,
        current: "",
        error: error.message,
        results: []
      }
    });
    resetActiveRun();
  });
  return { started: true };
}

async function cancelActiveDownloadRun() {
  const { runState = null } = await chrome.storage.local.get("runState");
  if (!runState || runState.status !== "running") {
    throw new Error("취소할 다운로드가 없습니다.");
  }

  activeRun.cancelled = true;

  if (activeRun.nativePort) {
    try {
      activeRun.nativePort.disconnect();
    } catch {
      /* ignore */
    }
    activeRun.nativePort = null;
  }

  for (const tabId of [...activeRun.tabIds]) {
    await chrome.tabs.remove(tabId).catch(() => null);
    untrackRunTab(tabId);
  }

  const cancelledAt = new Date().toISOString();
  await chrome.storage.local.set({
    runState: {
      ...runState,
      status: "cancelled",
      current: "",
      progress: {
        label: "취소됨",
        percent: runState.progress?.percent || 0,
        indeterminate: false,
        updatedAt: cancelledAt
      },
      finishedAt: cancelledAt,
      updatedAt: cancelledAt
    }
  });

  return { cancelled: true };
}

async function runSelectedDownloads(payload) {
  resetActiveRun();
  const plan = await buildSelectedPlan(payload);
  const state = {
    status: "running",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    total: plan.activities.length,
    done: 0,
    failed: 0,
    current: "",
    progress: null,
    updatedAt: new Date().toISOString(),
    results: []
  };
  await chrome.storage.local.set({ runState: state });

  for (const activity of plan.activities) {
    try {
      assertNotCancelled();
      state.current = activity.title;
      state.updatedAt = new Date().toISOString();
      await updateActivityProgress(activity, { label: "작업 준비 중", percent: 0, indeterminate: true });
      try {
        const result =
          activity.type === "vod"
            ? await collectVod(activity)
            : activity.type === "assign"
              ? await downloadAssign(activity)
              : activity.type === "quiz"
                ? await downloadQuiz(activity)
                : await downloadMaterial(activity);
        state.results.push(result);
        state.done += 1;
        state.updatedAt = new Date().toISOString();
        state.progress = { percent: 100, label: "완료", updatedAt: state.updatedAt };
      } catch (error) {
        if (isDownloadCancelledError(error)) throw error;

        state.failed += 1;
        state.updatedAt = new Date().toISOString();
        state.progress = { percent: 0, label: "실패", updatedAt: state.updatedAt };
        state.results.push({
          activity,
          ok: false,
          error: error.message,
          finishedAt: new Date().toISOString()
        });
      }
      await chrome.storage.local.set({ runState: state });
      await cancellableSleep(700);
    } catch (error) {
      if (!isDownloadCancelledError(error)) throw error;

      state.status = "cancelled";
      state.current = "";
      state.progress = {
        label: "취소됨",
        percent: state.progress?.percent || 0,
        indeterminate: false,
        updatedAt: new Date().toISOString()
      };
      state.finishedAt = new Date().toISOString();
      state.updatedAt = state.finishedAt;
      await chrome.storage.local.set({ runState: state });
      break;
    }
  }

  if (state.status === "running") {
    state.status = "finished";
    state.current = "";
    state.progress = null;
    state.finishedAt = new Date().toISOString();
    state.updatedAt = state.finishedAt;
    await chrome.storage.local.set({ runState: state });
  }

  resetActiveRun();
  return state;
}

async function buildSelectedPlan(payload) {
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const courseMap = lastDiagnostic?.courseMap;
  if (!courseMap) throw new Error("No course map found. Run page diagnostic on a course home page first.");

  const selectionWeekByUrl = new Map();
  for (const entry of payload?.selections || []) {
    if (!entry?.url) continue;
    const week = Number(entry.week);
    selectionWeekByUrl.set(
      normalizeActivityUrl(entry.url),
      Number.isFinite(week) && week > 0 ? week : null
    );
  }

  const selectedUrls = new Set(
    (payload?.selections?.length ? payload.selections.map((entry) => entry.url) : payload?.activityUrls || [])
      .map(normalizeActivityUrl)
  );

  const activities = courseMap.activities
    .filter((activity) => selectedUrls.has(normalizeActivityUrl(activity.url)))
    .map((activity) => {
      const selectedWeek = selectionWeekByUrl.get(normalizeActivityUrl(activity.url));
      return enrichPlannedActivity(
        { ...activity, week: activity.week || selectedWeek || null },
        lastDiagnostic.title
      );
    });

  if (!activities.length) throw new Error("No selected activities found.");

  return {
    source: {
      url: lastDiagnostic.url,
      title: lastDiagnostic.title
    },
    activities
  };
}

async function downloadAssign(activity) {
  assertNotCancelled();
  await updateActivityProgress(activity, { label: "과제 페이지 여는 중", percent: 20, indeterminate: true });

  let tab = null;
  try {
    tab = await chrome.tabs.create({ url: normalizeDownloadUrl(activity.url), active: false });
    trackRunTab(tab.id);
    await waitForTabComplete(tab.id);

    await updateActivityProgress(activity, { label: "과제 정보 수집 중", percent: 50, indeterminate: true });
    const diagnostic = await loadTabDiagnostic(tab.id);
    const assignPage = diagnostic?.assignPage;

    if (!assignPage) {
      throw new Error("과제 설명 또는 제출 파일을 찾지 못했습니다.");
    }

    if (activity.week && !assignPage.weekLabel) {
      assignPage.weekLabel = `${String(activity.week).padStart(2, "0")}주차`;
    }

    await updateActivityProgress(activity, { label: "과제 저장 중", percent: 80, indeterminate: false });
    const saved = await saveAssignArtifacts(assignPage, diagnostic, activity.week, activity.courseName);

    return {
      activity,
      ok: true,
      kind: "assign",
      basePath: saved.basePath,
      files: saved.results,
      finishedAt: new Date().toISOString()
    };
  } finally {
    if (tab?.id) {
      await chrome.tabs.remove(tab.id).catch(() => null);
      untrackRunTab(tab.id);
    }
  }
}

async function downloadQuiz(activity) {
  assertNotCancelled();
  await updateActivityProgress(activity, { label: "시험 페이지 여는 중", percent: 20, indeterminate: true });

  let tab = null;
  try {
    const startUrl = normalizeDownloadUrl(activity.url);
    tab = await chrome.tabs.create({ url: startUrl, active: false });
    trackRunTab(tab.id);
    await waitForTabComplete(tab.id);

    let reviewUrl = "";
    if (/\/mod\/quiz\/review\.php/i.test(startUrl)) {
      reviewUrl = startUrl;
    } else {
      reviewUrl = await readQuizReviewUrlFromTab(tab.id) || findQuizReviewLink(await loadTabDiagnostic(tab.id));
    }

    if (!reviewUrl) {
      throw new Error("응시 검토 페이지를 찾지 못했습니다. 시험 응시 후 다시 시도하세요.");
    }

    reviewUrl = normalizeDownloadUrl(reviewUrl);
    const tabInfo = await chrome.tabs.get(tab.id);
    if (!tabInfo.url?.includes("/mod/quiz/review.php")) {
      await updateActivityProgress(activity, { label: "응시 검토 페이지 여는 중", percent: 45, indeterminate: true });
      await chrome.tabs.update(tab.id, { url: reviewUrl });
      await waitForTabComplete(tab.id);
    }

    await waitForQuizReviewDom(tab.id);
    const quizReview = await readQuizReviewFromTab(tab.id);
    if (!quizReview?.questions?.length) {
      throw new Error("시험 문항을 추출하지 못했습니다. 응시 검토 페이지인지 확인하세요.");
    }

    await updateActivityProgress(activity, { label: "시험 답안 저장 중", percent: 80, indeterminate: false });
    const diagnostic = await loadTabDiagnostic(tab.id);
    const markdown = buildQuizReviewMarkdown(quizReview, diagnostic);
    const filename = await buildQuizReviewExportPath(quizReview, diagnostic, activity.week, activity.courseName);
    const saved = await saveTextToDownloads(filename, markdown);

    return {
      activity,
      ok: true,
      kind: "quiz",
      output: saved.output,
      filename,
      finishedAt: new Date().toISOString()
    };
  } finally {
    if (tab?.id) {
      await chrome.tabs.remove(tab.id).catch(() => null);
      untrackRunTab(tab.id);
    }
  }
}

async function readQuizReviewUrlFromTab(tabId) {
  await ensureDiagnosticContentScript(tabId);
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => globalThis.__eruriCollectQuizPageContext?.() || null
  });
  return normalizeDownloadUrl(results[0]?.result?.reviewUrl || "");
}

async function readQuizReviewFromTab(tabId) {
  await ensureDiagnosticContentScript(tabId);
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => globalThis.__eruriCollectQuizReview?.() || null
  });
  return results[0]?.result || null;
}

async function waitForQuizReviewDom(tabId, maxMs = 20000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < maxMs) {
    assertNotCancelled();
    await ensureDiagnosticContentScript(tabId);
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => document.querySelectorAll(".que").length
    });
    if ((results[0]?.result || 0) > 0) return;
    await sleep(500);
  }

  throw new Error("시험 문항 로딩 시간이 초과되었습니다.");
}

async function loadTabDiagnostic(tabId) {
  await ensureDiagnosticContentScript(tabId);
  const response = await sendTabMessage(tabId, { type: "RUN_PAGE_DIAGNOSTIC" });
  return unwrapDiagnosticResult(response);
}

function unwrapDiagnosticResult(response) {
  let value = response?.result ?? response;
  while (value?.ok && value?.result) {
    value = value.result;
  }
  return value;
}

function findQuizReviewLink(diagnostic) {
  const links = [
    ...(diagnostic?.links || []),
    ...(diagnostic?.courseMap?.activities || []).map((item) => ({ url: item.url, label: item.title }))
  ];

  for (const link of links) {
    const url = normalizeDownloadUrl(link.url || "");
    if (/\/mod\/quiz\/review\.php\?attempt=\d+/i.test(url)) {
      return url;
    }
  }

  return "";
}

function normalizeActivityUrl(url) {
  return normalizeDownloadUrl(url);
}

async function downloadMaterial(activity) {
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

async function downloadUbfileMaterial(activity) {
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

async function snapshotTabUrls() {
  const tabs = await chrome.tabs.query({});
  return new Map(tabs.map((tab) => [tab.id, tab.url || ""]));
}

async function triggerUbfileOpenInTab(tabId, options = {}) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return null;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: async (payload) => globalThis.__eruriOpenUbfileViewer?.(payload) || null,
    args: [options]
  });

  return results.map((entry) => entry.result).find((item) => item?.ok) || null;
}

async function ensureCsmsdocViewerTab(tabId, activity) {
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

async function waitForCsmsdocTab(beforeTabs, preferredTabId, maxMs = 15000) {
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

async function waitForCsmsdocViewer(tabId, maxMs = 8000) {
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

async function readCsmsdocDownloadContextFromTab(tabId) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return null;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: () => globalThis.__eruriReadCsmsdocDownloadContext?.() || null
  });

  return results.map((entry) => entry.result).find(Boolean) || null;
}

async function triggerCsmsdocDownloadInTab(tabId, options = {}) {
  if (!(await ensureDiagnosticContentScript(tabId, { optional: true }))) return null;
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: async (payload) => globalThis.__eruriTriggerCsmsdocDownload?.(payload) || null,
    args: [options]
  });

  return results.map((entry) => entry.result).find((item) => item?.ok) || null;
}

async function downloadViaCsmsdocButton(tabId, activity) {
  await waitForCsmsdocDownloadReadyInTab(tabId, 8000);
  const context = await readCsmsdocDownloadContextFromTab(tabId);
  const originalFilename = context?.originalFilename || "";
  const folderPath = await buildMaterialFolderPath(activity);
  return downloadViaCsmsdocButtonClick(tabId, activity, folderPath, originalFilename);
}

async function downloadViaCsmsdocButtonClick(tabId, activity, folderPath, originalFilename) {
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

async function waitForDownloadComplete(downloadId, maxMs = 120000) {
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

async function readMaterialDownloadFromTab(tabId) {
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

async function resolveMaterialDownloadFromTab(tabId) {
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

function mergeMaterialDownloadInfo(base, incoming) {
  if (!incoming) return base;
  if (!base) return incoming;

  const candidates = new Map();
  for (const item of [...(base.downloadCandidates || []), ...(incoming.downloadCandidates || [])]) {
    if (!item?.url) continue;
    candidates.set(normalizeDownloadUrl(item.url), item);
  }
  if (incoming.downloadUrl) candidates.set(normalizeDownloadUrl(incoming.downloadUrl), { url: incoming.downloadUrl, source: "merged" });
  if (base.downloadUrl) candidates.set(normalizeDownloadUrl(base.downloadUrl), { url: base.downloadUrl, source: "merged" });

  const downloadCandidates = Array.from(candidates.values());
  return {
    ...base,
    ...incoming,
    downloadCandidates,
    downloadUrl: downloadCandidates[0]?.url || incoming.downloadUrl || base.downloadUrl
  };
}

async function pickWorkingMaterialDownloadUrl(candidates) {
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

async function isLikelyBinaryDownload(url) {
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

function isBinaryResponse(response, options = {}) {
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("text/html")) return false;

  const disposition = response.headers.get("content-disposition") || "";
  if (/attachment|filename=/i.test(disposition)) return true;

  if (/pdf|octet-stream|powerpoint|presentation|word|spreadsheet|zip|hwp/.test(contentType)) {
    return true;
  }

  if (!options.checkPdfMagic) return false;

  return response.headers.get("content-range") != null || contentType.includes("application/pdf");
}

async function buildMaterialFilename(activity, options = {}) {
  return buildMaterialDownloadPath(activity, { url: activity.url, ...options });
}

async function inferMaterialExtension(url) {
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

function filenameFromDisposition(disposition) {
  const utfMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const asciiMatch = disposition.match(/filename="?([^";]+)"?/i);
  const raw = (utfMatch?.[1] || asciiMatch?.[1] || "").trim();
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function extensionFromDisposition(disposition) {
  const filename = filenameFromDisposition(disposition);
  return filename.match(/\.[A-Za-z0-9]{2,8}$/)?.[0] || "";
}

function extensionFromContentType(contentType) {
  const normalized = contentType.split(";")[0].trim().toLowerCase();
  const map = {
    "application/pdf": ".pdf",
    "application/vnd.ms-powerpoint": ".ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/zip": ".zip"
  };
  return map[normalized] || "";
}

async function collectVod(activity) {
  let tab = null;
  try {
    assertNotCancelled();
    await updateActivityProgress(activity, { label: "강의 페이지 여는 중", percent: PROGRESS_STAGE.TAB_OPEN, indeterminate: true });
    tab = await chrome.tabs.create({ url: activity.url, active: false });
    trackRunTab(tab.id);
    await rememberWatchedTab(tab.id);

    assertNotCancelled();
    await updateActivityProgress(activity, { label: "페이지 로딩 중", percent: PROGRESS_STAGE.PAGE_LOAD, indeterminate: true });
    await waitForTabComplete(tab.id);

    const capture = await waitForStreamCapture(tab.id, activity);
    assertNotCancelled();
    const hlsUrl = capture.hlsUrl;
    const koSubtitleUrl = capture.koSubtitleUrl;
    const tabRequests = capture.tabRequests;

    await updateActivityProgress(activity, { label: "페이지 정보 수집 중", percent: PROGRESS_STAGE.CAPTURE_MAX, indeterminate: true });
    const diagnosticResponse = await sendTabMessage(tab.id, { type: "RUN_PAGE_DIAGNOSTIC" });
    const diagnostic = diagnosticResponse?.result || diagnosticResponse;
    const transcriptText = buildTranscriptText(diagnostic?.transcripts || []);

    const downloads = [];
    let videoDownload = null;
    if (koSubtitleUrl) {
      if (hlsUrl) {
        videoDownload = await downloadHlsWithNativeHelper(activity, hlsUrl, koSubtitleUrl);
      }

      await updateActivityProgress(activity, { label: "자막 저장 중", percent: PROGRESS_STAGE.SUBTITLE_SAVE, indeterminate: false });
      const subtitleText = await fetchText(koSubtitleUrl);
      downloads.push(await writeTextWithNativeHelper(`${activity.targetBasePath}.ko.vtt`, subtitleText));

      const subtitleMarkdown = buildSubtitleMarkdown(subtitleText, koSubtitleUrl, activity);
      downloads.push(await writeTextWithNativeHelper(
        `${getMaterialFolderPath(activity)}/${sanitizePathPart(activity.title)}.subtitle.md`,
        subtitleMarkdown
      ));
    } else if (hlsUrl) {
      videoDownload = await downloadHlsWithNativeHelper(activity, hlsUrl, "");
    }

    if (transcriptText) {
      downloads.push(await writeTextWithNativeHelper(`${activity.targetBasePath}.transcript.md`, transcriptText));
    }

    await updateActivityProgress(activity, { label: "메타데이터 저장 중", percent: PROGRESS_STAGE.META_SAVE, indeterminate: false });
    const metadata = {
      activity,
      hlsUrl,
      koSubtitleUrl,
      videoDownload,
      transcriptFound: Boolean(transcriptText),
      subtitleFound: Boolean(koSubtitleUrl),
      videoOnly: !koSubtitleUrl,
      capturedRequests: tabRequests,
      diagnostic
    };
    downloads.push(await writeTextWithNativeHelper(`${activity.targetBasePath}.metadata.json`, JSON.stringify(metadata, null, 2)));

    if (!hlsUrl) throw new Error("HLS m3u8 URL was not captured.");
    if (!videoDownload) throw new Error("Video download did not complete.");

    return {
      activity,
      ok: true,
      kind: "vod",
      hlsUrl,
      koSubtitleUrl,
      videoDownload,
      transcriptFound: Boolean(transcriptText),
      subtitleFound: Boolean(koSubtitleUrl),
      videoOnly: !koSubtitleUrl,
      downloads,
      finishedAt: new Date().toISOString()
    };
  } finally {
    if (tab?.id) {
      untrackRunTab(tab.id);
      await chrome.tabs.remove(tab.id).catch(() => null);
    }
  }
}

async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Text fetch failed: ${response.status}`);
  return response.text();
}

function buildSubtitleMarkdown(text, url, activity) {
  const cues = parseVtt(text);
  const lines = [
    `# ${activity.title}`,
    "",
    `- 강의 URL: ${activity.url}`,
    `- 자막 URL: ${url}`,
    "",
    "## 자막",
    "",
    ...cues.map((cue) => `${cue.start} ${cue.text}`)
  ];
  return lines.join("\n");
}

function parseVtt(text) {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    if (!lines.length || lines[0] === "WEBVTT") continue;

    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;

    const timing = lines[timingIndex];
    const [start = "", end = ""] = timing.split("-->").map((part) => part.trim().split(/\s+/)[0]);
    const cueText = lines
      .slice(timingIndex + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();

    if (cueText) cues.push({ start, end, text: cueText });
  }

  return cues;
}

function getMaterialFolderPath(activity) {
  const parts = activity.targetFolder.split("/");
  parts[parts.length - 1] = "학습자료";
  return parts.join("/");
}

async function downloadHlsWithNativeHelper(activity, hlsUrl, subtitleUrl) {
  assertNotCancelled();
  const outputPath = `${activity.targetBasePath}.mp4`;
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    activeRun.nativePort = port;
    let settled = false;

    const finish = (callback) => {
      if (settled) return;
      settled = true;
      activeRun.nativePort = null;
      try {
        port.disconnect();
      } catch {
        /* ignore */
      }
      callback();
    };

    port.onMessage.addListener(async (message) => {
      if (isDownloadCancelled()) {
        finish(() => reject(new DownloadCancelledError()));
        return;
      }

      if (message?.type === "progress") {
        await updateRunProgress(activity, message);
        return;
      }

      if (message?.ok) {
        finish(() => resolve(message));
        return;
      }

      finish(() => reject(new Error(message?.error || "Native HLS download failed.")));
    });

    port.onDisconnect.addListener(() => {
      if (settled) return;
      finish(() => {
        if (isDownloadCancelled()) {
          reject(new DownloadCancelledError());
          return;
        }
        reject(new Error(chrome.runtime.lastError?.message || "Native host disconnected."));
      });
    });

    port.postMessage({
      type: "DOWNLOAD_HLS",
      url: hlsUrl,
      subtitleUrl,
      outputPath,
      durationSeconds: parseDurationSeconds(activity.duration),
      headers: {
        Referer: "https://eruri.kangwon.ac.kr/"
      }
    });
  });
}

function parseDurationSeconds(duration) {
  const parts = String(duration || "").split(":").map(Number);
  if (parts.length === 2 && parts.every(Number.isFinite)) return parts[0] * 60 + parts[1];
  if (parts.length === 3 && parts.every(Number.isFinite)) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

async function updateActivityProgress(activity, { label, percent, indeterminate = false, stage = "", seconds = 0, speed = "" }) {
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

async function updateRunProgress(activity, progress) {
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

function mapFfmpegPercent(localPercent) {
  const clamped = Math.max(0, Math.min(100, localPercent));
  return PROGRESS_STAGE.FFMPEG_MIN + (clamped / 100) * (PROGRESS_STAGE.FFMPEG_MAX - PROGRESS_STAGE.FFMPEG_MIN);
}

const VOD_LOAD_SETTLE_MS = 2000;
const VOD_POST_PLAY_CHECK_MS = 1000;
const VOD_SUBTITLE_GRACE_MS = 4000;
const VOD_AUTOPLAY_TIMEOUT_MS = 2500;

async function waitForStreamCapture(tabId, activity, maxMs = 45000) {
  const startedAt = Date.now();
  let latest = { hlsUrl: "", koSubtitleUrl: "", tabRequests: [] };
  let shouldReload = false;
  let attempt = 0;

  while (Date.now() - startedAt < maxMs) {
    assertNotCancelled();
    attempt += 1;

    if (shouldReload) {
      await reloadVodTab(tabId, activity);
    }

    latest = await attemptStreamCapture(tabId, activity, shouldReload, attempt);
    if (isCaptureReady(latest)) {
      if (!latest.koSubtitleUrl) {
        latest = await waitForOptionalSubtitle(tabId, activity, latest);
      }

      await updateActivityProgress(activity, {
        label: latest.koSubtitleUrl ? "스트림 URL 확인됨" : "영상만 다운로드 (자막 없음)",
        percent: PROGRESS_STAGE.CAPTURE_MAX,
        indeterminate: false
      });
      return latest;
    }

    shouldReload = true;
  }

  if (latest.hlsUrl) {
    if (!latest.koSubtitleUrl) {
      latest = await waitForOptionalSubtitle(tabId, activity, latest);
    }
    return latest;
  }

  return latest;
}

async function waitForOptionalSubtitle(tabId, activity, latest) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < VOD_SUBTITLE_GRACE_MS) {
    assertNotCancelled();
    const current = await readCapturedStreamUrls(tabId);
    if (current.koSubtitleUrl) {
      return {
        ...latest,
        hlsUrl: current.hlsUrl || latest.hlsUrl,
        koSubtitleUrl: current.koSubtitleUrl,
        tabRequests: current.tabRequests
      };
    }

    await updateActivityProgress(activity, {
      label: "자막 확인 중",
      percent: PROGRESS_STAGE.CAPTURE_MIN,
      indeterminate: true
    });
    await cancellableSleep(300);
  }

  return latest;
}

async function attemptStreamCapture(tabId, activity, afterReload, attempt) {
  await updateActivityProgress(activity, {
    label: afterReload ? "페이지 새로고침 후 재생" : "영상 재생 대기",
    percent: PROGRESS_STAGE.AUTOPLAY,
    indeterminate: true
  });

  await waitWithProgress(activity, VOD_LOAD_SETTLE_MS, afterReload ? "새로고침 후 대기" : "플레이어 준비");

  await updateActivityProgress(activity, {
    label: "영상 재생 시도",
    percent: PROGRESS_STAGE.AUTOPLAY + 1,
    indeterminate: true
  });
  await requestAutoplay(tabId);

  const pollStartedAt = Date.now();
  while (Date.now() - pollStartedAt < VOD_POST_PLAY_CHECK_MS) {
    assertNotCancelled();
    const latest = await readCapturedStreamUrls(tabId);
    if (isCaptureReady(latest)) return latest;

    await updateActivityProgress(activity, {
      label: `스트림 URL 확인 중 (${attempt}회)`,
      percent: PROGRESS_STAGE.CAPTURE_MIN,
      indeterminate: true
    });
    await cancellableSleep(200);
  }

  return readCapturedStreamUrls(tabId);
}

async function waitWithProgress(activity, totalMs, phaseLabel) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < totalMs) {
    assertNotCancelled();
    const elapsed = Date.now() - startedAt;
    await updateActivityProgress(activity, {
      label: `${phaseLabel} (${Math.ceil(elapsed / 1000)}초)`,
      percent: PROGRESS_STAGE.AUTOPLAY,
      indeterminate: true
    });
    await cancellableSleep(Math.min(500, totalMs - elapsed));
  }
}

function isCaptureReady(latest) {
  return Boolean(latest.hlsUrl);
}

async function reloadVodTab(tabId, activity) {
  await updateActivityProgress(activity, {
    label: "페이지 새로고침 중",
    percent: PROGRESS_STAGE.AUTOPLAY,
    indeterminate: true
  });
  await clearCapturedRequestsForTab(tabId);
  await chrome.tabs.reload(tabId);
  await waitForTabComplete(tabId);
}

async function clearCapturedRequestsForTab(tabId) {
  const { capturedRequests = [] } = await chrome.storage.local.get("capturedRequests");
  await chrome.storage.local.set({
    capturedRequests: capturedRequests.filter((item) => item.tabId !== tabId)
  });
}

async function readCapturedStreamUrls(tabId) {
  const { capturedRequests = [] } = await chrome.storage.local.get("capturedRequests");
  const tabRequests = capturedRequests.filter((item) => item.tabId === tabId);
  return {
    hlsUrl: tabRequests.find((item) => item.kind === "video" && item.url.includes(".m3u8"))?.url || "",
    koSubtitleUrl: tabRequests.find((item) => item.kind === "subtitle" && isKoreanSubtitleUrl(item.url))?.url || "",
    tabRequests
  };
}

async function saveTextToDownloads(relativePath, text) {
  return writeTextWithNativeHelper(relativePath, text);
}

async function writeTextWithNativeHelper(outputPath, text) {
  const response = await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, {
    type: "WRITE_TEXT",
    outputPath,
    text
  });

  if (!response?.ok) {
    throw new Error(response?.error || "Native text write failed.");
  }
  return response;
}

async function waitForTabComplete(tabId, maxMs = 15000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < maxMs) {
    assertNotCancelled();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return;
    if (tab.status === "complete") return;
    await cancellableSleep(250);
  }
}

async function sendTabMessage(tabId, message) {
  await ensureDiagnosticContentScript(tabId);
  const response = await chrome.tabs.sendMessage(tabId, message);
  if (!response?.ok) throw new Error(response?.error || "Tab message failed.");
  return response;
}

async function runPageDiagnosticForTab(tabId) {
  if (typeof tabId !== "number") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id;
  }
  if (typeof tabId !== "number" || tabId < 0) {
    throw new Error("활성 탭을 찾을 수 없습니다.");
  }

  const tab = await chrome.tabs.get(tabId);
  if (!tab.url?.startsWith("https://eruri.kangwon.ac.kr/")) {
    throw new Error("Eruri 강의 페이지에서 실행하세요.");
  }

  if (tab.status !== "complete") {
    await waitForTabComplete(tabId);
  }

  const response = await sendTabMessage(tabId, { type: "RUN_PAGE_DIAGNOSTIC" });
  return unwrapDiagnosticResult(response);
}

async function requestAutoplay(tabId) {
  await ensureDiagnosticContentScript(tabId);

  try {
    const results = await Promise.race([
      chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: async () => {
          if (typeof globalThis.__eruriTryAutoplay !== "function") {
            return { played: false, reason: "autoplay helper missing" };
          }
          return globalThis.__eruriTryAutoplay();
        }
      }),
      sleep(VOD_AUTOPLAY_TIMEOUT_MS).then(() => null)
    ]);

    if (!results) {
      return { played: false, reason: "Autoplay timed out." };
    }

    const outcomes = results.map((item) => item.result).filter(Boolean);
    return (
      outcomes.find((item) => item.played) ||
      outcomes.find((item) => item.reason && !item.reason.includes("No media element")) ||
      outcomes[0] ||
      { played: false, reason: "No frame responded." }
    );
  } catch {
    return { played: false, reason: "Autoplay injection failed." };
  }
}

async function injectDiagnosticContentScript(tabId) {
  for (const target of [{ tabId }, { tabId, allFrames: true }]) {
    try {
      await chrome.scripting.executeScript({
        target,
        files: ["src/content/diagnostic.js"]
      });
      return true;
    } catch (error) {
      if (!isTransientScriptTargetError(error)) throw error;
    }
  }

  return false;
}

async function ensureDiagnosticContentScript(tabId, options = {}) {
  const optional = options.optional === true;
  if (!(await getTabSafe(tabId))) {
    if (optional) return false;
    throw new Error("학습자료 탭을 찾지 못했습니다.");
  }

  if (await pingContentScript(tabId)) return true;

  try {
    const injected = await injectDiagnosticContentScript(tabId);
    if (!injected && !optional) {
      throw new Error("페이지 스크립트 주입에 실패했습니다. 페이지를 새로고침한 뒤 다시 시도하세요.");
    }
  } catch (error) {
    if (optional && isTransientScriptTargetError(error)) return false;
    throw error;
  }

  const loaded = await pingContentScript(tabId);
  if (!loaded) {
    if (optional) return false;
    throw new Error("페이지 스크립트 주입에 실패했습니다. 페이지를 새로고침한 뒤 다시 시도하세요.");
  }
  return true;
}

async function pingContentScript(tabId) {
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: () => Boolean(globalThis.__eruriDiagnosticLoaded)
  });
  return results.some((item) => item.result);
}

function buildTranscriptText(transcripts) {
  const lines = transcripts
    .map((item) => item.text)
    .filter(Boolean);
  if (!lines.length) return "";
  return ["# Transcript", "", ...lines].join("\n\n");
}

async function exportRunReport(state, filename) {
  const body = JSON.stringify(state, null, 2);
  return downloadTextFile(filename, body, "application/json");
}

function enrichPlannedActivity(activity, courseTitle) {
  const courseName = sanitizePathPart(extractCourseName(courseTitle));
  const week = activity.week || inferWeekFromActivityTitle(activity.title);
  const weekFolder = week ? `${String(week).padStart(2, "0")}주차` : "미분류";
  const typeFolder =
    activity.type === "vod"
      ? "동영상"
      : activity.type === "quiz"
        ? "시험"
        : activity.type === "assign" || activity.type === "assign-submission"
          ? "과제"
          : "학습자료";
  const title = sanitizePathPart(stripMaterialTitleSuffix(activity.title || activity.id || "untitled"));
  const planned = {
    ...activity,
    week,
    courseName,
    targetFolder: `${courseName}/${weekFolder}/${typeFolder}`,
    targetBasePath: `${courseName}/${weekFolder}/${typeFolder}/${title}`
  };

  if (activity.type === "vod") {
    planned.requiredDownloads = ["video"];
    planned.subtitlePolicy = "Save Korean subtitle and transcript when available; otherwise download video only.";
  }

  return planned;
}

function extractCourseName(title) {
  let name = (title || "강의")
    .replace(/^강좌:\s*/, "")
    .replace(/\s*\|\s*강원대학교LXP\s*$/, "")
    .trim();

  const colonIndex = name.indexOf(":");
  if (colonIndex >= 0) {
    name = name.slice(0, colonIndex).trim();
  }

  return name || "강의";
}

function sanitizePathPart(value) {
  return String(value)
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "untitled";
}

function classifyResource(rawUrl) {
  const url = rawUrl.toLowerCase();
  if (VIDEO_EXTENSIONS.some((ext) => url.includes(ext))) return "video";
  if (SUBTITLE_EXTENSIONS.some((ext) => url.includes(ext))) return "subtitle";
  if (isTranscriptUrl(url)) {
    return "transcript";
  }
  return null;
}

function isKoreanSubtitleUrl(url) {
  return /(?:ko-kr|\/ko\/|[-_]ko[-_.]|korean|hangul|kr)/i.test(url);
}

function isTranscriptUrl(url) {
  if (/\/lib\/javascript\.php\//.test(url) || /jquery|requirejs|javascript-static|adguard/i.test(url)) {
    return false;
  }
  return TRANSCRIPT_HINTS.some((hint) => url.includes(encodeURIComponent(hint)) || url.includes(hint));
}

async function shouldCaptureRequest(details) {
  const { watchedTabIds = [] } = await chrome.storage.local.get("watchedTabIds");
  if (watchedTabIds.includes(details.tabId)) return true;
  return isEruriRelated(details);
}

async function rememberWatchedTab(tabId) {
  if (typeof tabId !== "number" || tabId < 0) return;
  const { watchedTabIds = [] } = await chrome.storage.local.get("watchedTabIds");
  const next = [tabId, ...watchedTabIds.filter((id) => id !== tabId)].slice(0, 20);
  await chrome.storage.local.set({ watchedTabIds: next });
}

function isEruriRelated(details) {
  const candidates = [details.initiator, details.documentUrl, details.frameUrl].filter(Boolean);
  return candidates.some((value) => {
    try {
      return new URL(value).hostname === "eruri.kangwon.ac.kr";
    } catch {
      return false;
    }
  });
}

function buildDownloadFilename(rawUrl, preferredName) {
  const url = new URL(rawUrl);
  const leaf = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "download");
  const base = sanitizeFilename(preferredName || leaf);
  return `eruri-collector/downloads/${base}`;
}

function sanitizeFilename(value) {
  return value.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 180) || "download";
}

function unique(values) {
  return Array.from(new Set(values.filter(Boolean)));
}

function formatUrlList(urls) {
  if (!urls.length) return ["- 없음"];
  return urls.map((url) => `- ${url}`);
}

function groupActivitiesByWeek(activities) {
  const byWeek = new Map();
  for (const activity of activities) {
    const key = activity.week || 0;
    if (!byWeek.has(key)) {
      byWeek.set(key, {
        week: activity.week,
        title: activity.week ? `${String(activity.week).padStart(2, "0")}주차` : "미분류",
        activities: []
      });
    }
    byWeek.get(key).activities.push(activity);
  }
  return Array.from(byWeek.values()).sort((a, b) => (a.week || 999) - (b.week || 999));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resetActiveRun() {
  activeRun.cancelled = false;
  activeRun.tabIds.clear();
  activeRun.nativePort = null;
  activeRun.pendingMaterialDownload = null;
  explicitDownloadFilenameQueue.length = 0;
  disarmMaterialDownloadSession(materialDownloadListenerBridge.session);
}

function isDownloadCancelled() {
  return activeRun.cancelled;
}

function isDownloadCancelledError(error) {
  return error instanceof DownloadCancelledError || error?.name === "DownloadCancelledError";
}

function assertNotCancelled() {
  if (activeRun.cancelled) throw new DownloadCancelledError();
}

function trackRunTab(tabId) {
  if (typeof tabId === "number" && tabId >= 0) activeRun.tabIds.add(tabId);
}

function untrackRunTab(tabId) {
  activeRun.tabIds.delete(tabId);
}

async function cancellableSleep(ms) {
  const step = 200;
  let remaining = ms;
  while (remaining > 0) {
    assertNotCancelled();
    const chunk = Math.min(step, remaining);
    await sleep(chunk);
    remaining -= chunk;
  }
}

function downloadTextFile(filename, body, mimeType, saveAs = true) {
  disarmMaterialDownloadInterceptState();
  const dataUrl = `data:${mimeType};charset=utf-8,${encodeURIComponent(body)}`;
  return chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs,
    conflictAction: "uniquify"
  });
}
