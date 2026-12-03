# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.3.0] - 2026-12-03

### Added

- `watchJobs([printerName], callback[, options])`: job tracking in real time
  without polling by hand. It lists the watched queue (or every queue when the
  name is omitted) on a timer and diffs the jobs by id, calling back with
  `added`, `changed` (when `state` or `status` differs, carrying the previous
  snapshot) and `removed` events. The interval defaults to 1000 ms and can be
  set with `intervalMs`; `includeCompleted` also lists finished jobs. It is
  plain JavaScript over `getJobs()`, so it needs no new native code and behaves
  the same on every platform.
- The watch returns a handle whose `stop()` ends it (idempotent). Its timer is
  unref'ed, so a script whose only pending work is a watch exits instead of
  being kept alive.
- Spooler failures during a watch are delivered as `{ type: 'error', error }`
  events instead of exceptions, and the watch gives up after five failures in a
  row, reporting the last one with `fatal: true`.
- `JobEvent`, `JobWatchOptions` and `JobWatchHandle` in `index.d.ts`.

### Changed

- `test/smoke.cjs` checks the argument validation, the handle and the retry
  limit without needing a printer; `test/spooler.cjs` drives a real cycle on a
  paused queue (`added`, then the cancelled job is reported as `removed` or as
  a terminal `changed`).

## [2.2.0] - 2026-12-03

### Added

- Queue administration: `pauseQueue()`, `resumeQueue()`, `purgeQueue()` and the
  generic `setQueueState(printerName, action)`, plus `getSupportedQueueActions()`.
  Windows uses `SetPrinterW` with `PRINTER_CONTROL_*`, CUPS the IPP operations
  `Pause-Printer`, `Resume-Printer` and `Purge-Jobs` (the CUPS library no longer
  exports `cupsEnable`/`cupsDisable`/`cupsPurgeJobs` in 2.4).
- `setDefaultPrinter(printerName)`: `SetDefaultPrinterW` on Windows,
  `CUPS-Set-Default` to `/admin/` on CUPS — the same request `lpadmin -d` sends.
  Both verify the result before returning.
- An example (`examples/print-with-options.cjs`) showing two jobs with different
  settings on one queue.

### Changed

- Queue administration reports the two permission cases with actionable text:
  `cannot administer "<queue>": Windows denied the access (...)` when the queue
  ACL does not grant `PRINTER_ACCESS_ADMINISTER`, and a hint naming the
  `lpadmin` group when CUPS refuses the `/admin/` request.
- A missing queue is reported as `printer not found: <queue>` by every queue
  action, as the rest of the API already did.
- The spooler suite is portable: it no longer assumes the test queue is the
  default one, accepts any driver colour/duplex value, retries the file fixture
  as `RAW` when a driver refuses `TEXT`, and reports a queue it may not
  administer as SKIPPED instead of failing.

## [2.1.0] - 2026-12-03

### Added

- Per job print options. `printDirect()`, `printDirectAsync()`, `printFile()`
  and `printFileAsync()` accept an options object with `copies`, `duplex`,
  `paperSize`, `mediaType`, `orientation`, `pageRange` and `collate`, which
  overrides the queue configuration for that job only: CUPS receives them as
  IPP attributes, Windows merges them into a copy of the queue DEVMODE and
  passes it to `OpenPrinterW` through `PRINTER_DEFAULTS`. The queue defaults are
  never modified.
- `getSupportedPrintOptions()` reports which options the running platform
  honours (all of them on CUPS, everything except `pageRange` on Windows).
- Option values are validated before anything is spooled: unknown keys, values
  out of range and options the platform cannot honour throw an error naming the
  field instead of printing with the defaults.
- The layout of the CUPS backend probe is recorded by the end to end suite
  (`arg_copies` and the resolved `key=value` attributes), so the test proves the
  options reach the queue, not just that the call returned.

### Changed

- README: new "Per job print options" section documenting the platform caveats
  (a RAW document ignores the DEVMODE on Windows; several drivers accept only
  the RAW and XPS_PASS data types).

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
