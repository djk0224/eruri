// Pure text builders (VTT, markdown). No chrome.* access: unit-tested in Node.

import { formatWeekFolder, inferCourseNameFromLinks, extractCourseName } from "./paths.js";

export function buildAssignDescriptionMarkdown(assignPage, diagnostic) {
  const lines = [
    `# ${assignPage.title || "과제"}`,
    "",
    `- 강의: ${assignPage.courseName || inferCourseNameFromLinks(diagnostic?.links) || extractCourseName(diagnostic?.title) || "-"}`,
    `- 주차: ${formatWeekFolder(assignPage.weekLabel) || "-"}`,
    `- URL: ${assignPage.url || diagnostic?.url || ""}`,
    `- assign id: ${assignPage.assignId || "-"}`,
    `- 추출 시각: ${diagnostic?.capturedAt || new Date().toISOString()}`,
    "",
    "## 과제 설명",
    "",
    assignPage.description || "(설명 없음)"
  ];

  const attachments = assignPage.attachments || [];
  if (attachments.length) {
    lines.push("", "## 첨부 파일", "", ...attachments.map((file) => `- ${file.filename}`));
  }
  const submissions = assignPage.submissions || [];
  if (submissions.length) {
    lines.push("", "## 내 제출 (내 제출 폴더)", "", ...submissions.map((file) => `- ${file.filename}`));
  }

  return `${lines.join("\n")}\n`;
}

export function buildQuizReviewMarkdown(quizReview, diagnostic) {
  const lines = [
    `# ${quizReview.title || "퀴즈 응시 검토"}`,
    "",
    `- 강의: ${quizReview.courseName || inferCourseNameFromLinks(diagnostic?.links) || extractCourseName(diagnostic?.title) || "-"}`,
    `- 주차: ${formatWeekFolder(quizReview.weekLabel) || "-"}`,
    `- URL: ${quizReview.url || diagnostic?.url || ""}`,
    `- attempt: ${quizReview.attemptId || "-"}`,
    `- cmid: ${quizReview.cmid || "-"}`,
    `- 문항 수: ${quizReview.questionCount || quizReview.questions.length}`,
    `- 추출 시각: ${diagnostic?.capturedAt || new Date().toISOString()}`,
    ""
  ];

  const summaryEntries = Object.entries(quizReview.summary || {});
  if (summaryEntries.length) {
    lines.push("## 응시 요약", "");
    for (const [label, value] of summaryEntries) {
      lines.push(`- **${label}**: ${value}`);
    }
    lines.push("");
  }

  for (const question of quizReview.questions) {
    lines.push(`## 문제 ${question.number}`);
    if (question.status) lines.push(`- **상태**: ${question.status}`);
    if (question.grade) lines.push(`- **점수**: ${question.grade}`);
    if (question.type) lines.push(`- **유형**: ${question.type}`);
    lines.push("");

    if (question.questionText) {
      lines.push("### 지문", "", question.questionText, "");
    }

    if (question.options?.length) {
      lines.push("### 선택지", "");
      for (const option of question.options) {
        const mark = option.selected ? "x" : " ";
        lines.push(`- [${mark}] ${option.text}`);
      }
      lines.push("");
    }

    if (question.selectedAnswers?.length) {
      lines.push("### 내 답", "", ...question.selectedAnswers.map((item) => `- ${item}`), "");
    }

    if (question.essayText) {
      lines.push("### 내 답 (서술형)", "", question.essayText, "");
    }

    if (question.rightAnswer) {
      lines.push("### 정답", "", question.rightAnswer, "");
    }

    if (question.feedback) {
      lines.push("### 피드백", "", question.feedback, "");
    }
  }

  return lines.join("\n").trim() + "\n";
}

export function buildSubtitleMarkdown(text, url, activity) {
  const cues = parseVtt(text);
  const lines = [
    `# ${activity.title}`,
    "",
    `- 강의 URL: ${activity.url}`,
    `- 자막 URL: ${url}`,
    "",
    "## 자막",
    "",
    ...cues.map((cue) => `${cue.start} ${cue.text}`)
  ];
  return lines.join("\n");
}

export function parseVtt(text) {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    if (!lines.length || lines[0] === "WEBVTT") continue;

    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;

    const timing = lines[timingIndex];
    const [start = "", end = ""] = timing.split("-->").map((part) => part.trim().split(/\s+/)[0]);
    const cueText = lines
      .slice(timingIndex + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();

    if (cueText) cues.push({ start, end, text: cueText });
  }

  return cues;
}

export function parseDurationSeconds(duration) {
  const parts = String(duration || "").split(":").map(Number);
  if (parts.length === 2 && parts.every(Number.isFinite)) return parts[0] * 60 + parts[1];
  if (parts.length === 3 && parts.every(Number.isFinite)) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

export function buildTranscriptText(transcripts) {
  const lines = transcripts
    .map((item) => item.text)
    .filter(Boolean);
  if (!lines.length) return "";
  return ["# Transcript", "", ...lines].join("\n\n");
}
