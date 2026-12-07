// Assignment pages: description markdown and submission files.

import {
  resolveAssignWeekFolder,
  normalizeDownloadUrl,
  stripMaterialTitleSuffix,
  resolveActivityWeekFolder,
  filenameFromAssignSubmissionUrl,
  sanitizePathPart
} from "./lib/paths.js";
import { buildAssignDescriptionMarkdown } from "./lib/text.js";
import {
  queueExplicitDownloadFilename,
  downloadUrl,
  disarmMaterialDownloadInterceptState,
  waitForDownloadComplete
} from "./downloads.js";
import { saveTextToDownloads } from "./native.js";
import {
  resolveCourseRoot,
  updateActivityProgress,
  assertNotCancelled,
  trackRunTab,
  untrackRunTab
} from "./state.js";
import { loadTabDiagnostic, waitForTabComplete } from "./tabs.js";

export async function exportAssign() {
  const { pageDiagnostic: lastDiagnostic = null } = await chrome.storage.local.get("pageDiagnostic");
  const assignPage = lastDiagnostic?.assignPage;

  if (!assignPage) {
    throw new Error("과제 페이지에서 「다운로드 리스트 생성」을 먼저 실행하세요.");
  }

  return saveAssignArtifacts(assignPage, lastDiagnostic);
}

export async function saveAssignArtifacts(assignPage, diagnostic, activityWeek = null, activity = null) {
  disarmMaterialDownloadInterceptState();
  const basePath = await buildAssignExportBasePath(assignPage, diagnostic, activityWeek, activity);
  const results = [];

  if (assignPage.description) {
    const markdown = buildAssignDescriptionMarkdown(assignPage, diagnostic);
    const assignName = sanitizePathPart(assignPage.title || "과제");
    const descriptionPath = `${basePath}/${assignName} (과제 설명).md`;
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

export async function buildAssignExportBasePath(assignPage, diagnostic, activityWeek = null, activity = null) {
  const courseRoot = await resolveCourseRoot({
    preferredRoot: activity?.courseRoot,
    preferredCourseName: activity?.courseName,
    diagnostic,
    breadcrumbCourseName: assignPage.courseName
  });
  const weekFolder = resolveAssignWeekFolder(assignPage, activityWeek);

  return `${courseRoot}/${weekFolder}`;
}

export async function buildAssignSubmissionDownloadPath(activity, downloadUrl) {
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const courseRoot = await resolveCourseRoot({
    preferredRoot: activity.courseRoot,
    preferredCourseName: activity.courseName,
    diagnostic: lastDiagnostic
  });
  const weekFolder = resolveActivityWeekFolder(activity);
  const leaf = sanitizePathPart(
    filenameFromAssignSubmissionUrl(downloadUrl) ||
      stripMaterialTitleSuffix(activity.title || "") ||
      "submission"
  );

  return `${courseRoot}/${weekFolder}/${leaf}`;
}

export async function downloadAssignSubmissionFile(activity, downloadUrl) {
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

export async function downloadAssign(activity) {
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
    const saved = await saveAssignArtifacts(assignPage, diagnostic, activity.week, activity);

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
