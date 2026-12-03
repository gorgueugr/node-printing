'use strict';

/**
 * Spooler test: exercises the real printers of the machine.
 *
 * Without a working spooler the file reports itself as skipped and exits 0, so it
 * can run on any machine. Set these environment variables to make it strict and
 * to test the printing and job control paths end to end:
 *
 *   PRINTING_REQUIRE_SPOOLER=1     fail (instead of skip) when there is no spooler
 *   PRINTING_TEST_PRINTER=name     queue used for the print tests
 *   PRINTING_TEST_HELD_PRINTER=name  disabled queue, so jobs stay pending
 *   PRINTING_TEST_BACKEND_FILE=path  file written by the queue, to verify bytes
 *   PRINTING_TEST_PPD_PRINTER=name   queue with a PPD, used for the default
 *                                    configuration and driver option checks
 *   PRINTING_TEST_VERIFY_JOB_METADATA=1  also assert the job title and user.
 *                                    CUPS hides them from everybody but the job
 *                                    owner unless JobPrivateValues is set to
 *                                    none, so this is off by default.
 *
 * Built on node:test. The three things that buys over the hand-written runner:
 * a failure is reported by the name of the check instead of as a truncated story,
 * one broken check no longer hides the ones after it, and the `after` hook below
 * puts the machine back the way it was (queue resumed, default queue restored,
 * probe jobs deleted) even when an assertion fails halfway.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test, describe, before, after } = require('node:test');

const printing = require('../index.cjs');

/**
 * Prints data attached to a test.
 *
 * `t.diagnostic()` only exists from Node 18.17: on an older 18.x the suite still
 * has to run, so the message falls back to stdout.
 */
function diag(t, message) {
  if (typeof t.diagnostic === 'function') {
    t.diagnostic(message);
  } else {
    console.log('  ~ ' + message);
  }
}


const requireSpooler = process.env.PRINTING_REQUIRE_SPOOLER === '1';
const testPrinter = process.env.PRINTING_TEST_PRINTER || '';
const heldPrinter = process.env.PRINTING_TEST_HELD_PRINTER || '';
const backendFile = process.env.PRINTING_TEST_BACKEND_FILE || '';
const ppdPrinter = process.env.PRINTING_TEST_PPD_PRINTER || '';
// A queue whose backend reports what the device received, used for the PDF and
// layout checks. Only the container sets it: on a real machine there is no way to
// read the document that reached the device.
const renderPrinter = process.env.PRINTING_TEST_RENDER_PRINTER || '';
const renderLog = process.env.PRINTING_TEST_RENDER_LOG || '';
const verifyJobMetadata = process.env.PRINTING_TEST_VERIFY_JOB_METADATA === '1';

/** What the suite has to undo when it ends, whatever happened in between. */
const state = {
  printers: [],
  originalDefault: '',
  pausedQueue: '',
  probeJobs: [],
};

/** The document every byte-for-byte check in this file looks for. */
const payload = Buffer.from('node-printing e2e ' + Date.now() + '\n', 'utf8');

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Polls `predicate` until it returns something truthy, or fails the test. */
async function waitFor(description, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await predicate();
    if (result) {
      return result;
    }
    if (Date.now() > deadline) {
      throw new Error('timeout waiting for: ' + description);
    }
    await sleep(250);
  }
}

function readBackendFile() {
  try {
    return fs.readFileSync(backendFile);
  } catch (error) {
    return Buffer.alloc(0);
  }
}

function readBackendLog() {
  try {
    return fs.readFileSync(backendFile + '.options', 'utf8');
  } catch (error) {
    return '';
  }
}

/** The record the render backend wrote next to its destination. */
function readRenderLog() {
  try {
    return fs.readFileSync(renderLog + '.options', 'utf8');
  } catch (error) {
    return '';
  }
}

/** Number of times `needle` appears in `haystack`. */
function countOccurrences(haystack, needle) {
  let count = 0;
  let offset = haystack.indexOf(needle);
  while (offset !== -1) {
    count++;
    offset = haystack.indexOf(needle, offset + needle.length);
  }
  return count;
}

/**
 * Skips the current test unless `condition` holds, and says why.
 *
 * node:test has a static `skip` option, but the permission to administer a queue
 * is only known once the suite has tried it, so those tests decide at run time.
 */
function needs(condition, reason, t) {
  if (condition) {
    return true;
  }
  t.skip(reason);
  return false;
}

// The spooler is probed once, before any test is registered: a machine without one
// must produce a clean skip (or a clear failure) instead of a wall of errors.
let spoolerError = null;
try {
  state.printers = printing.getPrinters();
} catch (error) {
  spoolerError = error;
}

if (spoolerError) {
  if (requireSpooler) {
    test('a usable spooler is required for this environment', () => {
      throw spoolerError;
    });
  } else {
    test('spooler test (' + process.platform + '-' + process.arch + ')', { skip: 'no usable spooler: ' + spoolerError.message }, () => {});
  }
} else {
  describe('spooler test (' + process.platform + '-' + process.arch + ')', () => {
    before(() => {
      state.originalDefault = printing.getDefaultPrinterName();
    });

    after(() => {
      // Restoring is best effort but unconditional: a failed assertion half way
      // through must not leave a paused queue or a moved default behind.
      if (state.pausedQueue) {
        try {
          printing.resumeQueue(state.pausedQueue);
        } catch (error) {
          console.error('could not resume ' + state.pausedQueue + ': ' + error.message);
        }
      }
      if (state.originalDefault) {
        try {
          if (printing.getDefaultPrinterName() !== state.originalDefault) {
            printing.setDefaultPrinter(state.originalDefault);
          }
        } catch (error) {
          console.error('could not restore the default queue: ' + error.message);
        }
      }
      for (const probe of state.probeJobs) {
        try {
          printing.setJob(probe.queue, probe.id, 'DELETE');
        } catch (error) {
          // Already gone, or the driver finished it: both are fine here.
        }
      }
    });

    /* -------------------------------------------------------------- */
    /* listing                                                        */
    /* -------------------------------------------------------------- */

    describe('listing', () => {
      test('getPrinters() returns an array', (t) => {
        assert.ok(Array.isArray(state.printers));
        diag(t, state.printers.length + ' queue(s) found');
      });

      test('every queue has a valid shape', (t) => {
        // A machine with no configured queue is not an error (the README says so),
        // and the macOS runner has CUPS running with an empty queue list.
        if (!needs(state.printers.length > 0, 'this machine has no configured queue', t)) {
          return;
        }
        for (const printer of state.printers) {
          assert.equal(typeof printer.name, 'string');
          assert.ok(printer.name.length > 0, 'every queue must have a name');
          assert.ok(
            ['idle', 'processing', 'stopped', 'unknown'].includes(printer.state),
            'unexpected state for ' + printer.name + ': ' + printer.state
          );
          assert.ok(Array.isArray(printer.statusArray));
          assert.equal(typeof printer.isDefault, 'boolean');
          assert.equal(typeof printer.acceptsJobs, 'boolean');
        }
      });

      test('getDefaultPrinterName() returns a string', () => {
        assert.equal(typeof printing.getDefaultPrinterName(), 'string');
      });

      test('a machine with no configured queue is not an error', (t) => {
        // The documented contract: no queue means an empty list, and no default
        // queue means "" (or null from getDefaultPrinter()), never a throw.
        if (!needs(state.printers.length === 0, 'this machine has a configured queue', t)) {
          return;
        }
        assert.deepEqual(state.printers, []);
        assert.equal(printing.getDefaultPrinterName(), '');
        assert.equal(printing.getDefaultPrinter(), null);
      });

      test('getPrinter(default) returns that queue', () => {
        const defaultName = printing.getDefaultPrinterName();
        if (!defaultName) {
          return; // no default configured: nothing to compare
        }
        assert.equal(printing.getPrinter(defaultName).name, defaultName);
      });

      test('unknown queues are reported as errors', () => {
        // The prefix is stable on both backends (Win32 errors are localized, so the
        // addon writes "printer not found: <name>" itself).
        assert.throws(
          () => printing.getPrinter('node-printing-does-not-exist'),
          /printer not found: node-printing-does-not-exist/
        );
      });
    });

    /* -------------------------------------------------------------- */
    /* one queue in detail                                            */
    /* -------------------------------------------------------------- */

    describe('a queue in detail', () => {
      test('getPrinter() reports the queue', (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        const printer = printing.getPrinter(testPrinter);
        assert.equal(printer.name, testPrinter);
        assert.equal(typeof printer.uri, 'string');
        assert.equal(typeof printer.options, 'object');
        // The invariant, not a fixed queue: isDefault agrees with the default lookup.
        assert.equal(printer.isDefault, printing.getDefaultPrinterName() === testPrinter);
      });

      test('getPrinterDevMode() returns a documented configuration', (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        let devMode;
        try {
          devMode = printing.getPrinterDevMode(testPrinter);
        } catch (error) {
          // A queue whose driver exposes no DEVMODE is not a failure of the library.
          if (requireSpooler) {
            throw error;
          }
          diag(t, 'getPrinterDevMode unavailable: ' + error.message);
          return;
        }
        diag(t, JSON.stringify(devMode));
        assert.equal(typeof devMode, 'object');
        // Every queue reports a colour mode; which one depends on its driver.
        assert.ok(
          ['MONOCHROME', 'COLOR'].includes(devMode.color),
          'unexpected colour mode: ' + devMode.color
        );
        assert.ok(
          ['SIMPLEX', 'VERTICAL', 'HORIZONTAL'].includes(devMode.duplex),
          'unexpected duplex mode: ' + devMode.duplex
        );
      });

      test('getPrinterDriverOptions() returns an object', (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        assert.equal(typeof printing.getPrinterDriverOptions(testPrinter), 'object');
      });
    });

    /* -------------------------------------------------------------- */
    /* printer capabilities                                           */
    /* -------------------------------------------------------------- */

    describe('printer capabilities', () => {
      let capabilities = null;

      before(() => {
        if (testPrinter) {
          capabilities = printing.getPrinterCapabilities(testPrinter);
        }
      });

      test('getPrinterCapabilities() returns the documented shape', (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        diag(t, JSON.stringify(capabilities));
        assert.equal(typeof capabilities, 'object');
        // The shape is the contract: every field present, every list an array of
        // strings (empty when the queue does not report that capability).
        for (const field of ['paperSizes', 'mediaTypes', 'inputSlots', 'duplexModes', 'colorModes']) {
          assert.ok(
            Array.isArray(capabilities[field]),
            field + ' must be an array'
          );
          assert.ok(
            capabilities[field].every((value) => typeof value === 'string' && value.length > 0),
            field + ' must only hold non-empty strings'
          );
        }
        assert.ok(Array.isArray(capabilities.resolutions), 'resolutions must be an array');
        assert.ok(
          capabilities.resolutions.every(
            (entry) => Number.isInteger(entry.x) && Number.isInteger(entry.y) && entry.x > 0
          ),
          'resolutions must be {x,y} pairs with positive integers'
        );
        assert.equal(typeof capabilities.pageRanges, 'boolean');
        assert.equal(typeof capabilities.raw, 'object');
        assert.notEqual(capabilities.raw, null);
      });

      test('the capabilities only use the documented vocabulary', (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        // One sided printing and grey are things every device can do.
        assert.ok(capabilities.duplexModes.includes('SIMPLEX'));
        assert.ok(capabilities.colorModes.includes('MONOCHROME'));
        assert.ok(
          capabilities.duplexModes.every((mode) =>
            ['SIMPLEX', 'VERTICAL', 'HORIZONTAL'].includes(mode)
          ),
          'unexpected duplex mode in ' + JSON.stringify(capabilities.duplexModes)
        );
        assert.ok(
          capabilities.colorModes.every((mode) => ['MONOCHROME', 'COLOR'].includes(mode)),
          'unexpected colour mode in ' + JSON.stringify(capabilities.colorModes)
        );
        if (capabilities.mediaTypes.length > 0) {
          diag(t, 'media types: ' + capabilities.mediaTypes.join(', '));
        }
        if (capabilities.inputSlots.length > 0) {
          diag(t, 'input slots: ' + capabilities.inputSlots.join(', '));
        }
      });
    });

    /* -------------------------------------------------------------- */
    /* a queue configured with a PPD                                  */
    /* -------------------------------------------------------------- */

    describe('a queue configured with a PPD', () => {
      // The end to end script configures this queue through lpadmin: PageSize A4,
      // Duplex long edge and cupsPrintQuality High, so every default comes from it.
      const reason = 'no PRINTING_TEST_PPD_PRINTER set';

      test('the PPD defaults are reported', (t) => {
        if (!needs(ppdPrinter !== '', reason, t)) {
          return;
        }
        const devMode = printing.getPrinterDevMode(ppdPrinter);
        diag(t, JSON.stringify(devMode));
        assert.equal(devMode.paperSize, 'A4');
        assert.equal(devMode.duplex, 'VERTICAL');
        assert.equal(devMode.color, 'MONOCHROME');
        assert.equal(devMode.printQuality, 'HIGH');
        assert.equal(devMode.defaultSource, 'Auto');
        assert.equal(devMode.mediaType, 'Plain');
        assert.equal(devMode.resolutionX, 600);
        assert.equal(devMode.deviceName, ppdPrinter);
      });

      test('the marked PPD choices are the configured ones', (t) => {
        if (!needs(ppdPrinter !== '', reason, t)) {
          return;
        }
        const options = printing.getPrinterDriverOptions(ppdPrinter);
        assert.ok(Object.keys(options).length > 0, 'no driver option listed');
        assert.ok(options.PageSize && options.PageSize.A4 === true, 'PageSize A4 must be marked');
        assert.equal(options.PageSize.Letter, false, 'PageSize Letter must not be marked');
        assert.ok(options.Duplex && options.Duplex.DuplexNoTumble === true);
        assert.equal(options.Duplex.None, false);
        assert.ok(options.cupsPrintQuality && options.cupsPrintQuality.High === true);
        assert.equal(options.cupsPrintQuality.Normal, false);
      });

      test('the PPD capabilities are read from the page description file', (t) => {
        if (!needs(ppdPrinter !== '', reason, t)) {
          return;
        }
        const capabilities = printing.getPrinterCapabilities(ppdPrinter);
        diag(t, JSON.stringify(capabilities));
        assert.ok(capabilities.paperSizes.includes('A4'), 'A4 must be listed');
        assert.ok(
          ['A5', 'LETTER', 'LEGAL'].every((size) => capabilities.paperSizes.includes(size)),
          'the other page sizes must be listed: ' + capabilities.paperSizes.join(', ')
        );
        assert.ok(capabilities.duplexModes.includes('VERTICAL'));
        assert.ok(capabilities.duplexModes.includes('HORIZONTAL'));
        assert.ok(capabilities.inputSlots.includes('Tray 1'));
        assert.ok(capabilities.mediaTypes.includes('Glossy'));
        assert.ok(
          capabilities.resolutions.some((entry) => entry.x === 600 && entry.y === 600),
          '600dpi must be listed'
        );
        assert.ok(capabilities.colorModes.includes('COLOR'));
        assert.equal(capabilities.pageRanges, true);
        assert.ok(Array.isArray(capabilities.raw.PageSize));
        assert.ok(capabilities.raw.PageSize.includes('A4'));
        assert.ok(capabilities.raw.Duplex.includes('DuplexNoTumble'));
      });
    });

    /* -------------------------------------------------------------- */
    /* printing                                                       */
    /* -------------------------------------------------------------- */

    describe('printing', () => {
      let jobId = 0;

      test('printDirect() returns a job id', (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        jobId = printing.printDirect(payload, testPrinter, 'node-printing raw probe', 'RAW');
        state.probeJobs.push({ queue: testPrinter, id: jobId });
        diag(t, 'job id ' + jobId);
        assert.ok(Number.isInteger(jobId) && jobId > 0);
      });

      test('the job shows up in getJobs() with the documented fields', async (t) => {
        if (!needs(testPrinter !== '' && jobId > 0, 'no job was queued', t)) {
          return;
        }
        const job = await waitFor('the job shows up in getJobs()', () => {
          return printing.getJobs(testPrinter, true).find((entry) => entry.id === jobId) || false;
        });

        if (verifyJobMetadata) {
          assert.equal(job.name, 'node-printing raw probe');
          assert.ok(job.user.length > 0, 'the submitting user must be reported');
        } else if (job.name === '') {
          console.log(
            '  note CUPS hides job-name/job-originating-user-name from non owners ' +
              '(JobPrivateValues), so the title is empty here'
          );
        } else {
          assert.equal(job.name, 'node-printing raw probe');
        }
        assert.equal(job.printerName, testPrinter);
        assert.ok(job.format === 'RAW' || job.format.length > 0);
        assert.ok(job.size >= payload.length, 'the job size must cover the payload');
        assert.equal(typeof job.state, 'string');
      });

      test('getJob() returns the same job', (t) => {
        if (!needs(testPrinter !== '' && jobId > 0, 'no job was queued', t)) {
          return;
        }
        assert.equal(printing.getJob(testPrinter, jobId).id, jobId);
      });

      test('getJobs() without a queue lists the jobs of every queue', (t) => {
        if (!needs(testPrinter !== '' && jobId > 0, 'no job was queued', t)) {
          return;
        }
        const allJobs = printing.getJobs(true);
        assert.ok(Array.isArray(allJobs));
        assert.ok(allJobs.some((entry) => entry.id === jobId), 'the job must be listed');
      });

      test('unknown job ids are reported as errors', (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        assert.throws(
          () => printing.getJob(testPrinter, 987654321),
          /not[- ]found|no such|unknown|does not exist/i
        );
      });

      test('the queue wrote exactly the bytes that were sent', async (t) => {
        if (!needs(backendFile !== '', 'no PRINTING_TEST_BACKEND_FILE set', t)) {
          return;
        }
        const written = await waitFor('the queue wrote the document to ' + backendFile, () => {
          const content = readBackendFile();
          return content.indexOf(payload) !== -1 ? content : false;
        });
        assert.ok(written.indexOf(payload) !== -1, 'the payload must reach the device');
        assert.equal(countOccurrences(written, payload), 1, 'the document must be written once');
      });

      test('printFile() accepts the fixture as a job', (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        const fixture = path.join(__dirname, 'fixtures', 'hello.txt');
        // TEXT is the natural type for a text file, but drivers are free to accept
        // only RAW and XPS_PASS (Microsoft Print to PDF does), so the fixture is
        // retried as RAW instead of turning a driver limit into a library failure.
        let fileType = 'TEXT';
        let fileJobId;
        try {
          fileJobId = printing.printFile(fixture, 'node-printing file probe', testPrinter, fileType);
        } catch (error) {
          fileType = 'RAW';
          diag(t, 
            'the driver refused TEXT (' + error.message.split('\n')[0] + '), using RAW'
          );
          fileJobId = printing.printFile(fixture, 'node-printing file probe', testPrinter, fileType);
        }
        state.probeJobs.push({ queue: testPrinter, id: fileJobId });
        assert.ok(Number.isInteger(fileJobId) && fileJobId > 0, 'printFile(' + fileType + ')');
      });

      test('the file document reached the queue byte for byte', async (t) => {
        if (!needs(backendFile !== '', 'no PRINTING_TEST_BACKEND_FILE set', t)) {
          return;
        }
        const fixtureBytes = fs.readFileSync(path.join(__dirname, 'fixtures', 'hello.txt'));
        const written = await waitFor('the file document reached the queue', () => {
          const content = readBackendFile();
          return content.indexOf(fixtureBytes) !== -1 ? content : false;
        });
        assert.ok(written.indexOf(fixtureBytes) !== -1);
      });

      test('printDirectAsync() resolves with a job id', async (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        const asyncJobId = await printing.printDirectAsync(
          Buffer.from('async probe\n'),
          testPrinter,
          'node-printing async probe',
          'RAW'
        );
        state.probeJobs.push({ queue: testPrinter, id: asyncJobId });
        assert.ok(Number.isInteger(asyncJobId) && asyncJobId > 0);
      });

      test('missing files are reported as errors', (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        assert.throws(
          () => printing.printFile('/definitely/not/a/file', 'doc', testPrinter, 'TEXT'),
          /cannot read|no such|not[- ]found|does not exist|failed/i
        );
      });
    });

    /* -------------------------------------------------------------- */
    /* per job print options                                          */
    /* -------------------------------------------------------------- */

    describe('per job print options', () => {
      // The CUPS backend receives the resolved attributes as "key=value" pairs and
      // the copy count as its fourth argument, so the queue output is the proof
      // that the options travelled from the library through IPP to the device.
      const reason = 'no PRINTING_TEST_BACKEND_FILE set, or no pageRange support';

      test('the full option set reaches the queue', async (t) => {
        const supported = printing.getSupportedPrintOptions();
        if (
          !needs(
            backendFile !== '' && testPrinter !== '' && supported.includes('pageRange'),
            reason,
            t
          )
        ) {
          return;
        }
        assert.ok(supported.includes('copies') && supported.includes('duplex'));

        const marker = 'options-probe-' + Date.now();
        const optionsJob = printing.printDirect(
          Buffer.from(marker + '\n'),
          testPrinter,
          marker,
          'RAW',
          {
            copies: 2,
            duplex: 'HORIZONTAL',
            paperSize: 'A5',
            mediaType: 'Plain',
            orientation: 'LANDSCAPE',
            pageRange: '1-2',
            collate: true,
          }
        );
        state.probeJobs.push({ queue: testPrinter, id: optionsJob });
        assert.ok(Number.isInteger(optionsJob) && optionsJob > 0, 'the job must be accepted');

        const record = await waitFor('the queue ran with the requested attributes', () => {
          const text = readBackendLog();
          const at = text.indexOf('document-name-supplied=' + marker);
          if (at === -1) {
            return false;
          }
          const start = text.lastIndexOf('--- job ---', at);
          if (start === -1) {
            return false;
          }
          const next = text.indexOf('--- job ---', at + 1);
          return text.slice(start, next === -1 ? undefined : next);
        });

        diag(t, record.split('\n').slice(0, 3).join(' | '));
        assert.match(record, /^arg_copies=2$/m);
        assert.match(record, /sides=two-sided-short-edge/);
        assert.match(record, /media=A5/);
        assert.match(record, /media-type=Plain/);
        assert.match(record, /orientation-requested=4/);
        assert.match(record, /page-ranges=1-2/);
        assert.match(record, /multiple-document-handling=separate-documents-collated-copies/);
      });

      test('a job without options inherits none of them', async (t) => {
        const supported = printing.getSupportedPrintOptions();
        if (
          !needs(
            backendFile !== '' && testPrinter !== '' && supported.includes('pageRange'),
            reason,
            t
          )
        ) {
          return;
        }

        const marker = 'options-plain-' + Date.now();
        const plainJob = printing.printDirect(Buffer.from(marker + '\n'), testPrinter, marker, 'RAW');
        state.probeJobs.push({ queue: testPrinter, id: plainJob });

        const record = await waitFor('the plain job ran without attributes', () => {
          const text = readBackendLog();
          const at = text.indexOf('document-name-supplied=' + marker);
          if (at === -1) {
            return false;
          }
          const start = text.lastIndexOf('--- job ---', at);
          return start === -1 ? false : text.slice(start, at + 80);
        });

        assert.doesNotMatch(record, /sides=/);
        assert.match(record, /^arg_copies=1$/m);
      });
    });

    /* -------------------------------------------------------------- */
    /* PDF documents                                                  */
    /* -------------------------------------------------------------- */

    describe('a PDF document', () => {
      // Two things are checked here and they are different:
      //
      //  - the library sends the document as application/pdf and the options
      //    reach the queue (print-color-mode, number-up), which is what the
      //    library owns and what a caller can rely on;
      //  - the device receives a *rendered* document, not the PDF bytes, which
      //    proves the filtered path works at all. The layout itself (4 pages on
      //    one sheet) is CUPS' pdftopdf, and the e2e script checks that against
      //    the filter directly, because the chain a queue uses is its own
      //    business and not every PPD ends in PDF.
      const reason = 'no PRINTING_TEST_RENDER_PRINTER set';

      const fixture = () => fs.readFileSync(path.join(__dirname, 'fixtures', 'pages-4.pdf'));

      test('the fixture is a four page PDF', (t) => {
        const bytes = fixture();
        assert.ok(bytes.subarray(0, 5).toString('latin1').startsWith('%PDF'), 'must be a PDF');
        assert.match(bytes.toString('latin1'), /\/Count 4/);
        diag(t, bytes.length + ' bytes');
      });

      test('printDirect() accepts a PDF and the queue renders it', async (t) => {
        if (!needs(renderPrinter !== '' && renderLog !== '', reason, t)) {
          return;
        }
        const marker = 'pdf-probe-' + Date.now();
        const jobId = printing.printDirect(fixture(), renderPrinter, marker, 'PDF', {
          color: 'MONOCHROME',
          numberUp: 4,
        });
        state.probeJobs.push({ queue: renderPrinter, id: jobId });
        assert.ok(Number.isInteger(jobId) && jobId > 0, 'the PDF must be accepted');

        const block = await waitFor('the queue ran the PDF job', () => {
          const text = readRenderLog();
          const at = text.indexOf('document-name-supplied=' + marker);
          if (at === -1) {
            return false;
          }
          const start = text.lastIndexOf('--- job ---', at);
          const next = text.indexOf('--- job ---', at + 1);
          return text.slice(start, next === -1 ? undefined : next);
        });

        diag(t, block.split('\n').filter((line) => line).slice(1, 4).join(' | '));

        // The options the caller asked for, resolved by cupsd for this job.
        assert.match(block, /print-color-mode=monochrome/, 'the colour mode must reach the queue');
        assert.match(block, /number-up=4/, 'the pages per sheet must reach the queue');

        // The document went through a filter chain (stdin), so what the device
        // gets is the rendered result, not the PDF that was sent.
        assert.match(block, /^document=stdin$/m, 'a filtered job arrives on stdin');
        const format = /^format=(\w+)$/m.exec(block);
        assert.ok(format, 'the backend must report the format it received');
        assert.notEqual(format[1], 'pdf', 'the device must not receive the source PDF');
        const bytes = Number(/^bytes=(\d+)$/m.exec(block)[1]);
        assert.ok(bytes > fixture().length, 'a rendered document is bigger than the PDF');
      });

      test('a PDF job keeps the queue defaults when no option is given', async (t) => {
        if (!needs(renderPrinter !== '' && renderLog !== '', reason, t)) {
          return;
        }
        const marker = 'pdf-plain-' + Date.now();
        const jobId = printing.printDirect(fixture(), renderPrinter, marker, 'PDF');
        state.probeJobs.push({ queue: renderPrinter, id: jobId });

        const block = await waitFor('the plain PDF job ran', () => {
          const text = readRenderLog();
          const at = text.indexOf('document-name-supplied=' + marker);
          if (at === -1) {
            return false;
          }
          const start = text.lastIndexOf('--- job ---', at);
          const next = text.indexOf('--- job ---', at + 1);
          return text.slice(start, next === -1 ? undefined : next);
        });
        assert.doesNotMatch(block, /number-up=/, 'no layout must be requested');
      });
    });

    /* -------------------------------------------------------------- */
    /* job control                                                    */
    /* -------------------------------------------------------------- */

    describe('job control', () => {
      const reason = 'no PRINTING_TEST_HELD_PRINTER set';
      let heldJobId = 0;

      test('a job can be queued on a disabled queue', (t) => {
        if (!needs(heldPrinter !== '', reason, t)) {
          return;
        }
        heldJobId = printing.printDirect(Buffer.from('held probe\n'), heldPrinter, 'held probe', 'RAW');
        state.probeJobs.push({ queue: heldPrinter, id: heldJobId });
        assert.ok(heldJobId > 0);
      });

      test('the held job is visible', (t) => {
        if (!needs(heldPrinter !== '' && heldJobId > 0, reason, t)) {
          return;
        }
        const held = printing.getJobs(heldPrinter, true).find((entry) => entry.id === heldJobId);
        assert.notEqual(held, undefined, 'the job must be listed');
        diag(t, 'held job state: ' + held.state);
      });

      test('setJob() accepts HOLD, RELEASE and CANCEL', (t) => {
        if (!needs(heldPrinter !== '' && heldJobId > 0, reason, t)) {
          return;
        }
        assert.equal(printing.setJob(heldPrinter, heldJobId, 'HOLD'), true);
        assert.equal(printing.setJob(heldPrinter, heldJobId, 'RELEASE'), true);
        assert.equal(printing.cancelJob(heldPrinter, heldJobId), true);
      });

      test('the cancelled job is no longer active', async (t) => {
        if (!needs(heldPrinter !== '' && heldJobId > 0, reason, t)) {
          return;
        }
        await waitFor('the cancelled job is no longer active', () => {
          return printing.getJobs(heldPrinter, false).find((entry) => entry.id === heldJobId) === undefined;
        });
      });

      test('unknown job commands are reported as errors', (t) => {
        if (!needs(heldPrinter !== '' && heldJobId > 0, reason, t)) {
          return;
        }
        assert.throws(
          () => printing.setJob(heldPrinter, heldJobId, 'NOT-A-COMMAND'),
          /unsupported job command "NOT-A-COMMAND"; supported commands are /i
        );
      });
    });

    /* -------------------------------------------------------------- */
    /* watching jobs                                                  */
    /* -------------------------------------------------------------- */

    describe('watching jobs', () => {
      // A watch can only report a job that stays in the listing between two polls,
      // so this block runs against a paused queue: the job is queued and held there
      // instead of being rendered before the first poll. Pausing is an
      // administrative operation, and the same permission refusal that skips the
      // administration block below skips this one too.
      let canWatch = true;
      let watchReason = '';
      const events = [];
      let handle = null;
      let watchJobId = 0;

      before(() => {
        if (!testPrinter) {
          canWatch = false;
          watchReason = 'no PRINTING_TEST_PRINTER set';
          return;
        }
        try {
          printing.pauseQueue(testPrinter);
          state.pausedQueue = testPrinter;
        } catch (error) {
          if (!/cannot administer|queue administration requires/.test(error.message)) {
            throw error;
          }
          canWatch = false;
          watchReason = 'cannot pause the queue: ' + error.message;
        }
      });

      after(() => {
        if (handle) {
          handle.stop();
        }
        if (state.pausedQueue === testPrinter) {
          try {
            printing.resumeQueue(testPrinter);
            state.pausedQueue = '';
          } catch (error) {
            // The top level after() reports it.
          }
        }
      });

      test('watchJobs() returns a handle with a stop() method', (t) => {
        if (!needs(canWatch, watchReason, t)) {
          return;
        }
        handle = printing.watchJobs(testPrinter, (event) => events.push(event), {
          intervalMs: 100,
        });
        assert.equal(typeof handle.stop, 'function');
      });

      test('a job queued while watching is reported as added', async (t) => {
        if (!needs(canWatch, watchReason, t)) {
          return;
        }
        watchJobId = printing.printDirect(
          Buffer.from('watch probe\n'),
          testPrinter,
          'node-printing watch probe',
          'RAW'
        );
        state.probeJobs.push({ queue: testPrinter, id: watchJobId });
        assert.ok(Number.isInteger(watchJobId) && watchJobId > 0);

        const added = await waitFor(
          'the watch reports the new job as added',
          () => events.find((event) => event.type === 'added' && event.job.id === watchJobId) || false,
          8000
        );
        assert.equal(added.job.printerName, testPrinter);
        assert.equal(added.previous, null, 'an added job carries no previous snapshot');
      });

      test('cancelling the job is reported as removed or as a terminal state', async (t) => {
        if (!needs(canWatch && watchJobId > 0, watchReason || 'no job was queued', t)) {
          return;
        }
        // Winspool reports the cancellation by dropping the job from the listing,
        // while a queue that keeps its history may report a terminal state first:
        // both are accepted. The watcher polls with includeCompleted=false, so its
        // own listing decides — CUPS keeps cancelled jobs in the history for ever,
        // which is why asking getJobs(name, true) here would never agree.
        printing.cancelJob(testPrinter, watchJobId);
        const gone = await waitFor(
          'the watch reports the cancelled job',
          () =>
            events.find(
              (entry) =>
                entry.job.id === watchJobId &&
                (entry.type === 'removed' ||
                  (entry.type === 'changed' &&
                    ['canceled', 'aborted', 'completed'].includes(entry.job.state)))
            ) || false,
          8000
        );
        if (gone.type === 'removed') {
          assert.equal(gone.previous.id, watchJobId);
        } else {
          assert.notEqual(gone.previous, null, 'a state change carries the previous snapshot');
        }
      });

      test('the watch reported no error events, and stopping twice is safe', (t) => {
        if (!needs(canWatch && handle !== null, watchReason || 'no watch was started', t)) {
          return;
        }
        handle.stop();
        handle.stop();
        assert.ok(
          events.every((event) => event.type !== 'error'),
          'unexpected error events: ' + JSON.stringify(events.filter((e) => e.type === 'error'))
        );
      });
    });

    /* -------------------------------------------------------------- */
    /* queue administration                                           */
    /* -------------------------------------------------------------- */

    describe('queue administration', () => {
      // Pausing a queue is an administrative operation: on Windows some queues deny
      // it to non administrators (Microsoft Print to PDF does, even through WMI), so
      // a permission refusal is reported as skipped instead of failing the suite.
      let canAdminister = testPrinter !== '';
      let adminReason = testPrinter === '' ? 'no PRINTING_TEST_PRINTER set' : '';
      let stalledId = 0;

      test('getSupportedQueueActions() lists PAUSE, RESUME and PURGE', () => {
        const actions = printing.getSupportedQueueActions();
        for (const action of ['PAUSE', 'RESUME', 'PURGE']) {
          assert.ok(actions.includes(action), action + ' must be supported');
        }
      });

      test('pauseQueue() stops the queue', (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        try {
          assert.equal(printing.pauseQueue(testPrinter), true);
          state.pausedQueue = testPrinter;
        } catch (error) {
          // Match the parts the addon writes itself ("cannot administer ..." on
          // Windows, "queue administration requires an authenticated CUPS
          // administrator" on CUPS), never the localized spooler text.
          if (!/cannot administer|queue administration requires/.test(error.message)) {
            throw error;
          }
          canAdminister = false;
          adminReason = error.message;
          t.skip(error.message);
          return;
        }
        assert.equal(printing.getPrinter(testPrinter).state, 'stopped');
        // Pausing stops the device, not the acceptance of jobs: on Windows the
        // spooler also flips acceptsJobs, on CUPS that is a separate "Accept-Jobs"
        // setting, so the value is only reported here.
        diag(t, 'acceptsJobs while paused: ' + printing.getPrinter(testPrinter).acceptsJobs);
      });

      test('a job queued on a paused queue stays there', (t) => {
        if (!needs(canAdminister && state.pausedQueue === testPrinter, adminReason || 'the queue is not paused', t)) {
          return;
        }
        stalledId = printing.printDirect(Buffer.from('stalled probe\n'), testPrinter, 'stalled probe', 'RAW');
        state.probeJobs.push({ queue: testPrinter, id: stalledId });
        assert.ok(
          printing.getJobs(testPrinter, true).some((entry) => entry.id === stalledId),
          'the job must be listed on the paused queue'
        );
      });

      test('purgeQueue() deletes the queued job', async (t) => {
        if (!needs(canAdminister && stalledId > 0, adminReason || 'no job was queued', t)) {
          return;
        }
        assert.equal(printing.purgeQueue(testPrinter), true);

        // Winspool documents PRINTER_CONTROL_PURGE as deleting every queued job, but
        // some drivers keep the document they are already rendering (Microsoft Print
        // to PDF on the CI runner does), so there the outcome is reported instead of
        // asserted; CUPS has to remove it.
        try {
          await waitFor(
            'the job queued while paused is gone after purge',
            () => printing.getJobs(testPrinter, true).some((entry) => entry.id === stalledId) === false,
            8000
          );
        } catch (error) {
          if (process.platform !== 'win32') {
            throw error;
          }
          diag(t, 
            'this driver kept the job after PRINTER_CONTROL_PURGE (' +
              printing.getJobs(testPrinter, true).length +
              ' job(s) left); the purge call itself was accepted'
          );
        }
      });

      test('resumeQueue() makes the queue usable again', (t) => {
        if (!needs(canAdminister, adminReason, t)) {
          return;
        }
        assert.equal(printing.resumeQueue(testPrinter), true);
        state.pausedQueue = '';
        assert.equal(printing.getPrinter(testPrinter).state, 'idle');
      });

      test('unknown queue actions are reported as errors', (t) => {
        if (!needs(testPrinter !== '', 'no PRINTING_TEST_PRINTER set', t)) {
          return;
        }
        assert.throws(
          () => printing.setQueueState(testPrinter, 'NOT-AN-ACTION'),
          /unsupported queue action "NOT-AN-ACTION"; supported actions are /i
        );
      });

      test('queue actions report unknown queues', () => {
        assert.throws(
          () => printing.pauseQueue('node-printing-does-not-exist'),
          /printer not found: node-printing-does-not-exist/
        );
      });
    });

    /* -------------------------------------------------------------- */
    /* default destination                                            */
    /* -------------------------------------------------------------- */

    describe('the default destination', () => {
      test('setDefaultPrinter() moves the default and the old one can be restored', (t) => {
        const other = state.printers.find((printer) => printer.name !== state.originalDefault);
        if (!needs(other !== undefined, 'only one queue on this machine', t)) {
          return;
        }
        const original = state.originalDefault;

        try {
          assert.equal(printing.setDefaultPrinter(other.name), true);
          assert.equal(printing.getDefaultPrinterName(), other.name);
        } finally {
          // Put it back even if the assertion above failed: the after() hook of the
          // suite does the same, this just keeps the window short.
          if (original) {
            printing.setDefaultPrinter(original);
          }
        }
        assert.equal(printing.getDefaultPrinterName(), original);
      });
    });
  });
}
