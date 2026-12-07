package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type Message struct {
	Type            string            `json:"type"`
	URL             string            `json:"url"`
	SubtitleURL     string            `json:"subtitleUrl"`
	OutputPath      string            `json:"outputPath"`
	Text            string            `json:"text"`
	DurationSeconds float64           `json:"durationSeconds"`
	Headers         map[string]string `json:"headers"`
	Paths           []string          `json:"paths"`
}

type Response map[string]any

type incoming struct {
	msg Message
	err error
}

func main() {
	// Chrome closes stdin when the extension disconnects the port (e.g. the user
	// cancels). Messages are read on their own goroutine so that stdin closing can
	// cancel an ffmpeg run that is still in progress.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	messages := make(chan incoming)
	go func() {
		defer close(messages)
		reader := bufio.NewReader(os.Stdin)
		for {
			msg, err := readMessage(reader)
			if err != nil {
				cancel()
				if !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
					messages <- incoming{err: err}
				}
				return
			}
			select {
			case messages <- incoming{msg: msg}:
			case <-ctx.Done():
				return
			}
		}
	}()

	for in := range messages {
		if in.err != nil {
			_ = sendMessage(Response{"ok": false, "error": in.err.Error()})
			return
		}
		if err := handle(ctx, in.msg); err != nil {
			// After a cancel the extension is gone and this write fails harmlessly.
			_ = sendMessage(Response{"ok": false, "error": err.Error()})
		}
	}
}

func handle(ctx context.Context, msg Message) error {
	switch msg.Type {
	case "WRITE_TEXT":
		return writeText(msg)
	case "DOWNLOAD_HLS":
		return downloadHLS(ctx, msg)
	case "STAT":
		return statPaths(msg)
	case "OPEN_FOLDER":
		return openFolder(msg)
	default:
		return fmt.Errorf("unsupported message type: %s", msg.Type)
	}
}

func writeText(msg Message) error {
	if msg.OutputPath == "" {
		return errors.New("outputPath is required")
	}
	output := resolveOutputPath(msg.OutputPath)
	if err := os.MkdirAll(filepath.Dir(output), 0755); err != nil {
		return err
	}
	if err := os.WriteFile(output, []byte(msg.Text), 0644); err != nil {
		return err
	}
	info, _ := os.Stat(output)
	return sendMessage(Response{"ok": true, "output": output, "bytes": fileSize(info)})
}

func downloadHLS(ctx context.Context, msg Message) error {
	if msg.URL == "" || msg.OutputPath == "" {
		return errors.New("url and outputPath are required")
	}

	output := resolveOutputPath(msg.OutputPath)
	if err := os.MkdirAll(filepath.Dir(output), 0755); err != nil {
		return err
	}

	// ffmpeg writes to a temporary name and the file is renamed only on success,
	// so a cancelled or failed download never leaves a truncated .mp4 behind.
	partial := partialPath(output)
	defer os.Remove(partial)

	if msg.SubtitleURL == "" {
		if err := runFFmpeg(ctx, []string{"-y"}, headerArgs(msg.Headers), []string{"-i", msg.URL, "-c", "copy", partial}, progressOptions{
			Stage:           "video",
			StartPercent:    0,
			EndPercent:      100,
			DurationSeconds: msg.DurationSeconds,
			Label:           "영상 다운로드 중",
		}); err != nil {
			return err
		}
	} else {
		tempVideo := output + ".video.tmp.mp4"
		tempSubtitle := output + ".subtitle.tmp.vtt"
		defer os.Remove(tempVideo)
		defer os.Remove(tempSubtitle)

		if err := runFFmpeg(ctx, []string{"-y"}, headerArgs(msg.Headers), []string{"-i", msg.URL, "-c", "copy", tempVideo}, progressOptions{
			Stage:           "video",
			StartPercent:    0,
			EndPercent:      90,
			DurationSeconds: msg.DurationSeconds,
			Label:           "영상 다운로드 중",
		}); err != nil {
			return err
		}

		_ = sendMessage(Response{"ok": true, "type": "progress", "stage": "subtitle", "percent": 91, "label": "자막 다운로드 중"})
		if err := downloadFile(ctx, msg.SubtitleURL, tempSubtitle, msg.Headers); err != nil {
			return err
		}

		if err := runFFmpeg(ctx, []string{"-y"}, nil, []string{
			"-i", tempVideo,
			"-i", tempSubtitle,
			"-map", "0",
			"-map", "1:0",
			"-c:v", "copy",
			"-c:a", "copy",
			"-c:s", "mov_text",
			"-metadata:s:s:0", "language=kor",
			partial,
		}, progressOptions{
			Stage:        "mux",
			StartPercent: 92,
			EndPercent:   100,
			Label:        "자막 트랙 삽입 중",
		}); err != nil {
			return err
		}
	}

	if err := os.Rename(partial, output); err != nil {
		return err
	}

	info, _ := os.Stat(output)
	return sendMessage(Response{"ok": true, "output": output, "bytes": fileSize(info)})
}

// statPaths reports which Downloads-relative paths already hold a non-empty file,
// so the extension can skip lectures that were saved on an earlier run.
func statPaths(msg Message) error {
	exists := make(map[string]bool, len(msg.Paths))
	for _, relative := range msg.Paths {
		info, err := os.Stat(resolveOutputPath(relative))
		exists[relative] = err == nil && !info.IsDir() && info.Size() > 0
	}
	return sendMessage(Response{"ok": true, "exists": exists})
}

// nearestExistingDir walks up from a Downloads-relative folder to the closest one
// that exists, stopping at Downloads itself.
func nearestExistingDir(relative string) string {
	root := resolveOutputPath("")
	dir := resolveOutputPath(relative)
	for {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			return dir
		}
		parent := filepath.Dir(dir)
		if dir == root || parent == dir || !strings.HasPrefix(parent, root) {
			return root
		}
		dir = parent
	}
}

// openFolderCommand is swapped out in tests so they don't open windows.
var openFolderCommand = func(dir string) *exec.Cmd {
	switch runtime.GOOS {
	case "windows":
		return exec.Command("explorer.exe", dir)
	case "darwin":
		return exec.Command("open", dir)
	default:
		return exec.Command("xdg-open", dir)
	}
}

func openFolder(msg Message) error {
	dir := nearestExistingDir(msg.OutputPath)
	cmd := openFolderCommand(dir)
	if err := cmd.Start(); err != nil {
		return err
	}
	// The file manager outlives the helper; explorer.exe also exits non-zero on
	// success, so its status isn't meaningful.
	_ = cmd.Process.Release()
	return sendMessage(Response{"ok": true, "opened": dir})
}

// partialPath keeps the real extension last so ffmpeg still picks the container
// from it: "lecture.mp4" -> "lecture.part.mp4".
func partialPath(output string) string {
	ext := filepath.Ext(output)
	return strings.TrimSuffix(output, ext) + ".part" + ext
}

type progressOptions struct {
	Stage           string
	Label           string
	StartPercent    float64
	EndPercent      float64
	DurationSeconds float64
}

func runFFmpeg(ctx context.Context, prefix []string, headers []string, suffix []string, options progressOptions) error {
	ffmpegPath, err := findFFmpeg()
	if err != nil {
		return err
	}

	args := append([]string{}, prefix...)
	args = append(args, headers...)
	args = append(args, suffix...)

	// CommandContext kills ffmpeg when the extension cancels, instead of leaving it
	// running after this helper exits.
	cmd := exec.CommandContext(ctx, ffmpegPath, args...)
	cmd.WaitDelay = 5 * time.Second
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	// Leave Stdout/Stdin nil (the null device): this process's stdout is the
	// native messaging channel and must never receive ffmpeg output.

	if err := cmd.Start(); err != nil {
		return err
	}

	var stderrTail bytes.Buffer
	scanner := bufio.NewScanner(stderr)
	scanner.Split(scanProgressChunks)
	for scanner.Scan() {
		text := scanner.Text()
		stderrTail.WriteString(text)
		if stderrTail.Len() > 12000 {
			trimmed := stderrTail.String()
			stderrTail.Reset()
			stderrTail.WriteString(trimmed[len(trimmed)-8000:])
		}
		emitProgress(text, options)
	}

	if err := cmd.Wait(); err != nil {
		if ctx.Err() != nil {
			return fmt.Errorf("download cancelled: %w", ctx.Err())
		}
		return fmt.Errorf("ffmpeg failed: %w: %s", err, stderrTail.String())
	}
	return nil
}

func scanProgressChunks(data []byte, atEOF bool) (advance int, token []byte, err error) {
	if atEOF && len(data) > 0 {
		return len(data), data, nil
	}
	for i, b := range data {
		if b == '\r' || b == '\n' {
			return i + 1, data[:i+1], nil
		}
	}
	return 0, nil, nil
}

var timePattern = regexp.MustCompile(`time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)`)
var speedPattern = regexp.MustCompile(`speed=\s*([0-9.]+x)`)

func emitProgress(text string, options progressOptions) {
	matches := timePattern.FindAllStringSubmatch(text, -1)
	if len(matches) == 0 {
		return
	}
	last := matches[len(matches)-1]
	hours, _ := strconv.ParseFloat(last[1], 64)
	minutes, _ := strconv.ParseFloat(last[2], 64)
	secondsPart, _ := strconv.ParseFloat(last[3], 64)
	seconds := hours*3600 + minutes*60 + secondsPart

	percent := options.EndPercent
	if options.Stage != "mux" {
		duration := options.DurationSeconds
		if duration <= 0 {
			duration = 1800
		}
		percent = options.StartPercent + (seconds/duration)*(options.EndPercent-options.StartPercent)
		if percent < options.StartPercent {
			percent = options.StartPercent
		}
		if percent > options.EndPercent {
			percent = options.EndPercent
		}
	}

	speed := ""
	if speedMatch := speedPattern.FindStringSubmatch(text); len(speedMatch) > 1 {
		speed = speedMatch[1]
	}

	_ = sendMessage(Response{
		"ok":      true,
		"type":    "progress",
		"stage":   options.Stage,
		"label":   options.Label,
		"percent": int(percent + 0.5),
		"seconds": seconds,
		"speed":   speed,
	})
}

func headerArgs(headers map[string]string) []string {
	if len(headers) == 0 {
		return nil
	}
	lines := make([]string, 0, len(headers))
	for key, value := range headers {
		lines = append(lines, key+": "+value)
	}
	return []string{"-headers", strings.Join(lines, "\r\n") + "\r\n"}
}

func downloadFile(ctx context.Context, url string, output string, headers map[string]string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	client := &http.Client{Timeout: 2 * time.Minute}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download failed with status %d", resp.StatusCode)
	}

	file, err := os.Create(output)
	if err != nil {
		return err
	}
	defer file.Close()
	_, err = io.Copy(file, resp.Body)
	return err
}

func findFFmpeg() (string, error) {
	if explicit := os.Getenv("ERURI_FFMPEG_PATH"); explicit != "" {
		if _, err := os.Stat(explicit); err == nil {
			return explicit, nil
		}
	}

	exe, err := os.Executable()
	if err == nil {
		base := filepath.Dir(exe)
		candidates := []string{
			filepath.Join(base, "ffmpeg"),
			filepath.Join(base, "ffmpeg.exe"),
			filepath.Join(base, "bin", "ffmpeg"),
			filepath.Join(base, "bin", "ffmpeg.exe"),
		}
		for _, candidate := range candidates {
			if _, err := os.Stat(candidate); err == nil {
				return candidate, nil
			}
		}
	}

	if path, err := exec.LookPath("ffmpeg"); err == nil {
		return path, nil
	}
	return "", errors.New("ffmpeg not found")
}

func resolveOutputPath(relativePath string) string {
	home, err := os.UserHomeDir()
	if err != nil {
		home = "."
	}
	return filepath.Join(home, "Downloads", sanitizeRelativePath(relativePath))
}

func sanitizeRelativePath(value string) string {
	parts := regexp.MustCompile(`[\\/]+`).Split(value, -1)
	clean := make([]string, 0, len(parts))
	replacer := strings.NewReplacer(":", "_", "*", "_", "?", "_", `"`, "_", "<", "_", ">", "_", "|", "_")
	for _, part := range parts {
		part = strings.TrimSpace(replacer.Replace(part))
		if part == "" || part == "." || part == ".." {
			continue
		}
		clean = append(clean, part)
	}
	return filepath.Join(clean...)
}

func readMessage(reader *bufio.Reader) (Message, error) {
	header := make([]byte, 4)
	if _, err := io.ReadFull(reader, header); err != nil {
		return Message{}, err
	}
	length := binary.LittleEndian.Uint32(header)
	if length == 0 || length > 64*1024*1024 {
		return Message{}, fmt.Errorf("invalid message length: %d", length)
	}
	body := make([]byte, length)
	if _, err := io.ReadFull(reader, body); err != nil {
		return Message{}, err
	}
	var msg Message
	if err := json.Unmarshal(body, &msg); err != nil {
		return Message{}, err
	}
	return msg, nil
}

func sendMessage(message Response) error {
	body, err := json.Marshal(message)
	if err != nil {
		return err
	}
	frame := make([]byte, 4, 4+len(body))
	binary.LittleEndian.PutUint32(frame, uint32(len(body)))
	frame = append(frame, body...)
	_, err = messageOut.Write(frame)
	return err
}

// messageOut is the native messaging channel back to Chrome. Tests swap it out.
var messageOut io.Writer = os.Stdout

func fileSize(info os.FileInfo) int64 {
	if info == nil {
		return 0
	}
	return info.Size()
}

func init() {
	if runtime.GOOS == "windows" {
		_ = os.Setenv("NO_COLOR", "1")
	}
}
