// Quiz review export.

import { findQuizReviewLink } from "./lib/classify.js";
import { normalizeDownloadUrl, formatWeekFolder, sanitizePathPart } from "./lib/paths.js";
import { buildQuizReviewMarkdown } from "./lib/text.js";
import { saveTextToDownloads } from "./native.js";
import {
  resolveCourseRoot,
  updateActivityProgress,
  sleep,
  assertNotCancelled,
  trackRunTab,
  untrackRunTab
} from "./state.js";
import { loadTabDiagnostic, waitForTabComplete, ensureDiagnosticContentScript } from "./tabs.js";

export async function exportQuizReview() {
  const { pageDiagnostic: lastDiagnostic = null } = await chrome.storage.local.get("pageDiagnostic");
  const quizReview = lastDiagnostic?.quizReview;

  if (!quizReview?.questions?.length) {
    throw new Error("퀴즈 응시 검토 페이지에서 「다운로드 리스트 생성」을 먼저 실행하세요.");
  }

  const markdown = buildQuizReviewMarkdown(quizReview, lastDiagnostic);
  const filename = await buildQuizReviewExportPath(quizReview, lastDiagnostic);

  return saveTextToDownloads(filename, markdown);
}

export async function buildQuizReviewExportPath(quizReview, diagnostic, activityWeek = null, activity = null) {
  const courseRoot = await resolveCourseRoot({
    preferredRoot: activity?.courseRoot,
    preferredCourseName: activity?.courseName,
    diagnostic,
    breadcrumbCourseName: quizReview.courseName
  });
  const weekFolder =
    formatWeekFolder(quizReview.weekLabel) ||
    (activityWeek ? `${String(activityWeek).padStart(2, "0")}주차` : "") ||
    "미분류";
  const quizName = sanitizePathPart(quizReview.title || "quiz");
  const attemptSuffix = quizReview.attemptId ? ` ${quizReview.attemptId}` : "";

  return `${courseRoot}/${weekFolder}/${quizName} (답안${attemptSuffix}).md`;
}

export async function downloadQuiz(activity) {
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
    const filename = await buildQuizReviewExportPath(quizReview, diagnostic, activity.week, activity);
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

export async function readQuizReviewUrlFromTab(tabId) {
  await ensureDiagnosticContentScript(tabId);
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => globalThis.__eruriCollectQuizPageContext?.() || null
  });
  return normalizeDownloadUrl(results[0]?.result?.reviewUrl || "");
}

export async function readQuizReviewFromTab(tabId) {
  await ensureDiagnosticContentScript(tabId);
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => globalThis.__eruriCollectQuizReview?.() || null
  });
  return results[0]?.result || null;
}

export async function waitForQuizReviewDom(tabId, maxMs = 20000) {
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
