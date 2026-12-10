// Running a selected download plan, sequentially, with cancellation.

import { normalizeActivityUrl, enrichPlannedActivity, termLabelForDiagnostic } from "./lib/paths.js";
import { downloadAssign } from "./assign.js";
import { downloadMaterial } from "./materials.js";
import { downloadQuiz } from "./quiz.js";
import {
  activeRun,
  updateActivityProgress,
  resetActiveRun,
  isDownloadCancelledError,
  assertNotCancelled,
  untrackRunTab,
  cancellableSleep
} from "./state.js";
import { collectVod } from "./vod.js";
import { readSavedIndex, isAlreadySaved, recordSaved } from "./saved.js";
import { applyRunOptions } from "./lib/saved-entry.js";
import { isCourseHomeDiagnostic } from "./lib/classify.js";

export async function startSelectedDownloads(payload) {
  const { runState = null } = await chrome.storage.local.get("runState");
  if (runState?.status === "running") {
    throw new Error("이미 다운로드가 실행 중입니다.");
  }

  runSelectedDownloads(payload).catch(async (error) => {
    if (isDownloadCancelledError(error)) return;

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
    resetActiveRun();
  });
  return { started: true };
}

export async function cancelActiveDownloadRun() {
  const { runState = null } = await chrome.storage.local.get("runState");
  if (!runState || runState.status !== "running") {
    throw new Error("취소할 다운로드가 없습니다.");
  }

  activeRun.cancelled = true;

  if (activeRun.nativePort) {
    try {
      activeRun.nativePort.disconnect();
    } catch {
      /* ignore */
    }
    activeRun.nativePort = null;
  }

  for (const tabId of [...activeRun.tabIds]) {
    await chrome.tabs.remove(tabId).catch(() => null);
    untrackRunTab(tabId);
  }

  const cancelledAt = new Date().toISOString();
  await chrome.storage.local.set({
    runState: {
      ...runState,
      status: "cancelled",
      current: "",
      progress: {
        label: "취소됨",
        percent: runState.progress?.percent || 0,
        indeterminate: false,
        updatedAt: cancelledAt
      },
      finishedAt: cancelledAt,
      updatedAt: cancelledAt
    }
  });

  return { cancelled: true };
}

export async function runSelectedDownloads(payload) {
  resetActiveRun();
  const plan = await buildSelectedPlan(payload);
  const state = {
    status: "running",
    scriptOnly: Boolean(payload?.scriptOnly),
    startedAt: new Date().toISOString(),
    finishedAt: null,
    total: plan.activities.length,
    done: 0,
    failed: 0,
    skipped: 0,
    current: "",
    progress: null,
    updatedAt: new Date().toISOString(),
    results: []
  };
  await chrome.storage.local.set({ runState: state });
  const savedIndex = await readSavedIndex();

  for (const activity of plan.activities) {
    try {
      assertNotCancelled();
      state.current = activity.title;
      state.updatedAt = new Date().toISOString();
      await updateActivityProgress(activity, { label: "작업 준비 중", percent: 0, indeterminate: true });
      try {
        if (await isAlreadySaved(activity, savedIndex)) {
          state.results.push({ activity, ok: true, skipped: true, finishedAt: new Date().toISOString() });
          state.done += 1;
          state.skipped += 1;
          state.updatedAt = new Date().toISOString();
          await chrome.storage.local.set({ runState: state });
          continue;
        }

        const result =
          activity.type === "vod"
            ? await collectVod(activity)
            : activity.type === "assign"
              ? await downloadAssign(activity)
              : activity.type === "quiz"
                ? await downloadQuiz(activity)
                : await downloadMaterial(activity);
        state.results.push(result);
        await recordSaved(result);
        state.done += 1;
        state.updatedAt = new Date().toISOString();
        state.progress = { percent: 100, label: "완료", updatedAt: state.updatedAt };
      } catch (error) {
        if (isDownloadCancelledError(error)) throw error;

        state.failed += 1;
        state.updatedAt = new Date().toISOString();
        state.progress = { percent: 0, label: "실패", updatedAt: state.updatedAt };
        state.results.push({
          activity,
          ok: false,
          error: error.message,
          finishedAt: new Date().toISOString()
        });
      }
      await chrome.storage.local.set({ runState: state });
      await cancellableSleep(700);
    } catch (error) {
      if (!isDownloadCancelledError(error)) throw error;

      state.status = "cancelled";
      state.current = "";
      state.progress = {
        label: "취소됨",
        percent: state.progress?.percent || 0,
        indeterminate: false,
        updatedAt: new Date().toISOString()
      };
      state.finishedAt = new Date().toISOString();
      state.updatedAt = state.finishedAt;
      await chrome.storage.local.set({ runState: state });
      break;
    }
  }

  if (state.status === "running") {
    state.status = "finished";
    state.current = "";
    state.progress = null;
    state.finishedAt = new Date().toISOString();
    state.updatedAt = state.finishedAt;
    await chrome.storage.local.set({ runState: state });
  }

  resetActiveRun();
  return state;
}

export async function buildSelectedPlan(payload) {
  const { lastDiagnostic = null } = await chrome.storage.local.get("lastDiagnostic");
  const courseMap = lastDiagnostic && isCourseHomeDiagnostic(lastDiagnostic) ? lastDiagnostic.courseMap : null;
  if (!courseMap) throw new Error("강좌 목록이 없어요. 강좌 홈에서 목록을 먼저 만들어 주세요.");

  const selectionWeekByUrl = new Map();
  for (const entry of payload?.selections || []) {
    if (!entry?.url) continue;
    const week = Number(entry.week);
    selectionWeekByUrl.set(
      normalizeActivityUrl(entry.url),
      Number.isFinite(week) && week > 0 ? week : null
    );
  }

  const selectedUrls = new Set(
    (payload?.selections?.length ? payload.selections.map((entry) => entry.url) : payload?.activityUrls || [])
      .map(normalizeActivityUrl)
  );

  const termLabel = termLabelForDiagnostic(lastDiagnostic);
  const activities = courseMap.activities
    .filter((activity) => selectedUrls.has(normalizeActivityUrl(activity.url)))
    .map((activity) => {
      const selectedWeek = selectionWeekByUrl.get(normalizeActivityUrl(activity.url));
      return enrichPlannedActivity(
        { ...activity, week: activity.week || selectedWeek || null },
        lastDiagnostic.title,
        { termLabel }
      );
    });

  if (!activities.length) throw new Error("No selected activities found.");

  return {
    source: {
      url: lastDiagnostic.url,
      title: lastDiagnostic.title
    },
    activities: applyRunOptions(activities, { scriptOnly: Boolean(payload?.scriptOnly) })
  };
}
