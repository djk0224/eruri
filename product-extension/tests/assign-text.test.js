import { test } from "node:test";
import assert from "node:assert/strict";

import { buildAssignDescriptionMarkdown } from "../src/background/lib/text.js";

test("the assignment note lists its attachments and the files submitted", () => {
  const markdown = buildAssignDescriptionMarkdown({
    title: "과제1",
    courseName: "인공지능프로그래밍 (1)",
    weekLabel: "7주차",
    url: "https://eruri.kangwon.ac.kr/mod/assign/view.php?id=151257",
    description: "● 첫째 줄\n● 둘째 줄",
    attachments: [{ filename: "과제1 문제 설명.hwp" }, { filename: "스켈레톤.ipynb" }],
    submissions: [{ filename: "제출.ipynb" }]
  });
  assert.match(markdown, /● 첫째 줄\n● 둘째 줄/);
  assert.match(markdown, /## 첨부 파일\n\n- 과제1 문제 설명\.hwp\n- 스켈레톤\.ipynb/);
  assert.match(markdown, /## 내 제출 \(내 제출 폴더\)\n\n- 제출\.ipynb/);
});

test("an assignment with only attachments still gets a note", () => {
  const markdown = buildAssignDescriptionMarkdown({ title: "과제2", attachments: [{ filename: "과제2.zip" }] });
  assert.match(markdown, /\(설명 없음\)/);
  assert.match(markdown, /- 과제2\.zip/);
  assert.doesNotMatch(markdown, /내 제출/);
});
