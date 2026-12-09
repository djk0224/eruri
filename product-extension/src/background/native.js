// Native messaging with the Go helper (ffmpeg HLS downloads, text writes).

import { siteHomeFor } from "../sites.js";
import { parseDurationSeconds } from "./lib/text.js";
import {
  DownloadCancelledError,
  activeRun,
  updateRunProgress,
  isDownloadCancelled,
  assertNotCancelled
} from "./state.js";

export const NATIVE_HOST_NAME = "com.eruri.downloader";

export async function downloadHlsWithNativeHelper(activity, hlsUrl, subtitleUrl) {
  assertNotCancelled();
  const outputPath = `${activity.targetBasePath}.mp4`;
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    activeRun.nativePort = port;
    let settled = false;

    const finish = (callback) => {
      if (settled) return;
      settled = true;
      activeRun.nativePort = null;
      try {
        port.disconnect();
      } catch {
        /* ignore */
      }
      callback();
    };

    port.onMessage.addListener(async (message) => {
      if (isDownloadCancelled()) {
        finish(() => reject(new DownloadCancelledError()));
        return;
      }

      if (message?.type === "progress") {
        await updateRunProgress(activity, message);
        return;
      }

      if (message?.ok) {
        finish(() => resolve(message));
        return;
      }

      finish(() => reject(new Error(message?.error || "Native HLS download failed.")));
    });

    port.onDisconnect.addListener(() => {
      if (settled) return;
      finish(() => {
        if (isDownloadCancelled()) {
          reject(new DownloadCancelledError());
          return;
        }
        reject(new Error(chrome.runtime.lastError?.message || "Native host disconnected."));
      });
    });

    port.postMessage({
      type: "DOWNLOAD_HLS",
      url: hlsUrl,
      subtitleUrl,
      outputPath,
      durationSeconds: parseDurationSeconds(activity.duration),
      headers: {
        Referer: siteHomeFor(activity.url)
      }
    });
  });
}

export async function saveTextToDownloads(relativePath, text) {
  return writeTextWithNativeHelper(relativePath, text);
}

export async function writeTextWithNativeHelper(outputPath, text) {
  const response = await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, {
    type: "WRITE_TEXT",
    outputPath,
    text
  });

  if (!response?.ok) {
    throw new Error(response?.error || "Native text write failed.");
  }
  return response;
}

// Which of these Downloads-relative paths exist. Resolves to null when the helper
// can't answer (not installed, or an older helper without STAT).
export async function statWithNativeHelper(paths) {
  try {
    const response = await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { type: "STAT", paths });
    return response?.ok ? response.exists || {} : null;
  } catch {
    return null;
  }
}

// Opens a Downloads-relative folder (or its nearest existing parent) in the
// system file manager.
export async function openFolderWithNativeHelper(outputPath) {
  const response = await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { type: "OPEN_FOLDER", outputPath });
  if (!response?.ok) throw new Error(response?.error || "폴더를 열지 못했어요.");
  return response;
}
