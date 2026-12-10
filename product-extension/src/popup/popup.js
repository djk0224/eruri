// Popup: the course's weeks as a syllabus-style list (week number on the left, items on
// the right), a filter by kind, and a dock that holds the download button, then the
// running download, then its result.

import { SITES, isSupportedUrl, siteOf, stripSiteTitle } from "../sites.js";
import { savedVodKind, vodEntrySaved } from "../background/lib/saved-entry.js";

const SELECTION_KEY = "popupSelection";
const DISMISSED_RUN_KEY = "popupDismissedRun";
const PICKED_COURSE_KEY = "popupPickedCourse";
const WINDOW_BOUNDS_KEY = "popupWindowBounds";
// "영상 대신 스크립트만": videos are saved as their script note alone.
const SCRIPT_ONLY_KEY = "popupScriptOnly";

// The popup can't be taller than 600px, so it can also open as a window of its
// own (?tab=<id>), which can be resized and follows that Eruri tab.
const WINDOW_PARAMS = new URLSearchParams(location.search);
const IN_WINDOW = WINDOW_PARAMS.has("tab");
const WINDOW_TAB = Number(WINDOW_PARAMS.get("tab")) || null;

const KINDS = {
  vod: "영상",
  material: "자료",
  quiz: "시험",
  assign: "과제"
};
const CHECK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const ALERT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7v6.5M12 17v.5"/></svg>';
const STOP_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 8l8 8M16 8l-8 8"/></svg>';

const $ = (selector) => document.querySelector(selector);
const ui = {
  courseTitle: $("#courseTitle"),
  listMeta: $("#listMeta"),
  rescan: $("#rescan"),
  popOut: $("#popOut"),
  backToCourses: $("#backToCourses"),
  pageActions: $("#pageActions"),
  exportQuizReview: $("#exportQuizReview"),
  exportAssign: $("#exportAssign"),
  listView: $("#listView"),
  filter: $("#filter"),
  selectVisible: $("#selectVisible"),
  weekList: $("#weekList"),
  emptyState: $("#emptyState"),
  emptyTitle: $("#emptyTitle"),
  emptyText: $("#emptyText"),
  emptyAction: $("#emptyAction"),
  emptyActionAlt: $("#emptyActionAlt"),
  courseList: $("#courseList"),
  dock: $("#dock"),
  selectionBar: $("#selectionBar"),
  selectedSummary: $("#selectedSummary"),
  clearSelection: $("#clearSelection"),
  runButton: $("#runSelectedDownloads"),
  scriptOnlyOption: $("#scriptOnlyOption"),
  scriptOnly: $("#scriptOnly"),
  dockHint: $("#dockHint"),
  dockPath: $("#dockPath"),
  openFolder: $("#openFolder"),
  runPanel: $("#runPanel"),
  toast: $("#toast")
};

const view = {
  state: null,
  activeTab: null,
  listKey: "",
  items: [],
  filter: "all",
  selected: new Set(),
  dismissedRun: "",
  savedIndex: {},
  scanning: false,
  opening: "",
  picked: null,
  scriptOnly: false,
  starting: false,
  toastTimer: null
};

ui.rescan.addEventListener("click", () => (pickedHere() ? openCourse(view.picked, { refresh: true }) : scanCurrentPage()));
ui.backToCourses.addEventListener("click", () => pickCourse(null));
ui.popOut.addEventListener("click", popOut);
ui.emptyAction.addEventListener("click", onEmptyAction);
ui.emptyActionAlt.addEventListener("click", () => openSite(SITES[1]));
ui.exportQuizReview.addEventListener("click", () => runPageExport("EXPORT_QUIZ_REVIEW", "퀴즈 답안을 저장했어요"));
ui.exportAssign.addEventListener("click", () => runPageExport("EXPORT_ASSIGN", "과제를 저장했어요"));
ui.selectVisible.addEventListener("click", toggleVisible);
ui.clearSelection.addEventListener("click", () => select(view.items.map((item) => item.url), false));
ui.runButton.addEventListener("click", runSelectedDownloads);
ui.scriptOnly.addEventListener("change", () => setScriptOnly(ui.scriptOnly.checked));
ui.openFolder.addEventListener("click", () => openFolder(view.state?.courseRoot || ""));
ui.toast.querySelector(".toast-close").addEventListener("click", hideToast);

init().catch((error) => showToast(friendlyError(error), "error"));

async function init() {
  document.body.classList.toggle("is-window", IN_WINDOW);
  ui.popOut.hidden = IN_WINDOW;
  if (IN_WINDOW) rememberWindowBounds();
  const [tab, stored] = await Promise.all([
    targetTab(),
    chrome.storage.local.get([SELECTION_KEY, DISMISSED_RUN_KEY, PICKED_COURSE_KEY, SCRIPT_ONLY_KEY])
  ]);
  view.activeTab = tab;
  view.scriptOnly = stored[SCRIPT_ONLY_KEY] === true;
  ui.scriptOnly.checked = view.scriptOnly;
  view.dismissedRun = stored[DISMISSED_RUN_KEY] || "";
  view.picked = stored[PICKED_COURSE_KEY] || null;

  const state = await sendMessage({ type: "GET_STATE" });
  const saved = stored[SELECTION_KEY];
  if (saved && sameCourse(saved.courseUrl, state.lastDiagnostic?.url)) {
    view.selected = new Set(saved.urls || []);
  }
  render(state);
  maybeAutoScan(state);

  setInterval(async () => {
    try {
      // A window stays open while its tab moves on to other pages.
      const moved = IN_WINDOW ? await followTab() : false;
      const next = await sendMessage({ type: "GET_STATE" });
      render(next);
      if (moved) maybeAutoScan(next);
    } catch {
      /* next tick */
    }
  }, 1000);
}

// The Eruri tab this popup works on: the active one, or the window's own tab.
async function targetTab() {
  if (IN_WINDOW) return WINDOW_TAB ? chrome.tabs.get(WINDOW_TAB).catch(() => null) : null;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function followTab() {
  const tab = await targetTab();
  const moved = tab?.url !== view.activeTab?.url && tab?.status === "complete";
  if (moved || !tab) view.activeTab = tab;
  return moved;
}

async function popOut() {
  const { [WINDOW_BOUNDS_KEY]: bounds = {} } = await chrome.storage.local.get(WINDOW_BOUNDS_KEY);
  const size = (value, fallback, min) => (Number.isInteger(value) && value >= min ? value : fallback);
  const options = {
    url: chrome.runtime.getURL(`src/popup/popup.html?tab=${view.activeTab?.id ?? ""}`),
    type: "popup",
    width: size(bounds.width, 440, 360),
    height: size(bounds.height, 820, 400)
  };
  if (Number.isInteger(bounds.left) && Number.isInteger(bounds.top)) Object.assign(options, { left: bounds.left, top: bounds.top });
  try {
    await chrome.windows.create(options);
  } catch {
    // The saved place may be off screen now (another monitor): open it anywhere.
    delete options.left;
    delete options.top;
    await chrome.windows.create(options);
  }
  window.close();
}

function rememberWindowBounds() {
  let timer = null;
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      chrome.storage.local
        .set({ [WINDOW_BOUNDS_KEY]: { width: window.outerWidth, height: window.outerHeight, left: window.screenX, top: window.screenY } })
        .catch(() => null);
    }, 400);
  };
  window.addEventListener("resize", save);
  // Moving a window fires no event; save its place when it is left.
  window.addEventListener("blur", save);
  window.addEventListener("pagehide", save);
}

// Opening the popup on a course home whose list we don't have builds it right away;
// on the main page it reads the enrolled courses to offer them.
function maybeAutoScan(state) {
  if (state.runState?.status === "running") return;
  const url = view.activeTab?.url;
  const tabCourse = courseIdOf(url);
  if (tabCourse) {
    if (courseIdOf(state.lastDiagnostic?.url) !== tabCourse || !hasCourseList(state.lastDiagnostic)) {
      scanCurrentPage({ quiet: true });
    }
  } else if (isEruriMain(url) && state.pageDiagnostic?.url !== url) {
    scanCurrentPage({ quiet: true });
  }
}

// ---------------- render ----------------

function render(state) {
  view.state = state;
  const diagnostic = state.lastDiagnostic;
  const runState = state.runState || null;
  const running = runState?.status === "running";
  // On the main page the popup is a course picker; a course picked there shows its
  // list here too, with a way back to the picker.
  const onMain = isEruriMain(view.activeTab?.url);
  const pickedShown = onMain && pickedHere() && sameCourse(diagnostic?.url, view.picked.url);
  const picking = onMain && !pickedShown;
  const hasList = !picking && hasCourseList(diagnostic);
  ui.backToCourses.hidden = !onMain || picking;
  const showRun = Boolean(runState) && runState.startedAt !== view.dismissedRun;

  ui.listView.hidden = !hasList;
  if (hasList) {
    const key = listKeyOf(diagnostic);
    if (key !== view.listKey) {
      view.listKey = key;
      buildList(diagnostic.courseMap);
    }
    paintRunMarks(showRun ? runState : null, state.savedIndex || {});
    lockList(running);
    paintSelection();
  }

  renderHeader(diagnostic, hasList);
  renderPageActions(currentPageDiagnostic(state));
  renderEmpty(hasList, diagnostic, picking ? coursesOf(state) : null);

  ui.dock.hidden = !hasList && !showRun;
  ui.selectionBar.hidden = showRun;
  renderDockPath(hasList ? state.courseRoot : "");
  renderRun(showRun ? runState : null);
  placeToast();
}

function renderHeader(diagnostic, hasList) {
  const name = hasList ? courseNameOf(diagnostic) : "";
  ui.courseTitle.textContent = name || "강의 다운로드";
  ui.courseTitle.title = name;

  const counts = countKinds(view.items);
  const savedAt = Date.parse(diagnostic?.savedAt || "");
  const parts = [];
  if (hasList) {
    parts.push(...Object.entries(counts).map(([kind, n]) => `${KINDS[kind]} ${n}`));
    const savedCount = view.items.filter((item) => isSaved(item.url)).length;
    if (savedCount) parts.push(`${savedCount === view.items.length ? "모두" : `${savedCount}개`} 받음`);
    if (Number.isFinite(savedAt)) parts.push(`${formatAgo(savedAt)} 업데이트`);
  } else {
    parts.push("Eruri Downloader");
  }
  ui.listMeta.textContent = parts.join(" · ");

  ui.rescan.hidden = !hasList && !diagnostic;
  ui.rescan.disabled = view.scanning;
  ui.rescan.classList.toggle("is-busy", view.scanning);
}

function renderPageActions(diagnostic) {
  const hasQuiz = Boolean(diagnostic?.quizReview?.questions?.length);
  const assign = diagnostic?.assignPage;
  const hasAssign = Boolean(assign && (assign.description || assign.submissions?.length));
  ui.exportQuizReview.hidden = !hasQuiz;
  ui.exportAssign.hidden = !hasAssign;
  ui.pageActions.hidden = !hasQuiz && !hasAssign;
}

function renderEmpty(hasList, diagnostic, courses) {
  ui.emptyState.hidden = hasList;
  if (hasList) return;

  const picking = Array.isArray(courses);
  ui.emptyState.classList.toggle("is-picking", picking);
  ui.courseList.hidden = !picking || !courses.length;
  ui.emptyAction.hidden = picking && courses.length > 0;
  ui.emptyActionAlt.hidden = true;
  if (picking) {
    renderCourses(courses, diagnostic);
    ui.emptyTitle.textContent = view.opening
      ? `${view.opening} 여는 중…`
      : courses.length ? "어느 강좌를 받을까요?" : view.scanning ? "강좌를 찾고 있어요" : "강좌를 찾지 못했어요";
    ui.emptyText.textContent = view.opening
      ? "주차별 학습 목록을 읽는 중이에요."
      : courses.length ? "강좌를 누르면 주차별 목록을 바로 보여 드려요." : "";
    ui.emptyAction.textContent = view.scanning ? "찾는 중…" : "다시 찾기";
    ui.emptyAction.disabled = view.scanning;
    return;
  }

  const url = view.activeTab?.url;
  const onEruri = isEruri(url);
  let title;
  let text;
  if (view.scanning) {
    title = "목록을 만들고 있어요";
    text = "강좌의 주차와 항목을 읽는 중이에요.";
  } else if (!onEruri) {
    title = "이루리나 강원LRS에서 열어 주세요";
    text = "강의실 첫 화면을 띄운 채로 확장 아이콘을 누르면\n주차별 목록이 바로 만들어져요.";
  } else if (courseIdOf(url)) {
    title = "이 강좌의 목록을 만들까요?";
    text = "주차별 영상과 학습자료를 찾아서\n골라 받을 수 있게 정리해 드려요.";
  } else {
    title = "강의실 첫 화면으로 가 주세요";
    text = diagnostic
      ? "이 페이지에는 주차 목록이 없어요.\n강좌 홈에서 다시 만들어 주세요."
      : "강좌 홈에서 열면 주차별 영상과 자료가\n자동으로 정리돼요.";
  }
  ui.emptyTitle.textContent = title;
  ui.emptyText.textContent = "";
  text.split("\n").forEach((line, index) => {
    if (index) ui.emptyText.append(document.createElement("br"));
    ui.emptyText.append(line);
  });
  ui.emptyAction.textContent = view.scanning ? "만드는 중…" : onEruri ? "이 페이지에서 목록 만들기" : `${SITES[0].name} 열기`;
  ui.emptyAction.disabled = view.scanning;
  ui.emptyActionAlt.hidden = onEruri || view.scanning;
  ui.emptyActionAlt.textContent = `${SITES[1].name} 열기`;
}

// ---------------- list ----------------

function buildList(courseMap) {
  view.items = [];
  const weeks = (courseMap.weeks || [])
    .map((week) => ({ ...week, entries: (week.activities || []).filter(isSelectable) }))
    .filter((week) => week.entries.length);

  ui.weekList.replaceChildren(
    ...weeks.map((week) => {
      const weekNo = Number(week.week) > 0 ? Number(week.week) : null;
      const section = el("section", { className: "week" });

      const num = el("button", { type: "button", className: "week-num" }, [
        el("b", { textContent: weekNo ?? "–" }),
        el("small", { textContent: "주차" })
      ]);
      num.title = "이 주차 전체 선택/해제";
      num.addEventListener("click", () => {
        const urls = visibleUrlsIn(section);
        select(urls, !urls.every((url) => view.selected.has(url)));
      });

      const rows = el("ul", { className: "rows" });
      for (const activity of week.entries) {
        const item = { ...activity, kind: kindOf(activity.type), weekNo: weekNo ?? activity.week ?? null };
        view.items.push(item);
        rows.append(el("li", {}, [buildRow(item)]));
      }

      section.append(num, rows);
      return section;
    })
  );

  const known = new Set(view.items.map((item) => item.url));
  view.selected = new Set([...view.selected].filter((url) => known.has(url)));
  if (view.filter !== "all" && !view.items.some((item) => item.kind === view.filter)) view.filter = "all";
  buildFilter();
  applyFilter();
}

function buildRow(item) {
  const box = el("input", { type: "checkbox", className: "check", checked: view.selected.has(item.url) });
  box.dataset.url = item.url;
  box.addEventListener("change", () => select([item.url], box.checked));

  const { tag, title } = splitTag(item.title || "제목 없음");
  const meta = el("span", { className: "row-meta" }, [
    el("i", { className: `dot ${item.kind}` }),
    document.createTextNode([KINDS[item.kind], tag].filter(Boolean).join(" · "))
  ]);
  const label = el("label", { className: "row" }, [
    box,
    el("span", { className: "row-text" }, [el("span", { className: "row-title", textContent: title, title: item.title || "" }), meta]),
    el("span", { className: "row-state" })
  ]);
  label.dataset.url = item.url;
  label.dataset.kind = item.kind;
  label.dataset.title = item.title || "";
  return label;
}

function buildFilter() {
  const counts = countKinds(view.items);
  const options = [["all", "전체", view.items.length], ...Object.entries(counts).map(([kind, n]) => [kind, KINDS[kind], n])];
  ui.filter.replaceChildren(
    ...options.map(([kind, label, n]) => {
      const button = el("button", { type: "button" }, [document.createTextNode(label), el("span", { textContent: String(n) })]);
      button.setAttribute("role", "radio");
      button.dataset.kind = kind;
      button.addEventListener("click", () => {
        view.filter = kind;
        applyFilter();
        paintSelection();
      });
      return button;
    })
  );
}

function applyFilter() {
  for (const button of ui.filter.children) {
    button.setAttribute("aria-checked", String(button.dataset.kind === view.filter));
  }
  for (const row of ui.weekList.querySelectorAll(".row")) {
    row.parentElement.hidden = view.filter !== "all" && row.dataset.kind !== view.filter;
  }
  for (const week of ui.weekList.querySelectorAll(".week")) {
    week.hidden = !week.querySelector("li:not([hidden])");
  }
}

function visibleUrlsIn(root) {
  return [...root.querySelectorAll("li:not([hidden]) .row")].map((row) => row.dataset.url);
}

// ---------------- selection ----------------

function select(urls, on) {
  for (const url of urls) {
    if (on) view.selected.add(url);
    else view.selected.delete(url);
  }
  paintSelection();
  chrome.storage.local
    .set({ [SELECTION_KEY]: { courseUrl: view.state?.lastDiagnostic?.url || "", urls: [...view.selected] } })
    .catch(() => null);
}

// With some items already saved, the bulk button picks only the ones not saved yet:
// the usual weekly "get what's new" step is then one click.
function bulkTarget() {
  const visible = visibleUrlsIn(ui.weekList);
  const fresh = visible.filter((url) => !isSaved(url));
  const urls = fresh.length && fresh.length < visible.length ? fresh : visible;
  return { urls, freshOnly: urls !== visible, allOn: urls.length > 0 && urls.every((url) => view.selected.has(url)) };
}

function toggleVisible() {
  const { urls, allOn } = bulkTarget();
  if (allOn) select(visibleUrlsIn(ui.weekList), false);
  else select(urls, true);
}

function paintSelection() {
  for (const box of ui.weekList.querySelectorAll(".check")) {
    box.checked = view.selected.has(box.dataset.url);
  }
  for (const week of ui.weekList.querySelectorAll(".week")) {
    const urls = [...week.querySelectorAll(".row")].map((row) => row.dataset.url);
    const n = urls.filter((url) => view.selected.has(url)).length;
    week.classList.toggle("all", n > 0 && n === urls.length);
    week.classList.toggle("some", n > 0 && n < urls.length);
    week.querySelector(".week-num small").textContent = n && n < urls.length ? `${n}/${urls.length}` : "주차";
  }

  const bulk = bulkTarget();
  const kind = view.filter === "all" ? "" : `${KINDS[view.filter]} `;
  ui.selectVisible.textContent = bulk.allOn
    ? "선택 해제"
    : bulk.freshOnly
      ? `안 받은 ${kind}${bulk.urls.length}개 선택`
      : `${kind}모두 선택`;

  const chosen = view.items.filter((item) => view.selected.has(item.url));
  const running = view.state?.runState?.status === "running";
  ui.scriptOnlyOption.hidden = !view.items.some((item) => item.kind === "vod");
  ui.scriptOnly.checked = view.scriptOnly;
  ui.scriptOnly.disabled = running;
  ui.clearSelection.hidden = !chosen.length;
  ui.selectedSummary.replaceChildren();
  if (chosen.length) {
    const kinds = Object.entries(countKinds(chosen)).map(
      ([kind, n]) => `${kind === "vod" && view.scriptOnly ? "스크립트" : KINDS[kind]} ${n}`
    );
    ui.selectedSummary.append(
      el("strong", { textContent: `${chosen.length}개` }),
      document.createTextNode(` 선택 · ${kinds.join(", ")}`)
    );
  } else {
    ui.selectedSummary.textContent = "받을 항목을 골라 주세요";
  }
  ui.runButton.textContent = chosen.length ? `${chosen.length}개 받기` : "받기";
  ui.runButton.disabled = !chosen.length || view.starting || running;
}

function lockList(locked) {
  for (const control of ui.weekList.querySelectorAll("input, .week-num")) control.disabled = locked;
  ui.selectVisible.disabled = locked;
}

// ---------------- run ----------------

function paintRunMarks(runState, savedIndex = {}) {
  view.savedIndex = savedIndex;
  const results = new Map();
  for (const result of runState?.results || []) {
    if (result.activity?.url) results.set(result.activity.url, result);
  }
  const current = runState?.status === "running" ? runState.current : "";

  for (const row of ui.weekList.querySelectorAll(".row")) {
    const result = results.get(row.dataset.url);
    const active = !result && current && row.dataset.title === current;
    const saved = isSaved(row.dataset.url);
    const entry = savedIndex[normalizeUrl(row.dataset.url)];
    // In full-video mode a video saved as its script alone is not marked, but says so.
    const scriptNote = !saved && row.dataset.kind === "vod" && savedVodKind(entry) === "script";
    const kind = result ? (result.ok === false ? "failed" : "done") : active ? "running" : saved ? "saved" : "";
    row.classList.toggle("is-saved", saved && !result && !active);
    const mark = row.querySelector(".row-state");
    if (mark.dataset.kind !== kind) {
      mark.dataset.kind = kind;
      mark.className = `row-state${kind ? ` ${kind}` : ""}`;
      mark.innerHTML = kind === "done" || kind === "saved" ? CHECK_SVG : kind === "failed" ? ALERT_SVG : "";
    }
    mark.title =
      kind === "done"
        ? result.skipped ? "이미 받아 둔 파일이 있어요" : "받았어요"
        : kind === "failed"
          ? `받지 못했어요: ${result.error || "알 수 없는 오류"}`
          : kind === "saved"
            ? `${row.dataset.kind === "vod" && view.scriptOnly ? "스크립트 받아 둠" : "받아 둠"} · ${formatDay(entry?.at)}`
            : scriptNote
              ? `스크립트만 받아 둠 · ${formatDay(entry?.at)}`
              : "";
    row.classList.toggle("is-running", Boolean(active));
  }
}

function renderRun(runState) {
  ui.runPanel.hidden = !runState;
  if (!runState) {
    ui.runPanel.replaceChildren();
    ui.runPanel.dataset.key = "";
    return;
  }
  if (runState.status === "running") renderRunning(runState);
  else renderResult(runState);
}

function renderRunning(runState) {
  const progress = runState.progress || {};
  const total = Math.max(runState.total || 0, 1);
  const finished = (runState.done || 0) + (runState.failed || 0);
  const itemPercent = Math.max(0, Math.min(100, progress.percent || 0));
  const overall = Math.min(100, ((finished + itemPercent / 100) / total) * 100);

  let panel = ui.runPanel.querySelector(".running");
  if (!panel) {
    const cancel = el("button", { type: "button", className: "btn soft block", textContent: "그만 받기" });
    cancel.addEventListener("click", () => cancelRun(cancel));
    panel = el("div", { className: "running" }, [
      el("div", { className: "run-head" }, [el("strong", { textContent: "받는 중" }), el("span")]),
      el("p", { className: "run-current" }),
      el("div", { className: "bar" }, [el("i")]),
      el("div", { className: "run-meta" }, [el("span", { className: "step" }), el("span", { className: "time" })]),
      cancel
    ]);
    ui.runPanel.replaceChildren(panel);
    ui.runPanel.dataset.key = "";
  }

  panel.querySelector(".run-head span").textContent =
    `${finished} / ${runState.total || 0}${runState.failed ? ` · 실패 ${runState.failed}` : ""}`;
  const current = panel.querySelector(".run-current");
  current.textContent = stripTag(runState.current || "") || "준비하고 있어요";
  current.title = runState.current || "";
  const bar = panel.querySelector(".bar");
  bar.classList.toggle("is-waiting", Boolean(progress.indeterminate));
  bar.firstChild.style.width = `${Math.max(overall, 3)}%`;
  panel.querySelector(".step").textContent = [
    progress.label || "진행 중",
    progress.indeterminate ? "" : `${Math.round(itemPercent)}%`,
    progress.speed || ""
  ].filter(Boolean).join(" · ");
  panel.querySelector(".time").textContent = formatElapsed(runState.startedAt);
}

function renderResult(runState) {
  const key = `${runState.startedAt}|${runState.status}|${runState.done}|${runState.failed}|${view.selected.size}`;
  if (ui.runPanel.dataset.key === key) return;
  ui.runPanel.dataset.key = key;

  const failures = (runState.results || []).filter((item) => item.ok === false);
  const skipped = (runState.results || []).filter((item) => item.skipped).length;
  const done = runState.done || 0;
  const total = runState.total || 0;
  const took = formatDuration(runState.startedAt, runState.finishedAt);

  let mark = { cls: "", svg: CHECK_SVG };
  let title = `${done}개 모두 받았어요`;
  let sub = took;
  if (skipped && skipped === done) {
    title = "이미 다 받아 두었어요";
    sub = `${skipped}개 모두 폴더에 있어요`;
  } else if (skipped) {
    title = `${done - skipped}개 받았어요`;
    sub = `${skipped}개는 이미 있어서 건너뛰었어요${took ? ` · ${took}` : ""}`;
  }
  let message = "";
  if (runState.status === "cancelled") {
    mark = { cls: "neutral", svg: STOP_SVG };
    title = "받기를 멈췄어요";
    sub = `${done}개는 받아 두었어요`;
  } else if (runState.status === "interrupted" || runState.status === "failed") {
    mark = { cls: "bad", svg: ALERT_SVG };
    title = runState.status === "interrupted" ? "받는 중에 멈췄어요" : "받기를 시작하지 못했어요";
    sub = done ? `${done}개는 받아 두었어요` : "";
    message = runState.error || "";
  } else if (failures.length) {
    mark = { cls: "bad", svg: ALERT_SVG };
    title = `${failures.length}개를 받지 못했어요`;
    sub = `${total}개 중 ${done}개 받음${took ? ` · ${took}` : ""}`;
  }

  const markNode = el("span", { className: `result-mark ${mark.cls}` });
  markNode.innerHTML = mark.svg;
  const children = [
    el("div", { className: "result" }, [markNode, el("div", {}, [el("strong", { textContent: title }), sub ? el("span", { textContent: sub }) : ""])])
  ];
  if (message) children.push(el("p", { className: "run-message", textContent: message }));
  if (failures.length) {
    children.push(
      el("ul", { className: "failures" }, failures.map((item) =>
        el("li", {}, [
          el("b", { textContent: `${item.activity?.week ? `${item.activity.week}주차 · ` : ""}${stripTag(item.activity?.title || "다운로드")}` }),
          el("span", { textContent: item.error || "알 수 없는 오류" })
        ])
      ))
    );
  }

  const actions = [];
  const known = new Set(view.items.map((item) => item.url));
  const failedUrls = failures.map((item) => item.activity?.url).filter((url) => known.has(url));
  if (failedUrls.length) {
    actions.push(button("btn primary", `${failedUrls.length}개 다시 고르기`, () => {
      select(view.items.map((item) => item.url), false);
      select(failedUrls, true);
      dismissRun(runState);
    }));
  } else if (runState.status === "cancelled" || runState.status === "interrupted") {
    const received = new Set((runState.results || []).filter((item) => item.ok !== false).map((item) => item.activity?.url));
    const remaining = [...view.selected].filter((url) => !received.has(url));
    if (remaining.length && received.size) {
      actions.push(button("btn primary", `남은 ${remaining.length}개 고르기`, () => {
        select([...received], false);
        dismissRun(runState);
      }));
    }
  }
  const folder = commonFolder((runState.results || []).filter((item) => item.ok !== false).map((item) => item.activity?.targetFolder));
  if (folder) actions.push(button("btn soft", "폴더 열기", () => openFolder(folder)));
  const hasPrimary = actions.some((node) => node.classList.contains("primary"));
  actions.push(button(`btn ${hasPrimary ? "soft" : "primary"}`, "확인", () => dismissRun(runState)));
  children.push(el("div", { className: "run-actions" }, actions));
  ui.runPanel.replaceChildren(...children);
}

function dismissRun(runState) {
  view.dismissedRun = runState.startedAt || "";
  chrome.storage.local.set({ [DISMISSED_RUN_KEY]: view.dismissedRun }).catch(() => null);
  if (view.state) render(view.state);
}

// ---------------- actions ----------------

function renderCourses(courses, diagnostic) {
  const key = `${courses.map((course) => course.id).join(",")}|${courseIdOf(diagnostic?.url)}|${view.opening}`;
  if (ui.courseList.dataset.key === key) return;
  ui.courseList.dataset.key = key;
  const listed = courseIdOf(diagnostic?.url);
  ui.courseList.replaceChildren(
    ...courses.map((course) => {
      const row = el("button", { type: "button", className: "course" }, [
        el("span", { className: "course-name", textContent: course.title }),
        course.id === listed ? el("span", { className: "course-tag", textContent: "최근 목록" }) : "",
        el("span", { className: "course-chevron", ariaHidden: "true" })
      ]);
      row.disabled = Boolean(view.opening);
      row.addEventListener("click", () => openCourse(course));
      return el("li", {}, [row]);
    })
  );
}

// Builds the course's list from the main page without leaving it: the page reads
// the course's weekly view in the background.
async function openCourse(course, { refresh = false } = {}) {
  const tabId = view.activeTab?.id;
  if (typeof tabId !== "number" || view.opening || view.scanning) return;
  const listed = view.state?.lastDiagnostic;
  if (!refresh && courseIdOf(listed?.url) === course.id && hasCourseList(listed) && isFresh(listed)) {
    await pickCourse(course);
    return;
  }
  if (refresh) view.scanning = true;
  else view.opening = course.title;
  if (view.state) render(view.state);
  try {
    await sendMessage({ type: "SCAN_COURSE", payload: { tabId, course } });
    await pickCourse(course, { render: false });
    const state = await sendMessage({ type: "GET_STATE" });
    view.opening = "";
    view.scanning = false;
    render(state);
    if (refresh) showToast(`목록을 새로 만들었어요 · ${view.items.length}개`, "success");
  } catch (error) {
    showToast(friendlyError(error), "error");
  } finally {
    view.opening = "";
    view.scanning = false;
    if (view.state) render(view.state);
  }
}

async function pickCourse(course, { render: paint = true } = {}) {
  view.picked = course ? { id: course.id, title: course.title, url: course.url, term: course.term || "" } : null;
  await chrome.storage.local.set({ [PICKED_COURSE_KEY]: view.picked }).catch(() => null);
  if (paint && view.state) render(view.state);
}

// A course picked on the main page, while the popup is on the main page.
function pickedHere() {
  return Boolean(view.picked?.id) && isEruriMain(view.activeTab?.url) && sameSite(view.picked.url, view.activeTab.url);
}

// Lists older than this are rebuilt when their course is picked again.
function isFresh(diagnostic) {
  const at = Date.parse(diagnostic?.savedAt || diagnostic?.capturedAt || "");
  return Number.isFinite(at) && Date.now() - at < 10 * 60 * 1000;
}

async function onEmptyAction() {
  if (!isEruri(view.activeTab?.url)) {
    await openSite(SITES[0]);
    return;
  }
  scanCurrentPage();
}

async function openSite(site) {
  if (IN_WINDOW && view.activeTab?.id) {
    await chrome.tabs.update(view.activeTab.id, { url: site.home, active: true });
    return;
  }
  await chrome.tabs.create({ url: site.home });
  window.close();
}

async function scanCurrentPage({ quiet = false } = {}) {
  if (view.scanning) return;
  view.scanning = true;
  if (view.state) render(view.state);
  try {
    const tab = await targetTab();
    if (!tab?.id) throw new Error(IN_WINDOW ? "이 창이 따라가던 탭이 닫혔어요. 창을 닫고 강의실에서 다시 열어 주세요." : "지금 탭을 찾지 못했어요.");
    view.activeTab = tab;
    await sendMessage({ type: "RUN_PAGE_DIAGNOSTIC", payload: { tabId: tab.id } });
    view.scanning = false;
    const state = await sendMessage({ type: "GET_STATE" });
    render(state);
    const page = state.pageDiagnostic;
    if (courseIdOf(tab.url) && hasCourseList(state.lastDiagnostic) && courseIdOf(state.lastDiagnostic.url) === courseIdOf(tab.url)) {
      if (!quiet) showToast(`목록을 새로 만들었어요 · ${view.items.length}개`, "success");
    } else if (!page?.quizReview?.questions?.length && !page?.assignPage && !(isEruriMain(tab.url) && page?.courses?.length)) {
      showToast("주차 목록은 강좌 홈에서 만들 수 있어요", "info");
    }
  } catch (error) {
    showToast(friendlyError(error), "error");
  } finally {
    view.scanning = false;
    if (view.state) render(view.state);
  }
}

async function runSelectedDownloads() {
  const selections = view.items
    .filter((item) => view.selected.has(item.url))
    .map((item) => ({ url: item.url, week: item.weekNo }));
  if (!selections.length) return;

  view.starting = true;
  paintSelection();
  try {
    await sendMessage({ type: "RUN_SELECTED_DOWNLOADS", payload: { selections, scriptOnly: view.scriptOnly } });
    hideToast();
    render(await sendMessage({ type: "GET_STATE" }));
  } catch (error) {
    showToast(friendlyError(error), "error");
  } finally {
    view.starting = false;
    paintSelection();
  }
}

// Saved marks depend on the mode (a video saved as script only is not "saved" when
// the whole video is wanted), so they are repainted with it.
function setScriptOnly(on) {
  view.scriptOnly = Boolean(on);
  chrome.storage.local.set({ [SCRIPT_ONLY_KEY]: view.scriptOnly }).catch(() => null);
  if (view.state) render(view.state);
}

async function cancelRun(control) {
  control.disabled = true;
  control.textContent = "멈추는 중…";
  try {
    await sendMessage({ type: "CANCEL_DOWNLOAD_RUN" });
    render(await sendMessage({ type: "GET_STATE" }));
  } catch (error) {
    showToast(friendlyError(error), "error");
    control.disabled = false;
    control.textContent = "그만 받기";
  }
}

async function openFolder(folder) {
  try {
    await sendMessage({ type: "OPEN_SAVED_FOLDER", payload: { folder } });
  } catch (error) {
    showToast(friendlyError(error), "error");
  }
}

function renderDockPath(courseRoot) {
  ui.dockHint.hidden = !courseRoot;
  const parts = String(courseRoot || "").split("/").filter(Boolean);
  ui.dockPath.textContent = parts.join(" › ");
  ui.dockPath.title = `다운로드/${parts.join("/")}/주차 폴더`;
}

async function runPageExport(type, done) {
  try {
    await sendMessage({ type });
    showToast(done, "success");
  } catch (error) {
    showToast(friendlyError(error), "error");
  }
}

async function sendMessage(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new Error(response?.error || "요청에 실패했어요.");
  return response.result;
}

// ---------------- toast ----------------

function showToast(text, tone = "info") {
  clearTimeout(view.toastTimer);
  ui.toast.className = `toast ${tone}`;
  ui.toast.querySelector(".toast-text").textContent = text;
  ui.toast.hidden = false;
  placeToast();
  // Errors stay until closed so they can be read; everything else fades on its own.
  if (tone !== "error") view.toastTimer = setTimeout(hideToast, 3200);
}

function hideToast() {
  clearTimeout(view.toastTimer);
  ui.toast.hidden = true;
}

function placeToast() {
  const dockHeight = ui.dock.hidden ? 0 : ui.dock.offsetHeight;
  ui.toast.style.setProperty("--toast-bottom", `${dockHeight + 12}px`);
}

function friendlyError(error) {
  const message = `${error?.message || error || ""}`;
  if (/Receiving end does not exist|Could not establish connection/i.test(message)) {
    return "페이지와 연결하지 못했어요. 강의실 페이지를 새로고침한 뒤 다시 시도해 주세요.";
  }
  if (/native messaging host not found|Access to the specified native messaging host is forbidden/i.test(message)) {
    return "다운로드 도우미가 설치되어 있지 않아요. 설치 안내를 따라 도우미를 설치해 주세요.";
  }
  // The popup is read fresh each time it opens, but the background keeps running
  // the version it started with until the extension is reloaded.
  if (/Unknown message type/i.test(message)) {
    return "확장 프로그램이 예전 버전으로 돌고 있어요. chrome://extensions에서 Eruri Downloader를 새로고침(↻)한 뒤 다시 열어 주세요.";
  }
  if (/unsupported message type/i.test(message)) {
    return "다운로드 도우미가 예전 버전이에요. 최신 도우미로 다시 설치해 주세요.";
  }
  if (/Cannot access|chrome:\/\//i.test(message)) {
    return "이 페이지에서는 쓸 수 없어요. 이루리나 강원LRS 강의실을 열어 주세요.";
  }
  return message || "알 수 없는 오류가 났어요.";
}

// ---------------- helpers ----------------

function normalizeUrl(url) {
  return String(url || "").replace(/&amp;/g, "&");
}

function isSaved(url) {
  const entry = view.savedIndex?.[normalizeUrl(url)];
  // Assignments saved before their attachments were count as not saved yet.
  if (entry?.files?.some((path) => path.endsWith("(과제 설명).md"))) return false;
  // A video counts only with the file the current mode saves: the .mp4, or with
  // "스크립트만" the script note.
  if (entry && view.items.find((item) => item.url === url)?.kind === "vod") {
    return vodEntrySaved(entry, { scriptOnly: view.scriptOnly });
  }
  return Boolean(entry);
}

// The deepest folder all these paths share ("이루리/2026-2학기/운영체제/03주차").
function commonFolder(folders) {
  const lists = folders.filter(Boolean).map((folder) => folder.split("/"));
  if (!lists.length) return "";
  const shared = [];
  for (let i = 0; i < lists[0].length; i += 1) {
    if (!lists.every((parts) => parts[i] === lists[0][i])) break;
    shared.push(lists[0][i]);
  }
  return shared.join("/");
}

function formatDay(time) {
  const date = new Date(time || "");
  return Number.isNaN(date.getTime()) ? "" : `${date.getMonth() + 1}월 ${date.getDate()}일`;
}

// A site's main page (dashboard), where the popup offers the enrolled courses.
function isEruriMain(url) {
  try {
    const parsed = new URL(url);
    return isSupportedUrl(url) && ["/", "/index.php", "/my/", "/my/index.php"].includes(parsed.pathname);
  } catch {
    return false;
  }
}

// The last scanned page, if it is the page in front (quiz review, assignment...).
function currentPageDiagnostic(state) {
  const page = state.pageDiagnostic;
  return page && page.url === view.activeTab?.url ? page : null;
}

function coursesOf(state) {
  const page = state.pageDiagnostic;
  return page && isEruriMain(page.url) ? page.courses || [] : [];
}

function hasCourseList(diagnostic) {
  if (!courseIdOf(diagnostic?.url)) return false;
  return Boolean(diagnostic?.courseMap?.weeks?.some((week) => (week.activities || []).some(isSelectable)));
}

function listKeyOf(diagnostic) {
  const urls = (diagnostic.courseMap.activities || []).map((item) => item.url).join("|");
  let hash = 0;
  for (let i = 0; i < urls.length; i += 1) hash = (hash * 31 + urls.charCodeAt(i)) | 0;
  return `${diagnostic.url}#${urls.length}:${hash}`;
}

function courseNameOf(diagnostic) {
  return stripSiteTitle(diagnostic?.title || "")
    .replace(/^강좌:\s*/, "")
    .trim() || "강좌";
}

function courseIdOf(url) {
  try {
    const parsed = new URL(url);
    if (!isSupportedUrl(url) || parsed.pathname !== "/course/view.php") return "";
    return parsed.searchParams.get("id") || "";
  } catch {
    return "";
  }
}

function sameCourse(a, b) {
  const id = courseIdOf(a);
  return Boolean(id) && id === courseIdOf(b) && sameSite(a, b);
}

function sameSite(a, b) {
  return Boolean(siteOf(a)) && siteOf(a) === siteOf(b);
}

function isEruri(url) {
  return isSupportedUrl(url);
}

function kindOf(type) {
  if (type === "file") return "material";
  if (type === "assign-submission") return "assign";
  return KINDS[type] ? type : "material";
}

function countKinds(items) {
  const counts = {};
  for (const item of items) {
    const kind = item.kind || kindOf(item.type);
    counts[kind] = (counts[kind] || 0) + 1;
  }
  return Object.fromEntries(Object.keys(KINDS).filter((kind) => counts[kind]).map((kind) => [kind, counts[kind]]));
}

// "[참고] 수업 녹화 영상" -> tag "참고", title "수업 녹화 영상"
function splitTag(text) {
  const match = text.match(/^\[([^\]]{1,10})\]\s*(.+)$/);
  return match ? { tag: match[1], title: match[2] } : { tag: "", title: text };
}

function stripTag(text) {
  return splitTag(text).title;
}

function isSelectable(activity) {
  if (!activity?.url) return false;
  if (["vod", "material", "file", "assign-submission"].includes(activity.type)) return true;
  if (activity.type === "quiz" || activity.type === "assign") {
    if (/[?&]lang=(ko|en)\b/i.test(activity.url)) return false;
    if (/^(한국어|English)\s*[‎(]/u.test(activity.title || "")) return false;
    return /\/mod\/(quiz|assign)\/view\.php\?id=\d+/i.test(activity.url.replace(/&amp;/g, "&"));
  }
  return false;
}

function formatAgo(time) {
  const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (seconds < 60) return "방금";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}분 전`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}시간 전`;
  return `${Math.floor(seconds / 86400)}일 전`;
}

function formatElapsed(startedAt) {
  const start = Date.parse(startedAt || "");
  return Number.isFinite(start) ? formatSeconds(Math.max(0, Math.floor((Date.now() - start) / 1000))) : "";
}

function formatDuration(startedAt, finishedAt) {
  const start = Date.parse(startedAt || "");
  const end = Date.parse(finishedAt || "");
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  return `${formatSeconds(Math.max(0, Math.floor((end - start) / 1000)))} 걸렸어요`;
}

function formatSeconds(seconds) {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes >= 60) return `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
  return minutes ? `${minutes}분 ${String(rest).padStart(2, "0")}초` : `${rest}초`;
}

function button(className, text, onClick) {
  const node = el("button", { type: "button", className, textContent: text });
  node.addEventListener("click", onClick);
  return node;
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) node[key] = value;
  node.append(...children.filter((child) => child !== ""));
  return node;
}
