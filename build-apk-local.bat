@echo off
setlocal
echo Node: & node -v
echo NPM: & npm -v
echo Java: & java -version 2>&1
echo.
echo === Building Vite ===
call npx vite build
if %ERRORLEVEL% NEQ 0 (
  echo VITE BUILD FAILED %ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
echo.
echo === Cap copy ===
call npx cap copy android
if %ERRORLEVEL% NEQ 0 (
  echo CAP COPY FAILED %ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
echo.
echo === Gradle assembleDebug ===
cd android
call gradlew.bat assembleDebug --stacktrace
if %ERRORLEVEL% NEQ 0 (
  echo GRADLE FAILED %ERRORLEVEL%
  exit /b %ERRORLEVEL%
)
echo.
echo BUILD SUCCESS
dir app\build\outputs\apk\debug\app-debug.apk
endlocal
