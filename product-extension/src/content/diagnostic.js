(function () {
  if (globalThis.__eruriDiagnosticLoaded) return;
  globalThis.__eruriDiagnosticLoaded = true;

  // " | 강원대학교LXP" (Eruri) or " | 강원LRS공유대학 …" after a page's name; same as src/sites.js.
  const SITE_TITLE_SUFFIX = /\s*\|\s*(?:강원대학교\s*LXP|강원\s*LRS[^|]*)\s*$/;
  // A title that is only the site's name (every LRS page).
  const SITE_ONLY_TITLE = /^\s*(?:강원대학교\s*LXP|강원\s*LRS[^|]*)\s*$/;

  const VIDEO_EXTENSIONS = [".mp4", ".m4v", ".webm", ".mov", ".m3u8", ".mpd"];
  const SUBTITLE_EXTENSIONS = [".vtt", ".srt", ".smi", ".ttml", ".dfxp"];
  const TRANSCRIPT_HINTS = ["caption", "subtitle", "transcript", "typescript", "자막", "대본"];

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "PING") {
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "ERURI_AUTOPLAY") {
      autoPlayMedia()
        .then((result) => sendResponse({ ok: true, result }))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }

    if (message?.type === "SCAN_COURSE") {
      scanCourseFromHere(message.course)
        .then((diagnostic) => {
          chrome.runtime.sendMessage({ type: "SAVE_DIAGNOSTIC", payload: diagnostic }, () => {
            sendResponse({ ok: true, result: diagnostic });
          });
        })
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }

    if (message?.type !== "RUN_PAGE_DIAGNOSTIC") return false;

    collectPageDiagnostic()
      .then((diagnostic) => {
        chrome.runtime.sendMessage({ type: "SAVE_DIAGNOSTIC", payload: diagnostic }, () => {
          sendResponse({ ok: true, result: diagnostic });
        });
      })
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  });

  async function collectPageDiagnostic() {
    const links = collectLinks();
    const media = collectMediaElements();
    const scripts = collectScriptCandidates();
    const transcripts = collectTranscriptCandidates();
    // Only a course home's own weeks make a course list. Other pages (the main
    // dashboard's to-do list, for one) link activities of several courses at once.
    const courseMap = isCourseHomePage() ? await collectFullCourseMap() : null;
    const courses = collectEnrolledCourses();
    const quizReview = collectQuizReview();
    const quizPageContext = collectQuizPageContext();
    const assignPage = collectAssignPage();
    const materialDownload = collectMaterialDownload();

    return {
      url: location.href,
      title: isCourseHomePage() ? courseTitleOf(document) : document.title,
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
      courses,
      quizReview,
      quizPageContext,
      assignPage,
      materialDownload,
      candidates: {
        videos: findCandidates([...links, ...media, ...scripts], VIDEO_EXTENSIONS),
        subtitles: findCandidates([...links, ...media, ...scripts], SUBTITLE_EXTENSIONS),
        transcriptLike: findTranscriptLike([...links, ...scripts])
      }
    };
  }

  // The course home shows only this week and a to-do list of unfinished items;
  // every week is on the "주차별 학습" view (mode=sections), read here without
  // leaving the page. Falls back to what the current page shows.
  async function collectFullCourseMap() {
    const here = collectCourseMap(null, document);
    const termStart = collectTermStart();
    const url = new URL(location.href);
    if (url.searchParams.get("mode") !== "sections") {
      try {
        const doc = await fetchWeeklyView(url.searchParams.get("id"));
        const full = collectCourseMap(null, doc);
        if (full?.activities?.length >= (here?.activities?.length || 0)) {
          return { ...full, termStart, source: "sections" };
        }
      } catch {
        /* keep what this page shows */
      }
    }
    return here ? { ...here, termStart, source: "page" } : null;
  }

  async function fetchWeeklyView(courseId) {
    const response = await fetch(`${location.origin}/course/view.php?id=${encodeURIComponent(courseId)}&mode=sections`, {
      credentials: "include"
    });
    if (!response.ok) throw new Error(`강좌를 불러오지 못했어요 (${response.status})`);
    return new DOMParser().parseFromString(await response.text(), "text/html");
  }

  // Builds another course's list from this page (the main page's course picker)
  // without leaving it: its weekly view is fetched and read here.
  async function scanCourseFromHere(course) {
    const id = String(course?.id || "");
    if (!/^\d+$/.test(id)) throw new Error("강좌를 알 수 없어요.");
    const doc = await fetchWeeklyView(id);
    const courseMap = collectCourseMap(null, doc);
    if (!courseMap) throw new Error("이 강좌에서 받을 항목을 찾지 못했어요.");
    return {
      url: `${location.origin}/course/view.php?id=${id}`,
      title: courseTitleOf(doc, course.title),
      capturedAt: new Date().toISOString(),
      links: [],
      readFrom: location.href,
      courseMap: { ...courseMap, termLabel: course.term || "", source: "sections-remote" }
    };
  }

  // "강좌: 운영체제 | 강원대학교LXP" on Eruri. Every LRS page has the same title
  // ("강원LRS공유대학 학습관리시스템(LMS)"), so there the name comes from the page
  // itself, or from the main page's course card (fallback).
  function courseTitleOf(doc, fallback = "") {
    const title = String(doc.title || "").trim();
    if (title && title.replace(SITE_TITLE_SUFFIX, "").trim() && !SITE_ONLY_TITLE.test(title)) return title;
    const name = courseNameFromPage(doc) || String(fallback || "").trim();
    return name ? `강좌: ${name}` : title;
  }

  function courseNameFromPage(doc) {
    for (const node of doc.querySelectorAll('.breadcrumb a[href*="/course/view.php"], ol.breadcrumb a[href*="/course/view.php"]')) {
      const text = textOf(node);
      if (text && !/^\d{1,2}\s*주차/.test(text)) return text;
    }
    for (const selector of [".coursename", ".course-title", ".course-name", ".page-header-headings h1", "#page-header h1"]) {
      const text = textOf(doc.querySelector(selector));
      if (text && !SITE_ONLY_TITLE.test(text)) return text;
    }
    return "";
  }

  // "2026년 2학기 교과과정 …" on the main page's course cards -> "2026-2학기".
  function termLabelFromText(text) {
    const match = String(text || "").match(/(\d{4})\s*년\s*(1|2|여름|겨울)\s*(?:계절)?\s*학기/);
    return match ? `${match[1]}-${match[2]}학기` : "";
  }

  function isCourseHomePage() {
    return location.pathname === "/course/view.php" && /[?&]id=\d+/.test(location.search);
  }

  // Courses this page links to (the main page lists the enrolled ones), so the
  // popup can offer them when it is opened outside a course.
  function collectEnrolledCourses() {
    const byId = new Map();
    for (const node of document.querySelectorAll('a[href*="/course/view.php"]')) {
      const url = absoluteUrl(node.getAttribute("href"));
      const id = url && new URL(url).pathname === "/course/view.php" ? new URL(url).searchParams.get("id") : "";
      if (!id || id === "1") continue;
      // The title attribute holds the bare course name; the visible text adds the
      // professor's initial or the term and campus.
      const named = (node.getAttribute("title") || "").replace(/\s+/g, " ").trim();
      const text = textOf(node).replace(/\s+/g, " ").trim();
      const term = termLabelFromText(text);
      const known = byId.get(id);
      if (!known) byId.set(id, { id, url: `${location.origin}/course/view.php?id=${id}`, title: named || text, named: Boolean(named), term });
      else {
        if (named && !known.named) Object.assign(known, { title: named, named: true });
        if (term && !known.term) known.term = term;
      }
    }
    return [...byId.values()]
      .filter((course) => course.title && !/^\d{1,2}\s*주차/.test(course.title))
      .map(({ id, url, title, term }) => ({ id, url, title, term }))
      .slice(0, 30);
  }

  async function autoPlayMedia() {
    const deadline = Date.now() + 1500;

    while (Date.now() < deadline) {
      const media = document.querySelector("video, audio");
      if (media) {
        const result = await tryPlayElement(media);
        if (result.played) return result;
      }

      if (clickPlayButton()) {
        await delay(200);
        continue;
      }

      await delay(200);
    }

    return { played: false, reason: "No media element found after waiting." };
  }

  async function tryPlayElement(media) {
    media.muted = true;
    media.defaultMuted = true;
    media.playsInline = true;
    media.setAttribute("playsinline", "true");

    try {
      await media.play();
      if (!media.paused) return { played: true, method: "play()" };
    } catch (error) {
      const clicked = clickPlayButton();
      if (clicked) {
        await delay(300);
        if (!media.paused) return { played: true, method: "play-button" };
      }
      return { played: false, reason: error.message };
    }

    return { played: false, reason: "Still paused after play()." };
  }

  function clickPlayButton() {
    const selectors = [
      ".vjs-big-play-button",
      ".plyr__control--overlaid",
      ".play-button",
      ".btn-play",
      ".video-js .vjs-play-control",
      "button[aria-label*='재생' i]",
      "button[title*='재생' i]",
      "[class*='big-play' i]",
      "[class*='play-btn' i]"
    ];

    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (!node || !isVisible(node)) continue;
      node.click();
      return true;
    }

    return false;
  }

  function isVisible(node) {
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  globalThis.__eruriTryAutoplay = autoPlayMedia;

  function collectCourseMap(_links, root = document) {
    const activities = collectCourseActivitiesFromDom(root);

    // A link can appear twice (to-do list, notices); keep the copy that sits in a week.
    const byUrl = new Map();
    for (const activity of activities) {
      const known = byUrl.get(activity.url);
      if (!known || (!known.week && activity.week)) byUrl.set(activity.url, activity);
    }

    const uniqueActivities = fillMissingWeeksFromNeighbors(Array.from(byUrl.values()));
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

  // Week headers carry their date range ("15주차 2026-12-08 ~ 2026-12-14"). The
  // course home often shows only the current weeks, so the first week's start is
  // counted back from the week number; it tells which term the course belongs to.
  function collectTermStart() {
    const headers = document.querySelectorAll(".csms-box-header, li.section .sectionname, li.section .date");
    const starts = [];
    for (const node of headers) {
      const text = (node.textContent || "").replace(/\s+/g, " ");
      const date = text.match(/(\d{4})[-.](\d{1,2})[-.](\d{1,2})/);
      if (!date) continue;
      const week = Number(text.match(/(\d{1,2})\s*주차/)?.[1] || 1);
      const start = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
      if (!Number.isFinite(start) || week < 1 || week > MAX_PLAUSIBLE_COURSE_WEEK) continue;
      starts.push(start - (week - 1) * 7 * 24 * 3600 * 1000);
    }
    if (!starts.length) return "";
    return new Date(Math.min(...starts)).toISOString().slice(0, 10);
  }

  function isCourseActivityUrl(url) {
    return /\/mod\/[a-z]+\/view\.php\?id=/.test(url) || /\/pluginfile\.php\//.test(url);
  }

  function isAssignSubmissionFileUrl(url) {
    return /assignsubmission_file\/submission_files/i.test(String(url || ""));
  }

  function classifyActivity(url) {
    if (isAssignSubmissionFileUrl(url)) return "assign-submission";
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

  function collectCourseActivitiesFromDom(root = document) {
    return Array.from(root.querySelectorAll("a[href]"))
      .map((node) => {
        const url = absoluteUrl(node.getAttribute("href"));
        if (!url || !isCourseActivityUrl(url)) return null;
        if (isAssignSubmissionFileUrl(url)) return null;

        const label = linkLabel(node);
        const title = cleanActivityTitle(label);
        return {
          id: extractActivityId(url),
          type: classifyActivity(url),
          title,
          week: normalizeInferredWeek(inferWeekFromContext(node, label, title)),
          status: inferStatus(textOf(node)),
          duration: inferDuration(label),
          url,
          selector: selectorFor(node)
        };
      })
      .filter(Boolean);
  }

  // Activity links on the weekly view wrap the name in .activityname next to
  // screen-reader text ("활동 … 선택") and the play time; read the name itself.
  function linkLabel(node) {
    const name = node.querySelector?.(".activityname, .instancename");
    if (name) {
      const clone = name.cloneNode(true);
      clone.querySelectorAll(".accesshide, .sr-only").forEach((hidden) => hidden.remove());
      const title = textOf(clone);
      const playtime = textOf(node.querySelector(".text-playtime"));
      if (title) return playtime ? `${title} ${playtime}` : title;
    }
    return textOf(node)
      || node.getAttribute("title")
      || node.getAttribute("aria-label")
      || "";
  }

  function normalizeLabelText(value) {
    return String(value || "")
      .normalize("NFKC")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  const MAX_PLAUSIBLE_COURSE_WEEK = 16;

  function isPlausibleCourseWeek(week) {
    return Number.isFinite(week) && week > 0 && week <= MAX_PLAUSIBLE_COURSE_WEEK;
  }

  function normalizeInferredWeek(week) {
    return isPlausibleCourseWeek(week) ? week : null;
  }

  function inferWeekFromStrings(...values) {
    for (const value of values) {
      const source = normalizeLabelText(value);
      if (!source) continue;

      const weekLabelMatch = source.match(/(?:^|\s|[\[【(（])(\d{1,2})\s*주차/u);
      if (weekLabelMatch) return Number(weekLabelMatch[1]);

      const sessionMatch = source.match(/(?:^|\s|[\[【(（])(\d{1,2})\s*[-_.]\s*\d+\s*차시/u);
      if (sessionMatch) return Number(sessionMatch[1]);

      const compactSessionMatch = source.match(/^(\d{1,2})\s*[-_.]\s*\d+\s*차시/u);
      if (compactSessionMatch) return Number(compactSessionMatch[1]);
    }
    return null;
  }

  function inferWeekFromContext(node, label, title) {
    const fromText = inferWeekFromStrings(label, title);
    if (fromText) return fromText;

    let current = node;
    for (let depth = 0; depth < 20 && current; depth += 1) {
      const sectionHeading = current.matches?.("h2, h3, h4, .sectionname, [class*='sectionname' i], [class*='week' i]")
        ? current
        : current.querySelector?.(":scope > h2, :scope > h3, :scope > h4, :scope > .sectionname, :scope > [class*='sectionname' i], :scope > [class*='week' i]");

      if (sectionHeading) {
        const week = inferWeekFromStrings(textOf(sectionHeading), sectionHeading.getAttribute("title") || "");
        if (week) return week;
      }

      const sectionId = current.id || "";
      const sectionMatch = sectionId.match(/^section-(\d+)$/i);
      if (sectionMatch) {
        const sectionNum = Number(sectionMatch[1]);
        if (isPlausibleCourseWeek(sectionNum)) return sectionNum;
      }

      current = current.parentElement;
    }

    return null;
  }

  function fillMissingWeeksFromNeighbors(activities) {
    let lastWeek = null;

    for (const activity of activities) {
      const normalizedWeek = normalizeInferredWeek(activity.week);
      if (normalizedWeek) {
        activity.week = normalizedWeek;
        lastWeek = normalizedWeek;
        continue;
      }

      activity.week = null;
      if ((activity.type === "assign" || activity.type === "quiz") && lastWeek) {
        activity.week = lastWeek;
      }
    }

    return activities;
  }

  function cleanActivityTitle(label) {
    return normalizeLabelText(label)
      .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\s*~\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/g, "")
      .replace(/(?:마감|완료|미완료)/g, "")
      .replace(/(?:^|\s)\d{1,2}:\d{2}$/, "")
      .trim();
  }

  function inferWeek(label) {
    return inferWeekFromStrings(label);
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

  function collectQuizPageContext() {
    if (!location.pathname.includes("/mod/quiz/view.php")) return null;

    const reviewLinks = Array.from(document.querySelectorAll('a[href*="/mod/quiz/review.php"]'))
      .map((node) => ({
        url: absoluteUrl(node.getAttribute("href")),
        label: linkLabel(node)
      }))
      .filter((item) => /attempt=\d+/.test(item.url));

    let reviewUrl = "";
    let latestAttempt = -1;
    for (const link of reviewLinks) {
      const match = link.url.match(/attempt=(\d+)/);
      const attempt = match ? Number(match[1]) : -1;
      if (attempt >= latestAttempt) {
        latestAttempt = attempt;
        reviewUrl = link.url;
      }
    }

    return {
      kind: "quiz-view",
      quizId: extractActivityId(location.href),
      reviewUrl,
      reviewLinks
    };
  }

  function collectQuizReview() {
    if (!location.pathname.includes("/mod/quiz/review.php")) return null;

    const attemptMatch = location.search.match(/[?&]attempt=(\d+)/);
    const cmidMatch = location.search.match(/[?&]cmid=(\d+)/);
    const questions = Array.from(document.querySelectorAll(".que")).map(parseQuizQuestion);

    const breadcrumb = collectBreadcrumbContext();

    return {
      kind: "quiz-review",
      attemptId: attemptMatch?.[1] || "",
      cmid: cmidMatch?.[1] || "",
      url: location.href,
      title: extractQuizTitle(),
      courseName: breadcrumb.courseName,
      weekLabel: breadcrumb.weekLabel,
      summary: collectQuizReviewSummary(),
      questions,
      questionCount: questions.length
    };
  }

  function collectBreadcrumbContext() {
    const crumbs = Array.from(
      document.querySelectorAll(".breadcrumb a[href], nav .breadcrumb a[href], ol.breadcrumb a[href]")
    )
      .map((node) => ({
        label: textOf(node).trim(),
        url: absoluteUrl(node.getAttribute("href"))
      }))
      .filter((item) => item.label && item.label !== "홈" && item.label !== "내 강좌");

    let courseName = "";
    let weekLabel = "";

    for (const crumb of crumbs) {
      const weekMatch = crumb.label.match(/(\d{1,2})\s*주차/);
      if (weekMatch) {
        weekLabel = `${weekMatch[1].padStart(2, "0")}주차`;
      }
      if (/\/course\/view\.php/.test(crumb.url) && !weekMatch) {
        courseName = crumb.label;
      }
    }

    return { courseName, weekLabel };
  }

  function collectAssignPage() {
    if (!location.pathname.includes("/mod/assign/view.php")) return null;

    const idMatch = location.search.match(/[?&]id=(\d+)/);
    const breadcrumb = collectBreadcrumbContext();
    const description = extractAssignDescription();
    const submissions = collectAssignSubmissions();
    const attachments = collectAssignAttachments();

    if (!description && !submissions.length && !attachments.length) return null;

    return {
      kind: "assign",
      assignId: idMatch?.[1] || "",
      url: location.href,
      title: extractAssignTitle(),
      courseName: breadcrumb.courseName,
      weekLabel: breadcrumb.weekLabel,
      description,
      attachments,
      submissions
    };
  }

  function extractAssignTitle() {
    const fromHeading =
      textOf(document.querySelector("#region-main h2")) ||
      textOf(document.querySelector(".page-header-headings h1")) ||
      textOf(document.querySelector("h1"));

    if (fromHeading) return fromHeading;

    // Eruri's assignment page has no heading; the breadcrumb ends with its name.
    const crumbs = [...document.querySelectorAll(".breadcrumb li, ol.breadcrumb li")].map((node) => textOf(node));
    const last = crumbs[crumbs.length - 1] || "";
    if (crumbs.length > 2 && last && !/^\d{1,2}\s*주차$/.test(last)) return last;

    const fromTitle = document.title
      .replace(SITE_TITLE_SUFFIX, "")
      .trim();
    const colonIndex = fromTitle.indexOf(":");
    if (colonIndex >= 0) return fromTitle.slice(colonIndex + 1).trim();

    return "과제";
  }

  function extractAssignDescription() {
    const introNode =
      document.querySelector("#intro") ||
      document.querySelector(".box.generalbox .no-overflow") ||
      document.querySelector("[data-region='activity-description']");

    return readableText(introNode, ".assign-files, .file-list");
  }

  // The node's text with its paragraphs and line breaks kept (textOf flattens it
  // to one line), leaving out the parts matched by skip.
  function readableText(node, skip = "") {
    if (!node) return "";
    const clone = node.cloneNode(true);
    clone.querySelectorAll(["script", "style", skip].filter(Boolean).join(", ")).forEach((child) => child.remove());
    clone.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
    clone.querySelectorAll("p, div, li, tr, h1, h2, h3, h4, h5, h6, blockquote, pre").forEach((block) => block.append("\n"));
    return clone.textContent
      .split("\n")
      .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // Files the instructor attached to the assignment, and images placed in its
  // description.
  function collectAssignAttachments() {
    const seen = new Set();
    const found = [];
    const add = (node, rawUrl) => {
      const url = absoluteUrl(rawUrl);
      if (!url) return;
      const key = url.split("?")[0];
      if (seen.has(key)) return;
      seen.add(key);
      found.push({ label: linkLabel(node) || "", url, filename: assignFileName(node, url) });
    };
    document
      .querySelectorAll('a[href*="mod_assign/introattachment/"], a[href*="mod_assign/intro/"]')
      .forEach((node) => add(node, node.getAttribute("href")));
    document.querySelectorAll('img[src*="mod_assign/intro/"]').forEach((node) => add(node, node.getAttribute("src")));
    return found;
  }

  // The link's title is the file's own name; the link text adds its size.
  function assignFileName(node, url) {
    const titled = (node.getAttribute?.("title") || "").trim();
    if (/\.[A-Za-z0-9]{1,8}$/.test(titled)) return titled;
    return extractSubmissionFilename(node.tagName === "IMG" ? "" : linkLabel(node), url);
  }

  function collectAssignSubmissions() {
    const seen = new Set();

    return Array.from(document.querySelectorAll('a[href*="assignsubmission_file/submission_files"]'))
      .map((node) => {
        const url = absoluteUrl(node.getAttribute("href"));
        if (!url || seen.has(url)) return null;
        seen.add(url);

        const label = linkLabel(node);
        return {
          label,
          url,
          filename: assignFileName(node, url)
        };
      })
      .filter(Boolean);
  }

  function extractSubmissionFilename(label, url) {
    const fromLabel = normalizeLabelText(label).replace(/\s+\d+(?:\.\d+)?\s*(KB|MB|GB)\s*$/i, "").trim();
    if (fromLabel && /\.[A-Za-z0-9]{2,8}$/i.test(fromLabel)) return fromLabel;

    try {
      const pathname = new URL(url).pathname;
      return decodeURIComponent(pathname.split("/").pop() || "submission");
    } catch {
      return "submission";
    }
  }

  function collectMaterialDownload() {
    const onMaterialPage =
      /\/mod\/ubfile\//.test(location.pathname) ||
      /\/local\/csmsdoc\//.test(location.pathname) ||
      /\/pluginfile\.php\//.test(location.pathname);

    if (!onMaterialPage) {
      return null;
    }

    const candidates = new Map();

    function addCandidate(url, source) {
      const normalized = absoluteUrl(url);
      if (!normalized || candidates.has(normalized)) return;
      candidates.set(normalized, source);
    }

    for (const node of document.querySelectorAll(
      'a[href*="/local/csmsdoc/"], iframe[src*="/local/csmsdoc/"], embed[src*="/local/csmsdoc/"], object[data*="/local/csmsdoc/"]'
    )) {
      addCandidate(node.getAttribute("href") || node.getAttribute("src") || node.getAttribute("data"), "dom-csmsdoc");
    }

    for (const node of document.querySelectorAll('a[href*="/pluginfile.php/"]')) {
      const href = node.getAttribute("href") || "";
      const label = linkLabel(node);
      if (
        /\/mod\/ubfile\//.test(location.pathname) ||
        /forcedownload=1/.test(href) ||
        /\b(download|다운로드)\b/i.test(label)
      ) {
        addCandidate(href, "pluginfile");
      }
    }

    const html = document.documentElement.innerHTML;
    for (const match of html.matchAll(/\/local\/csmsdoc\/\?[^"'<>\s\\]+/g)) {
      addCandidate(match[0], "html-csmsdoc");
    }
    for (const match of html.matchAll(/\/pluginfile\.php\/[^"'<>\s\\]+/g)) {
      const value = match[0];
      if (/\.(pdf|pptx?|docx?|xlsx?|zip|hwp)(\?|$)/i.test(value) || value.includes("forcedownload=1")) {
        addCandidate(value, "html-pluginfile");
      }
    }

    if (/\/local\/csmsdoc\//.test(location.pathname + location.search)) {
      addCandidate(location.href, "current-csmsdoc");
      for (const variant of buildCsmsdocDownloadVariants(location.href)) {
        addCandidate(variant, "csmsdoc-variant");
      }
    }

    if (/\/pluginfile\.php\//.test(location.pathname + location.search)) {
      addCandidate(location.href, "current-pluginfile");
    }

    for (const url of collectCsmsdocResourceUrls()) {
      addCandidate(url, "performance-resource");
    }

    for (const node of document.querySelectorAll(
      'a[download], a[href*="forcedownload=1"], button[data-url], [data-download-url], [data-file-url]'
    )) {
      addCandidate(
        node.getAttribute("href") ||
          node.getAttribute("data-url") ||
          node.getAttribute("data-download-url") ||
          node.getAttribute("data-file-url"),
        "dom-download"
      );
    }

    const downloadCandidates = prioritizeMaterialDownloadUrls(Array.from(candidates.entries())).map(
      ([url, source]) => ({ url, source })
    );
    const downloadUrl = downloadCandidates[0]?.url || "";

    if (!downloadUrl) return null;

    return {
      kind: "material-download",
      downloadUrl,
      downloadCandidates,
      viewUrl: location.href,
      title: extractMaterialTitle()
    };
  }

  function buildCsmsdocDownloadVariants(rawUrl) {
    try {
      const parsed = new URL(rawUrl, location.origin);
      const id = parsed.searchParams.get("id");
      const pg = parsed.searchParams.get("pg") || "ubfile";
      if (!id) return [];

      const variants = [];
      const base = `${parsed.origin}/local/csmsdoc/`;
      for (const tp of ["d", "f"]) {
        variants.push(`${base}?id=${encodeURIComponent(id)}&tp=${tp}&pg=${encodeURIComponent(pg)}`);
      }
      variants.push(`${base}download.php?id=${encodeURIComponent(id)}&pg=${encodeURIComponent(pg)}`);
      variants.push(`${base}translator.php?id=${encodeURIComponent(id)}&pg=${encodeURIComponent(pg)}`);
      return variants;
    } catch {
      return [];
    }
  }

  function collectCsmsdocResourceUrls() {
    const urls = [];
    for (const entry of performance.getEntriesByType("resource")) {
      const name = entry.name || "";
      if (
        /\/local\/csmsdoc\//i.test(name) ||
        /\/pluginfile\.php\//i.test(name) ||
        /\.pdf(?:\?|$)/i.test(name)
      ) {
        urls.push(name);
      }
    }
    return urls;
  }

  async function resolveCsmsdocPdfDownloadUrl(options = {}) {
    const maxAttempts = options.maxAttempts ?? 12;
    const intervalMs = options.intervalMs ?? 500;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const info = collectMaterialDownload();
      const candidateUrls = (info?.downloadCandidates || [])
        .map((item) => item.url)
        .concat(info?.downloadUrl || [])
        .filter(Boolean);

      for (const url of candidateUrls) {
        const resolved = await probePdfDownloadUrl(url);
        if (resolved) {
          return {
            downloadUrl: resolved,
            viewUrl: info?.viewUrl || location.href,
            title: info?.title || extractMaterialTitle(),
            materialDownload: info
          };
        }
      }

      if (attempt < maxAttempts - 1) {
        await sleep(intervalMs);
      }
    }

    return null;
  }

  async function probePdfDownloadUrl(rawUrl) {
    const normalized = absoluteUrl(rawUrl);
    if (!normalized) return "";

    if (await hasPdfMagic(normalized, "GET")) return normalized;

    if (normalized.includes("csmsdoc") && normalized.includes("tp=m")) {
      const downloadVariant = normalized.replace(/([?&])tp=m(?=&|$)/, "$1tp=d");
      if (downloadVariant !== normalized && (await hasPdfMagic(downloadVariant, "GET"))) {
        return downloadVariant;
      }
    }

    return "";
  }

  async function hasPdfMagic(url, method = "GET") {
    try {
      const response = await fetch(url, {
        method,
        credentials: "include",
        redirect: "follow",
        headers: method === "GET" ? { Range: "bytes=0-4" } : undefined
      });
      if (!response.ok) return false;

      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      if (contentType.includes("text/html")) return false;

      const buffer = await response.arrayBuffer();
      if (buffer.byteLength < 4) return false;
      const bytes = new Uint8Array(buffer.slice(0, 4));
      return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
    } catch {
      return false;
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isCsmsdocViewerContext() {
    return /\/local\/csmsdoc\//.test(`${location.pathname}${location.search}`);
  }

  function queryAllIncludingShadow(root, selector) {
    const results = [];
    const seen = new Set();

    function walk(node) {
      if (!node || seen.has(node)) return;
      seen.add(node);

      if (node.querySelectorAll) {
        for (const element of node.querySelectorAll(selector)) {
          results.push(element);
        }
      }

      if (node.shadowRoot) walk(node.shadowRoot);
      for (const child of node.children || []) {
        walk(child);
      }
    }

    walk(root);
    return results;
  }

  function isVisible(node) {
    if (!node || node.closest("[hidden], [aria-hidden='true']")) return false;
    const style = window.getComputedStyle(node);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  }

  function controlLabel(node) {
    return (
      textOf(node) ||
      node.getAttribute("aria-label") ||
      node.getAttribute("title") ||
      textOf(node.querySelector("svg[aria-label], svg title")) ||
      ""
    ).trim();
  }

  function looksLikePrintIcon(node) {
    const haystack = `${node.innerHTML || ""} ${controlLabel(node)} ${node.className || ""}`;
    return /print|printer|인쇄|프린트/i.test(haystack);
  }

  function looksLikeDownloadIcon(node) {
    if (looksLikePrintIcon(node)) return false;

    const haystack = `${node.innerHTML || ""} ${controlLabel(node)} ${node.className || ""}`;
    if (/download|arrow-down|file-download|save-alt|getapp|trayarrowdown|다운/i.test(haystack)) {
      return true;
    }

    const svg = node.querySelector("svg");
    if (!svg) return false;
    if (looksLikePrintIcon(svg)) return false;

    const svgHaystack = `${svg.innerHTML || ""} ${svg.getAttribute("class") || ""} ${svg.getAttribute("aria-label") || ""}`;
    return /download|arrow-down|getapp|trayarrowdown|save/i.test(svgHaystack);
  }

  function isInTopToolbar(node) {
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return rect.top < 140 && rect.bottom > 0 && rect.right > window.innerWidth * 0.55;
  }

  function isTopRightIcon(node) {
    const rect = node.getBoundingClientRect();
    return isInTopToolbar(node) && rect.right > window.innerWidth - 200;
  }

  function findPdfFilenameElement() {
    for (const node of queryAllIncludingShadow(document.documentElement, "span, div, p, h1, h2, label")) {
      const label = textOf(node);
      if (!/\.pdf$/i.test(label) || label.length > 120) continue;
      if (!isVisible(node)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.top < 120) return node;
    }
    return null;
  }

  function findToolbarButtons() {
    const filenameEl = findPdfFilenameElement();
    let toolbar = filenameEl?.closest(
      'header, [class*="header" i], [class*="toolbar" i], [class*="Toolbar" i], [class*="viewer" i]'
    );

    if (!toolbar && filenameEl) {
      let current = filenameEl.parentElement;
      for (let depth = 0; depth < 6 && current; depth += 1) {
        const buttons = queryAllIncludingShadow(current, "button, [role='button']").filter(isVisible);
        if (buttons.length >= 2) {
          toolbar = current;
          break;
        }
        current = current.parentElement;
      }
    }

    const scope = toolbar || document.documentElement;
    return queryAllIncludingShadow(scope, "button, [role='button'], a").filter(
      (node) => isVisible(node) && (isTopRightIcon(node) || isInTopToolbar(node))
    );
  }

  function isLanguageControl(node) {
    const label = `${controlLabel(node)} ${textOf(node)}`;
    return /원문|언어|language|translate|번역/i.test(label);
  }

  function isPageOrZoomControl(node) {
    const label = `${controlLabel(node)} ${textOf(node)}`;
    return /페이지|page|\d+\s*\/\s*\d+|zoom|확대|축소|^[\+\-]$|slider/i.test(label);
  }

  function looksLikeMenuIcon(node) {
    const haystack = `${node.innerHTML || ""} ${controlLabel(node)} ${node.className || ""}`;
    return /more|menu|옵션|설정|ellipsis|kebab|dots|vertical/i.test(haystack);
  }

  function isIconOnlyControl(node) {
    const label = textOf(node);
    if (label.length > 2) return false;
    return Boolean(node.querySelector("svg, img"));
  }

  function pickDownloadFromToolbar(buttons) {
    if (!buttons.length) return null;

    const items = buttons
      .map((node) => ({
        node,
        rect: node.getBoundingClientRect(),
        label: controlLabel(node),
        text: textOf(node)
      }))
      .filter((item) => item.rect.width > 0 && item.rect.height > 0)
      .sort((a, b) => b.rect.right - a.rect.right);

    const candidates = items.filter(
      (item) =>
        !isLanguageControl(item.node) &&
        !isPageOrZoomControl(item.node) &&
        !looksLikeMenuIcon(item.node)
    );

    const explicitDownload = candidates.find((item) => looksLikeDownloadIcon(item.node));
    if (explicitDownload) return explicitDownload.node;

    const iconOnly = candidates.filter(
      (item) =>
        isIconOnlyControl(item.node) &&
        item.rect.width <= 72 &&
        item.rect.height <= 72
    );

    if (iconOnly.length === 1) return iconOnly[0].node;

    if (iconOnly.length > 1) {
      const topRightIcons = iconOnly.filter((item) => isTopRightIcon(item.node));
      const poolBase = topRightIcons.length ? topRightIcons : iconOnly;
      const withoutMenu = poolBase.filter((item) => !looksLikeMenuIcon(item.node));
      const pool = withoutMenu.length ? withoutMenu : poolBase;
      return pool.sort((a, b) => b.rect.right - a.rect.right)[0].node;
    }

    const scored = candidates
      .map((item) => {
        let score = 0;
        if (/download|다운|save|저장/i.test(item.label)) score += 100;
        if (looksLikeDownloadIcon(item.node)) score += 70;
        if (isLanguageControl(item.node)) score -= 100;
        if (looksLikeMenuIcon(item.node)) score -= 80;
        if (isIconOnlyControl(item.node)) score += 20;
        return { ...item, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || b.rect.right - a.rect.right);

    return scored[0]?.node || null;
  }

  function findCsmsdocDownloadControl() {
    const selectors = [
      "#download",
      "#downloadButton",
      "#secondaryDownload",
      "button#download",
      "button.toolbarButton.download",
      "button.download",
      '[data-element="download"]',
      'a[download]',
      'a[href*="tp=d"]',
      'a[href*="forcedownload=1"]',
      '[aria-label*="다운" i]',
      '[aria-label*="download" i]',
      '[title*="다운" i]',
      '[title*="download" i]',
      '[data-testid*="download" i]',
      'button[class*="download" i]',
      '[class*="download" i] button',
      '[class*="Download" i] button',
      'button[class*="Download" i]'
    ];

    for (const selector of selectors) {
      for (const node of queryAllIncludingShadow(document.documentElement, selector)) {
        if (!isVisible(node)) continue;
        return node;
      }
    }

    const toolbarDownload = pickDownloadFromToolbar(findToolbarButtons());
    if (toolbarDownload) return toolbarDownload;

    for (const node of queryAllIncludingShadow(document.documentElement, "button, a, [role='button']")) {
      if (!isVisible(node)) continue;
      const label = controlLabel(node);
      if (/^(다운로드|download|save|저장)$/i.test(label)) return node;
      if (/다운로드|download/i.test(label) && label.length <= 24) return node;
    }

    return null;
  }

  function extractDownloadUrlFromControl(control) {
    const href =
      control.getAttribute("href") ||
      control.getAttribute("data-url") ||
      control.getAttribute("data-download-url") ||
      control.getAttribute("data-file-url") ||
      control.closest("a")?.getAttribute("href") ||
      "";
    if (!href || href.startsWith("javascript:")) return "";
    return absoluteUrl(href);
  }

  function clickControl(control) {
    control.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, view: window })
    );
    control.click();
  }

  function isUbfilePageContext() {
    return /\/mod\/ubfile\//.test(location.pathname);
  }

  function ubfileFileDownloadLabel(label) {
    const normalized = normalizeLabelText(label);
    if (!normalized) return false;
    if (/^열기$|^open$|^보기$|^view$/i.test(normalized)) return false;
    return /파일\s*다운로드|file\s*download/i.test(normalized);
  }

  function readUbfileControlLabel(node) {
    return normalizeLabelText(
      textOf(node) || node.getAttribute("value") || controlLabel(node) || linkLabel(node)
    );
  }

  function findUbfileFileDownloadControl() {
    for (const node of queryAllIncludingShadow(
      document.documentElement,
      "a[href], button, [role='button'], input[type='button'], input[type='submit']"
    )) {
      if (!isVisible(node)) continue;
      if (!ubfileFileDownloadLabel(readUbfileControlLabel(node))) continue;
      return node;
    }

    for (const node of queryAllIncludingShadow(document.documentElement, "a[href]")) {
      if (!isVisible(node)) continue;
      const href = node.getAttribute("href") || "";
      const label = readUbfileControlLabel(node);
      if (!ubfileFileDownloadLabel(label)) continue;
      if (
        /\/pluginfile\.php\//.test(href) ||
        /\/local\/csmsdoc\//.test(href) ||
        /forcedownload=1/.test(href)
      ) {
        return node;
      }
    }

    return null;
  }

  function findUbfileOpenControl() {
    for (const node of queryAllIncludingShadow(
      document.documentElement,
      "a, button, [role='button'], input[type='button'], input[type='submit']"
    )) {
      if (!isVisible(node)) continue;
      const label = (textOf(node) || node.getAttribute("value") || controlLabel(node)).trim();
      if (/^열기$/i.test(label) || /^open$/i.test(label)) return node;
    }

    for (const node of queryAllIncludingShadow(document.documentElement, "a[href]")) {
      if (!isVisible(node)) continue;
      const label = textOf(node);
      const href = node.getAttribute("href") || "";
      if (!/열기|open|보기|view/i.test(label)) continue;
      if (/\/local\/csmsdoc\/|\/mod\/ubfile\/viewer\.php|\/mod\/ubfile\/view\.php/.test(href)) {
        return node;
      }
    }

    return null;
  }

  function extractOpenTargetUrl(control) {
    return (
      extractDownloadUrlFromControl(control) ||
      absoluteUrl(control.getAttribute("href")) ||
      absoluteUrl(control.getAttribute("data-url")) ||
      absoluteUrl(control.getAttribute("data-href")) ||
      ""
    );
  }

  function readCsmsdocDownloadContext() {
    if (!isCsmsdocViewerContext()) return null;
    return {
      originalFilename: textOf(findPdfFilenameElement()) || ""
    };
  }

  async function resolveUbfileFileDownloadUrl(options = {}) {
    if (!isUbfilePageContext()) return null;

    const maxAttempts = options.maxAttempts ?? 10;
    const intervalMs = options.intervalMs ?? 200;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const control = findUbfileFileDownloadControl();
      if (control) {
        const downloadUrl = extractOpenTargetUrl(control);
        if (!downloadUrl) {
          return {
            downloadUrl: "",
            label: readUbfileControlLabel(control),
            hasHref: false
          };
        }

        return {
          downloadUrl,
          label: readUbfileControlLabel(control),
          hasHref: true
        };
      }

      if (attempt < maxAttempts - 1) {
        await sleep(intervalMs);
      }
    }

    return null;
  }

  function resolveCsmsdocOpenUrl() {
    if (isCsmsdocViewerContext()) return location.href;
    if (!isUbfilePageContext()) return "";

    const control = findUbfileOpenControl();
    const openUrl = extractOpenTargetUrl(control);
    if (openUrl?.includes("csmsdoc")) return openUrl;

    const material = collectMaterialDownload();
    const urls = (material?.downloadCandidates || [])
      .map((item) => item.url)
      .concat(material?.downloadUrl || "")
      .filter(Boolean);
    const csmsdocUrl = urls.find((url) => url.includes("csmsdoc"));
    if (csmsdocUrl) return csmsdocUrl;

    const match = document.documentElement.innerHTML.match(/\/local\/csmsdoc\/\?[^"'<>\s\\]+/);
    if (match) return absoluteUrl(match[0]);

    const idMatch = location.search.match(/[?&]id=(\d+)/);
    if (idMatch) {
      return `${location.origin}/local/csmsdoc/?id=${encodeURIComponent(idMatch[1])}&tp=m&pg=ubfile`;
    }

    return "";
  }

  async function waitForCsmsdocDownloadReady(options = {}) {
    const maxAttempts = options.maxAttempts ?? 20;
    const intervalMs = options.intervalMs ?? 200;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (findCsmsdocDownloadControl() || findPdfFilenameElement()) {
        return true;
      }
      if (attempt < maxAttempts - 1) {
        await sleep(intervalMs);
      }
    }

    return false;
  }

  function isCsmsdocViewerEntryUrl(url) {
    if (!url || !url.includes("csmsdoc")) return false;
    if (url.includes("tp=d") || url.includes("tp=f")) return false;
    return url.includes("tp=m") || !/[?&]tp=/.test(url);
  }

  function pageHasCsmsdocOpenHint() {
    if (isCsmsdocViewerContext()) return true;
    if (!isUbfilePageContext()) return false;

    const control = findUbfileOpenControl();
    const openUrl = extractOpenTargetUrl(control);
    if (openUrl?.includes("csmsdoc")) return true;

    const material = collectMaterialDownload();
    const urls = (material?.downloadCandidates || [])
      .map((item) => item.url)
      .concat(material?.downloadUrl || "")
      .filter(Boolean);

    if (urls.some((url) => isCsmsdocViewerEntryUrl(url))) return true;

    if (/\/local\/csmsdoc\/\?[^"'<>\s\\]+/.test(document.documentElement.innerHTML)) {
      return true;
    }

    return false;
  }

  async function openUbfileViewer(options = {}) {
    if (isCsmsdocViewerContext()) {
      return { ok: true, action: "already-open", url: location.href };
    }

    if (!isUbfilePageContext()) {
      return { ok: false, reason: "not-ubfile-page" };
    }

    const maxAttempts = options.maxAttempts ?? 12;
    const intervalMs = options.intervalMs ?? 250;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const control = findUbfileOpenControl();
      if (control) {
        const url = extractOpenTargetUrl(control);
        clickControl(control);
        return {
          ok: true,
          action: "click",
          url: url || "",
          label: textOf(control) || control.getAttribute("value") || "열기"
        };
      }

      if (attempt < maxAttempts - 1) {
        await sleep(intervalMs);
      }
    }

    return { ok: false, reason: "open-control-not-found" };
  }

  async function triggerCsmsdocDownload(options = {}) {
    if (!isCsmsdocViewerContext()) {
      return { ok: false, reason: "not-csmsdoc-viewer" };
    }

    const maxAttempts = options.maxAttempts ?? 18;
    const intervalMs = options.intervalMs ?? 200;
    const probeOnly = options.probeOnly === true;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const control = findCsmsdocDownloadControl();
      if (control) {
        const url = extractDownloadUrlFromControl(control);
        if (url) {
          return { ok: true, action: "url", url, label: controlLabel(control) };
        }
        if (probeOnly) {
          return { ok: true, action: "clickable", label: controlLabel(control) };
        }
        clickControl(control);
        return { ok: true, action: "click", label: controlLabel(control) };
      }

      if (attempt < maxAttempts - 1) {
        await sleep(intervalMs);
      }
    }

    return { ok: false, reason: "download-control-not-found" };
  }

  function prioritizeMaterialDownloadUrls(entries) {
    const score = (url) => {
      if (url.includes("pluginfile.php") && url.includes("forcedownload=1")) return 100;
      if (url.includes("pluginfile.php")) return 90;
      if (url.includes("csmsdoc") && url.includes("tp=d")) return 80;
      if (url.includes("csmsdoc") && url.includes("tp=m")) return 70;
      if (url.includes("csmsdoc")) return 60;
      return 10;
    };

    return entries.sort((a, b) => score(b[0]) - score(a[0]));
  }

  function extractMaterialTitle() {
    return (
      textOf(document.querySelector("#region-main h2")) ||
      textOf(document.querySelector(".page-header-headings h1")) ||
      textOf(document.querySelector("h1")) ||
      document.title.replace(SITE_TITLE_SUFFIX, "").trim()
    );
  }

  function extractQuizTitle() {
    return (
      textOf(document.querySelector("#region-main h2")) ||
      textOf(document.querySelector(".page-header-headings h1")) ||
      textOf(document.querySelector("h1")) ||
      document.title.replace(SITE_TITLE_SUFFIX, "").trim()
    );
  }

  function collectQuizReviewSummary() {
    const summary = {};

    for (const row of document.querySelectorAll(".quizreviewsummary tr")) {
      const cells = row.querySelectorAll("th, td");
      if (cells.length < 2) continue;
      const label = textOf(cells[0]).replace(/:$/, "").trim();
      const value = textOf(cells[1]).trim();
      if (label && value) summary[label] = value;
    }

    if (Object.keys(summary).length) return summary;

    const block = document.querySelector(".quizreviewsummary");
    if (block) {
      const text = textOf(block);
      if (text) summary["raw"] = text;
    }

    return summary;
  }

  function parseQuizQuestion(node, index) {
    const number =
      textOf(node.querySelector(".info .qno, .info .no .qno, .qno")) ||
      textOf(node.querySelector(".info h3 .qno")) ||
      String(index + 1);

    const options = Array.from(node.querySelectorAll(".answer > div[class^='r']")).map(parseQuizOption);
    const selectedAnswers = options.filter((item) => item.selected).map((item) => item.text);

    const essayNode =
      node.querySelector(".qtype_essay .editor_atto_content") ||
      node.querySelector(".qtype_essay textarea") ||
      node.querySelector(".submitted");
    const essayText = textOf(essayNode);

    return {
      number,
      status: textOf(node.querySelector(".state")),
      grade: textOf(node.querySelector(".grade")),
      questionText: textOf(node.querySelector(".qtext")),
      type: detectQuizQuestionType(node),
      options,
      selectedAnswers,
      essayText,
      rightAnswer: textOf(node.querySelector(".rightanswer, .correctness .correctanswer")),
      feedback: textOf(node.querySelector(".feedback"))
    };
  }

  function detectQuizQuestionType(node) {
    for (const className of node.classList) {
      if (className.startsWith("qtype_")) return className.replace(/^qtype_/, "");
    }
    for (const className of ["multichoice", "truefalse", "essay", "match", "shortanswer", "numerical"]) {
      if (node.classList.contains(className)) return className;
    }
    return "";
  }

  function parseQuizOption(optionNode) {
    const input = optionNode.querySelector("input");
    const labelNode = optionNode.querySelector("label");
    return {
      text: textOf(labelNode) || textOf(optionNode),
      selected: Boolean(input?.checked || input?.hasAttribute("checked"))
    };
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

  globalThis.__eruriCollectQuizReview = collectQuizReview;
  globalThis.__eruriCollectQuizPageContext = collectQuizPageContext;
  globalThis.__eruriCollectAssignPage = collectAssignPage;
  globalThis.__eruriCollectMaterialDownload = collectMaterialDownload;
  globalThis.__eruriResolveCsmsdocPdfDownloadUrl = resolveCsmsdocPdfDownloadUrl;
  globalThis.__eruriResolveCsmsdocOpenUrl = resolveCsmsdocOpenUrl;
  globalThis.__eruriResolveUbfileFileDownloadUrl = resolveUbfileFileDownloadUrl;
  globalThis.__eruriWaitForCsmsdocDownloadReady = waitForCsmsdocDownloadReady;
  globalThis.__eruriOpenUbfileViewer = openUbfileViewer;
  globalThis.__eruriReadCsmsdocDownloadContext = readCsmsdocDownloadContext;
  globalThis.__eruriPageHasCsmsdocOpenHint = pageHasCsmsdocOpenHint;
  globalThis.__eruriTriggerCsmsdocDownload = triggerCsmsdocDownload;
})();
