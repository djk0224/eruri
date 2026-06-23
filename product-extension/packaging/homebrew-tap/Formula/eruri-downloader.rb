# typed: false
# frozen_string_literal: true

class EruriDownloader < Formula
  desc "Native helper and Chrome extension files for Eruri Lecture Downloader"
  homepage "https://github.com/djk0224/eruri"
  version "0.1.0"
  license "MIT"
  url "https://github.com/djk0224/eruri/releases/download/v0.1.0/eruri-downloader-0.1.0.tar.gz"
  sha256 "f3e92ce3195a676145003a63ec20780bbb658a0c7865128e6f3820dfb38d422a"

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

  def caveats
    <<~EOS
      Chrome 확장은 자동 설치되지 않습니다.

      1. chrome://extensions → 개발자 모드 → 압축해제된 확장 프로그램 로드
         경로: #{opt_share}/eruri-downloader/extension

      2. Extension ID 확인 후 native helper 등록:
         eruri-downloader-native-install <chrome-extension-id>

      3. Chrome 완전 종료 후 재실행, 확장 새로고침

      검증: eruri-downloader-verify
    EOS
  end

  test do
    assert_predicate bin / "eruri-downloader-helper-internal", :exist?
    assert_predicate share / "eruri-downloader" / "extension" / "manifest.json", :exist?
    assert_match "Eruri Lecture Downloader", (share / "eruri-downloader" / "extension" / "manifest.json").read
  end
end
