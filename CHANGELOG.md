# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.4.0] - 2026-12-03

### Added

- `color` in `PrintOptions`: `COLOR` or `MONOCHROME` (plus the `GRAY`, `GREY`
  and `BW` aliases), for a single job. On CUPS it travels as the IPP
  `print-color-mode` attribute and reaches the driver as `ColorModel`; on Windows
  it is `DM_COLOR` in the job DEVMODE, so the queue keeps its own setting.
- `numberUp` in `PrintOptions`: 1, 2, 4, 6, 9 or 16 pages per sheet. Implemented
  by CUPS' own `pdftopdf` filter, which rearranges the pages before the driver
  sees them, so it works on any queue with a filter chain.
- README: "Printing PDFs" explains what each platform really does, with the
  measured page counts of `pdftopdf` and the option matrix.

### Changed

- Windows reports `numberUp` as unsupported with an error that names it, instead
  of printing one page per sheet and pretending the layout was applied: Winspool
  has no page layout at all.
- A `RAW` document on Windows also refuses `color`, for the same reason it
  refuses the other DEVMODE options.

### Fixed

- The end to end probe backend could not receive a filtered document: CUPS hands
  those over on **standard input**, not as the sixth argument, so every job that
  went through a filter chain ended with "job file not readable" and the suite
  could only ever test `RAW` documents. The probe now reads both ways and reports
  how the document arrived.
- The suite therefore tests real PDFs now: a four page fixture is sent as
  `application/pdf`, the queue is checked to receive it rendered (not the source
  bytes) with `number-up` and `print-color-mode` resolved, and the e2e script
  asserts against `pdftopdf` that 2-up and 4-up really produce fewer pages.

## [2.3.1] - 2026-12-03

### Changed

- The test suites run on `node:test` instead of a hand-written runner: every
  check is a named test, a failure no longer hides the checks after it, and the
  summary and the exit code come from the runner. No new dependency; the
  assertions are the same ones as before.
- A test that cannot run (no printer, no PPD queue, a queue the user may not
  administer) is reported as **skipped with its reason** rather than as a
  failure or a silent early return.
- The spooler suite restores the machine in an `after` hook — queue resumed,
  default queue back, probe jobs deleted — so a failing assertion no longer
  leaves the printer paused or the default moved.

## [2.3.0] - 2026-12-03

### Added

- `getPrinterCapabilities(printerName)`: what a queue can actually do — the
  available paper sizes, media types, input slots, duplex and colour modes,
  resolutions, and whether the platform accepts page ranges per job. It is the
  counterpart of `getPrinterDevMode()`, which reports the current defaults: a UI
  can build its drop-downs from these lists, and the values use the
  `PrinterDevMode` vocabulary so one can be passed straight back to
  `printDirect()`/`printFile()`.
  Windows asks the driver with `DeviceCapabilitiesW` (`DC_PAPERS`, `DC_BINS`,
  `DC_MEDIATYPES`, `DC_ENUMRESOLUTIONS`, `DC_DUPLEX`, `DC_COLORDEVICE`) and
  translates the codes with the maps `getPrinterDevMode()` already uses, keeping
  the text of the driver for a size or a tray they do not know. CUPS reads the
  choices of the queue PPD (`PageSize`, `InputSlot`, `MediaType`, `Duplex`,
  `Resolution`, `ColorDevice`) and falls back to the IPP `media-supported`,
  `media-type-supported`, `media-source-supported`, `sides-supported`,
  `print-color-mode-supported` and `printer-resolution-supported` attributes for
  a raw queue. A capability the queue does not report is an empty array, not an
  error: only a missing queue or a dead spooler throws.
- `watchJobs(printerName, callback, options)`: follows the jobs of one queue or
  of every queue without polling by hand. It emits `added`, `changed` and
  `removed` events with the job and the previous snapshot, reports spooler
  failures as `error` events without killing the process, gives up after five
  consecutive failures (the last one carries `fatal: true`), and returns a
  handle whose `stop()` is idempotent. The
  first poll is a baseline, so jobs already queued emit nothing, and the timer is
  unref'ed, so a script that only watches still exits.
- Prebuilt addons for Windows x64, Linux x64 (glibc) and macOS on Intel and
  Apple silicon, shipped inside the tarball. Installing on those platforms no
  longer needs a C++ toolchain, the CUPS headers or Python; every other platform
  keeps compiling from source, and
  `npm rebuild node-printing --build-from-source` forces a compile anywhere.
- `npm run prebuilds` (prebuildify with `--napi --strip`) and a CI matrix job
  that builds one prebuild per platform and hands the artifacts to the package
  job.
- `PrinterCapabilities`, `JobEvent`, `JobWatchOptions` and `JobWatchHandle`
  types in `index.d.ts`,
  plus README sections "Printer capabilities" and "Watching jobs".

### Changed

- `lib/binding.cjs` moves from a single candidate list to staged loading: it
  asks `node-gyp-build` first (which resolves `build/Release`, then the
  `prebuilds/<platform>-<arch>` directory) and falls back to its own candidates,
  and a file that fails to load no longer stops the search: the remaining ones
  are still tried. A local `npm run rebuild` still wins over a shipped prebuild,
  and the actionable errors are unchanged.
- `npm install` no longer runs `node-gyp rebuild` unconditionally: the new
  `lib/install.cjs` compiles only when no prebuild matches this platform.
- The spooler test checks the shape of the capabilities of the test queue and,
  for a queue with a PPD, that it lists A4 and long edge duplex, and it follows
  a real job with the watcher.

### Fixed

- `DeviceCapabilitiesW(DC_MEDIATYPES)` copies `DWORD` values, so the `WORD`
  buffer used to read them was overrun by half its size and `ntdll` reported
  heap corruption (0xc0000374) when the media types of a real driver were
  queried. Each call now gets a buffer with the element size that call writes.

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
