import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildSubtitleMarkdown,
  buildTranscriptText,
  parseDurationSeconds,
  parseVtt
} from "../src/background/lib/text.js";
import {
  classifyResource,
  findQuizReviewLink,
  isBinaryResponse,
  isCourseHomeDiagnostic,
  isSiteRelated,
  isKoreanSubtitleUrl,
  isMediaSegmentUrl,
  isTransientScriptTargetError,
  isTranscriptUrl,
  pickKoreanSubtitleUrl,
  subtitleLanguage,
  unwrapDiagnosticResult
} from "../src/background/lib/classify.js";

const VTT = [
  "WEBVTT",
  "",
  "1",
  "00:00:01.000 --> 00:00:03.500 align:start",
  "<v 교수>안녕하세요</v>",
  "",
  "00:00:04.000 --> 00:00:06.000",
  "오늘은",
  "운영체제를 다룹니다",
  "",
  "00:00:07.000 --> 00:00:08.000",
  "",
  ""
].join("\r\n");

test("parseVtt reads cues, strips tags and settings, joins multi-line text", () => {
  assert.deepEqual(parseVtt(VTT), [
    { start: "00:00:01.000", end: "00:00:03.500", text: "안녕하세요" },
    { start: "00:00:04.000", end: "00:00:06.000", text: "오늘은 운영체제를 다룹니다" }
  ]);
  assert.deepEqual(parseVtt(""), []);
});

test("buildSubtitleMarkdown lists cues with their start time", () => {
  const markdown = buildSubtitleMarkdown(VTT, "https://cdn/ko.vtt", { title: "1강", url: "https://x/vod" });
  assert.match(markdown, /^# 1강\n/);
  assert.match(markdown, /- 자막 URL: https:\/\/cdn\/ko\.vtt/);
  assert.match(markdown, /00:00:04\.000 오늘은 운영체제를 다룹니다/);
});

test("parseDurationSeconds accepts mm:ss and hh:mm:ss", () => {
  assert.equal(parseDurationSeconds("12:30"), 750);
  assert.equal(parseDurationSeconds("1:02:03"), 3723);
  assert.equal(parseDurationSeconds(""), 0);
  assert.equal(parseDurationSeconds("약 30분"), 0);
});

test("buildTranscriptText skips empty entries and returns empty for no text", () => {
  assert.equal(buildTranscriptText([]), "");
  assert.equal(buildTranscriptText([{ text: "a" }, { text: "" }, { text: "b" }]), "# Transcript\n\n\n\na\n\nb");
});

test("classifyResource sorts captured requests into video, subtitle, transcript", () => {
  assert.equal(classifyResource("https://cdn.example/vod/master.m3u8?token=1"), "video");
  assert.equal(classifyResource("https://cdn.example/sub/lecture_ko.vtt"), "subtitle");
  assert.equal(classifyResource("https://eruri.kangwon.ac.kr/caption/list.php"), "transcript");
  assert.equal(classifyResource("https://eruri.kangwon.ac.kr/lib/javascript.php/1/caption.js"), null);
  assert.equal(classifyResource("https://cdn.example/app.js"), null);
});

test("classifyResource marks HLS/DASH segments, even under a .mp4 path", () => {
  // Shape of the URLs a real Eruri lecture requested (ids replaced).
  const base = "https://vod.edge.example/hls/TOKEN__/abc/mp4/abc.mp4/";
  assert.equal(classifyResource(base + "index.m3u8"), "video");
  assert.equal(classifyResource(base + "segment-1-v1-a1.ts"), "segment");
  assert.equal(classifyResource(base + "segment-2-v1-a1.ts?token=1"), "segment");
  assert.equal(classifyResource("https://cdn.example/dash/chunk-5.m4s"), "segment");
  assert.equal(
    classifyResource("https://sub.edge.example/abc/subtitle/ko-KR/abc-ko-KR-generated-x.vtt"),
    "subtitle"
  );
  assert.equal(classifyResource("https://cdn.example/lecture.mp4"), "video");

  assert.ok(isMediaSegmentUrl(base + "segment-1-v1-a1.ts"));
  assert.ok(!isMediaSegmentUrl("https://cdn.example/ts/lecture.mp4"), "'ts' as a folder is not a segment");
  assert.ok(!isMediaSegmentUrl("https://cdn.example/stats"));
});

test("subtitleLanguage ignores the host and matches whole tokens", () => {
  // Regression: "kr" in eruri.kangwon.ac.kr made every subtitle there "Korean".
  assert.equal(subtitleLanguage("https://eruri.kangwon.ac.kr/subtitle/en.vtt"), "other");
  assert.equal(subtitleLanguage("https://eruri.kangwon.ac.kr/caption/12345.vtt"), "unknown");
  assert.equal(subtitleLanguage("https://cdn.kr/track.vtt"), "unknown", "'kr' inside a word or host is not a marker");

  for (const url of [
    "https://cdn.example/lecture_ko.vtt",
    "https://cdn.example/ko-KR/lecture.vtt",
    "https://cdn.example/sub/kor.vtt",
    "https://cdn.example/sub.vtt?lang=ko",
    "https://cdn.example/sub_Korean.srt",
    `https://cdn.example/${encodeURIComponent("한국어")}.vtt`,
    "https://cdn.example/ko_en.vtt"
  ]) {
    assert.equal(subtitleLanguage(url), "ko", url);
    assert.ok(isKoreanSubtitleUrl(url), url);
  }
  assert.equal(subtitleLanguage("https://cdn.example/sub_en-US.vtt"), "other");
  assert.equal(subtitleLanguage("not a url ko.vtt"), "ko");
});

test("pickKoreanSubtitleUrl prefers tagged Korean, then untagged, never another language", () => {
  const en = "https://eruri.kangwon.ac.kr/subtitle/en.vtt";
  const untagged = "https://eruri.kangwon.ac.kr/caption/12345.vtt";
  const ko = "https://eruri.kangwon.ac.kr/subtitle/ko.vtt";
  assert.equal(pickKoreanSubtitleUrl([en, untagged, ko]), ko);
  assert.equal(pickKoreanSubtitleUrl([en, untagged]), untagged);
  assert.equal(pickKoreanSubtitleUrl([en]), "");
  assert.equal(pickKoreanSubtitleUrl([]), "");
});

test("isTranscriptUrl matches Korean hints encoded or raw", () => {
  assert.ok(isTranscriptUrl(`https://x/${encodeURIComponent("자막")}/1`));
  assert.ok(!isTranscriptUrl("https://x/jquery.subtitle.js"));
});

test("isSiteRelated checks initiator, document and frame URLs", () => {
  assert.ok(isSiteRelated({ initiator: "https://eruri.kangwon.ac.kr" }));
  assert.ok(isSiteRelated({ frameUrl: "https://eruri.kangwon.ac.kr/mod/vod/view.php?id=1" }));
  assert.ok(isSiteRelated({ documentUrl: "https://lms.gwlrs.ac.kr/mod/vod/view.php?id=1" }));
  assert.ok(!isSiteRelated({ initiator: "https://lms.gwlrs.ac.kr.evil.example" }));
  assert.ok(!isSiteRelated({ initiator: "https://evil.example", documentUrl: "not a url" }));
});

test("isCourseHomeDiagnostic needs the course page and a parsed week list", () => {
  const url = "https://eruri.kangwon.ac.kr/course/view.php?id=1";
  assert.ok(isCourseHomeDiagnostic({ url, courseMap: { weeks: [{}] } }));
  assert.ok(!isCourseHomeDiagnostic({ url, courseMap: { weeks: [] } }));
  assert.ok(!isCourseHomeDiagnostic({ url: "https://eruri.kangwon.ac.kr/mod/vod/view.php", courseMap: { weeks: [{}] } }));
});

test("unwrapDiagnosticResult peels nested { ok, result } envelopes", () => {
  assert.deepEqual(unwrapDiagnosticResult({ ok: true, result: { ok: true, result: { title: "t" } } }), { title: "t" });
  assert.equal(unwrapDiagnosticResult(null), null);
});

test("findQuizReviewLink finds an attempt review URL in links or activities", () => {
  assert.equal(
    findQuizReviewLink({ links: [{ url: "https://e/mod/quiz/review.php?attempt=42&amp;cmid=7" }] }),
    "https://e/mod/quiz/review.php?attempt=42&cmid=7"
  );
  assert.equal(findQuizReviewLink({ links: [{ url: "https://e/mod/quiz/view.php?id=1" }] }), "");
});

test("isBinaryResponse rejects HTML and accepts attachments and document types", () => {
  const response = (headers) => ({ headers: new Headers(headers) });
  assert.ok(!isBinaryResponse(response({ "content-type": "text/html; charset=utf-8" })));
  assert.ok(isBinaryResponse(response({ "content-disposition": 'attachment; filename="a.hwp"' })));
  assert.ok(isBinaryResponse(response({ "content-type": "application/pdf" })));
  assert.ok(!isBinaryResponse(response({ "content-type": "application/json" })));
});

test("isTransientScriptTargetError recognises closed tabs and frames", () => {
  assert.ok(isTransientScriptTargetError(new Error("No tab with id: 12.")));
  assert.ok(isTransientScriptTargetError("Frame with ID 3 was removed."));
  assert.ok(!isTransientScriptTargetError(new Error("Cannot access contents of url")));
});
