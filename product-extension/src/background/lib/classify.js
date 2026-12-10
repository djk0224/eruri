// Pure URL/diagnostic classification helpers. No chrome.* access: unit-tested in Node.

import { normalizeDownloadUrl } from "./paths.js";

export const VIDEO_EXTENSIONS = [".mp4", ".m4v", ".webm", ".mov", ".m3u8", ".mpd"];

export const SUBTITLE_EXTENSIONS = [".vtt", ".srt", ".smi", ".ttml", ".dfxp"];

export const TRANSCRIPT_HINTS = ["caption", "subtitle", "transcript", "typescript", "자막", "대본"];

export function isMissingTabError(error) {
  return /No tab with id/i.test(`${error?.message || error || ""}`);
}

export function isRemovedFrameError(error) {
  return /Frame with ID .* was removed|No frame with id|The frame was removed|Frame does not exist/i.test(
    `${error?.message || error || ""}`
  );
}

export function isTransientScriptTargetError(error) {
  return isMissingTabError(error) || isRemovedFrameError(error);
}

export function isCourseHomeDiagnostic(diagnostic) {
  const url = diagnostic.url || diagnostic.tab?.url || "";
  if (!/\/course\/view\.php/.test(url)) return false;
  return Boolean(diagnostic.courseMap?.weeks?.length || diagnostic.courseMap?.activities?.length);
}

export function unwrapDiagnosticResult(response) {
  let value = response?.result ?? response;
  while (value?.ok && value?.result) {
    value = value.result;
  }
  return value;
}

export function findQuizReviewLink(diagnostic) {
  const links = [
    ...(diagnostic?.links || []),
    ...(diagnostic?.courseMap?.activities || []).map((item) => ({ url: item.url, label: item.title }))
  ];

  for (const link of links) {
    const url = normalizeDownloadUrl(link.url || "");
    if (/\/mod\/quiz\/review\.php\?attempt=\d+/i.test(url)) {
      return url;
    }
  }

  return "";
}

export function isBinaryResponse(response, options = {}) {
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("text/html")) return false;

  const disposition = response.headers.get("content-disposition") || "";
  if (/attachment|filename=/i.test(disposition)) return true;

  if (/pdf|octet-stream|powerpoint|presentation|word|spreadsheet|zip|hwp/.test(contentType)) {
    return true;
  }

  if (!options.checkPdfMagic) return false;

  return response.headers.get("content-range") != null || contentType.includes("application/pdf");
}

export function isCaptureReady(latest, { scriptOnly = false } = {}) {
  // For the script alone the subtitle is what matters; a playing stream without a
  // subtitle yet still ends the wait (the subtitle gets a short grace period after).
  if (scriptOnly) return Boolean(latest.koSubtitleUrl || latest.hlsUrl);
  return Boolean(latest.hlsUrl);
}

// HLS/DASH media segments (.ts, .m4s). Checked on the last path part only: Eruri's
// segment URLs look like ".../lecture.mp4/segment-12-v1-a1.ts", so the ".mp4" earlier
// in the path would otherwise make every segment look like a video.
export function isMediaSegmentUrl(rawUrl) {
  let pathname;
  try {
    pathname = new URL(rawUrl).pathname;
  } catch {
    pathname = String(rawUrl || "").split(/[?#]/)[0];
  }
  return /\.(?:ts|m4s)$/i.test(pathname);
}

// Returns "segment" for media segments so callers can skip them: a playing lecture
// requests one every few seconds and none of them is needed to download it.
export function classifyResource(rawUrl) {
  if (isMediaSegmentUrl(rawUrl)) return "segment";
  const url = rawUrl.toLowerCase();
  if (VIDEO_EXTENSIONS.some((ext) => url.includes(ext))) return "video";
  if (SUBTITLE_EXTENSIONS.some((ext) => url.includes(ext))) return "subtitle";
  if (isTranscriptUrl(url)) {
    return "transcript";
  }
  return null;
}

const KOREAN_LANGUAGE_TOKENS = new Set(["ko", "kr", "kor", "korean", "hangul", "한국어", "한글"]);
const OTHER_LANGUAGE_TOKENS = new Set([
  "en", "eng", "english", "ja", "jp", "jpn", "japanese", "zh", "zho", "chi", "cn", "chinese"
]);

// Language markers are read only from whole tokens of the path and query. The host is
// ignored: matching "kr" anywhere made every subtitle on eruri.kangwon.ac.kr "Korean".
function subtitleLanguageTokens(url) {
  let text;
  try {
    const parsed = new URL(url);
    text = `${parsed.pathname} ${parsed.search}`;
  } catch {
    text = String(url || "");
  }
  try {
    text = decodeURIComponent(text);
  } catch {
    /* keep the raw text */
  }
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

// "ko" when the URL names Korean, "other" when it names another language only,
// "unknown" when it names none.
export function subtitleLanguage(url) {
  const tokens = subtitleLanguageTokens(url);
  if (tokens.some((token) => KOREAN_LANGUAGE_TOKENS.has(token))) return "ko";
  if (tokens.some((token) => OTHER_LANGUAGE_TOKENS.has(token))) return "other";
  return "unknown";
}

export function isKoreanSubtitleUrl(url) {
  return subtitleLanguage(url) === "ko";
}

// Picks the subtitle to treat as Korean: one that says so, else one with no language
// marker (lecture subtitles on Eruri are often untagged), never one marked as another
// language.
export function pickKoreanSubtitleUrl(urls) {
  const candidates = (urls || []).filter(Boolean);
  return (
    candidates.find((url) => subtitleLanguage(url) === "ko") ||
    candidates.find((url) => subtitleLanguage(url) === "unknown") ||
    ""
  );
}

export function isTranscriptUrl(url) {
  if (/\/lib\/javascript\.php\//.test(url) || /jquery|requirejs|javascript-static|adguard/i.test(url)) {
    return false;
  }
  return TRANSCRIPT_HINTS.some((hint) => url.includes(encodeURIComponent(hint)) || url.includes(hint));
}

export function isEruriRelated(details) {
  const candidates = [details.initiator, details.documentUrl, details.frameUrl].filter(Boolean);
  return candidates.some((value) => {
    try {
      return new URL(value).hostname === "eruri.kangwon.ac.kr";
    } catch {
      return false;
    }
  });
}
