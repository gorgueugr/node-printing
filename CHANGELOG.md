# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - 2026-12-02

Complete rewrite of the 1.x addon, which only worked on Windows and returned
partially filled objects.

### Added

- Linux and macOS support through CUPS (`cupsGetDests`, IPP `Get-Jobs`,
  `Cancel-Job`, `Hold-Job`, `Release-Job`, PPD defaults).
- `getJobs([printerName][, includeCompleted])` for one queue or for every
  queue, `getJob()`, `printFile()`, `printDirectAsync()`, `printFileAsync()`,
  `cancelJob()`, `getDefaultPrinter()`.
- `getSupportedPrintFormats()` and `getSupportedJobCommands()` report what the
  running platform really accepts.
- TypeScript declarations (`index.d.ts`) covering every field of `PrinterInfo`,
  `JobInfo` and `PrinterDevMode`.
- End-to-end suite that compiles the addon and prints for real against a CUPS
  daemon with three virtual queues, verifying the bytes that reach the device
  (`test/docker/e2e-cups.sh`).
- GitHub Actions: smoke test on Windows, Linux and macOS, spooler test on
  Windows and macOS, end-to-end CUPS test on Linux.

### Changed

- Package renamed from `printing` (taken on npm by an unrelated DOM-printing
  package) to `node-printing`.
- `PrinterInfo` and `JobInfo` carry canonical `state`, `statusArray`,
  `attributeArray`, `format`, `size` and timestamps instead of raw platform
  records.
- Strings cross the native interface as UTF-8; failures are reported as error
  messages carrying the spooler text instead of crashing the process.

### Fixed

- Unknown queues are reported as `printer not found: <name>` on both backends.
  Windows error text is localized by the OS, so the addon now writes the stable
  prefix itself and callers no longer have to match a translated sentence.
- A failed default-printer lookup and a queue without a default are no longer
  conflated: `""`/`null` mean the spooler is up and no default queue is
  configured, while a missing spooler throws with an actionable message.
- `npm test` runs the suites that exist (`smoke.cjs` + `spooler.cjs`); it used
  to call a `test/api.cjs` that was never committed.
