const statusNode = document.querySelector("#status");
const courseTitleNode = document.querySelector("#courseTitle");
const summaryNode = document.querySelector("#summary");
const weekSelectorSection = document.querySelector("#weekSelectorSection");
const weekListNode = document.querySelector("#weekList");
const cancelDownloadsButton = document.querySelector("#cancelDownloads");
const exportQuizReviewButton = document.querySelector("#exportQuizReview");
const exportAssignButton = document.querySelector("#exportAssign");
const buttons = Array.from(document.querySelectorAll("button")).filter(
  (button) =>
    button.id !== "cancelDownloads" &&
    button.id !== "exportQuizReview" &&
    button.id !== "exportAssign"
);

document.querySelector("#scanPage").addEventListener("click", scanCurrentPage);
document.querySelector("#exportQuizReview").addEventListener("click", exportQuizReview);
document.querySelector("#exportAssign").addEventListener("click", exportAssign);
document.querySelector("#runSelectedDownloads").addEventListener("click", runSelectedDownloads);
document.querySelector("#cancelDownloads").addEventListener("click", cancelDownloads);
document.querySelector("#selectAllWeeks").addEventListener("click", () => setWeekChecks(true));
document.querySelector("#clearWeeks").addEventListener("click", () => setWeekChecks(false));

refresh();
setInterval(() => {
  refresh().catch(() => null);
}, 1000);

async function scanCurrentPage() {
  setBusy(true, "리스트 생성 중");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error("활성 탭을 찾을 수 없습니다.");

    await sendMessage({
      type: "RUN_PAGE_DIAGNOSTIC",
      payload: { tabId: tab.id }
    }, false);
    await refresh();
    setStatus("리스트 생성 완료");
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
  renderHeader(state.lastDiagnostic);
  renderSummary(state.lastDiagnostic);
  renderWeekSelector(state.lastDiagnostic?.courseMap || null, selectedActivityUrls, openWeeks);
  renderRunStatus(state.runState || null);
  renderFailedItems(state.runState || null);
  renderQuizReviewAction(state.lastDiagnostic?.quizReview || null);
  renderAssignAction(state.lastDiagnostic?.assignPage || null);
}

function renderQuizReviewAction(quizReview) {
  const hasQuiz = Boolean(quizReview?.questions?.length);
  exportQuizReviewButton.hidden = !hasQuiz;
}

function renderAssignAction(assignPage) {
  const hasAssign = Boolean(
    assignPage &&
      (assignPage.description || assignPage.submissions?.length)
  );
  exportAssignButton.hidden = !hasAssign;
}

async function exportQuizReview() {
  try {
    await sendMessage({ type: "EXPORT_QUIZ_REVIEW" }, false);
    setStatus("퀴즈 답안 MD 저장 완료");
  } catch (error) {
    setStatus(error.message);
  }
}

async function exportAssign() {
  try {
    await sendMessage({ type: "EXPORT_ASSIGN" }, false);
    setStatus("과제 저장 완료");
  } catch (error) {
    setStatus(error.message);
  }
}

async function sendMessage(message, showBusy = true) {
  if (showBusy) setBusy(true, "처리 중");
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (!response?.ok) throw new Error(response?.error || "요청 실패");
    if (showBusy) setStatus("완료");
    return response.result;
  } catch (error) {
    setStatus(error.message);
    throw error;
  } finally {
    if (showBusy) setBusy(false);
  }
}

async function runSelectedDownloads() {
  const selections = getSelectedActivities();
  if (!selections.length) {
    setStatus("항목을 선택하세요");
    return;
  }

  await sendMessage({
    type: "RUN_SELECTED_DOWNLOADS",
    payload: { selections }
  }, false);
  await refresh();
}

async function cancelDownloads() {
  cancelDownloadsButton.disabled = true;
  try {
    await sendMessage({ type: "CANCEL_DOWNLOAD_RUN" }, false);
    setStatus("다운로드 취소됨");
    await refresh();
  } catch (error) {
    setStatus(error.message);
  } finally {
    cancelDownloadsButton.disabled = false;
  }
}

function getSelectedActivities() {
  return Array.from(weekListNode.querySelectorAll("input[data-activity-url]:checked"))
    .map((node) => ({
      url: node.dataset.activityUrl,
      week: parseSelectedWeek(node.dataset.selectedWeek)
    }))
    .filter((entry) => entry.url);
}

function getSelectedActivityUrls() {
  return getSelectedActivities().map((entry) => entry.url);
}

function parseSelectedWeek(value) {
  const week = Number(value);
  return Number.isFinite(week) && week > 0 ? week : null;
}

function renderHeader(diagnostic) {
  courseTitleNode.textContent = extractCourseDisplayName(diagnostic?.title) || "강의 다운로드";
}

function extractCourseDisplayName(title) {
  return (title || "")
    .replace(/^강좌:\s*/, "")
    .replace(/\s*\|\s*강원대학교LXP\s*$/, "")
    .trim();
}

function renderSummary(diagnostic) {
  if (!diagnostic) {
    summaryNode.textContent = "아직 다운로드 리스트가 없습니다.";
    return;
  }

  const courseMap = diagnostic.courseMap?.summary;
  const quizReview = diagnostic.quizReview;
  const assignPage = diagnostic.assignPage;
  summaryNode.innerHTML = "";
  const dl = document.createElement("dl");

  if (assignPage) {
    const submissionCount = assignPage.submissions?.length || 0;
    appendMetric(
      dl,
      "과제",
      `${assignPage.title || "과제"} · 설명 ${assignPage.description ? "있음" : "없음"} · 제출 ${submissionCount}개`
    );
  }

  if (quizReview?.questions?.length) {
    appendMetric(dl, "퀴즈 검토", `${quizReview.title || "퀴즈"} · ${quizReview.questionCount}문항`);
    if (quizReview.summary?.["성적"]) {
      appendMetric(dl, "성적", quizReview.summary["성적"]);
    }
  }

  if (dl.childElementCount) {
    summaryNode.append(dl);
  }

  if (courseMap) {
    appendCourseSummaryMetrics(summaryNode, diagnostic);
  }
}

function appendCourseSummaryMetrics(parent, diagnostic) {
  const courseMap = diagnostic.courseMap?.summary;
  const grid = document.createElement("div");
  grid.className = "summary-metrics-grid";

  const left = document.createElement("dl");
  appendMetric(left, "강의 VOD", `${courseMap?.vods || 0}개`);
  appendMetric(left, "학습자료", `${courseMap?.materials || 0}개`);

  const right = document.createElement("dl");
  appendMetric(right, "시험", `${countListActivities(diagnostic, "quiz")}개`);
  appendMetric(right, "과제", `${countListActivities(diagnostic, "assign")}개`);

  grid.append(left, right);
  parent.append(grid);
}

function countListActivities(diagnostic, type) {
  return (diagnostic?.courseMap?.activities || []).filter(
    (activity) => activity.type === type && isSelectableActivity(activity)
  ).length;
}

function renderWeekSelector(courseMap, selectedActivityUrls = [], openWeeks = []) {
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
    const quizCount = week.activities.filter((item) => item.type === "quiz" && isSelectableActivity(item)).length;
    const assignCount = week.activities.filter((item) => item.type === "assign" && isSelectableActivity(item)).length;
    if (!vodCount && !materialCount && !quizCount && !assignCount) continue;

    const details = document.createElement("details");
    details.className = "week-group";
    if (openSet.has(String(week.week || 0))) details.open = true;

    const summary = document.createElement("summary");
    summary.className = "week-summary";

    const weekCheckbox = document.createElement("input");
    weekCheckbox.type = "checkbox";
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
    count.textContent = formatWeekActivityCount({ vodCount, materialCount, quizCount, assignCount });

    summary.append(weekCheckbox, title, count);

    const itemList = document.createElement("div");
    itemList.className = "week-items";

    for (const activity of week.activities.filter(isSelectableActivity)) {
      itemList.append(createActivityOption(activity, weekCheckbox, selectedSet, week.week));
    }

    details.append(summary, itemList);
    weekListNode.append(details);
    syncWeekCheckbox(weekCheckbox);
  }
}

function createActivityOption(activity, weekCheckbox, selectedSet = new Set(), weekNumber = null) {
  const label = document.createElement("label");
  label.className = "activity-option";

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = selectedSet.has(activity.url);
  checkbox.dataset.activityUrl = activity.url;
  checkbox.dataset.selectedWeek = String(weekNumber || activity.week || "");
  checkbox.addEventListener("change", () => {
    syncWeekCheckbox(weekCheckbox);
  });

  const type = document.createElement("span");
  type.className = `activity-type ${activity.type}`;
  type.textContent = activityTypeLabel(activity.type);

  const main = document.createElement("span");
  main.className = "activity-main";

  const title = document.createElement("span");
  title.className = "activity-title";
  title.textContent = activity.title;
  main.append(title);

  const noteText = activityNoteText(activity);
  if (noteText) {
    const note = document.createElement("span");
    note.className = "activity-note";
    note.textContent = noteText;
    main.append(note);
  }

  label.append(checkbox, type, main);
  return label;
}

function formatWeekActivityCount({ vodCount, materialCount, quizCount, assignCount }) {
  const parts = [];
  if (vodCount) parts.push(`VOD ${vodCount}`);
  if (materialCount) parts.push(`자료 ${materialCount}`);
  if (quizCount) parts.push(`시험 ${quizCount}`);
  if (assignCount) parts.push(`과제 ${assignCount}`);
  return parts.join(" / ") || "항목 없음";
}

function activityTypeLabel(type) {
  switch (type) {
    case "vod":
      return "영상";
    case "material":
    case "file":
      return "자료";
    case "quiz":
      return "시험";
    case "assign":
    case "assign-submission":
      return "과제";
    default:
      return "항목";
  }
}

function activityNoteText(activity) {
  switch (activity.type) {
    case "vod":
      return "자막·스크립트 있으면 함께, 없으면 영상만";
    case "assign":
      return "설명 MD와 제출 파일 저장";
    case "quiz":
      return "응시 검토 답안 MD 저장";
    default:
      return "";
  }
}

function getOpenWeeks() {
  return Array.from(weekListNode.querySelectorAll("details.week-group[open] input[data-week]"))
    .map((node) => node.dataset.week);
}

function renderRunStatus(runState) {
  const node = document.querySelector("#runStatus");
  const isRunning = runState?.status === "running";
  cancelDownloadsButton.hidden = !isRunning;
  cancelDownloadsButton.disabled = false;
  document.querySelector("#runSelectedDownloads").disabled = isRunning;

  if (!runState) {
    node.hidden = true;
    node.textContent = "";
    document.querySelector("#runSelectedDownloads").disabled = false;
    return;
  }

  node.hidden = false;
  const statusLabel = {
    running: "실행 중",
    finished: "완료",
    failed: "실패",
    cancelled: "취소됨",
    interrupted: "중단됨"
  }[runState.status] || runState.status;

  const parts = [
    `상태: ${statusLabel}`,
    `완료: ${runState.done}/${runState.total}`,
    `실패: ${runState.failed}`
  ];
  if (runState.current) parts.push(`현재: ${runState.current}`);

  const progress = runState.progress;
  const progressPercent = Math.max(0, Math.min(100, progress?.percent || 0));
  const isIndeterminate = Boolean(progress?.indeterminate);
  const isActive = runState.status === "running" && progressPercent < 100 && isIndeterminate;
  const elapsedText = formatElapsed(runState.startedAt);
  const updatedText = formatUpdated(progress?.updatedAt || runState.updatedAt);
  const progressDetails = [
    progress?.label || "진행 중",
    isIndeterminate ? `${progressPercent}% · 대기 중` : `${progressPercent}%`,
    progress?.speed || "",
    elapsedText ? `경과 ${elapsedText}` : "",
    updatedText ? `최근 업데이트 ${updatedText}` : ""
  ].filter(Boolean);
  const progressHtml = progress
    ? `<div class="progress-wrap${isActive ? " is-active" : ""}"><div class="progress-bar" style="width: ${progressPercent}%"></div></div><div class="progress-text">${progressDetails.map(escapeHtml).join(" · ")}</div>`
    : "";
  node.innerHTML = `<div>${parts.map(escapeHtml).join(" · ")}</div>${progressHtml}`;
}

function renderFailedItems(runState) {
  const node = document.querySelector("#failedItems");
  const failures = collectFailedResults(runState);

  if (!failures.length) {
    node.hidden = true;
    node.innerHTML = "";
    return;
  }

  node.hidden = false;
  node.replaceChildren();

  const heading = document.createElement("p");
  heading.className = "failed-items-title";
  heading.textContent = `실패 ${failures.length}건`;
  node.append(heading);

  const list = document.createElement("ul");
  list.className = "failed-items-list";

  for (const item of failures) {
    list.append(createFailedItemNode(item));
  }

  node.append(list);
}

function collectFailedResults(runState) {
  if (!runState) return [];

  const itemFailures = (runState.results || []).filter((item) => item.ok === false);

  if (runState.error && runState.status === "interrupted") {
    return [
      ...itemFailures,
      { activity: { title: "다운로드 실행", type: "other" }, error: runState.error }
    ];
  }

  if (itemFailures.length) return itemFailures;

  if (runState.error && runState.status === "failed") {
    return [{
      activity: { title: "다운로드 실행", type: "other" },
      error: runState.error
    }];
  }

  return [];
}

function createFailedItemNode(item) {
  const li = document.createElement("li");
  li.className = "failed-item";

  const title = document.createElement("div");
  title.className = "failed-item-title";

  const activity = item.activity || {};
  const typeLabel = activityTypeLabel(activity.type);
  const weekLabel = activity.week ? `${String(activity.week).padStart(2, "0")}주차 · ` : "";
  title.textContent = `${weekLabel}${typeLabel} · ${activity.title || "알 수 없음"}`;

  const error = document.createElement("div");
  error.className = "failed-item-error";
  error.textContent = item.error || "알 수 없는 오류";

  li.append(title, error);
  return li;
}

function formatElapsed(value) {
  const startedAt = Date.parse(value || "");
  if (!Number.isFinite(startedAt)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes <= 0) return `${remainder}초`;
  return `${minutes}분 ${String(remainder).padStart(2, "0")}초`;
}

function formatUpdated(value) {
  const updatedAt = Date.parse(value || "");
  if (!Number.isFinite(updatedAt)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - updatedAt) / 1000));
  if (seconds < 3) return "방금";
  if (seconds < 60) return `${seconds}초 전`;
  return `${Math.floor(seconds / 60)}분 전`;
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

function syncWeekCheckbox(weekCheckbox) {
  const details = weekCheckbox.closest("details");
  const items = Array.from(details.querySelectorAll("input[data-activity-url]"));
  const checked = items.filter((item) => item.checked).length;
  weekCheckbox.checked = checked > 0 && checked === items.length;
  weekCheckbox.indeterminate = checked > 0 && checked < items.length;
}

function isSelectableActivity(activity) {
  if (!activity?.url) return false;

  if (activity.type === "vod" || activity.type === "material" || activity.type === "file" || activity.type === "assign-submission") {
    return true;
  }

  if (activity.type === "quiz" || activity.type === "assign") {
    if (/[?&]lang=(ko|en)\b/i.test(activity.url)) return false;
    if (/^(한국어|English)\s*[\u200e(]/u.test(activity.title || "")) return false;
    return /\/mod\/(quiz|assign)\/view\.php\?id=\d+/i.test(activity.url.replace(/&amp;/g, "&"));
  }

  return false;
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

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[char]);
}
