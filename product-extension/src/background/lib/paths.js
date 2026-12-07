// Pure path, filename and URL helpers. No chrome.* access: unit-tested in Node.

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
  return `https://eruri.kangwon.ac.kr/local/csmsdoc/?id=${encodeURIComponent(id)}&tp=m&pg=ubfile`;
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
  const week = activity.week || inferWeekFromActivityTitle(activity.title);
  return week ? `${String(week).padStart(2, "0")}주차` : "미분류";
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

export function getMaterialFolderPath(activity) {
  const parts = activity.targetFolder.split("/");
  parts[parts.length - 1] = "학습자료";
  return parts.join("/");
}

export function enrichPlannedActivity(activity, courseTitle) {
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

export function extractCourseName(title) {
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

export function sanitizePathPart(value) {
  return String(value)
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "untitled";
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
