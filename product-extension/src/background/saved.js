// What has already been saved, per activity, so the popup can mark it and a later
// run can skip it instead of downloading the same lecture again.

import { normalizeActivityUrl } from "./lib/paths.js";
import { mergeSavedEntry, vodFilesToCheck } from "./lib/saved-entry.js";
import { statWithNativeHelper, openFolderWithNativeHelper } from "./native.js";

const INDEX_KEY = "savedIndex";

function keyOf(activity) {
  return normalizeActivityUrl(activity?.url || "");
}

// Files a run result wrote: Downloads-relative paths written by the helper, and
// chrome.downloads ids for files Chrome downloaded itself.
export function savedFilesOf(result) {
  const files = [];
  const downloadIds = [];
  const add = (entry) => {
    if (!entry) return;
    if (typeof entry === "string") files.push(entry);
    else if (Number.isInteger(entry.downloadId)) downloadIds.push(entry.downloadId);
    else if (entry.filename) files.push(entry.filename);
  };
  if (Array.isArray(result?.files)) result.files.forEach(add);
  else add(result);
  return { files: [...new Set(files)], downloadIds: [...new Set(downloadIds)] };
}

export async function readSavedIndex() {
  const { [INDEX_KEY]: index = {} } = await chrome.storage.local.get(INDEX_KEY);
  return index;
}

export async function recordSaved(result) {
  const key = keyOf(result?.activity);
  if (!key || result.ok === false || result.skipped) return;
  const index = await readSavedIndex();
  const entry = {
    at: new Date().toISOString(),
    title: result.activity.title || "",
    folder: result.activity.targetFolder || result.basePath || "",
    ...savedFilesOf(result)
  };
  index[key] = mergeSavedEntry(index[key], entry, { scriptOnly: Boolean(result.scriptOnly) });
  await chrome.storage.local.set({ [INDEX_KEY]: index });
}

async function downloadStillThere(id) {
  try {
    // search() re-checks whether the file is still on disk.
    const [item] = await chrome.downloads.search({ id });
    return Boolean(item) && item.state === "complete" && item.exists !== false;
  } catch {
    return false;
  }
}

// True when this activity's files from an earlier run are all still on disk.
// A video is judged by its .mp4 alone, which also catches videos saved before
// the index existed; with "스크립트만" it is judged by its script note alone, so
// a video saved in full still gets its missing script fetched.
export async function isAlreadySaved(activity, index) {
  const entry = index[keyOf(activity)];
  const files =
    activity.type === "vod" && activity.targetBasePath
      ? vodFilesToCheck(activity, { scriptOnly: Boolean(activity.scriptOnly) })
      : entry?.files || [];
  const downloadIds = activity.type === "vod" ? [] : entry?.downloadIds || [];
  if (!files.length && !downloadIds.length) return false;
  // Assignments saved before their attachments were (no per-assignment folder
  // with 과제 설명.md) are fetched again to get them.
  if (activity.type === "assign" && !files.some((path) => path.endsWith("/과제 설명.md"))) return false;

  if (files.length) {
    const exists = await statWithNativeHelper(files);
    if (!exists || !files.every((path) => exists[path])) return false;
  }
  for (const id of downloadIds) {
    if (!(await downloadStillThere(id))) return false;
  }
  return true;
}

// Opens a saved folder. The helper opens it directly; for files Chrome saved
// itself (when the helper is missing) Chrome can reveal one of them instead.
export async function openSavedFolder({ folder = "", activityUrl = "" } = {}) {
  try {
    return await openFolderWithNativeHelper(folder);
  } catch (error) {
    const index = await readSavedIndex();
    const entries = activityUrl ? [index[normalizeActivityUrl(activityUrl)]] : Object.values(index);
    const id = entries
      .filter((entry) => entry && (!folder || entry.folder?.startsWith(folder)))
      .flatMap((entry) => entry.downloadIds || [])
      .pop();
    if (Number.isInteger(id)) {
      chrome.downloads.show(id);
      return { ok: true, shown: id };
    }
    throw error;
  }
}
