const VIDEO_EXTENSIONS = [".mp4", ".m4v", ".webm", ".mov", ".m3u8", ".mpd"];
const SUBTITLE_EXTENSIONS = [".vtt", ".srt", ".smi", ".ttml", ".dfxp"];
const TRANSCRIPT_HINTS = ["caption", "subtitle", "transcript", "typescript", "자막", "대본"];
const NATIVE_HOST_NAME = "com.eruri.collector";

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
    case "EXPORT_DOWNLOAD_PLAN":
      return exportDownloadPlan();
    case "EXPORT_COURSE_MAP":
      return exportCourseMap();
    case "EXPORT_SELECTED_COURSE_PLAN":
      return exportSelectedCoursePlan(message.payload);
    case "RUN_SELECTED_DOWNLOADS":
      return startSelectedDownloads(message.payload);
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
  await chrome.storage.local.set({ lastDiagnostic: diagnostic });
  return diagnostic;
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
  runSelectedDownloads(payload).catch(async (error) => {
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
  });
  return { started: true };
}

async function runSelectedDownloads(payload) {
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
    results: []
  };
  await chrome.storage.local.set({ runState: state });

  for (const activity of plan.activities) {
    state.current = activity.title;
    state.progress = { percent: 0, label: "준비 중" };
    await chrome.storage.local.set({ runState: state });
    try {
      const result = activity.type === "vod"
        ? await collectVod(activity)
        : await downloadMaterial(activity);
      state.results.push(result);
      state.done += 1;
      state.progress = { percent: 100, label: "완료" };
    } catch (error) {
      state.failed += 1;
      state.progress = { percent: 0, label: "실패" };
      state.results.push({
        activity,
        ok: false,
        error: error.message,
        finishedAt: new Date().toISOString()
      });
    }
    await chrome.storage.local.set({ runState: state });
    await exportRunReport(state, "eruri-collector/run-report.partial.json").catch(() => null);
    await sleep(700);
  }

  state.status = "finished";
  state.current = "";
  state.progress = null;
  state.finishedAt = new Date().toISOString();
  await chrome.storage.local.set({ runState: state });
  await exportRunReport(state, "eruri-collector/run-report.json");
  return state;
}

async function buildSelectedPlan(payload) {
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const courseMap = lastDiagnostic?.courseMap;
  if (!courseMap) throw new Error("No course map found. Run page diagnostic on a course home page first.");

  const selectedUrls = new Set(payload?.activityUrls || []);
  const activities = courseMap.activities
    .filter((activity) => selectedUrls.has(activity.url))
    .map((activity) => enrichPlannedActivity(activity, lastDiagnostic.title));

  if (!activities.length) throw new Error("No selected activities found.");

  return {
    source: {
      url: lastDiagnostic.url,
      title: lastDiagnostic.title
    },
    activities
  };
}

async function downloadMaterial(activity) {
  const filename = await buildMaterialFilename(activity);
  const downloadId = await chrome.downloads.download({
    url: activity.url,
    filename,
    saveAs: false,
    conflictAction: "uniquify"
  });
  return {
    activity,
    ok: true,
    kind: "material",
    downloadId,
    finishedAt: new Date().toISOString()
  };
}

async function buildMaterialFilename(activity) {
  const existingExtension = activity.targetBasePath.match(/\.[A-Za-z0-9]{2,8}$/)?.[0] || "";
  if (existingExtension) return activity.targetBasePath;

  const extension = await inferMaterialExtension(activity.url);
  return `${activity.targetBasePath}${extension || ".download"}`;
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

function extensionFromDisposition(disposition) {
  const utfMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const asciiMatch = disposition.match(/filename="?([^";]+)"?/i);
  const filename = decodeURIComponent((utfMatch?.[1] || asciiMatch?.[1] || "").trim());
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
    tab = await chrome.tabs.create({ url: activity.url, active: false });
    await rememberWatchedTab(tab.id);
    await waitForTabComplete(tab.id);
    await sleep(2500);

    await sendTabMessage(tab.id, { type: "ERURI_AUTOPLAY" }).catch(() => null);
    await sleep(8000);

    const diagnosticResponse = await sendTabMessage(tab.id, { type: "RUN_PAGE_DIAGNOSTIC" });
    const diagnostic = diagnosticResponse?.result || diagnosticResponse;
    await sleep(1000);

    const { capturedRequests = [] } = await chrome.storage.local.get("capturedRequests");
    const tabRequests = capturedRequests.filter((item) => item.tabId === tab.id);
    const hlsUrl = tabRequests.find((item) => item.kind === "video" && item.url.includes(".m3u8"))?.url || "";
    const koSubtitleUrl = tabRequests.find((item) => item.kind === "subtitle" && isKoreanSubtitleUrl(item.url))?.url || "";
    const transcriptText = buildTranscriptText(diagnostic?.transcripts || []);

    const downloads = [];
    let videoDownload = null;
    if (koSubtitleUrl) {
      if (hlsUrl) {
        videoDownload = await downloadHlsWithNativeHelper(activity, hlsUrl, koSubtitleUrl);
      }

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

    const metadata = {
      activity,
      hlsUrl,
      koSubtitleUrl,
      videoDownload,
      transcriptFound: Boolean(transcriptText),
      capturedRequests: tabRequests,
      diagnostic
    };
    downloads.push(await writeTextWithNativeHelper(`${activity.targetBasePath}.metadata.json`, JSON.stringify(metadata, null, 2)));

    await chrome.tabs.remove(tab.id).catch(() => null);

    if (!hlsUrl) throw new Error("HLS m3u8 URL was not captured.");
    if (!koSubtitleUrl) throw new Error("Korean subtitle URL was not captured.");

    return {
      activity,
      ok: true,
      kind: "vod",
      hlsUrl,
      koSubtitleUrl,
      videoDownload,
      transcriptFound: Boolean(transcriptText),
      downloads,
      finishedAt: new Date().toISOString()
    };
  } finally {
    if (tab?.id) await chrome.tabs.remove(tab.id).catch(() => null);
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
  const outputPath = `${activity.targetBasePath}.mp4`;
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    let settled = false;

    port.onMessage.addListener(async (message) => {
      if (message?.type === "progress") {
        await updateRunProgress(activity, message);
        return;
      }

      if (message?.ok) {
        settled = true;
        port.disconnect();
        resolve(message);
        return;
      }

      settled = true;
      port.disconnect();
      reject(new Error(message?.error || "Native HLS download failed."));
    });

    port.onDisconnect.addListener(() => {
      if (!settled) {
        reject(new Error(chrome.runtime.lastError?.message || "Native host disconnected."));
      }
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

async function updateRunProgress(activity, progress) {
  const { runState = null } = await chrome.storage.local.get("runState");
  if (!runState || runState.status !== "running") return;
  runState.current = activity.title;
  runState.progress = {
    percent: progress.percent ?? 0,
    label: progress.label || "",
    stage: progress.stage || "",
    seconds: progress.seconds || 0,
    speed: progress.speed || "",
    updatedAt: new Date().toISOString()
  };
  await chrome.storage.local.set({ runState });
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

async function waitForTabComplete(tabId) {
  const existing = await chrome.tabs.get(tabId);
  if (existing.status === "complete") return;

  await new Promise((resolve) => {
    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, 15000);
  });
}

async function sendTabMessage(tabId, message) {
  const response = await chrome.tabs.sendMessage(tabId, message);
  if (!response?.ok) throw new Error(response?.error || "Tab message failed.");
  return response;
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
  const weekFolder = activity.week ? `${String(activity.week).padStart(2, "0")}주차` : "미분류";
  const typeFolder = activity.type === "vod" ? "동영상" : "학습자료";
  const title = sanitizePathPart(activity.title || activity.id || "untitled");
  const planned = {
    ...activity,
    courseName,
    targetFolder: `${courseName}/${weekFolder}/${typeFolder}`,
    targetBasePath: `${courseName}/${weekFolder}/${typeFolder}/${title}`
  };

  if (activity.type === "vod") {
    planned.requiredDownloads = ["video", "subtitle-ko", "transcript"];
    planned.subtitlePolicy = "ko-KR subtitle is mandatory and must be downloaded with the matching video.";
  }

  return planned;
}

function extractCourseName(title) {
  return (title || "강의")
    .replace(/^강좌:\s*/, "")
    .replace(/\s*\|\s*강원대학교LXP\s*$/, "")
    .trim() || "강의";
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

function downloadTextFile(filename, body, mimeType) {
  const dataUrl = `data:${mimeType};charset=utf-8,${encodeURIComponent(body)}`;
  return chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: true,
    conflictAction: "uniquify"
  });
}
