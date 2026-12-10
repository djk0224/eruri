// Pure path, filename and URL helpers. No chrome.* access: unit-tested in Node.

import { siteFolderFor, stripSiteTitle } from "../../sites.js";

export function isPlausibleCourseWeek(week) {
  return Number.isFinite(week) && week > 0 && week <= 16;
}

export function resolveAssignWeekFolder(assignPage, activityWeek = null) {
  const fromBreadcrumb = formatWeekFolder(assignPage.weekLabel);
  if (fromBreadcrumb) return fromBreadcrumb;

  if (isPlausibleCourseWeek(activityWeek)) {
    return `${String(activityWeek).padStart(2, "0")}주차`;
  }

  return "미분류";
}

export function normalizeDownloadUrl(url) {
  return String(url || "").replace(/&amp;/g, "&");
}

export function extractUbfileModuleId(url) {
  if (!/\/mod\/ubfile\//i.test(String(url || ""))) return "";
  const match = normalizeDownloadUrl(url).match(/[?&]id=(\d+)/i);
  return match?.[1] || "";
}

export function buildCsmsdocOpenUrlFromUbfileUrl(url) {
  const id = extractUbfileModuleId(url);
  if (!id) return "";
  const origin = new URL(normalizeDownloadUrl(url)).origin;
  return `${origin}/local/csmsdoc/?id=${encodeURIComponent(id)}&tp=m&pg=ubfile`;
}

export function formatWeekFolder(weekLabel) {
  if (!weekLabel) return "";
  const match = String(weekLabel).match(/(\d{1,2})\s*주차/);
  if (match) return `${match[1].padStart(2, "0")}주차`;
  return sanitizePathPart(weekLabel);
}

export function inferWeekFromActivityTitle(title) {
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

export function stripMaterialTitleSuffix(title) {
  return String(title || "")
    .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\s*~\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/g, "")
    .replace(/(?:마감|완료|미완료)/g, "")
    .replace(/\s+\d+(?:\.\d+)?\s*(KB|MB|GB)\s*(?:PDF\s*)?(?:문서)?\s*$/i, "")
    .replace(/\s+PDF\s+문서\s*$/i, "")
    .replace(/\s+문서\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function resolveActivityWeekFolder(activity) {
  return weekFolderName(activity.week || inferWeekFromActivityTitle(activity.title));
}

export function resolveMaterialLeafName(activity, options = {}) {
  const hint = String(options.filenameHint || "").trim();
  if (hint) {
    const leaf = hint.replace(/^.*[\\/]/, "");
    const sanitized = sanitizePathPart(leaf);
    if (sanitized) return sanitized;
  }
  return sanitizePathPart(stripMaterialTitleSuffix(activity.title || activity.id || "untitled"));
}

export function isAssignSubmissionFileUrl(url) {
  return /assignsubmission_file\/submission_files/i.test(String(url || ""));
}

export function filenameFromAssignSubmissionUrl(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "submission");
  } catch {
    return "submission";
  }
}

export function isDirectPluginfileUrl(url) {
  return /pluginfile\.php/i.test(String(url || ""));
}

export function materialHasCsmsdocCandidate(material) {
  const urls = (material?.downloadCandidates || [])
    .map((item) => item.url)
    .concat(material?.downloadUrl || [])
    .filter(Boolean);
  return urls.some((url) => url.includes("csmsdoc"));
}

export function materialPluginfileCandidates(material) {
  return (material?.downloadCandidates || [])
    .map((item) => item.url)
    .concat(material?.downloadUrl || [])
    .filter((url) => isDirectPluginfileUrl(url));
}

export function inferCourseNameFromLinks(links) {
  const courseLink = (links || []).find(
    (item) =>
      /\/course\/view\.php/.test(item.url || "") &&
      item.label &&
      !/\d{1,2}\s*주차/.test(item.label) &&
      item.label !== "홈"
  );
  return courseLink?.label || "";
}

export function normalizeActivityUrl(url) {
  return normalizeDownloadUrl(url);
}

export function mergeMaterialDownloadInfo(base, incoming) {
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

export function filenameFromDisposition(disposition) {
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

export function extensionFromDisposition(disposition) {
  const filename = filenameFromDisposition(disposition);
  return filename.match(/\.[A-Za-z0-9]{2,8}$/)?.[0] || "";
}

export function extensionFromContentType(contentType) {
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

// Everything lands under the site's folder in Downloads, then by term, course and week:
//   이루리/2026-2학기/운영체제/03주차/<files>
//   강원LRS공유대학/2026-2학기/<course>/03주차/<files>
// One folder per week (no 동영상/학습자료 split) keeps a week's video, slides and
// notes side by side, and the term level keeps a retaken course from merging.

function parseDay(value) {
  const match = String(value || "").match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) return { year: Number(match[1]), month: Number(match[2]) };
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return { year: date.getFullYear(), month: date.getMonth() + 1 };
}

// From the first week's start date: regular terms start in Mar/Sep, seasonal
// terms in Jun-Jul (summer) and Dec-Jan (winter).
export function termLabelFromTermStart(value) {
  const day = parseDay(value);
  if (!day) return "";
  const { year, month } = day;
  if (month >= 2 && month <= 5) return `${year}-1학기`;
  if (month >= 6 && month <= 7) return `${year}-여름학기`;
  if (month >= 8 && month <= 11) return `${year}-2학기`;
  if (month === 12) return `${year}-겨울학기`;
  return `${year - 1}-겨울학기`;
}

// Without week dates, any day of the term: Mar-Aug is the 1st, Sep-Feb the 2nd.
export function termLabelFromAnyDay(value) {
  const day = parseDay(value);
  if (!day) return "";
  const { year, month } = day;
  if (month >= 3 && month <= 8) return `${year}-1학기`;
  if (month >= 9) return `${year}-2학기`;
  return `${year - 1}-2학기`;
}

export function resolveTermLabel({ termStart = "", fallbackDate = null } = {}) {
  return termLabelFromTermStart(termStart) || termLabelFromAnyDay(fallbackDate || new Date());
}

// The term and course folder for a course home scan; the popup shows it and the
// download plan uses the same one.
export function termLabelForDiagnostic(diagnostic) {
  if (diagnostic?.courseMap?.termLabel) return diagnostic.courseMap.termLabel;
  return resolveTermLabel({
    termStart: diagnostic?.courseMap?.termStart || "",
    fallbackDate: diagnostic?.savedAt || diagnostic?.capturedAt || null
  });
}

export function courseRootForDiagnostic(diagnostic) {
  return buildCourseRoot(extractCourseName(diagnostic?.title), termLabelForDiagnostic(diagnostic), diagnostic?.url);
}

// siteUrl: any page of the course's site; it picks the top folder (Eruri by default).
export function buildCourseRoot(courseName, termLabel = "", siteUrl = "") {
  const root = siteFolderFor(siteUrl);
  const course = sanitizePathPart(courseName || "강의");
  return termLabel ? `${root}/${sanitizePathPart(termLabel)}/${course}` : `${root}/${course}`;
}

export function weekFolderName(week) {
  return isPlausibleCourseWeek(Number(week)) ? `${String(week).padStart(2, "0")}주차` : "미분류";
}

// The text saved next to a lecture video: "<title> (자막).md".
export function subtitleNotePath(activity) {
  return `${activity.targetBasePath} (자막).md`;
}

export function enrichPlannedActivity(activity, courseTitle, { termLabel = "" } = {}) {
  const courseName = sanitizePathPart(extractCourseName(courseTitle));
  const week = activity.week || inferWeekFromActivityTitle(activity.title);
  const courseRoot = buildCourseRoot(courseName, termLabel, activity.url);
  const targetFolder = `${courseRoot}/${weekFolderName(week)}`;
  const title = sanitizePathPart(stripMaterialTitleSuffix(activity.title || activity.id || "untitled"));
  const planned = {
    ...activity,
    week,
    courseName,
    courseRoot,
    targetFolder,
    targetBasePath: `${targetFolder}/${title}`
  };

  if (activity.type === "vod") {
    planned.requiredDownloads = ["video"];
    planned.subtitlePolicy = "Embed the Korean subtitle and save it as text when available; otherwise download video only.";
  }

  return planned;
}

export function extractCourseName(title) {
  let name = stripSiteTitle(title || "강의")
    .replace(/^강좌:\s*/, "")
    .trim();

  const colonIndex = name.indexOf(":");
  if (colonIndex >= 0) {
    name = name.slice(0, colonIndex).trim();
  }

  return name || "강의";
}

export function sanitizePathPart(value) {
  return String(value)
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    // Windows drops a trailing dot or space from a folder name ("과제 1.").
    .replace(/[.\s]+$/, "") || "untitled";
}

export function buildDownloadFilename(rawUrl, preferredName) {
  const url = new URL(rawUrl);
  const leaf = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "download");
  const base = sanitizeFilename(preferredName || leaf);
  return `eruri-collector/downloads/${base}`;
}

export function sanitizeFilename(value) {
  return value.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 180) || "download";
}

export function unique(values) {
  return Array.from(new Set(values.filter(Boolean)));
}

export function formatUrlList(urls) {
  if (!urls.length) return ["- 없음"];
  return urls.map((url) => `- ${url}`);
}

export function groupActivitiesByWeek(activities) {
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

// Files listed on a Moodle folder page (mod/folder/view.php): their download URLs
// and their paths inside the folder. Plain-text parsing: the service worker has no
// DOMParser.
export function parseFolderFileLinks(html, baseUrl) {
  const files = new Map();
  for (const match of String(html || "").matchAll(/href="([^"]*pluginfile\.php[^"]*\/mod_folder\/content\/[^"]*)"/gi)) {
    let url;
    try {
      url = new URL(match[1].replace(/&amp;/g, "&"), baseUrl);
    } catch {
      continue;
    }
    const inside = url.pathname.split(/\/mod_folder\/content\/\d+\//)[1];
    if (!inside) continue;
    const relativePath = inside
      .split("/")
      .filter(Boolean)
      .map((part) => {
        try {
          return sanitizePathPart(decodeURIComponent(part));
        } catch {
          return sanitizePathPart(part);
        }
      })
      .join("/");
    url.searchParams.delete("forcedownload");
    const key = url.origin + url.pathname;
    if (relativePath && !files.has(key)) files.set(key, { url: url.href, relativePath });
  }
  return [...files.values()];
}
