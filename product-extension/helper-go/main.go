package main

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
)

type Message struct {
	Type            string            `json:"type"`
	URL             string            `json:"url"`
	SubtitleURL     string            `json:"subtitleUrl"`
	OutputPath      string            `json:"outputPath"`
	Text            string            `json:"text"`
	DurationSeconds float64           `json:"durationSeconds"`
	Headers         map[string]string `json:"headers"`
}

type Response map[string]any

func main() {
	reader := bufio.NewReader(os.Stdin)
	for {
		msg, err := readMessage(reader)
		if err != nil {
			if errors.Is(err, io.EOF) {
				return
			}
			_ = sendMessage(Response{"ok": false, "error": err.Error()})
			return
		}

		if err := handle(msg); err != nil {
			_ = sendMessage(Response{"ok": false, "error": err.Error()})
		}
	}
}

func handle(msg Message) error {
	switch msg.Type {
	case "WRITE_TEXT":
		return writeText(msg)
	case "DOWNLOAD_HLS":
		return downloadHLS(msg)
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

func downloadHLS(msg Message) error {
	if msg.URL == "" || msg.OutputPath == "" {
		return errors.New("url and outputPath are required")
	}

	output := resolveOutputPath(msg.OutputPath)
	if err := os.MkdirAll(filepath.Dir(output), 0755); err != nil {
		return err
	}

	if msg.SubtitleURL == "" {
		if err := runFFmpeg([]string{"-y"}, headerArgs(msg.Headers), []string{"-i", msg.URL, "-c", "copy", output}, progressOptions{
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

		if err := runFFmpeg([]string{"-y"}, headerArgs(msg.Headers), []string{"-i", msg.URL, "-c", "copy", tempVideo}, progressOptions{
			Stage:           "video",
			StartPercent:    0,
			EndPercent:      90,
			DurationSeconds: msg.DurationSeconds,
			Label:           "영상 다운로드 중",
		}); err != nil {
			return err
		}

		_ = sendMessage(Response{"ok": true, "type": "progress", "stage": "subtitle", "percent": 91, "label": "자막 다운로드 중"})
		if err := downloadFile(msg.SubtitleURL, tempSubtitle); err != nil {
			return err
		}

		if err := runFFmpeg([]string{"-y"}, nil, []string{
			"-i", tempVideo,
			"-i", tempSubtitle,
			"-map", "0",
			"-map", "1:0",
			"-c:v", "copy",
			"-c:a", "copy",
			"-c:s", "mov_text",
			"-metadata:s:s:0", "language=kor",
			output,
		}, progressOptions{
			Stage:        "mux",
			StartPercent: 92,
			EndPercent:   100,
			Label:        "자막 트랙 삽입 중",
		}); err != nil {
			return err
		}
	}

	info, _ := os.Stat(output)
	return sendMessage(Response{"ok": true, "output": output, "bytes": fileSize(info)})
}

type progressOptions struct {
	Stage           string
	Label           string
	StartPercent    float64
	EndPercent      float64
	DurationSeconds float64
}

func runFFmpeg(prefix []string, headers []string, suffix []string, options progressOptions) error {
	ffmpegPath, err := findFFmpeg()
	if err != nil {
		return err
	}

	args := append([]string{}, prefix...)
	args = append(args, headers...)
	args = append(args, suffix...)

	cmd := exec.Command(ffmpegPath, args...)
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	cmd.Stdout = io.Discard
	cmd.Stdin = nil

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

func downloadFile(url string, output string) error {
	client := &http.Client{}
	resp, err := client.Get(url)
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
	header := make([]byte, 4)
	binary.LittleEndian.PutUint32(header, uint32(len(body)))
	if _, err := os.Stdout.Write(header); err != nil {
		return err
	}
	_, err = os.Stdout.Write(body)
	return err
}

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
