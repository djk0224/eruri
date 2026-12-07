import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import {
  DownloadCancelledError,
  activeRun,
  assertNotCancelled,
  readCapturedStreamUrls,
  recoverInterruptedRun,
  resetActiveRun,
  getState,
  resolveCourseRoot,
  saveDiagnostic,
  trackRunTab,
  updateActivityProgress,
  updateCapturedRequests
} from "../src/background/state.js";

// chrome.storage.local stand-in whose get/set resolve after a random delay, so
// concurrent callers interleave the way they do in a real service worker.
let store;
function installChromeMock(initial = {}) {
  store = structuredClone(initial);
  const delay = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 10));
  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          await delay();
          const list = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(list.filter((k) => k in store).map((k) => [k, structuredClone(store[k])]));
        },
        async set(values) {
          await delay();
          Object.assign(store, structuredClone(values));
        }
      }
    }
  };
}

beforeEach(() => {
  installChromeMock();
  resetActiveRun();
});

test("updateCapturedRequests keeps every record when writes overlap", async () => {
  const urls = Array.from({ length: 20 }, (_, i) => `https://cdn/x/${i}.m3u8`);
  await Promise.all(
    urls.map((url) => updateCapturedRequests((list) => [{ url, tabId: 1 }, ...list]))
  );
  assert.equal(store.capturedRequests.length, urls.length);
  assert.deepEqual(new Set(store.capturedRequests.map((r) => r.url)), new Set(urls));
});

test("a failing update does not block later updates", async () => {
  await assert.rejects(updateCapturedRequests(() => { throw new Error("boom"); }), /boom/);
  await updateCapturedRequests(() => [{ url: "after" }]);
  assert.deepEqual(store.capturedRequests, [{ url: "after" }]);
});

test("readCapturedStreamUrls picks this tab's m3u8 and Korean subtitle", async () => {
  installChromeMock({
    capturedRequests: [
      { tabId: 2, kind: "video", url: "https://cdn/other.m3u8" },
      { tabId: 1, kind: "subtitle", url: "https://cdn/sub_en.vtt" },
      { tabId: 1, kind: "subtitle", url: "https://cdn/sub_ko-KR.vtt" },
      { tabId: 1, kind: "video", url: "https://cdn/master.m3u8" }
    ]
  });
  const result = await readCapturedStreamUrls(1);
  assert.equal(result.hlsUrl, "https://cdn/master.m3u8");
  assert.equal(result.koSubtitleUrl, "https://cdn/sub_ko-KR.vtt");
  assert.equal(result.tabRequests.length, 3);
});

test("readCapturedStreamUrls does not use an English-only subtitle on the Eruri host", async () => {
  installChromeMock({
    capturedRequests: [
      { tabId: 1, kind: "subtitle", url: "https://eruri.kangwon.ac.kr/subtitle/en.vtt" },
      { tabId: 1, kind: "video", url: "https://cdn/master.m3u8" }
    ]
  });
  assert.equal((await readCapturedStreamUrls(1)).koSubtitleUrl, "");
});

test("readCapturedStreamUrls falls back to an untagged subtitle", async () => {
  installChromeMock({
    capturedRequests: [
      { tabId: 1, kind: "subtitle", url: "https://eruri.kangwon.ac.kr/subtitle/en.vtt" },
      { tabId: 1, kind: "subtitle", url: "https://eruri.kangwon.ac.kr/caption/777.vtt" }
    ]
  });
  assert.equal((await readCapturedStreamUrls(1)).koSubtitleUrl, "https://eruri.kangwon.ac.kr/caption/777.vtt");
});

test("recoverInterruptedRun marks a leftover running run as interrupted", async () => {
  installChromeMock({ runState: { status: "running", done: 2, total: 5, progress: { percent: 40 } } });
  await recoverInterruptedRun();
  assert.equal(store.runState.status, "interrupted");
  assert.equal(store.runState.done, 2);
  assert.equal(store.runState.progress.percent, 40);
  assert.ok(store.runState.error);
});

test("recoverInterruptedRun leaves finished runs alone", async () => {
  installChromeMock({ runState: { status: "finished", done: 5, total: 5 } });
  await recoverInterruptedRun();
  assert.equal(store.runState.status, "finished");
  assert.equal(store.runState.error, undefined);
});

test("saveDiagnostic keeps the course list when a run tab reports its page", async () => {
  const courseHome = {
    url: "https://eruri.kangwon.ac.kr/course/view.php?id=1",
    title: "강좌: 운영체제 | 강원대학교LXP",
    courseMap: { weeks: [{ week: 1 }], activities: [{ url: "https://x/vod" }], termStart: "2026-09-01" }
  };
  await saveDiagnostic(courseHome, { id: 10, url: courseHome.url, title: courseHome.title });
  assert.equal(store.lastDiagnostic.url, courseHome.url);
  assert.equal(store.courseHomeContext.courseName, "운영체제");
  assert.equal(store.courseHomeContext.termStart, "2026-09-01");
  assert.equal(await resolveCourseRoot({ diagnostic: { title: "퀴즈 검토" } }), "이루리/2026-2학기/운영체제");

  trackRunTab(55);
  const vodPage = { url: "https://eruri.kangwon.ac.kr/mod/vod/view.php?id=9", title: "1강" };
  const returned = await saveDiagnostic(vodPage, { id: 55, url: vodPage.url, title: "1강" });
  assert.equal(returned.url, vodPage.url, "the caller still gets the run tab's diagnostic");
  assert.equal(store.lastDiagnostic.url, courseHome.url, "the stored course list is untouched");
  assert.ok(store.watchedTabIds.includes(55));
});

test("cancellation flag raises DownloadCancelledError until reset", () => {
  assertNotCancelled();
  activeRun.cancelled = true;
  assert.throws(assertNotCancelled, DownloadCancelledError);
  resetActiveRun();
  assertNotCancelled();
});

test("updateActivityProgress only writes while a run is active and clamps percent", async () => {
  await updateActivityProgress({ title: "a" }, { label: "x", percent: 50 });
  assert.equal(store.runState, undefined);

  installChromeMock({ runState: { status: "running" } });
  await updateActivityProgress({ title: "강의 1" }, { label: "영상", percent: 140.4 });
  assert.equal(store.runState.current, "강의 1");
  assert.equal(store.runState.progress.percent, 100);
});

test("scanning the main page keeps the course list and never becomes one", async () => {
  const courseHome = {
    url: "https://eruri.kangwon.ac.kr/course/view.php?id=23782",
    title: "AI융합기초수학 (1) | 강원대학교LXP",
    courseMap: { weeks: [{ week: 7 }], activities: [{ url: "https://x/vod" }] }
  };
  await saveDiagnostic(courseHome, { id: 1, url: courseHome.url, title: courseHome.title });

  // The dashboard links activities of several courses in its to-do list.
  const main = {
    url: "https://eruri.kangwon.ac.kr/",
    title: "메인 | 강원대학교LXP",
    courseMap: { weeks: [{ week: 12 }], activities: [{ url: "https://x/a" }, { url: "https://y/b" }] },
    courses: [{ id: "18381", url: "https://eruri.kangwon.ac.kr/course/view.php?id=18381", title: "AI문해력과비판적사고 (1)" }]
  };
  await saveDiagnostic(main, { id: 1, url: main.url, title: main.title });

  assert.equal(store.lastDiagnostic.url, courseHome.url, "the course list is untouched");
  assert.equal(store.pageDiagnostic.url, main.url, "the main page is the last scanned page");
  const state = await getState();
  assert.equal(state.lastDiagnostic.url, courseHome.url);
  assert.equal(state.courseRoot.endsWith("/AI융합기초수학 (1)"), true);
  assert.equal(state.pageDiagnostic.courses.length, 1);
});

test("a main-page list saved by an older version is not shown as a course", async () => {
  installChromeMock({
    lastDiagnostic: {
      url: "https://eruri.kangwon.ac.kr/",
      title: "메인 | 강원대학교LXP",
      courseMap: { weeks: [{ week: 12 }], activities: [{ url: "https://x/a" }] }
    }
  });
  const state = await getState();
  assert.equal(state.lastDiagnostic, null);
  assert.equal(state.courseRoot, "");
});

test("a course read from the main page becomes the list and keeps the main page", async () => {
  const mainUrl = "https://eruri.kangwon.ac.kr/";
  await saveDiagnostic(
    { url: mainUrl, title: "메인 | 강원대학교LXP", courses: [{ id: "18381", title: "운영체제", term: "2026-2학기" }] },
    { id: 1, url: mainUrl, title: "메인" }
  );
  const remote = {
    url: "https://eruri.kangwon.ac.kr/course/view.php?id=18381",
    title: "강좌: 운영체제 | 강원대학교LXP",
    readFrom: mainUrl,
    links: [],
    courseMap: { termLabel: "2026-2학기", weeks: [{ week: 1 }], activities: [{ url: "https://x/vod", week: 1 }] }
  };
  await saveDiagnostic(remote, { id: 1, url: mainUrl, title: "메인" });

  assert.equal(store.lastDiagnostic.url, remote.url, "the picked course is the list");
  assert.equal(store.pageDiagnostic.url, mainUrl, "the main page's course picker stays");
  const state = await getState();
  assert.equal(state.courseRoot, "이루리/2026-2학기/운영체제");
});
