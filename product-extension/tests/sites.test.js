import { test } from "node:test";
import assert from "node:assert/strict";

import { siteOf, isSupportedUrl, siteHomeFor, siteFolderFor, stripSiteTitle } from "../src/sites.js";
import { extractCourseName } from "../src/background/lib/paths.js";

test("both LMS sites are recognised by host only", () => {
  assert.equal(siteOf("https://eruri.kangwon.ac.kr/course/view.php?id=1")?.name, "이루리");
  assert.equal(siteOf("https://lms.gwlrs.ac.kr/mod/vod/view.php?id=1")?.name, "강원LRS공유대학");
  assert.ok(!isSupportedUrl("https://lms.gwlrs.ac.kr.evil.example/"));
  assert.ok(!isSupportedUrl("https://www.gwlrs.ac.kr/"));
  assert.ok(!isSupportedUrl("not a url"));
});

test("Referer and download folder follow the page's site", () => {
  assert.equal(siteHomeFor("https://lms.gwlrs.ac.kr/mod/vod/view.php?id=1"), "https://lms.gwlrs.ac.kr/");
  assert.equal(siteHomeFor("https://eruri.kangwon.ac.kr/mod/vod/view.php?id=1"), "https://eruri.kangwon.ac.kr/");
  assert.equal(siteHomeFor(""), "https://eruri.kangwon.ac.kr/");
  assert.equal(siteFolderFor("https://lms.gwlrs.ac.kr/"), "강원LRS공유대학");
  assert.equal(siteFolderFor(undefined), "이루리");
});

test("page titles lose the site name; a site-only title has no course name", () => {
  assert.equal(stripSiteTitle("강좌: 운영체제 | 강원대학교LXP"), "강좌: 운영체제");
  assert.equal(stripSiteTitle("강좌: 데이터 분석 | 강원LRS공유대학 학습관리시스템(LMS)"), "강좌: 데이터 분석");
  assert.equal(stripSiteTitle("강원LRS공유대학 학습관리시스템(LMS)"), "");
  assert.equal(extractCourseName("강원LRS공유대학 학습관리시스템(LMS)"), "강의");
  assert.equal(extractCourseName("강좌: 데이터 분석"), "데이터 분석");
});
