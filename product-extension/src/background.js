import { classifyResource } from "./background/lib/classify.js";
import { exportAssign } from "./background/assign.js";
import { downloadUrl } from "./background/downloads.js";
import {
  exportJson,
  exportTranscripts,
  exportDownloadPlan,
  exportCourseMap,
  exportSelectedCoursePlan
} from "./background/exports.js";
import { exportQuizReview } from "./background/quiz.js";
import { startSelectedDownloads, cancelActiveDownloadRun } from "./background/run.js";
import {
  updateCapturedRequests,
  recoverInterruptedRun,
  getState,
  saveDiagnostic,
  shouldCaptureRequest
} from "./background/state.js";
import { runPageDiagnosticForTab, scanCourseFromTab } from "./background/tabs.js";
import { openSavedFolder } from "./background/saved.js";

// A run lives only in this service worker's memory. If the worker restarts while
// storage still says "running", that run is gone and would block new runs forever.
const startupRecovery = recoverInterruptedRun().catch(() => null);

chrome.runtime.onInstalled.addListener(async () => {
  await updateCapturedRequests(() => []);
  await chrome.storage.local.set({
    lastDiagnostic: null,
    pageDiagnostic: null,
    watchedTabIds: [],
    runState: null
  });
});

chrome.webRequest.onCompleted.addListener(
  async (details) => {
    if (details.tabId < 0 || !details.url) return;

    const kind = classifyResource(details.url);
    if (!kind || kind === "segment") return;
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

    await updateCapturedRequests((capturedRequests) => {
      const deduped = capturedRequests.filter((item) => item.url !== record.url);
      deduped.unshift(record);
      return deduped.slice(0, 500);
    });
  },
  { urls: ["https://*/*", "http://*/*"] }
);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  startupRecovery
    .then(() => handleMessage(message, sender))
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
      await updateCapturedRequests(() => []);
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
    case "OPEN_SAVED_FOLDER":
      return openSavedFolder(message.payload);
    case "SCAN_COURSE":
      return scanCourseFromTab(message.payload?.tabId, message.payload?.course);
    case "RUN_PAGE_DIAGNOSTIC":
      return runPageDiagnosticForTab(message.payload?.tabId);
    default:
      throw new Error(`Unknown message type: ${message?.type}`);
  }
}
