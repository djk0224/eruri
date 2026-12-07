package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// The test binary doubles as a fake ffmpeg: tests point ERURI_FFMPEG_PATH at it
// and set ERURI_FAKE_FFMPEG to choose its behaviour.
func TestMain(m *testing.M) {
	if mode := os.Getenv("ERURI_FAKE_FFMPEG"); mode != "" {
		os.Exit(fakeFFmpeg(mode, os.Args[1:]))
	}
	os.Exit(m.Run())
}

func fakeFFmpeg(mode string, args []string) int {
	output := args[len(args)-1]
	if log := os.Getenv("ERURI_FAKE_FFMPEG_LOG"); log != "" {
		f, _ := os.OpenFile(log, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
		line, _ := json.Marshal(args) // one JSON array per call; args may contain newlines
		fmt.Fprintln(f, string(line))
		f.Close()
	}
	_ = os.WriteFile(output, []byte("partial"), 0o644)
	switch mode {
	case "fail":
		fmt.Fprint(os.Stderr, "Server returned 403 Forbidden\n")
		return 1
	case "slow":
		for i := 0; i < 300; i++ {
			fmt.Fprintf(os.Stderr, "frame=1 time=00:00:%02d.00 speed=1.0x\r", i%60)
			time.Sleep(100 * time.Millisecond)
		}
	}
	fmt.Fprint(os.Stderr, "frame=10 time=00:00:30.00 bitrate=1k speed=4.2x\r")
	_ = os.WriteFile(output, []byte("complete video"), 0o644)
	return 0
}

// useFakeHome points the helper's ~/Downloads at a temp dir.
func useFakeHome(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	return filepath.Join(home, "Downloads")
}

func useFakeFFmpeg(t *testing.T, mode string) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	log := filepath.Join(t.TempDir(), "ffmpeg-args.log")
	t.Setenv("ERURI_FFMPEG_PATH", exe)
	t.Setenv("ERURI_FAKE_FFMPEG", mode)
	t.Setenv("ERURI_FAKE_FFMPEG_LOG", log)
	return log
}

// captureMessages collects what the helper sends to Chrome.
func captureMessages(t *testing.T) func() []Response {
	t.Helper()
	var buf bytes.Buffer
	previous := messageOut
	messageOut = &buf
	t.Cleanup(func() { messageOut = previous })
	return func() []Response {
		var out []Response
		data := buf.Bytes()
		for len(data) >= 4 {
			n := binary.LittleEndian.Uint32(data[:4])
			var r Response
			if err := json.Unmarshal(data[4:4+n], &r); err != nil {
				t.Fatalf("bad frame: %v", err)
			}
			out = append(out, r)
			data = data[4+n:]
		}
		return out
	}
}

func listFiles(t *testing.T, dir string) []string {
	t.Helper()
	var files []string
	_ = filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() {
			rel, _ := filepath.Rel(dir, path)
			files = append(files, filepath.ToSlash(rel))
		}
		return nil
	})
	return files
}

func TestSanitizeRelativePath(t *testing.T) {
	cases := map[string]string{
		"강의/01주차/동영상/1강.mp4":   "강의/01주차/동영상/1강.mp4",
		"../../etc/passwd":     "etc/passwd",
		`a\..\b\c.txt`:         "a/b/c.txt",
		"x/./y":                "x/y",
		`q: what? <yes>|"no"*`: `q_ what_ _yes___no__`,
		"  spaced  /  name  ":  "spaced/name",
	}
	for in, want := range cases {
		if got := filepath.ToSlash(sanitizeRelativePath(in)); got != want {
			t.Errorf("sanitizeRelativePath(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestResolveOutputPathStaysInDownloads(t *testing.T) {
	downloads := useFakeHome(t)
	for _, in := range []string{"../../../../secret.txt", "/abs/path.txt", "a/../../b.txt"} {
		got := resolveOutputPath(in)
		if !strings.HasPrefix(got, downloads+string(filepath.Separator)) {
			t.Errorf("resolveOutputPath(%q) = %q escapes %q", in, got, downloads)
		}
	}
}

func TestPartialPathKeepsExtensionLast(t *testing.T) {
	if got := partialPath(filepath.Join("d", "lecture.mp4")); got != filepath.Join("d", "lecture.part.mp4") {
		t.Errorf("partialPath = %q", got)
	}
}

func TestHeaderArgs(t *testing.T) {
	if headerArgs(nil) != nil {
		t.Error("no headers should add no args")
	}
	got := headerArgs(map[string]string{"Referer": "https://eruri.kangwon.ac.kr/"})
	want := []string{"-headers", "Referer: https://eruri.kangwon.ac.kr/\r\n"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("headerArgs = %q, want %q", got, want)
	}
}

func TestReadMessageFraming(t *testing.T) {
	frame := func(body string) []byte {
		b := make([]byte, 4)
		binary.LittleEndian.PutUint32(b, uint32(len(body)))
		return append(b, body...)
	}
	input := append(frame(`{"type":"WRITE_TEXT","outputPath":"a.txt","text":"hi"}`), frame(`{"type":"X"}`)...)
	r := bufio.NewReader(bytes.NewReader(input))
	first, err := readMessage(r)
	if err != nil || first.Type != "WRITE_TEXT" || first.Text != "hi" {
		t.Fatalf("first = %+v, %v", first, err)
	}
	if second, err := readMessage(r); err != nil || second.Type != "X" {
		t.Fatalf("second = %+v, %v", second, err)
	}

	if _, err := readMessage(bufio.NewReader(bytes.NewReader([]byte{0, 0, 0, 0}))); err == nil {
		t.Error("zero-length message should be rejected")
	}
	huge := make([]byte, 4)
	binary.LittleEndian.PutUint32(huge, 65*1024*1024)
	if _, err := readMessage(bufio.NewReader(bytes.NewReader(huge))); err == nil {
		t.Error("oversized message should be rejected")
	}
}

func TestEmitProgressScalesToStageRange(t *testing.T) {
	messages := captureMessages(t)
	emitProgress("frame=1 time=00:05:00.00 bitrate=1k speed=2.5x", progressOptions{
		Stage: "video", StartPercent: 0, EndPercent: 90, DurationSeconds: 600,
	})
	emitProgress("no time here", progressOptions{Stage: "video", EndPercent: 90})
	got := messages()
	if len(got) != 1 {
		t.Fatalf("want 1 progress message, got %d", len(got))
	}
	if got[0]["percent"] != float64(45) || got[0]["speed"] != "2.5x" || got[0]["seconds"] != float64(300) {
		t.Errorf("progress = %v", got[0])
	}
}

func TestWriteText(t *testing.T) {
	downloads := useFakeHome(t)
	messages := captureMessages(t)
	if err := writeText(Message{OutputPath: "과목/노트.md", Text: "안녕"}); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(downloads, "과목", "노트.md"))
	if err != nil || string(data) != "안녕" {
		t.Fatalf("file = %q, %v", data, err)
	}
	if got := messages(); len(got) != 1 || got[0]["ok"] != true {
		t.Errorf("response = %v", got)
	}
}

func TestDownloadHLSWritesOnlyTheFinalFile(t *testing.T) {
	downloads := useFakeHome(t)
	useFakeFFmpeg(t, "ok")
	messages := captureMessages(t)

	err := downloadHLS(context.Background(), Message{
		URL: "https://cdn.example/master.m3u8", OutputPath: "c/w/lecture.mp4", DurationSeconds: 60,
	})
	if err != nil {
		t.Fatal(err)
	}
	if files := listFiles(t, downloads); !reflect.DeepEqual(files, []string{"c/w/lecture.mp4"}) {
		t.Fatalf("files = %v", files)
	}
	data, _ := os.ReadFile(filepath.Join(downloads, "c", "w", "lecture.mp4"))
	if string(data) != "complete video" {
		t.Errorf("content = %q", data)
	}
	got := messages()
	last := got[len(got)-1]
	if last["ok"] != true || last["type"] != nil {
		t.Errorf("final message = %v", last)
	}
	if got[0]["type"] != "progress" || got[0]["percent"] != float64(50) {
		t.Errorf("first message = %v", got[0])
	}
}

func TestDownloadHLSFailureLeavesNoFile(t *testing.T) {
	downloads := useFakeHome(t)
	useFakeFFmpeg(t, "fail")
	captureMessages(t)

	err := downloadHLS(context.Background(), Message{URL: "https://cdn/x.m3u8", OutputPath: "c/lecture.mp4"})
	if err == nil || !strings.Contains(err.Error(), "403") {
		t.Fatalf("err = %v, want ffmpeg failure with stderr tail", err)
	}
	if files := listFiles(t, downloads); len(files) != 0 {
		t.Errorf("leftover files: %v", files)
	}
}

func TestDownloadHLSCancelStopsFFmpeg(t *testing.T) {
	downloads := useFakeHome(t)
	useFakeFFmpeg(t, "slow")
	captureMessages(t)

	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(500*time.Millisecond, cancel)
	started := time.Now()
	err := downloadHLS(ctx, Message{URL: "https://cdn/x.m3u8", OutputPath: "c/lecture.mp4"})
	if err == nil || !strings.Contains(err.Error(), "cancelled") {
		t.Fatalf("err = %v, want cancellation", err)
	}
	if elapsed := time.Since(started); elapsed > 10*time.Second {
		t.Errorf("cancel took %v; ffmpeg was not stopped", elapsed)
	}
	if files := listFiles(t, downloads); len(files) != 0 {
		t.Errorf("leftover files: %v", files)
	}
}

func TestDownloadHLSWithSubtitleSendsHeadersAndMuxes(t *testing.T) {
	downloads := useFakeHome(t)
	log := useFakeFFmpeg(t, "ok")
	captureMessages(t)

	var referer string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		referer = r.Header.Get("Referer")
		fmt.Fprint(w, "WEBVTT\n\n00:00.000 --> 00:01.000\n안녕\n")
	}))
	defer server.Close()

	err := downloadHLS(context.Background(), Message{
		URL:         "https://cdn/x.m3u8",
		SubtitleURL: server.URL + "/ko.vtt",
		OutputPath:  "c/lecture.mp4",
		Headers:     map[string]string{"Referer": "https://eruri.kangwon.ac.kr/"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if referer != "https://eruri.kangwon.ac.kr/" {
		t.Errorf("subtitle request Referer = %q", referer)
	}
	if files := listFiles(t, downloads); !reflect.DeepEqual(files, []string{"c/lecture.mp4"}) {
		t.Errorf("files = %v (temp files should be cleaned up)", files)
	}
	calls, _ := os.ReadFile(log)
	lines := strings.Split(strings.TrimSpace(string(calls)), "\n")
	if len(lines) != 2 || !strings.Contains(lines[0], `"-headers"`) || !strings.Contains(lines[1], `"mov_text"`) {
		t.Errorf("ffmpeg calls = %q, want download (with headers) then mux", lines)
	}
	if !strings.HasSuffix(lines[len(lines)-1], `lecture.part.mp4"]`) {
		t.Errorf("mux should write the .part file, got %q", lines[len(lines)-1])
	}
}

func TestDownloadFileRejectsHTTPErrors(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "nope", http.StatusForbidden)
	}))
	defer server.Close()
	err := downloadFile(context.Background(), server.URL, filepath.Join(t.TempDir(), "x.vtt"), nil)
	if err == nil || !strings.Contains(err.Error(), "403") {
		t.Errorf("err = %v", err)
	}
}

func TestStatPathsReportsSavedFiles(t *testing.T) {
	downloads := useFakeHome(t)
	messages := captureMessages(t)
	saved := filepath.Join(downloads, "이루리", "2026-2학기", "운영체제", "03주차", "프로세스.mp4")
	if err := os.MkdirAll(filepath.Dir(saved), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(saved, []byte("video"), 0644); err != nil {
		t.Fatal(err)
	}
	empty := filepath.Join(filepath.Dir(saved), "빈 파일.mp4")
	if err := os.WriteFile(empty, nil, 0644); err != nil {
		t.Fatal(err)
	}

	paths := []string{
		"이루리/2026-2학기/운영체제/03주차/프로세스.mp4",
		"이루리/2026-2학기/운영체제/03주차/빈 파일.mp4",
		"이루리/2026-2학기/운영체제/04주차/스레드.mp4",
		"이루리/2026-2학기/운영체제/03주차",
	}
	if err := handle(context.Background(), Message{Type: "STAT", Paths: paths}); err != nil {
		t.Fatal(err)
	}
	got := messages()
	if len(got) != 1 || got[0]["ok"] != true {
		t.Fatalf("unexpected response: %v", got)
	}
	exists := got[0]["exists"].(map[string]any)
	want := map[string]bool{paths[0]: true, paths[1]: false, paths[2]: false, paths[3]: false}
	for path, expected := range want {
		if exists[path] != expected {
			t.Errorf("exists[%q] = %v, want %v", path, exists[path], expected)
		}
	}
}

func TestOpenFolderFallsBackToNearestExistingParent(t *testing.T) {
	downloads := useFakeHome(t)
	messages := captureMessages(t)
	course := filepath.Join(downloads, "이루리", "2026-2학기", "운영체제")
	if err := os.MkdirAll(course, 0755); err != nil {
		t.Fatal(err)
	}

	var opened []string
	previous := openFolderCommand
	openFolderCommand = func(dir string) *exec.Cmd {
		opened = append(opened, dir)
		exe, _ := os.Executable()
		return exec.Command(exe, "-test.run=^$")
	}
	t.Cleanup(func() { openFolderCommand = previous })

	cases := map[string]string{
		"이루리/2026-2학기/운영체제":      course,
		"이루리/2026-2학기/운영체제/09주차": course,
		"이루리/2027-1학기/자료구조/01주차": filepath.Join(downloads, "이루리"),
		"../../outside": downloads,
	}
	for relative, want := range cases {
		opened = nil
		if err := handle(context.Background(), Message{Type: "OPEN_FOLDER", OutputPath: relative}); err != nil {
			t.Fatalf("%s: %v", relative, err)
		}
		if len(opened) != 1 || opened[0] != want {
			t.Errorf("%s opened %v, want %s", relative, opened, want)
		}
	}
	if n := len(messages()); n != len(cases) {
		t.Errorf("got %d responses, want %d", n, len(cases))
	}
}
