# typed: false
# frozen_string_literal: true

class EruriDownloader < Formula
  desc "Native helper and Chrome extension files for Eruri Lecture Downloader"
  homepage "https://github.com/djk0224/eruri"
  url "https://github.com/djk0224/eruri/releases/download/v0.1.0/eruri-downloader-0.1.0.tar.gz"
  sha256 "f6da44a06a2f79dc6ae8bfd6e399f0730effe0951f357092c4b433a6a53ee8ea"
  license "MIT"

  depends_on "go" => :build
  depends_on "ffmpeg"

  def install
    root = if (buildpath / "manifest.json").exist?
             buildpath
           else
             buildpath / "eruri-downloader-#{version}"
           end
    odie "Expected unpacked source at #{root} (manifest.json missing)" unless (root / "manifest.json").exist?

    cd root / "helper-go" do
      system "go", "build", "-trimpath", "-ldflags=-s -w",
             "-o", buildpath / "eruri-downloader-helper",
             "."
      bin.install buildpath / "eruri-downloader-helper" => "eruri-downloader-helper-internal"
    end

    (share / "eruri-downloader" / "extension").install Dir[
      root / "manifest.json",
      root / "icons",
      root / "src"
    ]

    tap_bin = root / "packaging" / "homebrew-tap" / "bin"
    bin.install tap_bin / "eruri-downloader-native-install"
    bin.install tap_bin / "eruri-downloader-verify"

    (libexec / "launcher.sh").write launcher_script
    chmod 0755, libexec / "launcher.sh"
  end

  def launcher_script
    <<~EOS
      #!/usr/bin/env bash
      set -euo pipefail
      export ERURI_FFMPEG_PATH="#{Formula["ffmpeg"].opt_bin}/ffmpeg"
      exec "#{opt_bin}/eruri-downloader-helper-internal"
    EOS
  end

  # Registration writes into ~/Library, which Homebrew's install sandbox does not
  # allow, so it stays a one-time command. The extension ID is fixed by the "key"
  # in manifest.json, so the command needs no arguments.
  def caveats
    <<~EOS
      Chrome 확장은 자동 설치되지 않습니다.

      1. chrome://extensions → 개발자 모드 → 압축해제된 확장 프로그램 로드
         경로: #{opt_share}/eruri-downloader/extension

      2. native helper 등록 (최초 1회):
         eruri-downloader-native-install

      3. Chrome 완전 종료 후 재실행, 확장 새로고침

      검증: eruri-downloader-verify
    EOS
  end

  test do
    manifest = share / "eruri-downloader" / "extension" / "manifest.json"
    assert_match "Eruri Lecture Downloader", manifest.read

    # Talk to the helper the way Chrome does: a 4-byte little-endian length, then JSON.
    request = '{"type":"WRITE_TEXT","outputPath":"eruri-test/hello.txt","text":"hello"}'
    output = pipe_output(bin / "eruri-downloader-helper-internal", [request.bytesize].pack("V") + request, 0)
    length = output.byteslice(0, 4).unpack1("V")
    response = JSON.parse(output.byteslice(4, length))
    assert_equal true, response["ok"]
    assert_equal "hello", (testpath / "Downloads" / "eruri-test" / "hello.txt").read
  end
end
