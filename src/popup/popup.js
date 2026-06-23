const statusNode = document.querySelector("#status");
const summaryNode = document.querySelector("#summary");
const requestListNode = document.querySelector("#requestList");
const weekSelectorSection = document.querySelector("#weekSelectorSection");
const weekListNode = document.querySelector("#weekList");
const buttons = Array.from(document.querySelectorAll("button"));
let currentCourseMap = null;

document.querySelector("#scanPage").addEventListener("click", scanCurrentPage);
document.querySelector("#exportJson").addEventListener("click", () => sendMessage({ type: "EXPORT_JSON" }));
document.querySelector("#exportTranscripts").addEventListener("click", () => sendMessage({ type: "EXPORT_TRANSCRIPTS" }));
document.querySelector("#exportDownloadPlan").addEventListener("click", () => sendMessage({ type: "EXPORT_DOWNLOAD_PLAN" }));
document.querySelector("#exportCourseMap").addEventListener("click", () => sendMessage({ type: "EXPORT_COURSE_MAP" }));
document.querySelector("#exportSelectedPlan").addEventListener("click", exportSelectedPlan);
document.querySelector("#runSelectedDownloads").addEventListener("click", runSelectedDownloads);
document.querySelector("#selectAllWeeks").addEventListener("click", () => setWeekChecks(true));
document.querySelector("#clearWeeks").addEventListener("click", () => setWeekChecks(false));
document.querySelector("#clearCaptured").addEventListener("click", async () => {
  await sendMessage({ type: "CLEAR_CAPTURED" });
  await refresh();
});

refresh();
setInterval(() => {
  refresh().catch(() => null);
}, 1000);

async function scanCurrentPage() {
  setBusy(true, "진단 중");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error("Active tab not found.");

    const response = await chrome.tabs.sendMessage(tab.id, { type: "RUN_PAGE_DIAGNOSTIC" });
    if (!response?.ok) throw new Error(response?.error || "Page diagnostic failed.");
    await refresh();
    setStatus("진단 완료");
  } catch (error) {
    setStatus(error.message);
  } finally {
    setBusy(false);
  }
}

async function refresh() {
  const selectedActivityUrls = getSelectedActivityUrls();
  const openWeeks = getOpenWeeks();
  const state = await sendMessage({ type: "GET_STATE" }, false);
  renderSummary(state.lastDiagnostic, state.capturedRequests || []);
  renderWeekSelector(state.lastDiagnostic?.courseMap || null, selectedActivityUrls, openWeeks);
  renderRunStatus(state.runState || null);
  renderRequests(state.capturedRequests || []);
}

async function sendMessage(message, showBusy = true) {
  if (showBusy) setBusy(true, "처리 중");
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (!response?.ok) throw new Error(response?.error || "Extension request failed.");
    if (showBusy) setStatus("완료");
    return response.result;
  } catch (error) {
    setStatus(error.message);
    throw error;
  } finally {
    if (showBusy) setBusy(false);
  }
}

async function exportSelectedPlan() {
  const activityUrls = Array.from(weekListNode.querySelectorAll("input[data-activity-url]:checked")).map((node) => node.dataset.activityUrl);
  if (!activityUrls.length) {
    setStatus("항목을 선택하세요");
    return;
  }
  await sendMessage({
    type: "EXPORT_SELECTED_COURSE_PLAN",
    payload: { activityUrls }
  });
}

async function runSelectedDownloads() {
  const activityUrls = getSelectedActivityUrls();
  if (!activityUrls.length) {
    setStatus("항목을 선택하세요");
    return;
  }

  await sendMessage({
    type: "RUN_SELECTED_DOWNLOADS",
    payload: { activityUrls }
  });
  await refresh();
}

function getSelectedActivityUrls() {
  return Array.from(weekListNode.querySelectorAll("input[data-activity-url]:checked")).map((node) => node.dataset.activityUrl);
}

function renderWeekSelector(courseMap, selectedActivityUrls = [], openWeeks = []) {
  currentCourseMap = courseMap;
  weekListNode.innerHTML = "";
  const selectedSet = new Set(selectedActivityUrls);
  const openSet = new Set(openWeeks);

  if (!courseMap?.weeks?.length) {
    weekSelectorSection.hidden = true;
    return;
  }

  weekSelectorSection.hidden = false;
  for (const week of courseMap.weeks) {
    const vodCount = week.activities.filter((item) => item.type === "vod").length;
    const materialCount = week.activities.filter((item) => item.type === "material" || item.type === "file").length;
    if (!vodCount && !materialCount) continue;

    const details = document.createElement("details");
    details.className = "week-group";
    if (openSet.has(String(week.week || 0))) details.open = true;

    const summary = document.createElement("summary");
    summary.className = "week-summary";

    const weekCheckbox = document.createElement("input");
    weekCheckbox.type = "checkbox";
    weekCheckbox.checked = false;
    weekCheckbox.dataset.week = String(week.week || 0);
    weekCheckbox.addEventListener("click", (event) => {
      event.stopPropagation();
      setWeekActivityChecks(details, weekCheckbox.checked);
    });

    const title = document.createElement("span");
    title.className = "week-title";
    title.textContent = week.title;

    const count = document.createElement("span");
    count.className = "week-count";
    count.textContent = `VOD ${vodCount} / 자료 ${materialCount}`;

    summary.append(weekCheckbox, title, count);

    const itemList = document.createElement("div");
    itemList.className = "week-items";

    for (const activity of week.activities.filter(isSelectableActivity)) {
      itemList.append(createActivityOption(activity, weekCheckbox, selectedSet));
    }

    details.append(summary, itemList);
    weekListNode.append(details);
    syncWeekCheckbox(weekCheckbox);
  }
}

function setWeekChecks(checked) {
  weekListNode.querySelectorAll("input[type='checkbox']").forEach((node) => {
    node.checked = checked;
    node.indeterminate = false;
  });
}

function setWeekActivityChecks(details, checked) {
  details.querySelectorAll("input[data-activity-url]").forEach((node) => {
    node.checked = checked;
  });
  const weekCheckbox = details.querySelector("input[data-week]");
  if (weekCheckbox) {
    weekCheckbox.checked = checked;
    weekCheckbox.indeterminate = false;
  }
}

function createActivityOption(activity, weekCheckbox, selectedSet = new Set()) {
  const label = document.createElement("label");
  label.className = "activity-option";

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = selectedSet.has(activity.url);
  checkbox.dataset.activityUrl = activity.url;
  checkbox.addEventListener("change", () => {
    syncWeekCheckbox(weekCheckbox);
  });

  const type = document.createElement("span");
  type.className = `activity-type ${activity.type}`;
  type.textContent = activity.type === "vod" ? "영상" : "자료";

  const main = document.createElement("span");
  main.className = "activity-main";

  const title = document.createElement("span");
  title.className = "activity-title";
  title.textContent = activity.title;

  main.append(title);
  if (activity.type === "vod") {
    const note = document.createElement("span");
    note.className = "activity-note";
    note.textContent = "자막/스크립트 함께 다운로드";
    main.append(note);
  }

  label.append(checkbox, type, main);
  return label;
}

function getOpenWeeks() {
  return Array.from(weekListNode.querySelectorAll("details.week-group[open] input[data-week]"))
    .map((node) => node.dataset.week);
}

function syncWeekCheckbox(weekCheckbox) {
  const details = weekCheckbox.closest("details");
  const items = Array.from(details.querySelectorAll("input[data-activity-url]"));
  const checked = items.filter((item) => item.checked).length;
  weekCheckbox.checked = checked > 0 && checked === items.length;
  weekCheckbox.indeterminate = checked > 0 && checked < items.length;
}

function isSelectableActivity(activity) {
  return activity.type === "vod" || activity.type === "material" || activity.type === "file";
}

function renderSummary(diagnostic, requests) {
  if (!diagnostic) {
    summaryNode.textContent = "아직 진단 결과가 없습니다.";
    return;
  }

  const videoCount = diagnostic.candidates?.videos?.length || 0;
  const subtitleCount = diagnostic.candidates?.subtitles?.length || 0;
  const transcriptCount = (diagnostic.transcripts?.length || 0) + (diagnostic.candidates?.transcriptLike?.length || 0);
  const capturedVideoCount = countByKind(requests, "video");
  const capturedSubtitleCount = countByKind(requests, "subtitle");
  const capturedTranscriptCount = countByKind(requests, "transcript");
  const courseMap = diagnostic.courseMap?.summary;

  summaryNode.innerHTML = "";
  const dl = document.createElement("dl");
  appendMetric(dl, "페이지", diagnostic.title || diagnostic.url);
  appendMetric(dl, "영상 후보", `${videoCount}개`);
  appendMetric(dl, "자막 후보", `${subtitleCount}개`);
  appendMetric(dl, "스크립트 후보", `${transcriptCount}개`);
  appendMetric(dl, "감지 영상", `${capturedVideoCount}개`);
  appendMetric(dl, "감지 자막", `${capturedSubtitleCount}개`);
  appendMetric(dl, "감지 스크립트", `${capturedTranscriptCount}개`);
  if (courseMap) {
    appendMetric(dl, "강의 VOD", `${courseMap.vods}개`);
    appendMetric(dl, "학습자료", `${courseMap.materials}개`);
    appendMetric(dl, "전체 활동", `${courseMap.totalActivities}개`);
  }
  appendMetric(dl, "저장 시각", diagnostic.savedAt || diagnostic.capturedAt);
  summaryNode.append(dl);
}

function renderRunStatus(runState) {
  const node = document.querySelector("#runStatus");
  if (!runState) {
    node.hidden = true;
    node.textContent = "";
    return;
  }

  node.hidden = false;
  const parts = [
    `상태: ${runState.status}`,
    `완료: ${runState.done}/${runState.total}`,
    `실패: ${runState.failed}`
  ];
  if (runState.current) parts.push(`현재: ${runState.current}`);
  const progress = runState.progress;
  const progressHtml = progress
    ? `<div class="progress-wrap"><div class="progress-bar" style="width: ${Math.max(0, Math.min(100, progress.percent || 0))}%"></div></div><div class="progress-text">${escapeHtml(progress.label || "")} ${progress.percent || 0}% ${escapeHtml(progress.speed || "")}</div>`
    : "";
  node.innerHTML = `<div>${parts.map(escapeHtml).join(" · ")}</div>${progressHtml}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[char]);
}

function countByKind(requests, kind) {
  return requests.filter((request) => request.kind === kind).length;
}

function renderRequests(requests) {
  requestListNode.innerHTML = "";

  if (!requests.length) {
    const item = document.createElement("li");
    item.className = "request-item";
    item.textContent = "아직 영상/자막 요청이 감지되지 않았습니다.";
    requestListNode.append(item);
    return;
  }

  for (const request of requests.slice(0, 50)) {
    const item = document.createElement("li");
    item.className = "request-item";

    const row = document.createElement("div");
    row.className = "request-row";

    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = request.kind;

    const code = document.createElement("span");
    code.textContent = String(request.statusCode || "");

    row.append(badge, code);

    const url = document.createElement("div");
    url.className = "url";
    url.textContent = request.url;

    const button = document.createElement("button");
    button.className = "download";
    button.type = "button";
    button.textContent = request.kind === "video" ? "영상 다운로드" : "파일 다운로드";
    button.addEventListener("click", async () => {
      await sendMessage({
        type: "DOWNLOAD_URL",
        payload: {
          url: request.url
        }
      });
    });

    item.append(row, url, button);
    requestListNode.append(item);
  }
}

function appendMetric(dl, label, value) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value || "-";
  dl.append(dt, dd);
}

function setBusy(isBusy, text) {
  buttons.forEach((button) => {
    button.disabled = isBusy;
  });
  if (text) setStatus(text);
}

function setStatus(text) {
  statusNode.textContent = text;
}
