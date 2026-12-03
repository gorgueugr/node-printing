# node-printing

[![npm](https://img.shields.io/npm/v/node-printing.svg)](https://www.npmjs.com/package/node-printing)
[![CI](https://github.com/gorgueugr/node-printing/actions/workflows/ci.yml/badge.svg)](https://github.com/gorgueugr/node-printing/actions/workflows/ci.yml)

Native Node.js addon (N-API v8) to **manage printers and print jobs** from
JavaScript on **Windows, Linux and macOS**.

- **Windows**: Winspool / GDI (`EnumPrinters`, `GetPrinter`, `EnumJobs`,
  `SetJob`, `StartDocPrinter`, `DocumentProperties`).
- **Linux and macOS**: CUPS (`cupsGetDests`, `cupsCreateJob`, IPP `Get-Jobs`,
  `Cancel-Job`, `Hold-Job`, `Release-Job`, PPD defaults).

It is a complete rewrite of the original `node-printer` fork that lived in this
repository: the Windows backend was finished, the Linux/macOS backend was
written from scratch, the whole API was normalised so the same JavaScript code
works on every platform, and the package became usable as a real installable
module.

```js
const printing = require('node-printing');  // CommonJS
// import { getPrinters } from 'node-printing';  // ES modules

console.log(printing.getPrinters());

const jobId = printing.printDirect(Buffer.from('%!PS Hello'), 'office', 'hello.ps', 'POSTSCRIPT');
console.log('queued as', jobId);

printing.setJob('office', jobId, 'CANCEL');
```

---

## Table of contents

1. [Requirements and installation](#requirements-and-installation)
2. [Quick start](#quick-start)
3. [API reference](#api-reference)
4. [Data types](#data-types)
5. [Job commands and print formats per platform](#job-commands-and-print-formats-per-platform)
6. [Asynchronous printing](#asynchronous-printing)
7. [Watching jobs](#watching-jobs)
8. [Per job print options](#per-job-print-options)
9. [Printer capabilities](#printer-capabilities)
10. [Queue administration](#queue-administration)
11. [Errors](#errors)
12. [Testing](#testing)
13. [Architecture](#architecture)
14. [Migrating from the 1.x API](#migrating-from-the-1x-api)
15. [Limitations](#limitations)

---

## Requirements and installation

```bash
npm install node-printing
```

The package ships prebuilt addons for the common platforms, so a normal install
is a download: no compiler, no CUPS headers, no Python.

| Prebuild directory | Platform | Architecture |
| --- | --- | --- |
| `prebuilds/win32-x64` | Windows | x64 |
| `prebuilds/linux-x64` | Linux, glibc | x64 |
| `prebuilds/darwin-x64` | macOS | Intel |
| `prebuilds/darwin-arm64` | macOS | Apple silicon |

Everywhere else — Windows and Linux on ARM, Alpine and other musl
distributions, any architecture missing from that table — `npm install` compiles
the addon, and then the toolchain below is required:

| Platform | Build requirements |
| --- | --- |
| Linux | Node.js >= 18, python3, a C++17 compiler and the CUPS development headers: `sudo apt install libcups2-dev` (Debian/Ubuntu), `sudo dnf install cups-devel` (Fedora/RHEL), `apk add cups-dev` (Alpine). |
| macOS | Node.js >= 18 and the Xcode command line tools (`xcode-select --install`). CUPS and its headers ship with the system. |
| Windows | Node.js >= 18 and the Visual Studio Build Tools with the *Desktop development with C++* workload (`npm install --global windows-build-tools` is **not** needed on modern Node). |

The prebuilds are built against N-API v8, which is stable across Node versions:
one binary covers every supported release (>= 18). They are tied to the platform
and to its spooler, though — a Linux binary cannot be loaded on Windows — and
the Linux one is glibc, so it is ignored on musl. `lib/binding.cjs` looks for
`build/Release` first and for the prebuilds after it, so a local `npm run
rebuild` always wins, and a prebuild that fails to load falls through to the next
candidate instead of hiding a working build.

Compile instead of using the shipped binary (after changing the C++ sources, or
when the prebuild does not run on this machine):

```bash
npm rebuild node-printing --build-from-source
```

If the compile step is skipped (or you change the C++ sources), rebuild it:

```bash
npm run rebuild
```

`node-gyp` is the build tool; it is a devDependency of this package, so no global
installation is required. The prebuilds themselves are generated with
`npm run prebuilds` (prebuildify) and published inside the tarball, not committed
to git: they are large, they are produced per platform by CI, and a git checkout
is expected to have a toolchain.

### Windows, WSL and the Linux build

The addon talks to the spooler of the platform it was built for: Winspool on
Windows, CUPS on Linux and macOS. Two consequences are worth knowing:

- **Native addons are not portable.** A build made inside WSL is a Linux binary
  and Windows Node cannot load it (and the other way round). Rebuild where the
  code will run with `npm run rebuild`; `lib/binding.cjs` inspects the binary and
  tells you when it belongs to another operating system instead of failing with a
  loader error.
- **WSL sees no Windows printers.** Node inside WSL uses the Linux build, so it
  talks to CUPS, and the printers installed in Windows are not there: you get an
  empty list, and an error message saying exactly that when no CUPS server is
  running. To manage the Windows printers, run Node on Windows itself
  (PowerShell or cmd). Exposing them to WSL would mean running a CUPS server
  inside the distribution, which is outside this package.

## Quick start

```js
const printing = require('node-printing');

// 1. what is out there?
const printers = printing.getPrinters();
console.log(printers.map((p) => `${p.name} (${p.state})${p.isDefault ? ' [default]' : ''}`));

// 2. what is the default queue and how is it configured?
const defaultPrinter = printing.getDefaultPrinter();
if (defaultPrinter) {
  console.log(printing.getPrinterDevMode(defaultPrinter.name));
}

// 3. print
const jobId = printing.printDirect(
  Buffer.from('\x1b%-12345X@PJL ...', 'latin1'), // raw printer data
  defaultPrinter.name,
  'shipping-label',
  'RAW'
);

// 4. follow and control the job
console.log(printing.getJob(defaultPrinter.name, jobId));
for (const job of printing.getJobs(defaultPrinter.name)) {
  console.log(`#${job.id} ${job.state} ${job.user} ${job.name} ${job.size} bytes`);
}

printing.setJob(defaultPrinter.name, jobId, 'CANCEL');
```

ES modules work exactly the same:

```js
import { getPrinters, printFile } from 'node-printing';
```

## API reference

| Function | Description |
| --- | --- |
| `getPrinters()` | Every queue known to the spooler, as `PrinterInfo[]`. |
| `getDefaultPrinterName()` | Name of the default queue, `""` when none is configured. |
| `getDefaultPrinter()` | The default queue as a `PrinterInfo`, or `null`. |
| `getPrinter(printerName)` | One queue. `"queue/instance"` is accepted on CUPS. |
| `getPrinterDevMode(printerName)` | Default configuration: paper, orientation, duplex, colour, quality, tray, resolution. |
| `getPrinterCapabilities(printerName)` | What the queue can do: available paper sizes, media types, trays, duplex and colour modes, resolutions, page range support. |
| `getPrinterDriverOptions(printerName)` | Driver options as `{ keyword: { choice: selected } }`. Empty object for raw queues. |
| `getJobs([printerName][, includeCompleted])` | Jobs of one queue, or of every queue when the name is omitted. `includeCompleted` (default `false`) adds finished and cancelled jobs. |
| `getJob(printerName, jobId)` | One job. |
| `setJob(printerName, jobId, command)` | Controls a job (cancel, pause/hold, resume/release, restart, delete...). Returns `true` when the spooler accepted the command. |
| `cancelJob(printerName, jobId)` | Shorthand for `setJob(printerName, jobId, 'CANCEL')`. |
| `setQueueState(printerName, action)` | Controls a whole queue: `'PAUSE'`, `'RESUME'` or `'PURGE'`. Returns `true` when accepted. |
| `pauseQueue` / `resumeQueue` / `purgeQueue(printerName)` | Shorthands for the three queue actions. |
| `setDefaultPrinter(printerName)` | Makes the queue the default destination, verified before returning. |
| `getSupportedQueueActions()` | Queue actions honoured on this platform. |
| `getSupportedJobCommands()` | Commands accepted by `setJob` on this platform. |
| `getSupportedPrintFormats()` | Data types accepted by the print functions. |
| `printDirect(data, printerName[, docName][, type][, options])` | Sends a string, `Buffer` or `TypedArray`. Returns the spooler job id. |
| `printDirectAsync(data, printerName[, docName][, type][, options])` | Same, asynchronous: returns `Promise<number>`. |
| `printFile(filename, docName, printerName, type[, options])` | Sends a file without loading it into memory. Returns the job id. |
| `printFileAsync(filename, docName, printerName, type[, options])` | Same, asynchronous: returns `Promise<number>`. |
| `getSupportedPrintOptions()` | Per job options honoured on this platform. |
| `watchJobs([printerName], callback[, options])` | Watches the queues and calls back with `added`, `changed`, `removed` and `error` events. Returns a handle with `stop()`. |

Notes:

- `type` defaults to `'RAW'` when omitted; see the format table below.
- `printDirect`/`printFile` return the **real spooler job id** (the Winspool job
  id or the CUPS job id) and only return once the spooler has accepted the
  document. Use the asynchronous variants to keep the event loop free while a
  large document is spooled.

## Data types

### `PrinterInfo`

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Queue name. |
| `instance` | string \| null | CUPS instance, `null` when there is none. |
| `server` | string | Print server; empty for local queues. |
| `shareName` | string | Share name (Windows). |
| `portName` | string | Port or device name. |
| `driverName` | string | Driver name (Windows) or *make and model* (CUPS). |
| `location` | string | Physical location. |
| `comment` | string | Description of the queue. |
| `uri` | string | Device URI (CUPS) or a port based identifier (Windows). |
| `state` | `'idle' \| 'processing' \| 'stopped' \| 'unknown'` | Canonical queue state. |
| `isDefault` | boolean | Is the default queue. |
| `isShared` | boolean | Shared with other machines. |
| `isLocal` | boolean | Local queue (not on a remote server). |
| `acceptsJobs` | boolean | Currently accepting new jobs. |
| `status` | number | Raw platform status code (`PRINTER_STATUS_*` / IPP `printer-state`). |
| `statusArray` | string[] | Canonical status names, e.g. `['idle']`, `['PRINTING']`, `['PAPER-OUT']`. |
| `attributes` | number | Raw attributes bitmask (Windows `PRINTER_ATTRIBUTE_*` / CUPS `printer-type`). |
| `attributeArray` | string[] | Canonical attribute names, e.g. `['COLOR', 'DUPLEX']`. |
| `averagePPM` | number | Pages per minute, `0` when unknown. |
| `cJobs` | number | Jobs queued for this printer. |
| `defaultPriority` | number | Default job priority. |
| `startTime`, `untilTime` | number | Availability window (Windows). |
| `options` | object | Raw platform options: CUPS destination options. Empty on Windows, where driver data is only reachable as multi-valued records and is exposed through `getPrinterDriverOptions()` instead. |

### `JobInfo`

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | number | Spooler job id. |
| `name` | string | Document title. |
| `printerName` | string | Queue the job belongs to. |
| `user` | string | Submitting user. |
| `format` | string | `RAW`, `TEXT`, `PDF`... or the raw MIME type. |
| `state` | `'pending' \| 'processing' \| 'held' \| 'stopped' \| 'canceled' \| 'aborted' \| 'completed' \| 'unknown'` | Canonical state. |
| `status` | string | Human readable summary: `PRINTING`, `PAUSED`, `PRINTED`... |
| `statusArray` | string[] | Canonical reasons, e.g. `['PRINTING', 'PENDING']`. |
| `priority` | number | Job priority. |
| `size` | number | Document size in bytes. |
| `position` | number | 1 based position in the queue, `0` when unknown. |
| `totalPages`, `pagesPrinted` | number | Pages, `0` when unknown. |
| `submittedTime`, `completedTime`, `processingTime` | `Date \| null` | Timestamps, `null` when unknown. |

### `PrinterDevMode`

`deviceName`, `paperSize` (`'A4'`, `'LETTER'`...), `paperSizeCode`,
`mediaType`, `orientation` (`'PORTRAIT'`/`'LANDSCAPE'`), `duplex`
(`'SIMPLEX'`/`'VERTICAL'`/`'HORIZONTAL'`), `color`
(`'MONOCHROME'`/`'COLOR'`), `printQuality`
(`'DRAFT'`/`'LOW'`/`'MEDIUM'`/`'HIGH'`), `copies`, `collate`, `scale`,
`defaultSource`, `defaultSourceCode`, `resolutionX`, `resolutionY`.

Duplex follows the printing industry convention: `VERTICAL` is *long edge*
binding, `HORIZONTAL` is *short edge* binding.

### `PrinterCapabilities`

What the queue can do, as opposed to how it is configured:

| Field | Type | Meaning |
| --- | --- | --- |
| `paperSizes` | string[] | Canonical paper names (`'A4'`, `'LETTER'`...) or, for a size the maps do not know, the text of the driver. |
| `mediaTypes` | string[] | `'Plain'`, `'Glossy'`... |
| `inputSlots` | string[] | `'Auto'`, `'Tray 1'`, `'Manual'`... |
| `duplexModes` | string[] | Subset of `'SIMPLEX'`, `'VERTICAL'`, `'HORIZONTAL'`; always contains `'SIMPLEX'`. |
| `colorModes` | string[] | Subset of `'MONOCHROME'`, `'COLOR'`; always contains `'MONOCHROME'`. |
| `resolutions` | `Array<{x, y}>` | Supported resolutions in dpi. |
| `pageRanges` | boolean | `true` when a job can carry a page range (CUPS). |
| `raw` | `Record<string, string[]>` | What the platform reported, without normalisation. |

Every list is empty when the queue does not report that capability, so a UI can
build a drop-down from a non-empty list and fall back to something else
otherwise.

## Job commands and print formats per platform

`getSupportedJobCommands()` is the authoritative list for the machine you are
running on. The same names mean the same thing everywhere, aliases included:

| Command | Windows (Winspool) | Linux/macOS (CUPS) |
| --- | --- | --- |
| `CANCEL` | `JOB_CONTROL_CANCEL` | IPP `Cancel-Job` |
| `DELETE` | `JOB_CONTROL_DELETE` | `Cancel-Job` with `purge-job` |
| `PAUSE`, `HOLD` | `JOB_CONTROL_PAUSE` / `JOB_CONTROL_RETAIN` | IPP `Hold-Job` |
| `RESUME`, `RELEASE` | `JOB_CONTROL_RESUME` / `JOB_CONTROL_RELEASE` | IPP `Release-Job` |
| `RESTART` | `JOB_CONTROL_RESTART` | IPP `Restart-Job` |
| `SENT-TO-PRINTER`, `LAST-PAGE-EJECTED` | `JOB_CONTROL_SENT_TO_PRINTER`, `JOB_CONTROL_LAST_PAGE_EJECTED` | not supported |

CUPS has no separate *pause* and *hold* operation (nor *resume* and *release*),
so `PAUSE`/`HOLD` map to `Hold-Job` and `RESUME`/`RELEASE` to `Release-Job`.
Windows-only commands are reported by an error naming the supported ones.

| `type` | Windows | Linux/macOS |
| --- | --- | --- |
| `RAW` | passed to `StartDocPrinter` | `application/vnd.cups-raw` |
| `TEXT` | `"TEXT"` | `text/plain` |
| `PDF` | `"PDF"` | `application/pdf` |
| `POSTSCRIPT` | `"POSTSCRIPT"` | `application/postscript` |
| `XPS_PASS` | `"XPS_PASS"` | — |
| `JPEG` | — | `image/jpeg` |
| `PNG` | — | `image/png` |
| `COMMAND` | — | `application/vnd.cups-command` |
| `AUTO` | — | `application/octet-stream` |
| a MIME type, e.g. `application/pdf` | passed as-is | passed as-is |

Use `RAW` to send bytes straight to the device (ZPL, PCL, ESC/POS, PJL...), which
is what most label and POS printers need.

## Asynchronous printing

`printDirect` and `printFile` block the event loop while the spooler accepts the
document. For big payloads use the asynchronous variants, which run on the libuv
thread pool and return a promise:

```js
const jobId = await printing.printDirectAsync(bigBuffer, 'office', 'big-report.ps', 'POSTSCRIPT');
```

## Watching jobs

Polling `getJobs()` by hand means picking an interval and diffing the results
yourself. `watchJobs` does that for you: it lists the watched queues every
`intervalMs`, compares the jobs by id against the previous poll and reports what
happened.

```js
const handle = printing.watchJobs(
  'office', // a queue name; pass undefined to watch every queue
  (event) => {
    switch (event.type) {
      case 'added':
        console.log(`#${event.job.id} queued: ${event.job.name}`);
        break;
      case 'changed':
        console.log(`#${event.job.id} ${event.previous.state} -> ${event.job.state}`);
        break;
      case 'removed':
        console.log(`#${event.job.id} left the queue (last state ${event.job.state})`);
        break;
      case 'error':
        console.error('spooler error:', event.error.message);
        break;
    }
  },
  { intervalMs: 1000, includeCompleted: false } // both optional
);

// when the watch is no longer needed
handle.stop();
```

| Option | Default | Meaning |
| --- | --- | --- |
| `intervalMs` | `1000` | Poll interval in milliseconds, at least `100`. |
| `includeCompleted` | `false` | Also list completed jobs, so their last state change and their removal are reported. |

The events are:

| Event | When | `job` | `previous` |
| --- | --- | --- | --- |
| `added` | A job id appears in the listing. | The new job. | `null`. |
| `changed` | `state` or `status` of a known job differs. | The job now. | The job from the previous poll. |
| `removed` | A known job id is no longer listed. | Its last snapshot. | The same snapshot. |
| `error` | The spooler call failed. | — | — (`error` carries the `Error`, plus `fatal`). |

Semantics worth knowing:

- The first poll is a baseline: jobs already queued when the watch starts produce
  no `added` event, so the callback only sees what changes from then on.
- `changed` is driven by `state` and `status` only, not by progress counters. For
  page level progress read `job.pagesPrinted` and compare it yourself.
- The timer is **unref'ed**: a script whose only remaining work is a watch exits
  on its own instead of being kept alive by the interval. Call `handle.stop()`
  when the watch should end while the process keeps running; `stop()` is
  idempotent, so calling it twice is harmless.
- Spooler failures (a queue that disappeared, a stopped CUPS daemon) are reported
  as `{ type: 'error', error }` events; they are never thrown and never kill the
  process. The watch keeps polling and forgets the failure on the next successful
  poll, and after **five failures in a row** it stops itself and the last event
  carries `fatal: true`, so a dead spooler does not make it spin forever.
- Arguments are validated before anything starts: `printerName` must be a string
  or `undefined`, `callback` must be a function, `intervalMs` must be a number
  `>= 100` and `includeCompleted` a boolean. A bad argument throws a `TypeError`.

## Per job print options

`printDirect`, `printDirectAsync`, `printFile` and `printFileAsync` take an
optional last argument that overrides the queue configuration **for that job
only**. The queue keeps its own defaults, so two jobs can go out with different
paper or duplex settings at the same time.

```js
const jobId = printing.printFile('report.pdf', 'report', 'office', 'PDF', {
  copies: 2,
  duplex: 'VERTICAL',   // long edge binding
  paperSize: 'A4',
  mediaType: 'Plain',
  orientation: 'PORTRAIT',
  pageRange: '1-3,7',   // CUPS only
  collate: true,
});
```

| Option | Values | Notes |
| --- | --- | --- |
| `copies` | 1 - 9999 | Number of copies. |
| `duplex` | `'SIMPLEX'`, `'VERTICAL'`, `'HORIZONTAL'` | Aliases `'ONE-SIDED'`, `'LONG-EDGE'`, `'SHORT-EDGE'` are accepted. `VERTICAL` is long edge binding. |
| `paperSize` | `'A4'`, `'LETTER'`, `'A5'`... | Same vocabulary as `PrinterDevMode.paperSize`. |
| `mediaType` | `'Plain'`, `'Glossy'`, `'Transparency'`... | Same vocabulary as `PrinterDevMode.mediaType`. |
| `orientation` | `'PORTRAIT'`, `'LANDSCAPE'` | |
| `pageRange` | `'1-3,7'` | CUPS only; Winspool has no page range for a document. |
| `collate` | `true` / `false` | |
| `color` | `'COLOR'`, `'MONOCHROME'` | `GRAY`/`GREY`/`BW` accepted as aliases of `MONOCHROME`. |
| `numberUp` | `1`, `2`, `4`, `6`, `9`, `16` | Pages per sheet. CUPS only: Winspool has no page layout. |

The names are the ones `getPrinterDevMode()` reports, so a value read from the
queue can be passed straight back:

```js
const devMode = printing.getPrinterDevMode('office');
printing.printDirect(data, 'office', 'invoice', 'PDF', {
  paperSize: devMode.paperSize,
  duplex: devMode.duplex,
});
```

Everything is validated before a byte is spooled: an unknown key (`copy`
instead of `copies`), a value out of range, or an option the platform cannot
honour throws an error naming the field, instead of printing with the defaults
and no warning. `getSupportedPrintOptions()` returns what the running platform
accepts.

### How each platform applies them

**CUPS** sends them as IPP attributes (`copies`, `sides`, `media`,
`media-type`, `orientation-requested`, `page-ranges`,
`multiple-document-handling`, `print-color-mode`, `number-up`). CUPS validates
them against the PPD of the queue and refuses the job when the printer does not
support one of them, so a bad combination fails loudly instead of printing
something else.

**Windows** reads the DEVMODE of the queue, writes the requested fields into a
copy of it (`DM_COLOR` for `color`), lets the driver merge both, and passes the
result to `OpenPrinterW` through `PRINTER_DEFAULTS` — the structure Microsoft
documents as the device mode `StartDocPrinter` uses for the document. Nothing
global is touched: the queue defaults are the same after the call, and the job's
own DEVMODE (visible in `JOB_INFO_2.pDevMode`) carries the overrides only for
that job.

Two Winspool limits are worth knowing, and both are reported as errors rather
than ignored:

- **A `RAW` document ignores the DEVMODE.** Microsoft documents this, so
  `duplex`, `paperSize`, `mediaType`, `orientation`, `collate` and `color` are
  refused for `type: 'RAW'`; use a driver rendered type (`XPS_PASS` is the one
  most drivers accept) or change the queue defaults. `copies` does work for RAW:
  the stream is written once per copy.
- **The data type has to be one the driver knows.** Several drivers accept only
  `RAW` and `XPS_PASS` and answer `ERROR_INVALID_DATATYPE` (1804) for `TEXT` or
  `PDF`. `getSupportedPrintFormats()` lists the platform's formats, not the
  driver's.

### Printing PDFs

Whether a PDF can be printed at all depends on the platform, not on this
library, and the difference is worth knowing before building on it.

**Linux and macOS print PDFs.** CUPS ships its own filters (`pdftopdf`,
`pdftoraster`, `pdftops` with `cups-filters` and Ghostscript), so sending
`type: 'PDF'` is enough: cupsd converts the document to whatever the queue
needs. The same filters are what implement `numberUp`: `pdftopdf` rearranges the
pages into a grid before the driver sees them, so four pages asked with
`numberUp: 4` reach the device as one sheet. The end to end test checks exactly
that against the filter cupsd runs, not against a mock:

```
number-up=1: 4 pages -> 4 page(s)
number-up=2: 4 pages -> 2 page(s)
number-up=4: 4 pages -> 1 page(s)
```

**Windows does not.** Winspool has no PDF renderer and this library passes the
bytes through: whoever has to understand the file is the printer driver. In
practice no driver accepts the `PDF` data type — the Epson, PDF-printer and
Office drivers installed here all answer `ERROR_INVALID_DATATYPE` (1804) — so a
call with `type: 'PDF'` fails with the driver's message instead of silently
printing nothing. To print a PDF on Windows you need something that renders it:
send it to a queue whose driver accepts `PDF` (some PostScript drivers do), or
render it yourself and send the result as `RAW`.

The same split applies to the options:

| Option | CUPS | Windows |
| --- | --- | --- |
| `copies`, `duplex`, `paperSize`, `mediaType`, `orientation`, `collate` | yes | yes, except for `RAW` documents |
| `color` | `print-color-mode` | `DM_COLOR` in the job DEVMODE |
| `numberUp` | yes, by `pdftopdf` | **no**: Winspool has no page layout |
| `pageRange` | yes | **no**: no page range for a document |

Both unsupported cases fail with an error that names the option, so a caller
never believes four pages per sheet were applied when they were not.

## Printer capabilities

`getPrinterDevMode()` answers *how is this queue configured right now*.
`getPrinterCapabilities()` answers *what can it actually do*, so a UI can offer
drop-downs instead of guessing and a caller can check a value before sending a
job with it:

```js
const caps = printing.getPrinterCapabilities('office');
caps.paperSizes;   // ['A4', 'A5', 'LETTER', 'LEGAL']
caps.inputSlots;   // ['Auto', 'Tray 1', 'Tray 2', 'Manual']
caps.duplexModes;  // ['SIMPLEX', 'VERTICAL', 'HORIZONTAL']
caps.colorModes;   // ['MONOCHROME', 'COLOR']
caps.resolutions;  // [{ x: 600, y: 600 }, { x: 1200, y: 1200 }]
caps.pageRanges;   // true on CUPS, false on Windows
```

The values use the vocabulary of `PrinterDevMode` and `PrintOptions`, so a value
read from a capability can be passed straight back:

```js
const caps = printing.getPrinterCapabilities('office');
if (caps.duplexModes.includes('VERTICAL')) {
  printing.printDirect(data, 'office', 'report', 'PDF', { duplex: 'VERTICAL' });
}
```

| Capability | Windows (Winspool / GDI) | Linux & macOS (CUPS) |
| --- | --- | --- |
| `paperSizes` | `DeviceCapabilitiesW` with `DC_PAPERS`/`DC_PAPERNAMES`: the codes are mapped to the canonical names of the rest of the API, a size the maps do not know keeps the text of the driver | the `*PageSize` choices of the PPD, normalised (`A4`, `LETTER`...); a raw queue falls back to IPP `media-supported` |
| `mediaTypes` | `DC_MEDIATYPES`/`DC_MEDIATYPENAMES` | the `*MediaType` choices of the PPD; a raw queue falls back to IPP `media-type-supported` |
| `inputSlots` | `DC_BINS`/`DC_BINNAMES` | the `*InputSlot` choices of the PPD; a raw queue falls back to IPP `media-source-supported` |
| `duplexModes` | `DC_DUPLEX`: `1` reports duplex support. The flag carries no binding, so `VERTICAL` (long edge) and `HORIZONTAL` (short edge) are both listed | the `*Duplex` choices of the PPD (`DuplexNoTumble` → `VERTICAL`, `DuplexTumble` → `HORIZONTAL`); a raw queue falls back to `sides-supported` |
| `colorModes` | `DC_COLORDEVICE` | `*ColorDevice` plus the `ColorModel` choices; a raw queue falls back to `print-color-mode-supported` |
| `resolutions` | `DC_ENUMRESOLUTIONS` | the `*Resolution` choices of the PPD; a raw queue falls back to `printer-resolution-supported` |
| `pageRanges` | `false`: Winspool has no page range for a document | `true`: `page-ranges` is an IPP job attribute |
| `raw` | the strings of the driver (`paperNames`, `binNames`, `mediaTypeNames`) | the PPD option keywords, or the IPP attribute values for a raw queue |

Notes:

- **Empty lists are normal.** A capability the queue does not report arrives as
  an empty array, never as an error: only a missing queue or a dead spooler
  throws. Text-only queues (such as Microsoft Print to PDF) report paper sizes
  and resolutions but no trays and no media types.
- **`SIMPLEX` and `MONOCHROME` are always there**: every device can print one
  sided, and every device can print in grey. `VERTICAL`/`HORIZONTAL` and `COLOR`
  only appear when the queue reports them.
- **Windows cannot tell the two duplex bindings apart** (`DC_DUPLEX` is a single
  yes/no flag), so both are offered when the driver reports duplex support. CUPS
  reports the exact choices of the PPD.
- **A driver may answer only part of it.** Modern V4 "class" drivers (the
  Microsoft IPP class driver, for example) answer the paper and colour
  questions and often leave media types empty; older GDI drivers answer
  everything. The `raw` field always carries what the driver actually said.

## Queue administration

The jobs are not the only thing that can be controlled: a queue can be paused,
resumed, emptied or made the default destination.

```js
printing.pauseQueue('office');            // stops printing, jobs stay queued
printing.resumeQueue('office');           // lets it print again
printing.purgeQueue('office');            // deletes every queued job
printing.setDefaultPrinter('office');     // makes it the system default

printing.setQueueState('office', 'PAUSE'); // generic form
printing.getSupportedQueueActions();       // ['PAUSE', 'RESUME', 'PURGE']
```

| Function | Windows | Linux/macOS |
| --- | --- | --- |
| `pauseQueue`, `resumeQueue` | `SetPrinterW` with `PRINTER_CONTROL_PAUSE` / `RESUME` | IPP `Pause-Printer` / `Resume-Printer` |
| `purgeQueue` | `SetPrinterW` with `PRINTER_CONTROL_PURGE` | IPP `Purge-Jobs` |
| `setDefaultPrinter` | `SetDefaultPrinterW`: the default of the current Windows session | `CUPS-Set-Default` to `/admin/`, what `lpadmin -d` sends: the server default |

Notes:

- Both `setDefaultPrinter` implementations verify the result before returning,
  so a `true` means the system really reports that queue as the default.
- Administering a queue needs permission for it. On Windows the queue handle is
  opened with `PRINTER_ACCESS_ADMINISTER`; a queue whose ACL does not grant it
  (Microsoft Print to PDF on a standard account, for example) fails with
  `cannot administer "<queue>": Windows denied the access (...)`. On CUPS the
  request is authenticated, so it needs root or a user in the `lpadmin` group,
  and the error says so.
- `setDefaultPrinter` on CUPS changes the server default, which affects every
  user of that server, exactly like `lpadmin -d`. The per-user default of the
  command line tools (`~/.cups/lpoptions`) is a different thing.

## Errors

Every function throws an `Error` when the operation fails, carrying the message
of the spooler: for example `cannot create the print job on 'office': The printer
or class does not exist.` (CUPS) or `StartDocPrinter failed: code: 1801,
message: The printer name is invalid.` (Winspool). Argument problems throw a
`TypeError` instead. Nothing fails silently and nothing crashes the process.

Two parts of that text are stable and safe to match on, because the addon writes
them itself:

- an unknown queue always reads `printer not found: <queue name> (...)` on both
  platforms. The Win32 detail after it is formatted by the operating system, so
  it arrives in the language of the machine (`El nombre de la impresora no es
  válido`, `Der Druckername ist ungültig`...).
- the queue name is always quoted exactly as you passed it.

Everything else in a spooler message is server text and may change between
versions.

### No spooler, no default queue

`getDefaultPrinterName()` returns `""` and `getDefaultPrinter()` returns `null`
when the spooler is running and no default queue is configured. When there is no
spooler at all (no CUPS daemon, no Windows print service) they throw the same
actionable error `getPrinters()` throws, instead of pretending that no default
queue exists — the two situations need different fixes.

## Testing

```bash
npm test              # smoke test + spooler test
npm run test:smoke    # loads the addon, checks the API and argument validation
npm run test:spooler  # exercises the real queues of this machine
npm run test:e2e      # Linux: compiles and prints against a real CUPS in Docker
```

Both suites run on [`node:test`](https://nodejs.org/api/test.html), so they need
no test framework and no extra dependency:

- every check is a named test: a failure points at the check, not at a line of a
  script, and the rest of the suite still runs,
- the exit code comes from the runner, and the summary reports how many passed,
  failed and were skipped,
- tests that need a printer, a PPD queue or the permission to administer a queue
  report themselves as **skipped** with the reason, instead of failing or aborting
  the file,
- the spooler suite restores the machine in an `after` hook (queue resumed,
  default queue back, probe jobs deleted) even when an assertion fails halfway.

The runner output adapts to the terminal: readable `spec` output when you run it
by hand, TAP when it is not a TTY. `node --test --test-reporter=spec` forces the
readable one in CI logs.

- `test/smoke.cjs` needs **no** printer: it verifies that the addon loads, that
  both module systems expose the API and that bad arguments are rejected.
- `test/spooler.cjs` uses the queues of the machine, and can print for real:

  ```bash
  PRINTING_REQUIRE_SPOOLER=1 \
  PRINTING_TEST_PRINTER=my-queue \
  PRINTING_TEST_HELD_PRINTER=my-disabled-queue \
  PRINTING_TEST_BACKEND_FILE=/tmp/queue-output.prn \
  npm run test:spooler
  ```

  With `PRINTING_TEST_BACKEND_FILE` the test checks that the bytes written by the
  queue are **exactly** the bytes that were sent, through a `file:` backend.

### Full end to end test with a real CUPS (Linux)

`test/docker/e2e-cups.sh` compiles the addon, starts `cupsd`, creates three
virtual queues (a raw one, a disabled one for job control and one configured
with the test PPD), installs the small probe backend of
`test/docker/backend-probe.sh` — it writes the document it receives to the path
in the device URI — and runs the whole suite against them:

```bash
docker build -t node-printing-build test/docker
docker run --rm -v "$PWD":/work node-printing-build bash test/docker/e2e-cups.sh
```

GitHub Actions runs the smoke test on Linux, Windows and macOS, the spooler
suite on Windows and macOS, this end to end test on Linux, a matrix job that
builds the prebuilds for each platform, and a package job that checks the
tarball carries the sources, the prebuilds and nothing else (see
`.github/workflows/ci.yml`).

## Architecture

```
binding.gyp                       build description; one platform file per OS
src/PrinterManager.hpp            the platform interface (UTF-8, error strings)
src/node_printer.cpp              N-API layer, platform independent
src/win/WinPrinterManager.cpp     Windows backend  (Winspool, DEVMODE, Win32 errors)
src/posix/PosixPrinterManager.cpp Linux/macOS backend (CUPS, IPP, PPD)
lib/binding.cjs                   loads the compiled .node, explains build failures
lib/install.cjs                   install script: prebuild if it matches, else compile
lib/prebuilds.cjs                 which prebuilds/ files this process can load
lib/api.cjs                       public JS API
index.js / index.cjs / index.d.ts ESM, CommonJS and TypeScript entry points
```

`binding.gyp` compiles exactly one backend: `src/win/WinPrinterManager.cpp` on
Windows and `src/posix/PosixPrinterManager.cpp` elsewhere. Both implement the
same abstract `PrinterManager` class, so the N-API layer contains no platform
specific code. Strings cross the interface as UTF-8 and failures are reported as
error strings instead of exceptions.

## Migrating from the 1.x API

The 1.x API only worked on Windows and returned partially filled objects. The
2.0 API is compatible in spirit but not field by field:

- `getPrinter()` and `getJobs()` return richer objects: `state`,
  `attributeArray`, `options`, job `state`/`format`/`size`/timestamps.
- Linux and macOS actually work: listing, printing, jobs and job control.
- `setJob()` is exported on both platforms (it was commented out before), and
  `getSupportedJobCommands()` now reflects the real platform.
- `printDirect(data, printerName, docName, type)` and
  `printFile(filename, docName, printerName, type)` keep their argument order.
- New: `getJobs()`, `printFile()`, `getPrinterDriverOptions()`,
  `printDirectAsync()`, `printFileAsync()`, `cancelJob()`, `getDefaultPrinter()`.
- `getDefaultPrinterName()` returns `""` (not an exception) when no default queue
  is configured; `getDefaultPrinter()` returns `null`.

## Limitations

- CUPS *instances* (`queue/instance`) are resolved when reading a queue but the
  print path always targets the queue itself.
- CUPS job privacy: with a stock CUPS configuration `job-name` and
  `job-originating-user-name` are only returned to the owner of the job
  (`JobPrivateAccess default` / `JobPrivateValues default`), so `job.name` and
  `job.user` come back empty for other clients. Set `JobPrivateValues none` in
  `cupsd.conf` if every client has to see them. This is server behaviour, not a
  limitation of this package: CUPS hides those values from `lpstat` too.
- macOS is built and runs the smoke and spooler suites in CI; the printing
  paths were developed against Linux CUPS, so a print job on a physical macOS
  queue is still unproven. PPD defaults come from the same API on both.
- `position` and `totalPages` are Windows-only concepts in practice: CUPS does
  not always report them, so they can stay `0`.
- On Windows `processingTime` is never reported by the spooler (always `null`),
  and `completedTime` is derived from the job's `Time` field, which the spooler
  only fills for printed or complete jobs; `printerState`/`jobState` fall back to
  `unknown` for status bits outside the documented groups, while the raw names
  still appear in `statusArray`.
- A machine without any configured queue is not an error: `getPrinters()`
  returns `[]` and `getDefaultPrinter()` returns `null`.
- `getJobs()` without a queue name asks every queue in turn (the IPP `Get-Jobs`
  operation requires a `printer-uri`), so on a server with many queues it is one
  request per queue; a queue that disappears meanwhile is skipped.
- `getPrinterDriverOptions()` is fed by different sources: on CUPS the defaults
  and the available choices come from the PPD, while Windows returns the raw
  `PrinterDriverData` records of the queue, where every stored value is reported
  as `true` because Winspool has no *selected choice* concept. Several drivers
  (WSD queues among them) store nothing there and the result is `{}`; for paper,
  duplex, colour and quality use `getPrinterDevMode()`, which is filled from the
  DEVMODE on Windows and from the PPD on CUPS.
- Prebuilt binaries cover Windows x64, Linux x64 (glibc) and macOS on Intel and
  Apple silicon. Windows and Linux on ARM, plus musl distributions such as
  Alpine, compile on install and therefore need a toolchain on the target
  machine.

## License

ISC. See [LICENSE](LICENSE).
