import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { isAlreadySaved, recordSaved, readSavedIndex, savedFilesOf } from "../src/background/saved.js";

let store;
let onDisk;
let downloads;
let helperMissing;
beforeEach(() => {
  store = {};
  onDisk = new Set();
  downloads = new Map();
  helperMissing = false;
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return key in store ? { [key]: structuredClone(store[key]) } : {};
        },
        async set(values) {
          Object.assign(store, structuredClone(values));
        }
      }
    },
    runtime: {
      async sendNativeMessage(_host, message) {
        if (helperMissing) throw new Error("Specified native messaging host not found.");
        assert.equal(message.type, "STAT");
        return { ok: true, exists: Object.fromEntries(message.paths.map((path) => [path, onDisk.has(path)])) };
      }
    },
    downloads: {
      async search({ id }) {
        return downloads.has(id) ? [downloads.get(id)] : [];
      }
    }
  };
});

const vod = {
  type: "vod",
  url: "https://eruri.kangwon.ac.kr/mod/vod/view.php?id=1&amp;x=1",
  title: "프로세스",
  targetFolder: "이루리/2026-2학기/운영체제/03주차",
  targetBasePath: "이루리/2026-2학기/운영체제/03주차/프로세스"
};
const pdf = { type: "material", url: "https://eruri.kangwon.ac.kr/mod/ubfile/view.php?id=2", title: "슬라이드", targetFolder: vod.targetFolder };

test("savedFilesOf separates helper-written paths from Chrome downloads", () => {
  assert.deepEqual(savedFilesOf({ files: ["a.mp4", "a (자막).md"] }), { files: ["a.mp4", "a (자막).md"], downloadIds: [] });
  assert.deepEqual(savedFilesOf({ downloadId: 7, filename: "x.pdf" }), { files: [], downloadIds: [7] });
  assert.deepEqual(savedFilesOf({ filename: "퀴즈 (답안).md" }), { files: ["퀴즈 (답안).md"], downloadIds: [] });
  assert.deepEqual(
    savedFilesOf({ files: [{ kind: "description", filename: "과제 (과제 설명).md" }, { kind: "submission", filename: "제출.hwp", downloadId: 9 }] }),
    { files: ["과제 (과제 설명).md"], downloadIds: [9] }
  );
});

test("a video counts as saved while its .mp4 is on disk, with or without an index entry", async () => {
  assert.equal(await isAlreadySaved(vod, {}), false);
  onDisk.add(`${vod.targetBasePath}.mp4`);
  assert.equal(await isAlreadySaved(vod, {}), true, "videos saved before the index existed are found too");

  helperMissing = true;
  assert.equal(await isAlreadySaved(vod, {}), false, "no helper: download again rather than guess");
});

test("a material counts as saved only while Chrome still has the file", async () => {
  await recordSaved({ activity: pdf, ok: true, downloadId: 4, filename: "x/슬라이드.pdf" });
  const index = await readSavedIndex();
  assert.deepEqual(index[pdf.url].downloadIds, [4]);
  assert.equal(index[pdf.url].folder, pdf.targetFolder);

  downloads.set(4, { id: 4, state: "complete", exists: true });
  assert.equal(await isAlreadySaved(pdf, index), true);
  downloads.set(4, { id: 4, state: "complete", exists: false });
  assert.equal(await isAlreadySaved(pdf, index), false, "deleted from disk: download again");
  assert.equal(await isAlreadySaved({ ...pdf, url: "https://other" }, index), false);
});

test("index keys ignore &amp; and skipped or failed results are not recorded", async () => {
  await recordSaved({ activity: vod, ok: true, files: [`${vod.targetBasePath}.mp4`] });
  await recordSaved({ activity: pdf, ok: false, error: "x" });
  await recordSaved({ activity: { ...pdf, url: "https://y" }, ok: true, skipped: true });
  const index = await readSavedIndex();
  assert.deepEqual(Object.keys(index), ["https://eruri.kangwon.ac.kr/mod/vod/view.php?id=1&x=1"]);
});

test("an assignment saved before its attachments were is fetched again", async () => {
  const assign = { type: "assign", url: "https://eruri.kangwon.ac.kr/mod/assign/view.php?id=151257", title: "과제 1.", targetFolder: vod.targetFolder };
  const old = `${vod.targetFolder}/과제 (과제 설명).md`;
  onDisk.add(old);
  await recordSaved({ activity: assign, ok: true, files: [{ kind: "description", filename: old }] });
  assert.equal(await isAlreadySaved(assign, await readSavedIndex()), false);

  const note = `${vod.targetFolder}/과제 1/과제 설명.md`;
  onDisk.add(note);
  downloads.set(11, { id: 11, state: "complete", exists: true });
  await recordSaved({ activity: assign, ok: true, files: [{ kind: "description", filename: note }, { kind: "attachment", filename: "x.hwp", downloadId: 11 }] });
  assert.equal(await isAlreadySaved(assign, await readSavedIndex()), true);
});
