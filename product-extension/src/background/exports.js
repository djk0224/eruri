// One-off JSON/markdown exports triggered from the popup.

import { siteHomeFor } from "../sites.js";
import { isKoreanSubtitleUrl, isMediaSegmentUrl } from "./lib/classify.js";
import {
  enrichPlannedActivity,
  termLabelForDiagnostic,
  sanitizeFilename,
  unique,
  formatUrlList,
  groupActivitiesByWeek
} from "./lib/paths.js";
import { downloadTextFile } from "./downloads.js";
import { getState } from "./state.js";

export async function exportJson() {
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

export async function exportTranscripts() {
  const { pageDiagnostic: lastDiagnostic } = await chrome.storage.local.get("pageDiagnostic");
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

export async function exportDownloadPlan() {
  const { capturedRequests = [], lastDiagnostic = null } = await chrome.storage.local.get([
    "capturedRequests",
    "lastDiagnostic"
  ]);
  // Segments are no longer captured; the filter drops ones stored by older versions.
  const videoUrls = unique(
    capturedRequests
      .filter((item) => item.kind === "video" && !isMediaSegmentUrl(item.url))
      .map((item) => item.url)
  );
  const subtitleUrls = unique(capturedRequests.filter((item) => item.kind === "subtitle").map((item) => item.url));
  const hlsUrls = videoUrls.filter((url) => url.includes(".m3u8"));
  const directVideoUrls = videoUrls.filter((url) => !url.includes(".m3u8"));
  const koreanSubtitleUrls = subtitleUrls.filter((url) => isKoreanSubtitleUrl(url));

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
    "## ffmpeg Examples",
    "",
    ...hlsUrls.map((url, index) => {
      const filename = sanitizeFilename(`${lastDiagnostic?.title || `lecture-${index + 1}`}.mp4`);
      return `ffmpeg -headers \"Referer: ${siteHomeFor(lastDiagnostic?.url)}\" -i \"${url}\" -c copy \"${filename}\"`;
    })
  ];

  return downloadTextFile("eruri-collector/download-plan.md", lines.join("\n"), "text/markdown");
}

export async function exportCourseMap() {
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

export async function exportSelectedCoursePlan(payload) {
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const courseMap = lastDiagnostic?.courseMap;
  if (!courseMap) throw new Error("No course map found. Run page diagnostic on a course home page first.");

  const selectedUrls = new Set(payload?.activityUrls || []);
  const selectedActivities = courseMap.activities.filter((activity) => {
    return selectedUrls.size > 0 && selectedUrls.has(activity.url);
  }).map((activity) => enrichPlannedActivity(activity, lastDiagnostic.title, { termLabel: termLabelForDiagnostic(lastDiagnostic) }));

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

export async function exportRunReport(state, filename) {
  const body = JSON.stringify(state, null, 2);
  return downloadTextFile(filename, body, "application/json");
}
