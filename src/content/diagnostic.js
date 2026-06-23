(function () {
  const VIDEO_EXTENSIONS = [".mp4", ".m4v", ".webm", ".mov", ".m3u8", ".mpd"];
  const SUBTITLE_EXTENSIONS = [".vtt", ".srt", ".smi", ".ttml", ".dfxp"];
  const TRANSCRIPT_HINTS = ["caption", "subtitle", "transcript", "typescript", "자막", "대본"];

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "ERURI_AUTOPLAY") {
      autoPlayMedia()
        .then((result) => sendResponse({ ok: true, result }))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }

    if (message?.type !== "RUN_PAGE_DIAGNOSTIC") return false;

    try {
      const diagnostic = collectPageDiagnostic();
      chrome.runtime.sendMessage({ type: "SAVE_DIAGNOSTIC", payload: diagnostic }, (response) => {
        sendResponse(response);
      });
      return true;
    } catch (error) {
      sendResponse({ ok: false, error: error.message });
      return false;
    }
  });

  function collectPageDiagnostic() {
    const links = collectLinks();
    const media = collectMediaElements();
    const scripts = collectScriptCandidates();
    const transcripts = collectTranscriptCandidates();
    const courseMap = collectCourseMap(links);

    return {
      url: location.href,
      title: document.title,
      capturedAt: new Date().toISOString(),
      page: {
        h1: textOf(document.querySelector("h1")),
        headings: Array.from(document.querySelectorAll("h1,h2,h3"))
          .map(textOf)
          .filter(Boolean)
          .slice(0, 80)
      },
      links,
      media,
      scripts,
      transcripts,
      courseMap,
      candidates: {
        videos: findCandidates([...links, ...media, ...scripts], VIDEO_EXTENSIONS),
        subtitles: findCandidates([...links, ...media, ...scripts], SUBTITLE_EXTENSIONS),
        transcriptLike: findTranscriptLike([...links, ...scripts])
      }
    };
  }

  async function autoPlayMedia() {
    const media = document.querySelector("video, audio");
    if (!media) return { played: false, reason: "No media element found." };
    media.muted = true;
    try {
      await media.play();
      return { played: true };
    } catch (error) {
      return { played: false, reason: error.message };
    }
  }

  function collectCourseMap(links) {
    const activities = links
      .filter((item) => isCourseActivityUrl(item.url))
      .map((item) => {
        const type = classifyActivity(item.url);
        const title = cleanActivityTitle(item.label);
        return {
          id: extractActivityId(item.url),
          type,
          title,
          week: inferWeek(title),
          status: inferStatus(item.label),
          duration: inferDuration(item.label),
          url: item.url,
          selector: item.selector
        };
      });

    const byUrl = new Map();
    for (const activity of activities) {
      if (!byUrl.has(activity.url)) byUrl.set(activity.url, activity);
    }

    const uniqueActivities = Array.from(byUrl.values());
    const weeks = groupByWeek(uniqueActivities);
    const materials = uniqueActivities.filter((item) => item.type === "material" || item.type === "file");
    const vods = uniqueActivities.filter((item) => item.type === "vod");

    if (!uniqueActivities.length) return null;

    return {
      summary: {
        totalActivities: uniqueActivities.length,
        vods: vods.length,
        materials: materials.length,
        urls: uniqueActivities.filter((item) => item.type === "url").length,
        quizzes: uniqueActivities.filter((item) => item.type === "quiz").length,
        others: uniqueActivities.filter((item) => item.type === "other").length
      },
      weeks,
      activities: uniqueActivities
    };
  }

  function isCourseActivityUrl(url) {
    return /\/mod\/[a-z]+\/view\.php\?id=/.test(url) || /\/pluginfile\.php\//.test(url);
  }

  function classifyActivity(url) {
    if (url.includes("/mod/vod/")) return "vod";
    if (url.includes("/mod/ubfile/") || url.includes("/mod/resource/") || url.includes("/mod/folder/") || url.includes("/mod/page/")) {
      return "material";
    }
    if (url.includes("/pluginfile.php/")) return "file";
    if (url.includes("/mod/url/")) return "url";
    if (url.includes("/mod/quiz/")) return "quiz";
    if (url.includes("/mod/assign/")) return "assign";
    if (url.includes("/mod/forum/")) return "forum";
    return "other";
  }

  function cleanActivityTitle(label) {
    return (label || "")
      .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\s*~\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/g, "")
      .replace(/(?:마감|완료|미완료)/g, "")
      .replace(/\b\d{1,2}:\d{2}\b$/, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function inferWeek(label) {
    const match = (label || "").match(/(?:^|\s)(\d{1,2})[- ]?\d?차시|(\d{1,2})주차/);
    const value = match?.[1] || match?.[2];
    return value ? Number(value) : null;
  }

  function inferStatus(label) {
    if ((label || "").includes("미완료")) return "incomplete";
    if ((label || "").includes("완료")) return "complete";
    if ((label || "").includes("마감")) return "closed";
    return "";
  }

  function inferDuration(label) {
    const matches = (label || "").match(/\b\d{1,2}:\d{2}\b/g);
    return matches?.at(-1) || "";
  }

  function extractActivityId(url) {
    try {
      return new URL(url).searchParams.get("id") || "";
    } catch {
      return "";
    }
  }

  function groupByWeek(activities) {
    const byWeek = new Map();
    for (const activity of activities) {
      const key = activity.week || 0;
      if (!byWeek.has(key)) {
        byWeek.set(key, {
          week: activity.week,
          title: activity.week ? `${String(activity.week).padStart(2, "0")}주차` : "미분류",
          activities: []
        });
      }
      byWeek.get(key).activities.push(activity);
    }
    return Array.from(byWeek.values()).sort((a, b) => (a.week || 999) - (b.week || 999));
  }

  function collectLinks() {
    return Array.from(document.querySelectorAll("a[href]"))
      .map((node) => ({
        label: textOf(node) || node.getAttribute("title") || "",
        url: absoluteUrl(node.getAttribute("href")),
        selector: selectorFor(node)
      }))
      .filter((item) => item.url)
      .slice(0, 1000);
  }

  function collectMediaElements() {
    const nodes = Array.from(document.querySelectorAll("video, audio, source, track, iframe, embed"));
    return nodes
      .flatMap((node) => {
        const attrs = ["src", "data-src", "href"];
        const urls = attrs.map((attr) => node.getAttribute(attr)).filter(Boolean);
        return urls.map((url) => ({
          tag: node.tagName.toLowerCase(),
          kind: node.getAttribute("kind") || "",
          label: node.getAttribute("label") || node.getAttribute("title") || "",
          url: absoluteUrl(url),
          selector: selectorFor(node)
        }));
      })
      .filter((item) => item.url)
      .slice(0, 500);
  }

  function collectScriptCandidates() {
    return Array.from(document.scripts)
      .flatMap((script, index) => {
        const src = script.getAttribute("src");
        const inline = script.textContent || "";
        const urls = extractUrls(inline);
        if (src) urls.unshift(absoluteUrl(src));

        return urls.map((url) => ({
          label: `script-${index + 1}`,
          url,
          selector: selectorFor(script)
        }));
      })
      .filter((item) => item.url)
      .slice(0, 1000);
  }

  function collectTranscriptCandidates() {
    const selector = [
      "[class*='caption' i]",
      "[class*='subtitle' i]",
      "[class*='transcript' i]",
      "[class*='script' i]",
      "[id*='caption' i]",
      "[id*='subtitle' i]",
      "[id*='transcript' i]",
      "[id*='script' i]"
    ].join(",");

    const seen = new Set();
    return Array.from(document.querySelectorAll(selector))
      .map((node) => ({
        label: node.getAttribute("aria-label") || node.getAttribute("title") || selectorFor(node),
        text: textOf(node),
        url: "",
        selector: selectorFor(node)
      }))
      .filter((item) => item.text && hasKorean(item.text) && isLikelyTranscriptText(item.text))
      .filter((item) => {
        const key = `${item.selector}:${item.text}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 100);
  }

  function findCandidates(items, extensions) {
    return items
      .filter((item) => extensions.some((ext) => (item.url || "").toLowerCase().includes(ext)))
      .map(normalizeCandidate)
      .slice(0, 300);
  }

  function findTranscriptLike(items) {
    return items
      .filter((item) => {
        const haystack = `${item.label || ""} ${item.url || ""}`.toLowerCase();
        if (/\/lib\/javascript\.php\/|jquery|requirejs|javascript-static|adguard/i.test(haystack)) return false;
        return TRANSCRIPT_HINTS.some((hint) => haystack.includes(hint));
      })
      .map(normalizeCandidate)
      .slice(0, 300);
  }

  function normalizeCandidate(item) {
    return {
      label: item.label || "",
      url: item.url,
      selector: item.selector || "",
      tag: item.tag || ""
    };
  }

  function extractUrls(text) {
    const matches = text.match(/https?:\/\/[^\s"'<>\\)]+|\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/g) || [];
    return matches.map(absoluteUrl).filter(Boolean);
  }

  function absoluteUrl(value) {
    if (!value || value.startsWith("javascript:") || value.startsWith("#")) return "";
    try {
      return new URL(value, location.href).href;
    } catch {
      return "";
    }
  }

  function textOf(node) {
    return (node?.innerText || node?.textContent || "").replace(/\s+/g, " ").trim();
  }

  function hasKorean(text) {
    return /[가-힣]/.test(text);
  }

  function isLikelyTranscriptText(text) {
    if (text.length < 20) return false;
    if (/알림 전체|최근 7일 전 알림|강의실만 보기/.test(text)) return false;
    return /\b\d{1,2}:\d{2}\b|[.!?。]|[가-힣].{10,}/.test(text);
  }

  function selectorFor(node) {
    if (!node || !node.tagName) return "";
    if (node.id) return `${node.tagName.toLowerCase()}#${cssEscape(node.id)}`;
    const classes = Array.from(node.classList || []).slice(0, 3).map(cssEscape);
    return `${node.tagName.toLowerCase()}${classes.length ? `.${classes.join(".")}` : ""}`;
  }

  function cssEscape(value) {
    if (window.CSS?.escape) return CSS.escape(value);
    return value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }
})();
