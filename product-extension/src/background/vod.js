// Lecture video (VOD) collection: capture the HLS/subtitle URLs, then hand off to the helper.

import { isCaptureReady } from "./lib/classify.js";
import { subtitleNotePath } from "./lib/paths.js";
import { buildSubtitleMarkdown, buildTranscriptText } from "./lib/text.js";
import { downloadHlsWithNativeHelper, writeTextWithNativeHelper } from "./native.js";
import {
  PROGRESS_STAGE,
  updateActivityProgress,
  clearCapturedRequestsForTab,
  readCapturedStreamUrls,
  rememberWatchedTab,
  assertNotCancelled,
  trackRunTab,
  cancellableSleep
} from "./state.js";
import { closeRunTab, waitForTabComplete, sendTabMessage, requestAutoplay } from "./tabs.js";

export const NO_SCRIPT_MESSAGE = "이 영상에는 스크립트가 없어요. 한국어 자막도 페이지 스크립트도 찾지 못했습니다.";

export async function collectVod(activity) {
  const scriptOnly = Boolean(activity.scriptOnly);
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

    const capture = await waitForStreamCapture(tab.id, activity, undefined, { scriptOnly });
    assertNotCancelled();
    const hlsUrl = capture.hlsUrl;
    const koSubtitleUrl = capture.koSubtitleUrl;
    const tabRequests = capture.tabRequests;

    await updateActivityProgress(activity, { label: "페이지 정보 수집 중", percent: PROGRESS_STAGE.CAPTURE_MAX, indeterminate: true });
    const diagnosticResponse = await sendTabMessage(tab.id, { type: "RUN_PAGE_DIAGNOSTIC" });
    const diagnostic = diagnosticResponse?.result || diagnosticResponse;
    const transcriptText = buildTranscriptText(diagnostic?.transcripts || []);

    // Everything needed from the page is captured. ffmpeg fetches the stream on its
    // own, so close the tab now instead of letting the player stream the same video
    // in the background for the whole download.
    await closeRunTab(tab.id);
    tab = null;

    // "스크립트만": no video, so no stream address is needed either; the script
    // note is the whole result, and a lecture without one is a failure.
    if (scriptOnly) {
      const noteText = await buildVodNoteText(activity, koSubtitleUrl, transcriptText);
      if (!noteText) throw new Error(NO_SCRIPT_MESSAGE);
      const notePath = subtitleNotePath(activity);
      const noteDownload = await writeTextWithNativeHelper(notePath, noteText);
      return {
        activity,
        ok: true,
        kind: "vod",
        scriptOnly: true,
        hlsUrl,
        koSubtitleUrl,
        transcriptFound: Boolean(transcriptText),
        subtitleFound: Boolean(koSubtitleUrl),
        files: [notePath],
        downloads: [noteDownload],
        finishedAt: new Date().toISOString()
      };
    }

    if (!hlsUrl) throw new Error("영상 주소를 찾지 못했습니다. 강의 페이지에서 재생이 시작되는지 확인하세요.");

    // The Korean subtitle goes into the .mp4 as a track; a readable copy of it
    // (or of the page transcript) sits next to the video as "<title> (자막).md".
    const videoDownload = await downloadHlsWithNativeHelper(activity, hlsUrl, koSubtitleUrl || "");
    const files = [`${activity.targetBasePath}.mp4`];
    const downloads = [videoDownload];

    const noteText = await buildVodNoteText(activity, koSubtitleUrl, transcriptText);
    if (noteText) {
      const notePath = subtitleNotePath(activity);
      downloads.push(await writeTextWithNativeHelper(notePath, noteText));
      files.push(notePath);
    }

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
      files,
      downloads,
      finishedAt: new Date().toISOString()
    };
  } finally {
    if (tab?.id) {
      await closeRunTab(tab.id);
    }
  }
}

// The readable script: the Korean subtitle when the player loaded one, else the
// transcript shown on the page, else "".
async function buildVodNoteText(activity, koSubtitleUrl, transcriptText) {
  if (koSubtitleUrl) {
    await updateActivityProgress(activity, { label: "자막 저장 중", percent: PROGRESS_STAGE.SUBTITLE_SAVE, indeterminate: false });
    return buildSubtitleMarkdown(await fetchText(koSubtitleUrl), koSubtitleUrl, activity);
  }
  return transcriptText || "";
}

export async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Text fetch failed: ${response.status}`);
  return response.text();
}

export const VOD_LOAD_SETTLE_MS = 2000;

export const VOD_POST_PLAY_CHECK_MS = 1000;

export const VOD_SUBTITLE_GRACE_MS = 4000;

export const VOD_AUTOPLAY_TIMEOUT_MS = 2500;

export async function waitForStreamCapture(tabId, activity, maxMs = 45000, { scriptOnly = false } = {}) {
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

    latest = await attemptStreamCapture(tabId, activity, shouldReload, attempt, { scriptOnly });
    if (isCaptureReady(latest, { scriptOnly })) {
      if (!latest.koSubtitleUrl) {
        latest = await waitForOptionalSubtitle(tabId, activity, latest);
      }

      await updateActivityProgress(activity, {
        label: captureLabel(latest, { scriptOnly }),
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

export function captureLabel(latest, { scriptOnly = false } = {}) {
  if (scriptOnly) return latest.koSubtitleUrl ? "자막 주소 확인됨" : "자막 없음 · 페이지 스크립트 확인";
  return latest.koSubtitleUrl ? "스트림 URL 확인됨" : "영상만 다운로드 (자막 없음)";
}

export async function waitForOptionalSubtitle(tabId, activity, latest) {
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

export async function attemptStreamCapture(tabId, activity, afterReload, attempt, { scriptOnly = false } = {}) {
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
    if (isCaptureReady(latest, { scriptOnly })) return latest;

    await updateActivityProgress(activity, {
      label: `스트림 URL 확인 중 (${attempt}회)`,
      percent: PROGRESS_STAGE.CAPTURE_MIN,
      indeterminate: true
    });
    await cancellableSleep(200);
  }

  return readCapturedStreamUrls(tabId);
}

export async function waitWithProgress(activity, totalMs, phaseLabel) {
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

export async function reloadVodTab(tabId, activity) {
  await updateActivityProgress(activity, {
    label: "페이지 새로고침 중",
    percent: PROGRESS_STAGE.AUTOPLAY,
    indeterminate: true
  });
  await clearCapturedRequestsForTab(tabId);
  await chrome.tabs.reload(tabId);
  await waitForTabComplete(tabId);
}
