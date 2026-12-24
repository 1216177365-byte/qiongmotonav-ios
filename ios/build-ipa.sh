#!/bin/bash
# 琼摩导航 —— iOS 打包脚本（需在 macOS + Xcode 环境执行）
#
# 用法：
#   ./build-ipa.sh "Apple Development: 你的名字 (XXXXXXXXXX)" ABCDE12345
# 参数 1：签名证书名称（security find-identity -v -p codesigning 可查）
# 参数 2：Team ID
#
# 产物：build/export/QiongMoNav.ipa（未上架，供自签/侧载安装）

set -e
cd "$(dirname "$0")"

CERT="${1:-}"
TEAM="${2:-}"

echo "==> 同步 Web 资源到 iOS 工程"
rm -rf QiongMoNav/Web
cp -R ../app QiongMoNav/Web

if [ -n "$TEAM" ]; then
  SIGN_ARGS="DEVELOPMENT_TEAM=$TEAM CODE_SIGN_STYLE=Automatic"
else
  SIGN_ARGS="CODE_SIGN_STYLE=Automatic"
fi

echo "==> 清理并归档（Release）"
rm -rf build
xcodebuild -project QiongMoNav.xcodeproj \
  -scheme QiongMoNav \
  -configuration Release \
  -sdk iphoneos \
  -archivePath build/QiongMoNav.xcarchive \
  -destination "generic/platform=iOS" \
  $SIGN_ARGS \
  -allowProvisioningUpdates \
  archive

echo "==> 导出 IPA"
if [ -n "$CERT" ]; then
  /usr/libexec/PlistBuddy -c "Set :signingCertificate $CERT" ExportOptions.plist 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Add :signingCertificate string $CERT" ExportOptions.plist
fi

xcodebuild -exportArchive \
  -archivePath build/QiongMoNav.xcarchive \
  -exportPath build/export \
  -exportOptionsPlist ExportOptions.plist \
  -allowProvisioningUpdates

echo "==> 完成：$(pwd)/build/export/QiongMoNav.ipa"
ls -lh build/export || true
