'use strict';

/**
 * Public JavaScript API of node-printing.
 *
 * Every function is a thin wrapper over the native module: the native layer
 * throws an Error (with the message coming from the spooler) when something
 * fails, and returns real spooler data when it works. Two conveniences are
 * added here because they are awkward in native code: getDefaultPrinter() and
 * job control shorthands.
 */

const binding = require('./binding.cjs');

/**
 * All print queues of the system.
 * @returns {Array<object>} one object per queue (see README for the fields)
 */
function getPrinters() {
  return binding.getPrinters();
}

/**
 * Name of the default queue.
 * @returns {string} empty string when no default printer is configured
 */
function getDefaultPrinterName() {
  return binding.getDefaultPrinterName();
}

/**
 * One queue by name.
 * @param {string} printerName
 * @returns {object}
 */
function getPrinter(printerName) {
  return binding.getPrinter(printerName);
}

/**
 * The default queue as an object, or null when there is no default queue.
 * @returns {object|null}
 */
function getDefaultPrinter() {
  const name = binding.getDefaultPrinterName();
  if (!name) {
    return null;
  }
  return binding.getPrinter(name);
}

/**
 * Default configuration of a queue: paper size, orientation, duplex, colour,
 * quality, tray, resolution...
 * @param {string} printerName
 * @returns {object}
 */
function getPrinterDevMode(printerName) {
  return binding.getPrinterDevMode(printerName);
}

/**
 * What a queue can do — the available values, not the current defaults:
 * paper sizes, media types, input slots, duplex modes, colour modes and
 * resolutions. Every list is empty when the queue does not report it.
 * @param {string} printerName
 * @returns {object} see PrinterCapabilities in index.d.ts
 */
function getPrinterCapabilities(printerName) {
  return binding.getPrinterCapabilities(printerName);
}

/**
 * Driver options of a queue as { option: { choice: selected } }.
 * Empty object for queues without driver options (for example raw queues).
 * @param {string} printerName
 * @returns {object}
 */
function getPrinterDriverOptions(printerName) {
  return binding.getPrinterDriverOptions(printerName);
}

/**
 * Jobs of one queue, or of every queue when printerName is omitted.
 * @param {string} [printerName]
 * @param {boolean} [includeCompleted=false]
 * @returns {Array<object>}
 */
function getJobs(printerName, includeCompleted) {
  if (typeof printerName === 'boolean' && includeCompleted === undefined) {
    return binding.getJobs(printerName);
  }
  return binding.getJobs(printerName, includeCompleted);
}

/**
 * One job by id.
 * @param {string} printerName
 * @param {number} jobId
 * @returns {object}
 */
function getJob(printerName, jobId) {
  return binding.getJob(printerName, jobId);
}

/**
 * Controls a job.
 * @param {string} printerName
 * @param {number} jobId
 * @param {string} command CANCEL, DELETE, PAUSE, RESUME, RESTART, HOLD, RELEASE...
 * @returns {boolean} true when the spooler accepted the command
 */
function setJob(printerName, jobId, command) {
  return binding.setJob(printerName, jobId, command);
}

/**
 * Cancels a job (shorthand for setJob(printerName, jobId, 'CANCEL')).
 * @returns {boolean}
 */
function cancelJob(printerName, jobId) {
  return binding.setJob(printerName, jobId, 'CANCEL');
}

/** Commands accepted by setJob on this platform. */
function getSupportedJobCommands() {
  return binding.getSupportedJobCommands();
}

/**
 * Controls a whole queue.
 * @param {string} printerName
 * @param {string} action PAUSE, RESUME or PURGE (delete every queued job)
 * @returns {boolean} true when the spooler accepted the action
 */
function setQueueState(printerName, action) {
  return binding.setQueueState(printerName, action);
}

/** Stops a queue from printing (jobs stay queued). @returns {boolean} */
function pauseQueue(printerName) {
  return binding.setQueueState(printerName, 'PAUSE');
}

/** Lets a paused queue print again. @returns {boolean} */
function resumeQueue(printerName) {
  return binding.setQueueState(printerName, 'RESUME');
}

/** Deletes every job of the queue. @returns {boolean} */
function purgeQueue(printerName) {
  return binding.setQueueState(printerName, 'PURGE');
}

/** Queue actions accepted by setQueueState on this platform. */
function getSupportedQueueActions() {
  return binding.getSupportedQueueActions();
}

/**
 * Makes the queue the default destination.
 *
 * On Windows this is the default of the current user session, which is what
 * SetDefaultPrinter changes; on CUPS the server default, as `lpadmin -d` does.
 * @param {string} printerName
 * @returns {boolean} true when the system accepted it
 */
function setDefaultPrinter(printerName) {
  return binding.setDefaultPrinter(printerName);
}

/** Data types accepted by the print functions on this platform. */
function getSupportedPrintFormats() {
  return binding.getSupportedPrintFormats();
}

/**
 * Sends a string or a Buffer to a queue and waits for the spooler.
 * @param {string|Buffer|Uint8Array} data raw document bytes
 * @param {string} printerName
 * @param {string} [docName] document title shown in the queue
 * @param {string} type RAW, TEXT, PDF, POSTSCRIPT, JPEG, PNG, COMMAND, AUTO or a MIME type
 * @param {object} [options] per job overrides, see PrintOptions in index.d.ts
 * @returns {number} spooler job id
 */
function printDirect(data, printerName, docName, type, options) {
  return binding.printDirect(data, printerName, docName, type, options);
}

/**
 * Same as printDirect but asynchronous, so the event loop keeps running while
 * a big document is spooled.
 * @returns {Promise<number>} resolves with the spooler job id
 */
function printDirectAsync(data, printerName, docName, type, options) {
  return binding.printDirectAsync(data, printerName, docName, type, options);
}

/**
 * Sends a file to a queue.
 * @param {string} filename path of the file to print
 * @param {string} docName document title shown in the queue
 * @param {string} printerName
 * @param {string} type data type (see printDirect)
 * @param {object} [options] per job overrides, see PrintOptions in index.d.ts
 * @returns {number} spooler job id
 */
function printFile(filename, docName, printerName, type, options) {
  return binding.printFile(filename, docName, printerName, type, options);
}

/**
 * Same as printFile but asynchronous.
 * @returns {Promise<number>} resolves with the spooler job id
 */
function printFileAsync(filename, docName, printerName, type, options) {
  return binding.printFileAsync(filename, docName, printerName, type, options);
}

/** Print options honoured by printDirect/printFile on this platform. */
function getSupportedPrintOptions() {
  return binding.getSupportedPrintOptions();
}

/** Consecutive polls `watchJobs` tolerates before it stops itself. */
const MAX_CONSECUTIVE_WATCH_ERRORS = 5;

/** Key of a job in the watch snapshot: job ids are per queue, not global. */
function jobKey(job) {
  return String(job.printerName) + '\u0000' + String(job.id);
}

/** Snapshot of the watched queues, keyed by queue and job id. */
function snapshotJobs(printerName, includeCompleted) {
  const jobs = binding.getJobs(printerName, includeCompleted);
  const snapshot = new Map();
  for (const job of jobs) {
    snapshot.set(jobKey(job), job);
  }
  return snapshot;
}

/**
 * Watches print jobs without polling by hand.
 *
 * The first call takes a snapshot, then every tick lists the same queues and
 * diffs by job id: jobs that appeared are reported as `added`, jobs whose
 * `state` or `status` changed as `changed`, and jobs that left the listing as
 * `removed`. Jobs that were already queued when the watch started are part of
 * the initial snapshot, so they produce no event.
 *
 * The timer is unref'ed: a script whose only pending work is a watch exits on
 * its own instead of being kept alive by the interval.
 *
 * @param {string} [printerName] queue to watch, every queue when omitted
 * @param {(event: object) => void} callback receives added/changed/removed and error events
 * @param {object} [options]
 * @param {number} [options.intervalMs=1000] poll interval in milliseconds, at least 100
 * @param {boolean} [options.includeCompleted=false] also report completed jobs
 * @returns {{stop: () => void}} handle whose stop() ends the watch; calling it again is a no-op
 */
function watchJobs(printerName, callback, options) {
  if (printerName !== undefined && typeof printerName !== 'string') {
    throw new TypeError('watchJobs: printerName must be a string or undefined');
  }
  if (typeof callback !== 'function') {
    throw new TypeError('watchJobs: callback must be a function');
  }
  if (options === undefined || options === null) {
    options = {};
  } else if (typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('watchJobs: options must be an object');
  }

  const intervalMs = options.intervalMs === undefined ? 1000 : options.intervalMs;
  if (typeof intervalMs !== 'number' || !Number.isFinite(intervalMs) || intervalMs < 100) {
    throw new TypeError('watchJobs: options.intervalMs must be a number >= 100');
  }
  const includeCompleted =
    options.includeCompleted === undefined ? false : options.includeCompleted;
  if (typeof includeCompleted !== 'boolean') {
    throw new TypeError('watchJobs: options.includeCompleted must be a boolean');
  }

  let stopped = false;
  let consecutiveErrors = 0;
  let previous = null;
  let timer = null;

  function stop() {
    if (stopped) {
      return;
    }
    stopped = true;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  // A spooler failure is reported, counted and (after too many in a row) fatal;
  // it never escapes as an exception, so a vanished queue cannot kill a process.
  function reportFailure(error) {
    consecutiveErrors++;
    const fatal = consecutiveErrors >= MAX_CONSECUTIVE_WATCH_ERRORS;
    if (fatal) {
      stop();
    }
    callback({ type: 'error', error, fatal });
  }

  function poll() {
    if (stopped) {
      return;
    }

    let current;
    try {
      current = snapshotJobs(printerName, includeCompleted);
    } catch (error) {
      reportFailure(error);
      return;
    }
    consecutiveErrors = 0;

    if (previous === null) {
      previous = current;
      return;
    }

    for (const [key, job] of current) {
      const before = previous.get(key);
      if (before === undefined) {
        callback({ type: 'added', job, previous: null });
      } else if (before.state !== job.state || before.status !== job.status) {
        callback({ type: 'changed', job, previous: before });
      }
    }
    for (const [key, job] of previous) {
      if (!current.has(key)) {
        // `job` is the last snapshot of the job, so both fields carry one.
        callback({ type: 'removed', job, previous: job });
      }
    }
    previous = current;
  }

  // Baseline now, so the events describe changes from this moment on. A failure
  // here is reported asynchronously, once the caller has its handle.
  try {
    previous = snapshotJobs(printerName, includeCompleted);
  } catch (error) {
    setImmediate(() => {
      if (!stopped) {
        reportFailure(error);
      }
    });
  }

  timer = setInterval(poll, intervalMs);
  // Do not keep the event loop alive just to watch: callers get a process that
  // can exit when they have nothing else to do (documented in the README).
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return { stop };
}

module.exports = {
  getPrinters,
  getDefaultPrinterName,
  getDefaultPrinter,
  getPrinter,
  getPrinterDevMode,
  getPrinterCapabilities,
  getPrinterDriverOptions,
  getJobs,
  getJob,
  setJob,
  cancelJob,
  setQueueState,
  pauseQueue,
  resumeQueue,
  purgeQueue,
  setDefaultPrinter,
  getSupportedJobCommands,
  getSupportedQueueActions,
  getSupportedPrintFormats,
  getSupportedPrintOptions,
  watchJobs,
  printDirect,
  printDirectAsync,
  printFile,
  printFileAsync,
};
