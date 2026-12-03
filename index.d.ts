/**
 * Type definitions for node-printing (package "printing").
 */

/** Queue action accepted by setQueueState. */
export type QueueAction = 'PAUSE' | 'RESUME' | 'PURGE' | (string & {});

/**
 * Document data type accepted by printDirect/printFile.
 */
export type PrintFormat =
  | 'RAW'
  | 'TEXT'
  | 'PDF'
  | 'POSTSCRIPT'
  | 'JPEG'
  | 'PNG'
  | 'COMMAND'
  | 'AUTO'
  | (string & {}); // a raw MIME type such as "application/pdf"

/** Job command accepted by setJob (availability depends on the platform). */
export type JobCommand =
  | 'CANCEL'
  | 'DELETE'
  | 'PAUSE'
  | 'RESUME'
  | 'RESTART'
  | 'HOLD'
  | 'RELEASE'
  | 'RETAIN'
  | 'SENT-TO-PRINTER'
  | 'LAST-PAGE-EJECTED'
  | (string & {});

export type PrinterState = 'idle' | 'processing' | 'stopped' | 'unknown';

export type JobState =
  | 'pending'
  | 'processing'
  | 'held'
  | 'stopped'
  | 'canceled'
  | 'aborted'
  | 'completed'
  | 'unknown';

export interface PrinterInfo {
  name: string;
  /** CUPS instance name, null when the queue has no instance. */
  instance: string | null;
  /** Print server, empty for local queues. */
  server: string;
  shareName: string;
  portName: string;
  /** Driver name (Windows) or "make and model" (CUPS). */
  driverName: string;
  location: string;
  /** Queue description (CUPS printer-info). */
  comment: string;
  /** Device URI on CUPS, port based identifier on Windows. */
  uri: string;
  state: PrinterState;
  isDefault: boolean;
  isShared: boolean;
  isLocal: boolean;
  acceptsJobs: boolean;
  /** Raw platform status code (PRINTER_STATUS_* on Windows, IPP on CUPS). */
  status: number;
  /** Canonical status names, e.g. ["idle"], ["PRINTING"], ["PAPER-OUT"]. */
  statusArray: string[];
  /** Raw attributes bitmask (Windows printer-type / PRINTER_ATTRIBUTE_*). */
  attributes: number;
  /** Canonical attribute names, e.g. ["COLOR", "DUPLEX"]. */
  attributeArray: string[];
  /** Pages per minute, 0 when unknown. */
  averagePPM: number;
  /** Jobs currently queued for this printer. */
  cJobs: number;
  defaultPriority: number;
  startTime: number;
  untilTime: number;
  /** Raw platform options: CUPS destination options or Windows printer data. */
  options: Record<string, string>;
}

export interface JobInfo {
  id: number;
  /** Document title. */
  name: string;
  printerName: string;
  user: string;
  /** Short format name (RAW, PDF...) or the raw MIME type. */
  format: string;
  state: JobState;
  /** Human readable summary: PRINTING, PAUSED, PRINTED... */
  status: string;
  /** Canonical status reasons, e.g. ["PRINTING", "PENDING"]. */
  statusArray: string[];
  priority: number;
  /** Document size in bytes. */
  size: number;
  /** 1 based position in the queue, 0 when unknown. */
  position: number;
  totalPages: number;
  pagesPrinted: number;
  submittedTime: Date | null;
  completedTime: Date | null;
  processingTime: Date | null;
}

export interface PrinterDevMode {
  deviceName: string;
  /** "A4", "LETTER", "A3"... empty when unknown. */
  paperSize: string;
  /** Raw platform paper code (DMPAPER_* on Windows, 0 on CUPS). */
  paperSizeCode: number;
  mediaType: string;
  orientation: 'PORTRAIT' | 'LANDSCAPE';
  duplex: 'SIMPLEX' | 'VERTICAL' | 'HORIZONTAL';
  color: 'MONOCHROME' | 'COLOR';
  printQuality: 'DRAFT' | 'LOW' | 'MEDIUM' | 'HIGH';
  copies: number;
  collate: boolean;
  scale: number;
  /** "Auto", "Tray 1", "Manual"... empty when unknown. */
  defaultSource: string;
  defaultSourceCode: number;
  /** Dots per inch, 0 when unknown. */
  resolutionX: number;
  resolutionY: number;
}

/**
 * What a queue can do, as opposed to how it is currently configured
 * (`PrinterDevMode`). Arrays are empty when the queue does not report that
 * capability, so a UI can offer a drop-down from a non-empty array and fall
 * back to something else when it is empty.
 */
export interface PrinterCapabilities {
  /** Canonical paper names ("A4", "LETTER"...) or the text of the driver. */
  paperSizes: string[];
  /** "Plain", "Glossy"... */
  mediaTypes: string[];
  /** "Auto", "Tray 1", "Manual"... */
  inputSlots: string[];
  /**
   * Subset of the `PrinterDevMode.duplex` vocabulary. Always contains
   * "SIMPLEX"; "VERTICAL" and "HORIZONTAL" only when the queue reports duplex.
   */
  duplexModes: Array<'SIMPLEX' | 'VERTICAL' | 'HORIZONTAL' | (string & {})>;
  /** Always contains "MONOCHROME"; "COLOR" when the queue reports colour. */
  colorModes: Array<'MONOCHROME' | 'COLOR' | (string & {})>;
  /** Supported resolutions in dots per inch, empty when unknown. */
  resolutions: Array<{ x: number; y: number }>;
  /** True when page ranges can be set per job (CUPS; false on Windows). */
  pageRanges: boolean;
  /**
   * What the platform reported, without normalisation: PPD option keywords on
   * CUPS, IPP attribute values for raw queues, the driver strings on Windows.
   */
  raw: Record<string, string[]>;
}

/**
 * Driver options: { optionKeyword: { choice: isSelected } }.
 *
 * CUPS fills this from the PPD, so exactly one choice per keyword is selected.
 * Windows exposes the queue's raw `PrinterDriverData` records, which carry no
 * selection flag: every stored value is reported as `true`, and drivers that
 * store nothing there (WSD queues, for example) yield an empty object. Use
 * `PrinterDevMode` for paper, duplex, colour and quality on Windows.
 */
export type PrinterDriverOptions = Record<string, Record<string, boolean>>;

/**
 * Per job overrides of the queue configuration.
 *
 * The vocabulary is the one `PrinterDevMode` reports, so a value read from the
 * queue can be passed straight back. Anything left out keeps the queue default.
 *
 * Platform notes:
 * - `pageRange` exists only on CUPS; Windows has no page range at spooler level
 *   and refuses it with an error instead of silently printing every page.
 * - On Windows a `RAW` document ignores the DEVMODE (Microsoft documents this),
 *   so `duplex`, `paperSize`, `mediaType`, `orientation` and `collate` are
 *   refused for RAW; `copies` is honoured by sending the stream that many times.
 *   Driver rendered types (`PDF`, `TEXT`, `XPS_PASS`) accept every option.
 */
export interface PrintOptions {
  /** Number of copies, 1 - 9999. Omit for the queue default. */
  copies?: number;
  duplex?: 'SIMPLEX' | 'VERTICAL' | 'HORIZONTAL' | 'ONE-SIDED' | 'LONG-EDGE' | 'SHORT-EDGE';
  /** Paper name as reported by `PrinterDevMode.paperSize`, e.g. "A4". */
  paperSize?: string;
  mediaType?: string;
  orientation?: 'PORTRAIT' | 'LANDSCAPE';
  /** CUPS only: pages and ranges, e.g. "1-3,7". */
  pageRange?: string;
  collate?: boolean;
  /**
   * Colour mode. On CUPS it travels as `print-color-mode` (and reaches the
   * driver as `ColorModel`); on Windows it is `DM_COLOR` in the job DEVMODE.
   * `GRAY`/`GREY`/`BW` are accepted as aliases of `MONOCHROME`.
   */
  color?: 'COLOR' | 'MONOCHROME' | 'GRAY' | 'GREY' | 'BW';
  /**
   * Pages per sheet. Implemented by CUPS' own `pdftopdf` filter, which
   * rearranges the pages before the driver sees them, so it works for any queue
   * that goes through a filter chain.
   *
   * Not available on Windows: Winspool has no page layout at all, so the call
   * fails with an error naming `numberUp` instead of printing one page per sheet
   * and pretending it worked.
   */
  numberUp?: 1 | 2 | 4 | 6 | 9 | 16;
}

/** Every print queue of the system. */
export function getPrinters(): PrinterInfo[];

/** Name of the default queue, empty string when none is configured. */
export function getDefaultPrinterName(): string;

/** The default queue as an object, or null when there is no default queue. */
export function getDefaultPrinter(): PrinterInfo | null;

/** One queue by name ("queue/instance" also accepted on CUPS). */
export function getPrinter(printerName: string): PrinterInfo;

/** Default configuration of a queue. */
export function getPrinterDevMode(printerName: string): PrinterDevMode;

/** What a queue can do: the available values, not the current defaults. */
export function getPrinterCapabilities(printerName: string): PrinterCapabilities;

/**
 * Driver options of a queue. Empty object for queues without driver options
 * (for example CUPS raw queues).
 */
export function getPrinterDriverOptions(printerName: string): PrinterDriverOptions;

/** Jobs of one queue, or of every queue when printerName is omitted. */
export function getJobs(printerName?: string, includeCompleted?: boolean): JobInfo[];

/** One job by id. */
export function getJob(printerName: string, jobId: number): JobInfo;

/** Controls a job. Returns true when the spooler accepted the command. */
export function setJob(printerName: string, jobId: number, command: JobCommand): boolean;

/** Cancels a job (shorthand for setJob(printerName, jobId, 'CANCEL')). */
export function cancelJob(printerName: string, jobId: number): boolean;

/** Queue actions accepted by setQueueState on this platform. */
export function getSupportedQueueActions(): string[];

/** Controls a whole queue: PAUSE, RESUME or PURGE. */
export function setQueueState(printerName: string, action: QueueAction): boolean;

/** Stops a queue: jobs stay queued and nothing is printed. */
export function pauseQueue(printerName: string): boolean;

/** Lets a paused queue print again. */
export function resumeQueue(printerName: string): boolean;

/** Deletes every job of the queue. */
export function purgeQueue(printerName: string): boolean;

/**
 * Makes the queue the default destination: the user session default on Windows
 * (SetDefaultPrinterW) and the server default on CUPS (CUPS-Set-Default, which
 * is what `lpadmin -d` sends).
 */
export function setDefaultPrinter(printerName: string): boolean;

/** Commands accepted by setJob on this platform. */
export function getSupportedJobCommands(): string[];

/** Data types accepted by the print functions on this platform. */
export function getSupportedPrintFormats(): string[];

/** Print options honoured by the print functions on this platform. */
export function getSupportedPrintOptions(): string[];

/**
 * Sends a string or a Buffer to a queue and waits for the spooler.
 * `options` overrides the queue configuration for this job only.
 */
export function printDirect(
  data: string | Buffer | Uint8Array,
  printerName: string,
  docName?: string,
  type?: PrintFormat,
  options?: PrintOptions
): number;

/** Same as printDirect but asynchronous: resolves with the spooler job id. */
export function printDirectAsync(
  data: string | Buffer | Uint8Array,
  printerName: string,
  docName?: string,
  type?: PrintFormat,
  options?: PrintOptions
): Promise<number>;

/** Sends a file to a queue. */
export function printFile(
  filename: string,
  docName: string,
  printerName: string,
  type: PrintFormat,
  options?: PrintOptions
): number;

/** Same as printFile but asynchronous: resolves with the spooler job id. */
export function printFileAsync(
  filename: string,
  docName: string,
  printerName: string,
  type: PrintFormat,
  options?: PrintOptions
): Promise<number>;

/**
 * Event delivered to the `watchJobs` callback.
 *
 * `added` carries `previous: null`; `changed` and `removed` carry the last
 * snapshot of the job in `previous` (for `removed`, `job` is that same
 * snapshot, so a consumer never has to read `previous` to know the job).
 * An `error` event carries the spooler error instead: the watch keeps polling
 * unless `fatal` is true, which happens after five failures in a row and means
 * the watch stopped itself.
 */
export type JobEvent =
  | { type: 'added'; job: JobInfo; previous: null }
  | { type: 'changed'; job: JobInfo; previous: JobInfo }
  | { type: 'removed'; job: JobInfo; previous: JobInfo }
  | { type: 'error'; error: Error; fatal: boolean };

/** Options of `watchJobs`. */
export interface JobWatchOptions {
  /** Poll interval in milliseconds, at least 100. Defaults to 1000. */
  intervalMs?: number;
  /** Also list completed jobs. Defaults to false. */
  includeCompleted?: boolean;
}

/**
 * Handle of a running watch. Call `stop()` to end it; the call is idempotent.
 * The underlying timer is unref'ed, so it does not keep the process alive.
 */
export interface JobWatchHandle {
  stop(): void;
}

/**
 * Watches jobs without polling by hand: lists the queues every `intervalMs`
 * and reports `added`, `changed` (state or status differs) and `removed` jobs.
 * Jobs already queued when the watch starts are the baseline and produce no
 * events.
 */
export function watchJobs(
  printerName: string | undefined,
  callback: (event: JobEvent) => void,
  options?: JobWatchOptions
): JobWatchHandle;

declare const printing: {
  getPrinters: typeof getPrinters;
  getDefaultPrinterName: typeof getDefaultPrinterName;
  getDefaultPrinter: typeof getDefaultPrinter;
  getPrinter: typeof getPrinter;
  getPrinterDevMode: typeof getPrinterDevMode;
  getPrinterCapabilities: typeof getPrinterCapabilities;
  getPrinterDriverOptions: typeof getPrinterDriverOptions;
  getJobs: typeof getJobs;
  getJob: typeof getJob;
  setJob: typeof setJob;
  cancelJob: typeof cancelJob;
  setQueueState: typeof setQueueState;
  pauseQueue: typeof pauseQueue;
  resumeQueue: typeof resumeQueue;
  purgeQueue: typeof purgeQueue;
  setDefaultPrinter: typeof setDefaultPrinter;
  getSupportedJobCommands: typeof getSupportedJobCommands;
  getSupportedQueueActions: typeof getSupportedQueueActions;
  getSupportedPrintFormats: typeof getSupportedPrintFormats;
  getSupportedPrintOptions: typeof getSupportedPrintOptions;
  watchJobs: typeof watchJobs;
  printDirect: typeof printDirect;
  printDirectAsync: typeof printDirectAsync;
  printFile: typeof printFile;
  printFileAsync: typeof printFileAsync;
};

export default printing;
