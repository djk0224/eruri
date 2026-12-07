// Popup: builds the week list from the last course-home scan, keeps the selection
// across popup openings, and shows the running download in a dock at the bottom.

const ERURI_HOME = "https://eruri.kangwon.ac.kr/";
const SELECTION_KEY = "popupSelection";
const DISMISSED_RUN_KEY = "popupDismissedRun";
const COLLAPSED_KEY = "popupCollapsedWeeks";
const EXPAND_ALL_LIMIT = 30;

const TYPE_INFO = {
  vod: { label: "영상", icon: '<path d="M8.5 6.5v11l9-5.5z"/>' },
  material: { label: "자료", icon: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4"/>' },
  quiz: { label: "시험", icon: '<path d="M9 11.5l2.2 2.2L15.5 9"/><rect x="4.5" y="4.5" width="15" height="15" rx="3"/>' },
  assign: { label: "과제", icon: '<path d="M5 19l1-4L15.5 5.5l3 3L9 18z"/><path d="M13.5 7.5l3 3"/>' }
};
const CHECK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const ALERT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7.5v6M12 17h.01"/><circle cx="12" cy="12" r="9"/></svg>';
const STOP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/></svg>';
const CHEVRON_ICON = '<svg class="chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

const $ = (selector) => document.querySelector(selector);
const nodes = {
  courseTitle: $("#courseTitle"),
  listMeta: $("#listMeta"),
  rescan: $("#rescan"),
  notice: $("#notice"),
  pageActions: $("#pageActions"),
  exportQuizReview: $("#exportQuizReview"),
  exportAssign: $("#exportAssign"),
  emptyState: $("#emptyState"),
  emptyTitle: $("#emptyTitle"),
  emptyText: $("#emptyText"),
  emptyAction: $("#emptyAction"),
  listView: $("#listView"),
  quickSelect: $("#quickSelect"),
  clearSelection: $("#clearSelection"),
  weekList: $("#weekList"),
  dock: $("#dock"),
  selectionBar: $("#selectionBar"),
  selectedCount: $("#selectedCount"),
  selectedBreakdown: $("#selectedBreakdown"),
  runButton: $("#runSelectedDownloads"),
  runPanel: $("#runPanel"),
  dockHint: $("#dockHint")
};

const view = {
  state: null,
  activeTab: null,
  listKey: "",
  activities: [],
  selected: new Set(),
  collapsed: new Set(),
  dismissedRun: "",
  scanning: false,
  starting: false,
  noticeTimer: null
};

nodes.rescan.addEventListener("click", () => scanCurrentPage());
nodes.emptyAction.addEventListener("click", onEmptyAction);
nodes.exportQuizReview.addEventListener("click", () => runPageExport("EXPORT_QUIZ_REVIEW", "퀴즈 답안을 저장했어요."));
nodes.exportAssign.addEventListener("click", () => runPageExport("EXPORT_ASSIGN", "과제를 저장했어요."));
nodes.clearSelection.addEventListener("click", () => setSelection([], false));
nodes.runButton.addEventListener("click", runSelectedDownloads);
nodes.notice.querySelector(".notice-close").addEventListener("click", hideNotice);

init().catch((error) => showNotice(error.message, "error"));

async function init() {
  const [tabs, stored] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    chrome.storage.local.get([SELECTION_KEY, DISMISSED_RUN_KEY, COLLAPSED_KEY])
  ]);
  view.activeTab = tabs[0] || null;
  view.dismissedRun = stored[DISMISSED_RUN_KEY] || "";
  view.collapsed = new Set(stored[COLLAPSED_KEY] || []);

  const state = await sendMessage({ type: "GET_STATE" });
  const savedSelection = stored[SELECTION_KEY];
  if (savedSelection && sameCourse(savedSelection.courseUrl, state.lastDiagnostic?.url)) {
    view.selected = new Set(savedSelection.urls || []);
  }
  render(state);
  maybeAutoScan(state);

  setInterval(() => {
    sendMessage({ type: "GET_STATE" }).then(render).catch(() => null);
  }, 1000);
}

// Opening the popup on another course's home page builds that course's list right away.
function maybeAutoScan(state) {
  const tabCourse = courseIdFromUrl(view.activeTab?.url);
  if (!tabCourse || state.runState?.status === "running") return;
  const listCourse = courseIdFromUrl(state.lastDiagnostic?.url);
  if (listCourse !== tabCourse || !hasCourseList(state.lastDiagnostic)) {
    scanCurrentPage({ quiet: true });
  }
}

// ---------- rendering ----------

function render(state) {
  view.state = state;
  const diagnostic = state.lastDiagnostic;
  const runState = state.runState || null;
  const running = runState?.status === "running";
  const hasList = hasCourseList(diagnostic);

  nodes.listView.hidden = !hasList;
  if (hasList) {
    const key = listKeyOf(diagnostic);
    if (key !== view.listKey) {
      view.listKey = key;
      buildWeekList(diagnostic.courseMap);
    }
    updateItemStates(runState);
    setListLocked(running);
    syncSelectionUi();
  }

  renderHeader(diagnostic, hasList);
  renderPageActions(diagnostic);
  renderEmptyState(hasList, diagnostic);

  const showRun = Boolean(runState) && runState.startedAt !== view.dismissedRun;
  nodes.dock.hidden = !hasList && !showRun;
  // While a run or its result is on screen the dock shows only that; the selection
  // bar comes back once the result is dismissed.
  nodes.selectionBar.hidden = showRun;
  renderRunPanel(showRun ? runState : null);
  nodes.dockHint.textContent = hasList
    ? `다운로드 폴더 › ${courseNameOf(diagnostic) || "강좌"} › 주차별로 저장돼요`
    : "";
  nodes.dockHint.hidden = !hasList || showRun;
}

function renderHeader(diagnostic, hasList) {
  const name = hasList ? courseNameOf(diagnostic) : "";
  nodes.courseTitle.textContent = name || "강의 다운로드";
  nodes.courseTitle.title = name;
  const savedAt = Date.parse(diagnostic?.savedAt || "");
  nodes.listMeta.hidden = !hasList || !Number.isFinite(savedAt);
  if (!nodes.listMeta.hidden) {
    nodes.listMeta.textContent = `목록 ${formatAgo(savedAt)} 만듦 · ${view.activities.length}개 항목`;
  }
  nodes.rescan.hidden = !hasList && !diagnostic;
  nodes.rescan.disabled = view.scanning;
  nodes.rescan.classList.toggle("is-busy", view.scanning);
}

function renderPageActions(diagnostic) {
  const hasQuiz = Boolean(diagnostic?.quizReview?.questions?.length);
  const assignPage = diagnostic?.assignPage;
  const hasAssign = Boolean(assignPage && (assignPage.description || assignPage.submissions?.length));
  nodes.exportQuizReview.hidden = !hasQuiz;
  nodes.exportAssign.hidden = !hasAssign;
  nodes.pageActions.hidden = !hasQuiz && !hasAssign;
}

function renderEmptyState(hasList, diagnostic) {
  nodes.emptyState.hidden = hasList;
  if (hasList) return;

  const onEruri = isEruriUrl(view.activeTab?.url);
  const onCourseHome = Boolean(courseIdFromUrl(view.activeTab?.url));
  if (view.scanning) {
    nodes.emptyTitle.textContent = "목록을 만드는 중이에요";
    nodes.emptyText.textContent = "강좌의 주차와 항목을 읽고 있어요. 잠시만 기다려 주세요.";
  } else if (!onEruri) {
    nodes.emptyTitle.textContent = "이루리에서 열어 주세요";
    nodes.emptyText.textContent = "강의실 첫 화면을 연 상태에서 확장 아이콘을 누르면 주차별 목록이 바로 만들어져요.";
  } else if (onCourseHome) {
    nodes.emptyTitle.textContent = "이 강좌의 목록을 만들어 볼까요?";
    nodes.emptyText.textContent = "주차별 영상과 학습자료를 찾아서 골라 받을 수 있게 정리해요.";
  } else {
    nodes.emptyTitle.textContent = "강좌 홈에서 목록을 만들어 주세요";
    nodes.emptyText.textContent = diagnostic
      ? "지금 페이지에는 주차 목록이 없어요. 강의실 첫 화면으로 이동해서 다시 만들어 주세요."
      : "이루리 강의실 첫 화면에서 열면 주차별 영상과 자료가 자동으로 정리돼요.";
  }
  nodes.emptyAction.textContent = view.scanning ? "만드는 중…" : onEruri ? "이 페이지에서 목록 만들기" : "이루리 열기";
  nodes.emptyAction.disabled = view.scanning;
}

function buildWeekList(courseMap) {
  nodes.weekList.replaceChildren();
  view.activities = [];
  const weeks = (courseMap.weeks || [])
    .map((week) => ({ ...week, items: (week.activities || []).filter(isSelectableActivity) }))
    .filter((week) => week.items.length);
  const totalItems = weeks.reduce((sum, week) => sum + week.items.length, 0);
  const defaultOpen = totalItems <= EXPAND_ALL_LIMIT;

  for (const week of weeks) {
    const weekKey = String(week.week || 0);
    const open = defaultOpen ? !view.collapsed.has(weekKey) : view.collapsed.has(`open:${weekKey}`);
    const section = el("section", { className: `week${open ? " is-open" : ""}` });
    section.dataset.week = weekKey;

    const weekCheckbox = el("input", { type: "checkbox" });
    weekCheckbox.dataset.weekCheck = weekKey;
    weekCheckbox.setAttribute("aria-label", `${weekLabel(week)} 전체 선택`);
    weekCheckbox.addEventListener("change", () => {
      const urls = week.items.map((item) => item.url);
      setSelection(urls, weekCheckbox.checked);
    });
    const checkWrap = el("label", { className: "week-check" }, [weekCheckbox]);

    const counts = countByType(week.items);
    const tags = el("span", { className: "week-tags" },
      Object.entries(counts).map(([type, count]) => el("span", { className: `tag ${type}`, textContent: `${TYPE_INFO[type].label} ${count}` }))
    );
    const picked = el("span", { className: "week-picked" });
    const toggle = el("button", { type: "button", className: "week-toggle" }, [
      el("span", { className: "week-name", textContent: weekLabel(week) }),
      tags,
      picked
    ]);
    toggle.insertAdjacentHTML("beforeend", CHEVRON_ICON);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.addEventListener("click", () => toggleWeek(section, toggle, weekKey, defaultOpen));

    const list = el("ul", { className: "items" });
    list.hidden = !open;
    for (const activity of week.items) {
      const weekNumber = week.week || activity.week || null;
      view.activities.push({ ...activity, selectedWeek: weekNumber });
      list.append(el("li", {}, [buildItem(activity, weekNumber)]));
    }

    section.append(el("div", { className: "week-head" }, [checkWrap, toggle]), list);
    nodes.weekList.append(section);
  }

  // Keep only selections that still exist in this list.
  const urls = new Set(view.activities.map((item) => item.url));
  view.selected = new Set([...view.selected].filter((url) => urls.has(url)));
  buildQuickSelect();
}

function buildItem(activity, weekNumber) {
  const type = normalizeType(activity.type);
  const checkbox = el("input", { type: "checkbox", checked: view.selected.has(activity.url) });
  checkbox.dataset.url = activity.url;
  checkbox.dataset.week = String(weekNumber || "");
  checkbox.addEventListener("change", () => setSelection([activity.url], checkbox.checked));

  const icon = el("span", { className: `type-icon ${type}`, title: TYPE_INFO[type].label });
  icon.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${TYPE_INFO[type].icon}</svg>`;

  const { prefix, rest } = splitTitlePrefix(activity.title || "제목 없음");
  const title = el("span", { className: "item-title", title: activity.title || "" });
  if (prefix) title.append(el("span", { className: "item-prefix", textContent: prefix }));
  title.append(document.createTextNode(rest));

  const label = el("label", { className: "item" }, [
    el("span", { className: "item-check" }, [checkbox]),
    icon,
    el("span", { className: "item-body" }, [title]),
    el("span", { className: "item-state" })
  ]);
  label.dataset.url = activity.url;
  return label;
}

function buildQuickSelect() {
  const counts = countByType(view.activities);
  const chips = [["all", "전체", view.activities.length]];
  for (const type of Object.keys(TYPE_INFO)) {
    if (counts[type]) chips.push([type, TYPE_INFO[type].label, counts[type]]);
  }
  nodes.quickSelect.replaceChildren(
    ...chips.map(([type, label, count]) => {
      const chip = el("button", { type: "button", className: "chip" }, [
        document.createTextNode(label),
        el("span", { className: "chip-count", textContent: String(count) })
      ]);
      chip.dataset.type = type;
      chip.title = type === "all" ? "모든 항목 선택/해제" : `${label} 모두 선택/해제`;
      chip.addEventListener("click", () => {
        const urls = urlsOfType(type);
        const allOn = urls.every((url) => view.selected.has(url));
        setSelection(urls, !allOn);
      });
      return chip;
    })
  );
}

function toggleWeek(section, toggle, weekKey, defaultOpen) {
  const open = !section.classList.contains("is-open");
  section.classList.toggle("is-open", open);
  toggle.setAttribute("aria-expanded", String(open));
  section.querySelector(".items").hidden = !open;
  // Remember the exception to the default so the layout survives reopening the popup.
  const key = defaultOpen ? weekKey : `open:${weekKey}`;
  const isException = defaultOpen ? !open : open;
  if (isException) view.collapsed.add(key);
  else view.collapsed.delete(key);
  chrome.storage.local.set({ [COLLAPSED_KEY]: [...view.collapsed] }).catch(() => null);
}

// ---------- selection ----------

function setSelection(urls, checked) {
  if (!urls.length && !checked) {
    view.selected.clear();
  } else {
    for (const url of urls) {
      if (checked) view.selected.add(url);
      else view.selected.delete(url);
    }
  }
  syncSelectionUi();
  chrome.storage.local
    .set({ [SELECTION_KEY]: { courseUrl: view.state?.lastDiagnostic?.url || "", urls: [...view.selected] } })
    .catch(() => null);
}

function syncSelectionUi() {
  for (const box of nodes.weekList.querySelectorAll("input[data-url]")) {
    box.checked = view.selected.has(box.dataset.url);
  }
  for (const section of nodes.weekList.querySelectorAll(".week")) {
    const boxes = [...section.querySelectorAll("input[data-url]")];
    const count = boxes.filter((box) => box.checked).length;
    const weekBox = section.querySelector("input[data-week-check]");
    weekBox.checked = count > 0 && count === boxes.length;
    weekBox.indeterminate = count > 0 && count < boxes.length;
    section.classList.toggle("has-selection", count > 0);
    section.querySelector(".week-picked").textContent = count ? `${count}/${boxes.length}` : "";
  }
  for (const chip of nodes.quickSelect.querySelectorAll(".chip")) {
    const urls = urlsOfType(chip.dataset.type);
    chip.setAttribute("aria-pressed", String(urls.length > 0 && urls.every((url) => view.selected.has(url))));
  }

  const selected = view.activities.filter((item) => view.selected.has(item.url));
  nodes.clearSelection.hidden = !selected.length || view.state?.runState?.status === "running";
  nodes.selectedCount.textContent = selected.length ? `${selected.length}개 선택` : "받을 항목을 골라 주세요";
  const counts = countByType(selected);
  nodes.selectedBreakdown.textContent = selected.length
    ? Object.entries(counts).map(([type, count]) => `${TYPE_INFO[type].label} ${count}`).join(" · ")
    : "위의 칩으로 한 번에 고를 수 있어요";
  nodes.runButton.disabled = !selected.length || view.starting || view.state?.runState?.status === "running";
}

function setListLocked(locked) {
  for (const input of nodes.weekList.querySelectorAll("input")) input.disabled = locked;
  for (const chip of nodes.quickSelect.querySelectorAll(".chip")) chip.disabled = locked;
}

// ---------- run status ----------

function updateItemStates(runState) {
  const visible = runState && runState.startedAt !== view.dismissedRun;
  const results = new Map();
  for (const result of visible ? runState.results || [] : []) {
    if (result.activity?.url) results.set(result.activity.url, result);
  }
  const runningTitle = visible && runState.status === "running" ? runState.current : "";

  for (const item of nodes.weekList.querySelectorAll(".item")) {
    const result = results.get(item.dataset.url);
    const state = item.querySelector(".item-state");
    const title = item.querySelector(".item-title").title;
    const isRunning = !result && runningTitle && title === runningTitle;

    const kind = result ? (result.ok === false ? "failed" : "done") : isRunning ? "running" : "";
    if (state.dataset.kind !== kind) {
      state.dataset.kind = kind;
      state.className = `item-state${kind ? ` ${kind}` : ""}`;
      state.innerHTML = kind === "done" ? CHECK_ICON : kind === "failed" ? ALERT_ICON : "";
    }
    // The dock lists failures with their reasons; in the list a hover is enough.
    state.title = kind === "done" ? "받음" : kind === "failed" ? `실패: ${result.error || "알 수 없는 오류"}` : kind === "running" ? "받는 중" : "";
    item.classList.toggle("is-running", Boolean(isRunning));
  }
}

function renderRunPanel(runState) {
  nodes.runPanel.hidden = !runState;
  if (!runState) {
    nodes.runPanel.replaceChildren();
    return;
  }
  if (runState.status === "running") {
    renderRunningPanel(runState);
  } else {
    renderFinishedPanel(runState);
  }
}

function renderRunningPanel(runState) {
  const progress = runState.progress || {};
  const total = Math.max(runState.total || 0, 1);
  const finished = (runState.done || 0) + (runState.failed || 0);
  const itemPercent = Math.max(0, Math.min(100, progress.percent || 0));
  const overall = Math.min(100, ((finished + itemPercent / 100) / total) * 100);
  const waiting = Boolean(progress.indeterminate);

  let panel = nodes.runPanel.querySelector(".is-running-panel");
  if (!panel) {
    const cancel = el("button", { type: "button", className: "btn danger small", textContent: "취소" });
    cancel.addEventListener("click", () => cancelDownloads(cancel));
    panel = el("div", { className: "is-running-panel" }, [
      el("div", { className: "run-head" }, [
        el("span", { className: "run-title", textContent: "다운로드 중" }),
        el("span", { className: "run-count" })
      ]),
      el("p", { className: "run-current" }),
      el("div", { className: "bar" }, [el("i")]),
      el("div", { className: "run-meta" }, [el("span", { className: "run-step" }), el("span", { className: "run-time" })]),
      el("div", { className: "run-actions" }, [cancel])
    ]);
    nodes.runPanel.replaceChildren(panel);
  }

  panel.querySelector(".run-count").textContent = `${finished} / ${runState.total || 0}${runState.failed ? ` · 실패 ${runState.failed}` : ""}`;
  const current = panel.querySelector(".run-current");
  current.textContent = runState.current || "준비 중…";
  current.title = runState.current || "";
  const bar = panel.querySelector(".bar");
  bar.classList.toggle("is-waiting", waiting);
  bar.firstChild.style.width = `${Math.max(overall, 2)}%`;
  panel.querySelector(".run-step").textContent = [
    progress.label || "진행 중",
    waiting ? "" : `${Math.round(itemPercent)}%`,
    progress.speed || ""
  ].filter(Boolean).join(" · ");
  panel.querySelector(".run-time").textContent = formatElapsed(runState.startedAt);
}

function renderFinishedPanel(runState) {
  const key = `${runState.startedAt}|${runState.status}|${runState.done}|${runState.failed}`;
  if (nodes.runPanel.dataset.key === key) return;
  nodes.runPanel.dataset.key = key;

  const failures = (runState.results || []).filter((item) => item.ok === false);
  const done = runState.done || 0;
  const total = runState.total || 0;
  let tone = "success";
  let icon = CHECK_ICON;
  let title;
  let message = "";

  if (runState.status === "cancelled") {
    tone = "";
    icon = STOP_ICON;
    title = "다운로드를 취소했어요";
    message = `${done}개는 받았어요.`;
  } else if (runState.status === "interrupted" || runState.status === "failed") {
    tone = "danger";
    icon = ALERT_ICON;
    title = runState.status === "interrupted" ? "다운로드가 중단됐어요" : "다운로드를 시작하지 못했어요";
    message = runState.error || "";
  } else if (failures.length) {
    tone = "danger";
    icon = ALERT_ICON;
    title = `${total}개 중 ${failures.length}개를 받지 못했어요`;
  } else {
    title = `${done}개 모두 받았어요`;
  }

  const heading = el("span", { className: `run-title ${tone}` });
  heading.innerHTML = icon;
  heading.append(document.createTextNode(title));
  const children = [
    el("div", { className: "run-head" }, [heading, el("span", { className: "run-count", textContent: formatDuration(runState.startedAt, runState.finishedAt) })])
  ];
  if (message) children.push(el("p", { className: "run-message", textContent: message }));

  if (failures.length) {
    children.push(
      el("ul", { className: "failure-list" },
        failures.map((item) =>
          el("li", {}, [
            el("div", { className: "failure-title", textContent: failureTitle(item.activity) }),
            el("div", { className: "failure-error", textContent: item.error || "알 수 없는 오류" })
          ])
        )
      )
    );
  }

  const actions = [];
  const retryUrls = failures.map((item) => item.activity?.url).filter((url) => view.activities.some((a) => a.url === url));
  if (retryUrls.length) {
    const retry = el("button", { type: "button", className: "btn secondary small", textContent: "실패한 항목만 다시 고르기" });
    retry.addEventListener("click", () => {
      setSelection([], false);
      setSelection(retryUrls, true);
      dismissRun(runState);
    });
    actions.push(retry);
  } else if (runState.status === "cancelled" || runState.status === "interrupted") {
    // The selection is still saved; drop what already arrived so a second run continues.
    const received = new Set((runState.results || []).filter((item) => item.ok !== false).map((item) => item.activity?.url));
    const remaining = [...view.selected].filter((url) => !received.has(url));
    if (remaining.length && received.size) {
      const resume = el("button", { type: "button", className: "btn secondary small", textContent: `남은 ${remaining.length}개 다시 고르기` });
      resume.addEventListener("click", () => {
        setSelection([...received], false);
        dismissRun(runState);
      });
      actions.push(resume);
    }
  }
  const close = el("button", { type: "button", className: `btn ${actions.length ? "secondary" : "primary"} small`, textContent: "확인" });
  close.addEventListener("click", () => dismissRun(runState));
  actions.push(close);
  children.push(el("div", { className: "run-actions" }, actions));

  nodes.runPanel.replaceChildren(...children);
}

function dismissRun(runState) {
  view.dismissedRun = runState.startedAt || "";
  nodes.runPanel.dataset.key = "";
  chrome.storage.local.set({ [DISMISSED_RUN_KEY]: view.dismissedRun }).catch(() => null);
  if (view.state) render(view.state);
}

// ---------- actions ----------

async function onEmptyAction() {
  if (!isEruriUrl(view.activeTab?.url)) {
    await chrome.tabs.create({ url: ERURI_HOME });
    window.close();
    return;
  }
  scanCurrentPage();
}

async function scanCurrentPage({ quiet = false } = {}) {
  if (view.scanning) return;
  view.scanning = true;
  if (view.state) render(view.state);
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error("지금 탭을 찾지 못했어요.");
    view.activeTab = tab;
    await sendMessage({ type: "RUN_PAGE_DIAGNOSTIC", payload: { tabId: tab.id } });
    view.scanning = false;
    const state = await sendMessage({ type: "GET_STATE" });
    render(state);
    if (hasCourseList(state.lastDiagnostic)) {
      if (!quiet) showNotice(`목록을 새로 만들었어요. ${view.activities.length}개 항목을 찾았어요.`, "success");
    } else if (!state.lastDiagnostic?.quizReview && !state.lastDiagnostic?.assignPage) {
      showNotice("이 페이지에서는 주차 목록을 찾지 못했어요. 강의실 첫 화면에서 다시 시도해 주세요.", "info");
    }
  } catch (error) {
    showNotice(friendlyError(error), "error");
  } finally {
    view.scanning = false;
    if (view.state) render(view.state);
  }
}

async function runSelectedDownloads() {
  const selections = view.activities
    .filter((item) => view.selected.has(item.url))
    .map((item) => ({ url: item.url, week: parseWeek(item.selectedWeek) }));
  if (!selections.length) return;

  view.starting = true;
  syncSelectionUi();
  try {
    await sendMessage({ type: "RUN_SELECTED_DOWNLOADS", payload: { selections } });
    hideNotice();
    render(await sendMessage({ type: "GET_STATE" }));
  } catch (error) {
    showNotice(friendlyError(error), "error");
  } finally {
    view.starting = false;
    syncSelectionUi();
  }
}

async function cancelDownloads(button) {
  button.disabled = true;
  button.textContent = "취소하는 중…";
  try {
    await sendMessage({ type: "CANCEL_DOWNLOAD_RUN" });
    render(await sendMessage({ type: "GET_STATE" }));
  } catch (error) {
    showNotice(friendlyError(error), "error");
    button.disabled = false;
    button.textContent = "취소";
  }
}

async function runPageExport(type, successText) {
  try {
    await sendMessage({ type });
    showNotice(successText, "success");
  } catch (error) {
    showNotice(friendlyError(error), "error");
  }
}

async function sendMessage(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new Error(response?.error || "요청에 실패했어요.");
  return response.result;
}

// ---------- notice ----------

function showNotice(text, tone = "info", { actionLabel = "", onAction = null } = {}) {
  clearTimeout(view.noticeTimer);
  nodes.notice.className = `notice ${tone}`;
  nodes.notice.querySelector(".notice-text").textContent = text;
  const action = nodes.notice.querySelector(".notice-action");
  action.hidden = !actionLabel;
  action.textContent = actionLabel;
  action.onclick = onAction;
  nodes.notice.hidden = false;
  if (tone === "success") view.noticeTimer = setTimeout(hideNotice, 3500);
}

function hideNotice() {
  clearTimeout(view.noticeTimer);
  nodes.notice.hidden = true;
}

function friendlyError(error) {
  const message = `${error?.message || error || ""}`;
  if (/Receiving end does not exist|Could not establish connection/i.test(message)) {
    return "페이지와 연결하지 못했어요. 이루리 페이지를 새로고침한 뒤 다시 시도해 주세요.";
  }
  if (/Cannot access|chrome:\/\//i.test(message)) {
    return "이 페이지에서는 사용할 수 없어요. 이루리 강의실을 열어 주세요.";
  }
  return message || "알 수 없는 오류가 났어요.";
}

// ---------- helpers ----------

function hasCourseList(diagnostic) {
  return Boolean(diagnostic?.courseMap?.weeks?.some((week) => (week.activities || []).some(isSelectableActivity)));
}

function listKeyOf(diagnostic) {
  const urls = (diagnostic.courseMap.activities || []).map((item) => item.url).join("|");
  return `${diagnostic.url}#${urls.length}:${hashString(urls)}`;
}

function hashString(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return hash;
}

function courseNameOf(diagnostic) {
  return (diagnostic?.title || "")
    .replace(/^강좌:\s*/, "")
    .replace(/\s*\|\s*강원대학교LXP\s*$/, "")
    .trim();
}

function courseIdFromUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== "eruri.kangwon.ac.kr" || parsed.pathname !== "/course/view.php") return "";
    return parsed.searchParams.get("id") || "";
  } catch {
    return "";
  }
}

function sameCourse(a, b) {
  const id = courseIdFromUrl(a);
  return Boolean(id) && id === courseIdFromUrl(b);
}

function isEruriUrl(url) {
  try {
    return new URL(url).hostname === "eruri.kangwon.ac.kr";
  } catch {
    return false;
  }
}

function weekLabel(week) {
  const number = Number(week.week);
  return Number.isFinite(number) && number > 0 ? `${number}주차` : week.title || "기타";
}

function normalizeType(type) {
  if (type === "file") return "material";
  if (type === "assign-submission") return "assign";
  return TYPE_INFO[type] ? type : "material";
}

function countByType(items) {
  const counts = {};
  for (const item of items) {
    const type = normalizeType(item.type);
    counts[type] = (counts[type] || 0) + 1;
  }
  return Object.fromEntries(Object.keys(TYPE_INFO).filter((type) => counts[type]).map((type) => [type, counts[type]]));
}

function urlsOfType(type) {
  return view.activities
    .filter((item) => type === "all" || normalizeType(item.type) === type)
    .map((item) => item.url);
}

// "[참고] 수업 녹화 영상" → a muted "[참고]" and the rest of the title.
function splitTitlePrefix(title) {
  const match = title.match(/^(\[[^\]]{1,10}\])\s*(.+)$/);
  return match ? { prefix: match[1], rest: match[2] } : { prefix: "", rest: title };
}

function failureTitle(activity = {}) {
  const week = activity.week ? `${activity.week}주차 · ` : "";
  return `${week}${activity.title || "다운로드 실행"}`;
}

function parseWeek(value) {
  const week = Number(value);
  return Number.isFinite(week) && week > 0 ? week : null;
}

function isSelectableActivity(activity) {
  if (!activity?.url) return false;

  if (activity.type === "vod" || activity.type === "material" || activity.type === "file" || activity.type === "assign-submission") {
    return true;
  }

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
  if (!Number.isFinite(start)) return "";
  return formatSeconds(Math.max(0, Math.floor((Date.now() - start) / 1000)));
}

function formatDuration(startedAt, finishedAt) {
  const start = Date.parse(startedAt || "");
  const end = Date.parse(finishedAt || "");
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  return `${formatSeconds(Math.max(0, Math.floor((end - start) / 1000)))} 걸림`;
}

function formatSeconds(seconds) {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes >= 60) return `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
  return minutes ? `${minutes}분 ${String(rest).padStart(2, "0")}초` : `${rest}초`;
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "hidden") node.hidden = value;
    else node[key] = value;
  }
  node.append(...children);
  return node;
}
