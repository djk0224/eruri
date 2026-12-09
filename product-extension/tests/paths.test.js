import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildCsmsdocOpenUrlFromUbfileUrl,
  enrichPlannedActivity,
  extensionFromContentType,
  extensionFromDisposition,
  extractCourseName,
  extractUbfileModuleId,
  filenameFromDisposition,
  formatWeekFolder,
  buildCourseRoot,
  parseFolderFileLinks,
  courseRootForDiagnostic,
  resolveTermLabel,
  subtitleNotePath,
  termLabelFromAnyDay,
  termLabelFromTermStart,
  groupActivitiesByWeek,
  inferCourseNameFromLinks,
  inferWeekFromActivityTitle,
  mergeMaterialDownloadInfo,
  normalizeDownloadUrl,
  resolveAssignWeekFolder,
  resolveMaterialLeafName,
  sanitizePathPart,
  stripMaterialTitleSuffix
} from "../src/background/lib/paths.js";

test("extractCourseName strips the LMS prefix, suffix and section after a colon", () => {
  assert.equal(extractCourseName("강좌: 자료구조 | 강원대학교LXP"), "자료구조");
  assert.equal(extractCourseName("강좌: 운영체제: 01분반 | 강원대학교LXP"), "운영체제");
  assert.equal(extractCourseName(""), "강의");
  assert.equal(extractCourseName(null), "강의");
});

test("sanitizePathPart replaces characters that are invalid in file names", () => {
  assert.equal(sanitizePathPart('a/b\\c:d*e?f"g<h>i|j'), "a_b_c_d_e_f_g_h_i_j");
  assert.equal(sanitizePathPart("  여러   공백  "), "여러 공백");
  assert.equal(sanitizePathPart("과제 1."), "과제 1");
  assert.equal(sanitizePathPart(""), "untitled");
  assert.equal(sanitizePathPart("x".repeat(200)).length, 120);
});

test("inferWeekFromActivityTitle reads 주차 and 차시 numbering within the semester", () => {
  assert.equal(inferWeekFromActivityTitle("[3주차] 운영체제 개요"), 3);
  assert.equal(inferWeekFromActivityTitle("12 주차 과제"), 12);
  assert.equal(inferWeekFromActivityTitle("5-2 차시 강의"), 5);
  assert.equal(inferWeekFromActivityTitle("17주차 보강"), null, "beyond 16 weeks is not a course week");
  assert.equal(inferWeekFromActivityTitle("오리엔테이션"), null);
});

test("formatWeekFolder normalizes week labels to two digits", () => {
  assert.equal(formatWeekFolder("3주차"), "03주차");
  assert.equal(formatWeekFolder("3 주차 (9/15 ~ 9/21)"), "03주차");
  assert.equal(formatWeekFolder(""), "");
  assert.equal(formatWeekFolder("특강"), "특강");
});

test("resolveAssignWeekFolder prefers the breadcrumb, then a plausible activity week", () => {
  assert.equal(resolveAssignWeekFolder({ weekLabel: "4주차" }, 9), "04주차");
  assert.equal(resolveAssignWeekFolder({}, 9), "09주차");
  assert.equal(resolveAssignWeekFolder({}, 40), "미분류");
  assert.equal(resolveAssignWeekFolder({}, null), "미분류");
});

test("stripMaterialTitleSuffix removes dates, completion markers and file sizes", () => {
  assert.equal(
    stripMaterialTitleSuffix("1장 강의자료 2024-03-04 00:00:00 ~ 2024-03-10 23:59:59 완료"),
    "1장 강의자료"
  );
  assert.equal(stripMaterialTitleSuffix("중간고사 범위 1.2 MB PDF 문서"), "중간고사 범위");
});

test("resolveMaterialLeafName uses the filename hint's last path segment", () => {
  assert.equal(resolveMaterialLeafName({ title: "자료" }, { filenameHint: "a/b/lecture 01.pdf" }), "lecture 01.pdf");
  assert.equal(resolveMaterialLeafName({ title: "자료 3.4 MB" }), "자료");
});

test("normalizeDownloadUrl decodes HTML-escaped ampersands", () => {
  assert.equal(normalizeDownloadUrl("https://x/y?a=1&amp;b=2"), "https://x/y?a=1&b=2");
  assert.equal(normalizeDownloadUrl(null), "");
});

test("ubfile module URLs map to the csmsdoc viewer", () => {
  const url = "https://eruri.kangwon.ac.kr/mod/ubfile/view.php?id=12345";
  assert.equal(extractUbfileModuleId(url), "12345");
  assert.equal(
    buildCsmsdocOpenUrlFromUbfileUrl(url),
    "https://eruri.kangwon.ac.kr/local/csmsdoc/?id=12345&tp=m&pg=ubfile"
  );
  assert.equal(extractUbfileModuleId("https://eruri.kangwon.ac.kr/mod/vod/view.php?id=1"), "");
  assert.equal(
    buildCsmsdocOpenUrlFromUbfileUrl("https://lms.gwlrs.ac.kr/mod/ubfile/view.php?id=77"),
    "https://lms.gwlrs.ac.kr/local/csmsdoc/?id=77&tp=m&pg=ubfile"
  );
});

test("each site saves under its own folder in Downloads", () => {
  assert.equal(buildCourseRoot("운영체제", "2026-2학기", "https://lms.gwlrs.ac.kr/course/view.php?id=3"), "강원LRS공유대학/2026-2학기/운영체제");
  assert.equal(buildCourseRoot("운영체제", "2026-2학기", "https://eruri.kangwon.ac.kr/course/view.php?id=3"), "이루리/2026-2학기/운영체제");
  assert.equal(
    courseRootForDiagnostic({
      url: "https://lms.gwlrs.ac.kr/course/view.php?id=3",
      title: "강좌: 데이터 분석 | 강원LRS공유대학 학습관리시스템(LMS)",
      courseMap: { termLabel: "2026-2학기" }
    }),
    "강원LRS공유대학/2026-2학기/데이터 분석"
  );
  const planned = enrichPlannedActivity(
    { url: "https://lms.gwlrs.ac.kr/mod/vod/view.php?id=9", title: "1강", week: 1 },
    "강좌: 데이터 분석 | 강원LRS공유대학",
    { termLabel: "2026-2학기" }
  );
  assert.equal(planned.targetFolder, "강원LRS공유대학/2026-2학기/데이터 분석/01주차");
});

test("Content-Disposition parsing handles RFC 5987 and plain filenames", () => {
  assert.equal(filenameFromDisposition("attachment; filename*=UTF-8''%EA%B0%95%EC%9D%98.pdf"), "강의.pdf");
  assert.equal(filenameFromDisposition('attachment; filename="notes.pptx"'), "notes.pptx");
  assert.equal(extensionFromDisposition('attachment; filename="notes.pptx"'), ".pptx");
  assert.equal(filenameFromDisposition("inline"), "");
});

test("extensionFromContentType maps office and pdf types", () => {
  assert.equal(extensionFromContentType("application/pdf; charset=binary"), ".pdf");
  assert.equal(
    extensionFromContentType("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    ".pptx"
  );
  assert.equal(extensionFromContentType("text/html"), "");
});

test("inferCourseNameFromLinks skips week and home links", () => {
  const links = [
    { url: "https://eruri.kangwon.ac.kr/course/view.php?id=1#section-3", label: "3주차" },
    { url: "https://eruri.kangwon.ac.kr/course/view.php?id=1", label: "홈" },
    { url: "https://eruri.kangwon.ac.kr/course/view.php?id=1", label: "자료구조" }
  ];
  assert.equal(inferCourseNameFromLinks(links), "자료구조");
  assert.equal(inferCourseNameFromLinks([]), "");
});

test("mergeMaterialDownloadInfo keeps unique candidates from both sides", () => {
  const merged = mergeMaterialDownloadInfo(
    { downloadUrl: "https://x/a?x=1&amp;y=2", downloadCandidates: [{ url: "https://x/b" }] },
    { downloadCandidates: [{ url: "https://x/b" }, { url: "https://x/c" }] }
  );
  assert.deepEqual(
    merged.downloadCandidates.map((item) => item.url),
    ["https://x/b", "https://x/c", "https://x/a?x=1&amp;y=2"]
  );
  assert.equal(merged.downloadUrl, "https://x/b");
  assert.equal(mergeMaterialDownloadInfo(null, { a: 1 }).a, 1);
});

test("enrichPlannedActivity puts a week's files in one folder under 이루리/term/course", () => {
  const vod = enrichPlannedActivity(
    { type: "vod", title: "[2주차] 프로세스", url: "https://x/vod" },
    "강좌: 운영체제 | 강원대학교LXP",
    { termLabel: "2026-2학기" }
  );
  assert.equal(vod.courseRoot, "이루리/2026-2학기/운영체제");
  assert.equal(vod.targetFolder, "이루리/2026-2학기/운영체제/02주차");
  assert.equal(vod.targetBasePath, "이루리/2026-2학기/운영체제/02주차/[2주차] 프로세스");
  assert.equal(subtitleNotePath(vod), "이루리/2026-2학기/운영체제/02주차/[2주차] 프로세스 (자막).md");
  assert.deepEqual(vod.requiredDownloads, ["video"]);

  const quiz = enrichPlannedActivity({ type: "quiz", title: "퀴즈", week: 7 }, "강좌: 운영체제", { termLabel: "2026-2학기" });
  assert.equal(quiz.targetFolder, "이루리/2026-2학기/운영체제/07주차", "no 시험/과제/학습자료 split");

  const other = enrichPlannedActivity({ type: "resource", title: "공지" }, "");
  assert.equal(other.targetFolder, "이루리/강의/미분류", "no term known: course right under 이루리");
});

test("term labels come from the first week's start date", () => {
  assert.equal(termLabelFromTermStart("2026-03-02"), "2026-1학기");
  assert.equal(termLabelFromTermStart("2026-02-26"), "2026-1학기");
  assert.equal(termLabelFromTermStart("2026-06-23"), "2026-여름학기");
  assert.equal(termLabelFromTermStart("2026-09-01"), "2026-2학기");
  assert.equal(termLabelFromTermStart("2026-08-31"), "2026-2학기");
  assert.equal(termLabelFromTermStart("2026-12-22"), "2026-겨울학기");
  assert.equal(termLabelFromTermStart("2027-01-04"), "2026-겨울학기");
  assert.equal(termLabelFromTermStart(""), "");
});

test("without week dates the term is guessed from the scan day", () => {
  assert.equal(termLabelFromAnyDay("2026-12-08T03:00:00Z"), "2026-2학기");
  assert.equal(termLabelFromAnyDay("2027-01-15T03:00:00Z"), "2026-2학기");
  assert.equal(termLabelFromAnyDay("2026-04-10T03:00:00Z"), "2026-1학기");
  assert.equal(resolveTermLabel({ termStart: "2026-09-01", fallbackDate: "2027-05-01" }), "2026-2학기");
  assert.equal(resolveTermLabel({ termStart: "", fallbackDate: "2027-05-01T00:00:00Z" }), "2027-1학기");
});

test("course roots are sanitized and shared by the popup and the plan", () => {
  assert.equal(buildCourseRoot("C/C++ 프로그래밍", "2026-2학기"), "이루리/2026-2학기/C_C++ 프로그래밍");
  const diagnostic = {
    title: "강좌: 운영체제 | 강원대학교LXP",
    savedAt: "2026-12-08T03:00:00Z",
    courseMap: { termStart: "2026-09-01", activities: [] }
  };
  assert.equal(courseRootForDiagnostic(diagnostic), "이루리/2026-2학기/운영체제");
});

test("groupActivitiesByWeek sorts weeks and puts unknown weeks last", () => {
  const groups = groupActivitiesByWeek([
    { week: 3, title: "c" },
    { week: null, title: "x" },
    { week: 1, title: "a" },
    { week: 3, title: "d" }
  ]);
  assert.deepEqual(groups.map((g) => g.title), ["01주차", "03주차", "미분류"]);
  assert.equal(groups[1].activities.length, 2);
});

test("parseFolderFileLinks lists a folder's files with their paths inside it", () => {
  const base = "https://eruri.kangwon.ac.kr/mod/folder/view.php?id=10";
  const html = `
    <a href="https://eruri.kangwon.ac.kr/pluginfile.php/55/mod_folder/content/0/AI%EC%9C%B5%ED%95%A9-W01_S1(%ED%99%94).pdf?forcedownload=1">AI융합-W01_S1(화).pdf</a>
    <a href="https://eruri.kangwon.ac.kr/pluginfile.php/55/mod_folder/content/0/AI%EC%9C%B5%ED%95%A9-W01_S1(%ED%99%94).pdf">again</a>
    <a href="/pluginfile.php/55/mod_folder/content/0/%EC%8B%A4%EC%8A%B5/data%3Av1.csv?forcedownload=1&amp;x=1">data</a>
    <a href="https://eruri.kangwon.ac.kr/pluginfile.php/55/mod_page/content/1/other.pdf">not a folder file</a>`;
  assert.deepEqual(parseFolderFileLinks(html, base), [
    {
      url: "https://eruri.kangwon.ac.kr/pluginfile.php/55/mod_folder/content/0/AI%EC%9C%B5%ED%95%A9-W01_S1(%ED%99%94).pdf",
      relativePath: "AI융합-W01_S1(화).pdf"
    },
    {
      url: "https://eruri.kangwon.ac.kr/pluginfile.php/55/mod_folder/content/0/%EC%8B%A4%EC%8A%B5/data%3Av1.csv?x=1",
      relativePath: "실습/data_v1.csv"
    }
  ]);
  assert.deepEqual(parseFolderFileLinks("<p>empty</p>", base), []);
});
