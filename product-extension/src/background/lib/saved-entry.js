// Which saved files stand for which kind of save, shared by the background (whether a
// run can skip an activity) and the popup (which rows to mark as saved).
//
// A video can be saved two ways: the whole lecture (.mp4, plus its script note when
// there is one), or, with "스크립트만" on, the script note alone. Each mode only
// counts its own file, so a video saved as script only is still fetched in full
// later, and a video saved in full still gets its script fetched when it is missing.

import { subtitleNotePath } from "./paths.js";

export const SCRIPT_NOTE_SUFFIX = " (자막).md";

export function isVideoFile(path) {
  return /\.mp4$/i.test(String(path || ""));
}

export function isScriptNote(path) {
  return String(path || "").endsWith(SCRIPT_NOTE_SUFFIX);
}

// What an index entry for a video holds: "video" when the .mp4 was saved, "script"
// when only the script note was, "" when neither.
export function savedVodKind(entry) {
  const files = entry?.files || [];
  if (files.some(isVideoFile)) return "video";
  if (files.some(isScriptNote)) return "script";
  return "";
}

// Whether a video's entry counts as saved for the chosen mode.
export function vodEntrySaved(entry, { scriptOnly = false } = {}) {
  const files = entry?.files || [];
  return scriptOnly ? files.some(isScriptNote) : files.some(isVideoFile);
}

// The files that must be on disk for a run to skip this video.
export function vodFilesToCheck(activity, { scriptOnly = false } = {}) {
  if (!activity?.targetBasePath) return [];
  return scriptOnly ? [subtitleNotePath(activity)] : [`${activity.targetBasePath}.mp4`];
}

// A script-only run adds its note to what an earlier run recorded (the .mp4 stays
// listed); every other run replaces the entry.
export function mergeSavedEntry(previous, next, { scriptOnly = false } = {}) {
  if (!scriptOnly || !previous) return next;
  return {
    ...next,
    files: [...new Set([...(previous.files || []), ...(next.files || [])])],
    downloadIds: [...new Set([...(previous.downloadIds || []), ...(next.downloadIds || [])])]
  };
}

// Run options apply to the activities they are about: "스크립트만" to videos only.
export function applyRunOptions(activities, { scriptOnly = false } = {}) {
  return activities.map((activity) =>
    scriptOnly && activity.type === "vod" ? { ...activity, scriptOnly: true } : activity
  );
}
