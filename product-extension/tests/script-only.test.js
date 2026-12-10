// "영상 대신 스크립트만": videos saved as their script note alone, without ffmpeg.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { isCaptureReady } from "../src/background/lib/classify.js";
import {
  applyRunOptions,
  isScriptNote,
  mergeSavedEntry,
  savedVodKind,
  vodEntrySaved,
  vodFilesToCheck
} from "../src/background/lib/saved-entry.js";
import { isAlreadySaved, readSavedIndex, recordSaved } from "../src/background/saved.js";
import { collectVod, captureLabel, NO_SCRIPT_MESSAGE } from "../src/background/vod.js";
import { resetActiveRun } from "../src/background/state.js";

const base = "이루리/2026-2학기/운영체제/03주차/프로세스";
const vod = {
  type: "vod",
  url: "https://eruri.kangwon.ac.kr/mod/vod/view.php?id=1",
  title: "프로세스",
  targetFolder: "이루리/2026-2학기/운영체제/03주차",
  targetBasePath: base
};
const mp4 = `${base}.mp4`;
const note = `${base} (자막).md`;

// ---------------- pure helpers ----------------

test("script-only capture is ready on a subtitle alone; full capture still needs the stream", () => {
  assert.equal(isCaptureReady({ hlsUrl: "", koSubtitleUrl: "s.vtt" }), false);
  assert.equal(isCaptureReady({ hlsUrl: "", koSubtitleUrl: "s.vtt" }, { scriptOnly: true }), true);
  assert.equal(isCaptureReady({ hlsUrl: "v.m3u8", koSubtitleUrl: "" }, { scriptOnly: true }), true);
  assert.equal(isCaptureReady({ hlsUrl: "", koSubtitleUrl: "" }, { scriptOnly: true }), false);
  assert.equal(isCaptureReady({ hlsUrl: "v.m3u8", koSubtitleUrl: "" }), true);
  assert.equal(captureLabel({ koSubtitleUrl: "" }), "영상만 다운로드 (자막 없음)", "full mode keeps its label");
  assert.match(captureLabel({ koSubtitleUrl: "" }, { scriptOnly: true }), /스크립트/);
});

test("each mode checks only its own file", () => {
  assert.deepEqual(vodFilesToCheck(vod), [mp4]);
  assert.deepEqual(vodFilesToCheck(vod, { scriptOnly: true }), [note]);
  assert.deepEqual(vodFilesToCheck({ type: "vod" }, { scriptOnly: true }), []);
  assert.equal(isScriptNote(note), true);
  assert.equal(isScriptNote(`${base} (과제 설명).md`), false);
});

test("an entry says whether the video or only its script was saved", () => {
  assert.equal(savedVodKind({ files: [mp4, note] }), "video");
  assert.equal(savedVodKind({ files: [mp4] }), "video");
  assert.equal(savedVodKind({ files: [note] }), "script");
  assert.equal(savedVodKind(undefined), "");

  assert.equal(vodEntrySaved({ files: [note] }), false, "script only: the video is still to get");
  assert.equal(vodEntrySaved({ files: [note] }, { scriptOnly: true }), true);
  assert.equal(vodEntrySaved({ files: [mp4] }, { scriptOnly: true }), false, "video without a script note");
  assert.equal(vodEntrySaved({ files: [mp4, note] }, { scriptOnly: true }), true);
});

test("a script-only save keeps the video an earlier run recorded; other saves replace the entry", () => {
  const before = { at: "1", files: [mp4], downloadIds: [] };
  const next = { at: "2", files: [note], downloadIds: [] };
  assert.deepEqual(mergeSavedEntry(before, next, { scriptOnly: true }), { at: "2", files: [mp4, note], downloadIds: [] });
  assert.deepEqual(mergeSavedEntry(before, next), next);
  assert.deepEqual(mergeSavedEntry(undefined, next, { scriptOnly: true }), next);
});

test("the script-only option reaches videos only", () => {
  const pdf = { type: "material", url: "p" };
  assert.deepEqual(applyRunOptions([vod, pdf], { scriptOnly: true }), [{ ...vod, scriptOnly: true }, pdf]);
  assert.deepEqual(applyRunOptions([vod, pdf]), [vod, pdf]);
});

// ---------------- with chrome stand-ins ----------------

let store;
let onDisk;
let nativeMessages;
let nativePorts;
let tabMessages;
let transcripts;
let fetched;

beforeEach(() => {
  resetActiveRun();
  store = {};
  onDisk = new Set();
  nativeMessages = [];
  nativePorts = 0;
  tabMessages = [];
  transcripts = [];
  fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(url);
    return { ok: true, status: 200, text: async () => "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n안녕하세요 여러분\n" };
  };
  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(list.filter((key) => key in store).map((key) => [key, structuredClone(store[key])]));
        },
        async set(values) {
          Object.assign(store, structuredClone(values));
        }
      }
    },
    tabs: {
      async create() {
        return { id: 5 };
      },
      async get(id) {
        return { id, status: "complete" };
      },
      async remove() {},
      async reload() {},
      async sendMessage(_id, message) {
        tabMessages.push(message.type);
        return { ok: true, result: { transcripts } };
      }
    },
    scripting: {
      async executeScript() {
        return [{ result: true }];
      }
    },
    runtime: {
      connectNative() {
        nativePorts += 1;
        throw new Error("ffmpeg must not run for a script-only save");
      },
      async sendNativeMessage(_host, message) {
        nativeMessages.push(message);
        if (message.type === "STAT") {
          return { ok: true, exists: Object.fromEntries(message.paths.map((path) => [path, onDisk.has(path)])) };
        }
        return { ok: true, outputPath: message.outputPath };
      }
    }
  };
});

function captured(...requests) {
  store.capturedRequests = requests.map((request) => ({ tabId: 5, ...request }));
}

test("script only: the Korean subtitle becomes the note, and no video is fetched", async () => {
  captured(
    { kind: "video", url: "https://cdn.example/lecture/index.m3u8" },
    { kind: "subtitle", url: "https://cdn.example/lecture/sub_ko.vtt" }
  );
  const result = await collectVod({ ...vod, scriptOnly: true });

  assert.equal(nativePorts, 0, "ffmpeg helper port never opened");
  assert.equal(result.ok, true);
  assert.equal(result.scriptOnly, true);
  assert.deepEqual(result.files, [note]);
  assert.deepEqual(fetched, ["https://cdn.example/lecture/sub_ko.vtt"]);
  const writes = nativeMessages.filter((message) => message.type === "WRITE_TEXT");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].outputPath, note);
  assert.match(writes[0].text, /안녕하세요 여러분/);
});

test("script only: the page transcript is used when there is no subtitle", async () => {
  captured({ kind: "video", url: "https://cdn.example/lecture/index.m3u8" });
  transcripts = [{ text: "첫 문장" }, { text: "둘째 문장" }];
  const result = await collectVod({ ...vod, scriptOnly: true });

  assert.equal(nativePorts, 0);
  assert.deepEqual(result.files, [note]);
  assert.match(nativeMessages.find((message) => message.type === "WRITE_TEXT").text, /첫 문장/);
});

test("script only: no subtitle and no transcript is a clear failure", async () => {
  captured({ kind: "video", url: "https://cdn.example/lecture/index.m3u8" });
  await assert.rejects(collectVod({ ...vod, scriptOnly: true }), { message: NO_SCRIPT_MESSAGE });
  assert.equal(nativePorts, 0);
  assert.equal(nativeMessages.filter((message) => message.type === "WRITE_TEXT").length, 0);
});

test("full mode still hands the stream to ffmpeg", async () => {
  captured(
    { kind: "video", url: "https://cdn.example/lecture/index.m3u8" },
    { kind: "subtitle", url: "https://cdn.example/lecture/sub_ko.vtt" }
  );
  await assert.rejects(collectVod(vod), /ffmpeg must not run/);
  assert.equal(nativePorts, 1);
});

test("a video saved in full is not skipped when only its script is wanted, and the other way round", async () => {
  // Saved in full earlier, without a script note.
  onDisk.add(mp4);
  await recordSaved({ activity: vod, ok: true, files: [mp4] });
  let index = await readSavedIndex();
  assert.equal(await isAlreadySaved(vod, index), true);
  assert.equal(await isAlreadySaved({ ...vod, scriptOnly: true }, index), false);

  // Now the script alone: recorded next to the video, which stays listed.
  onDisk.add(note);
  await recordSaved({ activity: { ...vod, scriptOnly: true }, ok: true, scriptOnly: true, files: [note] });
  index = await readSavedIndex();
  assert.deepEqual(index[vod.url].files, [mp4, note]);
  assert.equal(await isAlreadySaved({ ...vod, scriptOnly: true }, index), true);

  // A script saved alone does not make the video count as saved.
  onDisk.delete(mp4);
  assert.equal(await isAlreadySaved(vod, index), false);
});
