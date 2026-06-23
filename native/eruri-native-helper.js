#!/usr/bin/env node

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

let input = Buffer.alloc(0);

process.stdin.on("data", (chunk) => {
  input = Buffer.concat([input, chunk]);
  readMessages();
});

function readMessages() {
  while (input.length >= 4) {
    const length = input.readUInt32LE(0);
    if (input.length < 4 + length) return;
    const body = input.slice(4, 4 + length).toString("utf8");
    input = input.slice(4 + length);
    handleMessage(JSON.parse(body))
      .then(sendMessage)
      .catch((error) => sendMessage({ ok: false, error: error.message }));
  }
}

async function handleMessage(message) {
  if (message.type === "WRITE_TEXT") {
    return writeTextFile(message);
  }

  if (message.type !== "DOWNLOAD_HLS") {
    throw new Error(`Unsupported message type: ${message.type}`);
  }

  if (!message.url || !message.outputPath) {
    throw new Error("url and outputPath are required.");
  }

  const downloadsDir = path.join(os.homedir(), "Downloads");
  const output = path.join(downloadsDir, sanitizeRelativePath(message.outputPath));
  fs.mkdirSync(path.dirname(output), { recursive: true });

  await downloadHls(message.url, output, message.headers || {}, message.subtitleUrl || "", message.durationSeconds || 0);

  return {
    ok: true,
    output,
    bytes: fs.statSync(output).size
  };
}

async function writeTextFile(message) {
  if (!message.outputPath) {
    throw new Error("outputPath is required.");
  }

  const downloadsDir = path.join(os.homedir(), "Downloads");
  const output = path.join(downloadsDir, sanitizeRelativePath(message.outputPath));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, message.text || "", "utf8");

  return {
    ok: true,
    output,
    bytes: fs.statSync(output).size
  };
}

async function downloadHls(url, output, headers, subtitleUrl, durationSeconds) {
  if (!subtitleUrl) {
    await runFfmpeg(["-y", ...headerArgs(headers), "-i", url, "-c", "copy", output], {
      stage: "video",
      startPercent: 0,
      endPercent: 100,
      durationSeconds
    });
    return;
  }

  const tempVideo = `${output}.video.tmp.mp4`;
  const tempSubtitle = `${output}.subtitle.tmp.vtt`;

  try {
    await runFfmpeg(["-y", ...headerArgs(headers), "-i", url, "-c", "copy", tempVideo], {
      stage: "video",
      startPercent: 0,
      endPercent: 90,
      durationSeconds
    });
    sendMessage({ ok: true, type: "progress", stage: "subtitle", percent: 91, label: "자막 다운로드 중" });
    await downloadFile(subtitleUrl, tempSubtitle);
    await runFfmpeg([
      "-y",
      "-i",
      tempVideo,
      "-i",
      tempSubtitle,
      "-map",
      "0",
      "-map",
      "1:0",
      "-c:v",
      "copy",
      "-c:a",
      "copy",
      "-c:s",
      "mov_text",
      "-metadata:s:s:0",
      "language=kor",
      output
    ], {
      stage: "mux",
      startPercent: 92,
      endPercent: 100
    });
  } finally {
    fs.rmSync(tempVideo, { force: true });
    fs.rmSync(tempSubtitle, { force: true });
  }
}

function runFfmpeg(args, progressOptions = {}) {
  return new Promise((resolve, reject) => {
    const ffmpegPath = process.env.ERURI_FFMPEG_PATH || "ffmpeg";
    const child = spawn(ffmpegPath, args, {
      stdio: ["ignore", "ignore", "pipe"]
    });

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stderr += text;
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
      emitFfmpegProgress(text, progressOptions);
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with ${code}: ${stderr}`));
    });
  });
}

function emitFfmpegProgress(text, options) {
  const timeMatches = Array.from(text.matchAll(/time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/g));
  if (!timeMatches.length) return;

  const last = timeMatches.at(-1);
  const seconds = Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
  const speedMatch = text.match(/speed=\s*([0-9.]+x)/);
  const start = options.startPercent ?? 0;
  const end = options.endPercent ?? 100;
  const durationSeconds = options.durationSeconds || 1800;
  const percent = options.stage === "mux"
    ? end
    : Math.max(start, Math.min(end, start + (seconds / durationSeconds) * (end - start)));

  sendMessage({
    ok: true,
    type: "progress",
    stage: options.stage || "ffmpeg",
    percent: Math.round(percent),
    seconds,
    speed: speedMatch?.[1] || "",
    label: options.stage === "mux" ? "자막 트랙 삽입 중" : "영상 다운로드 중"
  });
}

function headerArgs(headers) {
  const headerLines = Object.entries(headers)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\r\n");
  return headerLines ? ["-headers", `${headerLines}\r\n`] : [];
}

function downloadFile(url, output) {
  return new Promise((resolve, reject) => {
    const protocol = url.startsWith("http://") ? require("http") : require("https");
    const request = protocol.get(url, (response) => {
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        downloadFile(new URL(response.headers.location, url).href, output).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`Subtitle download failed with status ${response.statusCode}`));
        return;
      }
      const file = fs.createWriteStream(output);
      response.pipe(file);
      file.on("finish", () => {
        file.close(resolve);
      });
      file.on("error", reject);
    });
    request.on("error", reject);
  });
}

function sanitizeRelativePath(value) {
  return String(value)
    .split(/[\\/]+/)
    .filter(Boolean)
    .map((part) => part.replace(/[:*?"<>|]+/g, "_").trim() || "untitled")
    .join(path.sep);
}

function sendMessage(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
}
