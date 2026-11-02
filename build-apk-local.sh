#!/usr/bin/env bash
set -e

echo "=== JFX Mobile APK Build ==="
echo "Node: $(node -v)"
echo "NPM: $(npm -v)"

# Auto-detect Java 21 if default java is an older version
if java -version 2>&1 | grep -q ' version "17\| version "11\| version "8'; then
  J21_DIR=$(ls -d "$HOME"/.local/share/mise/installs/java/21* 2>/dev/null | sort -r | head -n1)
  if [ -n "$J21_DIR" ] && [ -d "$J21_DIR/bin" ]; then
    export JAVA_HOME="$J21_DIR"
    export PATH="$JAVA_HOME/bin:$PATH"
  fi
fi

echo "Java: $(java -version 2>&1 | head -n 1)"
echo ""

echo "=== 1/3 Building Vite ==="
npm run build

echo ""
echo "=== 2/3 Syncing with Capacitor Android ==="
npx cap sync android

echo ""
echo "=== 3/3 Building APK with Gradle ==="
cd android
./gradlew assembleRelease

echo ""
echo "=== Build Complete! ==="
ls -lh app/build/outputs/apk/release/app-release.apk
