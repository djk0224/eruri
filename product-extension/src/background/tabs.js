// Tab helpers: waiting for loads, injecting the diagnostic content script, messaging.

import { isSupportedUrl } from "../sites.js";
import { isTransientScriptTargetError, unwrapDiagnosticResult } from "./lib/classify.js";
import { sleep, assertNotCancelled, untrackRunTab, cancellableSleep } from "./state.js";
import { VOD_AUTOPLAY_TIMEOUT_MS } from "./vod.js";

export async function getTabSafe(tabId) {
  if (typeof tabId !== "number" || tabId < 0) return null;
  return chrome.tabs.get(tabId).catch(() => null);
}

export async function executeScriptInTab(tabId, details, options = {}) {
  if (!(await getTabSafe(tabId))) return [];

  const useAllFrames = !options.mainFrameOnly && details.target?.allFrames === true;
  const target = useAllFrames ? { tabId, allFrames: true } : { tabId };

  try {
    if (details.files) {
      return await chrome.scripting.executeScript({ target, files: details.files });
    }
    return await chrome.scripting.executeScript({
      target,
      func: details.func,
      args: details.args
    });
  } catch (error) {
    if (isTransientScriptTargetError(error)) {
      if (useAllFrames) {
        return executeScriptInTab(tabId, details, { mainFrameOnly: true });
      }
      return [];
    }
    throw error;
  }
}

export async function loadTabDiagnostic(tabId) {
  await ensureDiagnosticContentScript(tabId);
  const response = await sendTabMessage(tabId, { type: "RUN_PAGE_DIAGNOSTIC" });
  return unwrapDiagnosticResult(response);
}

export async function snapshotTabUrls() {
  const tabs = await chrome.tabs.query({});
  return new Map(tabs.map((tab) => [tab.id, tab.url || ""]));
}

export async function closeRunTab(tabId) {
  untrackRunTab(tabId);
  await chrome.tabs.remove(tabId).catch(() => null);
}

export async function waitForTabComplete(tabId, maxMs = 15000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < maxMs) {
    assertNotCancelled();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return;
    if (tab.status === "complete") return;
    await cancellableSleep(250);
  }
}

export async function sendTabMessage(tabId, message) {
  await ensureDiagnosticContentScript(tabId);
  const response = await chrome.tabs.sendMessage(tabId, message);
  if (!response?.ok) throw new Error(response?.error || "Tab message failed.");
  return response;
}

// Builds a course's list from the tab showing the Eruri main page, without
// navigating it (the content script fetches the course's weekly view).
export async function scanCourseFromTab(tabId, course) {
  if (typeof tabId !== "number") throw new Error("활성 탭을 찾을 수 없습니다.");
  const tab = await chrome.tabs.get(tabId);
  if (!isSupportedUrl(tab.url)) {
    throw new Error("이루리나 강원LRS공유대학 페이지에서 실행하세요.");
  }
  await ensureDiagnosticContentScript(tabId);
  const response = await sendTabMessage(tabId, { type: "SCAN_COURSE", course });
  if (response?.ok === false) throw new Error(response.error || "강좌를 불러오지 못했어요.");
  return unwrapDiagnosticResult(response);
}

export async function runPageDiagnosticForTab(tabId) {
  if (typeof tabId !== "number") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id;
  }
  if (typeof tabId !== "number" || tabId < 0) {
    throw new Error("활성 탭을 찾을 수 없습니다.");
  }

  const tab = await chrome.tabs.get(tabId);
  if (!isSupportedUrl(tab.url)) {
    throw new Error("이루리나 강원LRS공유대학 강의 페이지에서 실행하세요.");
  }

  if (tab.status !== "complete") {
    await waitForTabComplete(tabId);
  }

  const response = await sendTabMessage(tabId, { type: "RUN_PAGE_DIAGNOSTIC" });
  return unwrapDiagnosticResult(response);
}

export async function requestAutoplay(tabId) {
  await ensureDiagnosticContentScript(tabId);

  try {
    const results = await Promise.race([
      chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: async () => {
          if (typeof globalThis.__eruriTryAutoplay !== "function") {
            return { played: false, reason: "autoplay helper missing" };
          }
          return globalThis.__eruriTryAutoplay();
        }
      }),
      sleep(VOD_AUTOPLAY_TIMEOUT_MS).then(() => null)
    ]);

    if (!results) {
      return { played: false, reason: "Autoplay timed out." };
    }

    const outcomes = results.map((item) => item.result).filter(Boolean);
    return (
      outcomes.find((item) => item.played) ||
      outcomes.find((item) => item.reason && !item.reason.includes("No media element")) ||
      outcomes[0] ||
      { played: false, reason: "No frame responded." }
    );
  } catch {
    return { played: false, reason: "Autoplay injection failed." };
  }
}

export async function injectDiagnosticContentScript(tabId) {
  for (const target of [{ tabId }, { tabId, allFrames: true }]) {
    try {
      await chrome.scripting.executeScript({
        target,
        files: ["src/content/diagnostic.js"]
      });
      return true;
    } catch (error) {
      if (!isTransientScriptTargetError(error)) throw error;
    }
  }

  return false;
}

export async function ensureDiagnosticContentScript(tabId, options = {}) {
  const optional = options.optional === true;
  if (!(await getTabSafe(tabId))) {
    if (optional) return false;
    throw new Error("학습자료 탭을 찾지 못했습니다.");
  }

  if (await pingContentScript(tabId)) return true;

  try {
    const injected = await injectDiagnosticContentScript(tabId);
    if (!injected && !optional) {
      throw new Error("페이지 스크립트 주입에 실패했습니다. 페이지를 새로고침한 뒤 다시 시도하세요.");
    }
  } catch (error) {
    if (optional && isTransientScriptTargetError(error)) return false;
    throw error;
  }

  const loaded = await pingContentScript(tabId);
  if (!loaded) {
    if (optional) return false;
    throw new Error("페이지 스크립트 주입에 실패했습니다. 페이지를 새로고침한 뒤 다시 시도하세요.");
  }
  return true;
}

export async function pingContentScript(tabId) {
  const results = await executeScriptInTab(tabId, {
    target: { allFrames: true },
    func: () => Boolean(globalThis.__eruriDiagnosticLoaded)
  });
  return results.some((item) => item.result);
}
