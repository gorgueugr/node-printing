'use strict';

/**
 * Spooler test: exercises the real printers of the machine.
 *
 * Without a working spooler the test reports SKIPPED and exits 0, so it can run
 * on any machine. Set these environment variables to make it strict and to test
 * the printing and job control paths end to end:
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
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const printing = require('../index.cjs');

const requireSpooler = process.env.PRINTING_REQUIRE_SPOOLER === '1';
const testPrinter = process.env.PRINTING_TEST_PRINTER || '';
const heldPrinter = process.env.PRINTING_TEST_HELD_PRINTER || '';
const backendFile = process.env.PRINTING_TEST_BACKEND_FILE || '';
const ppdPrinter = process.env.PRINTING_TEST_PPD_PRINTER || '';
const verifyJobMetadata = process.env.PRINTING_TEST_VERIFY_JOB_METADATA === '1';

let checks = 0;

function ok(name, value) {
  checks++;
  assert.ok(value, name);
  console.log('  ok   ' + name);
}

function equal(name, actual, expected) {
  checks++;
  assert.equal(actual, expected, name + ': expected ' + expected + ', got ' + actual);
  console.log('  ok   ' + name);
}

function skip(message) {
  console.log('SKIPPED: ' + message);
  process.exit(0);
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitFor(description, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await predicate();
    if (result) {
      checks++;
      console.log('  ok   ' + description);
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

async function main() {
  console.log('node-printing spooler test (' + process.platform + '-' + process.arch + ')');

  /* ---------------------------------------------------------------- */
  /* listing                                                          */
  /* ---------------------------------------------------------------- */

  let printers;
  try {
    printers = printing.getPrinters();
  } catch (error) {
    if (requireSpooler) {
      throw error;
    }
    skip('no usable spooler: ' + error.message);
  }

  ok('getPrinters() returns an array', Array.isArray(printers));
  console.log('       ' + printers.length + ' queue(s) found');

  for (const printer of printers) {
    assert.equal(typeof printer.name, 'string');
    assert.ok(printer.name.length > 0, 'every queue must have a name');
    assert.ok(
      ['idle', 'processing', 'stopped', 'unknown'].includes(printer.state),
      'unexpected state: ' + printer.state
    );
    assert.ok(Array.isArray(printer.statusArray));
    assert.equal(typeof printer.isDefault, 'boolean');
    assert.equal(typeof printer.acceptsJobs, 'boolean');
  }
  if (printers.length > 0) {
    checks++;
    console.log('  ok   every queue has a valid shape');
  }

  const defaultName = printing.getDefaultPrinterName();
  ok('getDefaultPrinterName() returns a string', typeof defaultName === 'string');
  if (defaultName) {
    const first = printers[0];
    const printed = printing.getPrinter(defaultName);
    equal('getPrinter(default) returns that queue', printed.name, defaultName);
    assert.ok(first !== undefined);
  }

  // The prefix is stable on both backends (Win32 errors are localized, so the
  // addon writes "printer not found: <name>" itself).
  assert.throws(
    () => printing.getPrinter('node-printing-does-not-exist'),
    /printer not found: node-printing-does-not-exist/,
    'an unknown queue must be reported'
  );
  checks++;
  console.log('  ok   unknown queues are reported as errors');

  /* ---------------------------------------------------------------- */
  /* one queue in detail                                              */
  /* ---------------------------------------------------------------- */

  if (!testPrinter) {
    console.log('no PRINTING_TEST_PRINTER set: listing checks only');
    console.log('spooler test: ' + checks + ' checks passed');
    return;
  }

  const printer = printing.getPrinter(testPrinter);
  equal('getPrinter(' + testPrinter + ') name', printer.name, testPrinter);
  ok('getPrinter() reports a device uri', typeof printer.uri === 'string');
  ok('getPrinter() reports options', typeof printer.options === 'object');
  // The invariant, not a fixed queue: isDefault agrees with the default lookup.
  equal('the default flag matches the default queue',
        printer.isDefault, printing.getDefaultPrinterName() === testPrinter);

  try {
    // A raw queue has no PPD: it can only report what IPP exposes.
    const devMode = printing.getPrinterDevMode(testPrinter);
    ok('getPrinterDevMode() returns an object', typeof devMode === 'object');
    console.log('       ' + JSON.stringify(devMode));
    // Every queue reports a colour mode; which one depends on its driver.
    ok('the colour mode is one of the documented values',
       ['MONOCHROME', 'COLOR'].includes(devMode.color));
    ok('the duplex mode is one of the documented values',
       ['SIMPLEX', 'VERTICAL', 'HORIZONTAL'].includes(devMode.duplex));
  } catch (error) {
    if (requireSpooler) {
      throw error;
    }
    console.log('       getPrinterDevMode unavailable: ' + error.message);
  }

  const driverOptions = printing.getPrinterDriverOptions(testPrinter);
  ok('getPrinterDriverOptions() returns an object', typeof driverOptions === 'object');

  /* ---------------------------------------------------------------- */
  /* printer capabilities                                             */
  /* ---------------------------------------------------------------- */

  const capabilities = printing.getPrinterCapabilities(testPrinter);
  console.log('       capabilities ' + JSON.stringify(capabilities));
  ok('getPrinterCapabilities() returns an object', typeof capabilities === 'object');
  // The shape is the contract: every field present, every list an array of
  // strings (empty when the queue does not report that capability).
  for (const field of ['paperSizes', 'mediaTypes', 'inputSlots', 'duplexModes', 'colorModes']) {
    ok(field + ' is an array of strings',
       Array.isArray(capabilities[field]) &&
         capabilities[field].every((value) => typeof value === 'string' && value.length > 0));
  }
  ok('resolutions is an array of {x,y} pairs',
     Array.isArray(capabilities.resolutions) &&
       capabilities.resolutions.every(
         (entry) => Number.isInteger(entry.x) && Number.isInteger(entry.y) && entry.x > 0
       ));
  ok('pageRanges is a boolean', typeof capabilities.pageRanges === 'boolean');
  ok('raw is an object', typeof capabilities.raw === 'object' && capabilities.raw !== null);
  // One sided printing and grey are things every device can do.
  ok('duplexModes always lists SIMPLEX', capabilities.duplexModes.includes('SIMPLEX'));
  ok('colorModes always lists MONOCHROME', capabilities.colorModes.includes('MONOCHROME'));
  ok(
    'duplexModes only uses the documented values',
    capabilities.duplexModes.every((mode) => ['SIMPLEX', 'VERTICAL', 'HORIZONTAL'].includes(mode))
  );
  ok(
    'colorModes only uses the documented values',
    capabilities.colorModes.every((mode) => ['MONOCHROME', 'COLOR'].includes(mode))
  );
  // Host queues usually report nothing here; a queue that does must answer.
  if (capabilities.mediaTypes.length > 0) {
    console.log('       media types: ' + capabilities.mediaTypes.join(', '));
  }
  if (capabilities.inputSlots.length > 0) {
    console.log('       input slots: ' + capabilities.inputSlots.join(', '));
  }

  if (ppdPrinter) {
    // This queue is configured with a PPD, so every default comes from it:
    // PageSize A4, Duplex long edge and cupsPrintQuality High are set by the
    // end to end script through lpadmin.
    const ppdDevMode = printing.getPrinterDevMode(ppdPrinter);
    console.log('       ppd devMode ' + JSON.stringify(ppdDevMode));
    equal('the PPD paper size is reported', ppdDevMode.paperSize, 'A4');
    equal('the PPD duplex default is reported', ppdDevMode.duplex, 'VERTICAL');
    equal('the PPD colour default is reported', ppdDevMode.color, 'MONOCHROME');
    equal('the PPD quality default is reported', ppdDevMode.printQuality, 'HIGH');
    equal('the PPD tray default is reported', ppdDevMode.defaultSource, 'Auto');
    equal('the PPD media type default is reported', ppdDevMode.mediaType, 'Plain');
    equal('the PPD resolution is reported', ppdDevMode.resolutionX, 600);
    equal('the PPD device name is the queue name', ppdDevMode.deviceName, ppdPrinter);

    const ppdOptions = printing.getPrinterDriverOptions(ppdPrinter);
    ok('the PPD driver options are listed', Object.keys(ppdOptions).length > 0);
    ok(
      'the marked PageSize choice is the default one',
      ppdOptions.PageSize && ppdOptions.PageSize.A4 === true && ppdOptions.PageSize.Letter === false
    );
    ok(
      'the marked Duplex choice is the configured one',
      ppdOptions.Duplex &&
        ppdOptions.Duplex.DuplexNoTumble === true &&
        ppdOptions.Duplex.None === false
    );
    ok(
      'the marked quality choice is the configured one',
      ppdOptions.cupsPrintQuality &&
        ppdOptions.cupsPrintQuality.High === true &&
        ppdOptions.cupsPrintQuality.Normal === false
    );

    // The same queue reports what it can do, read from the PPD choices.
    const ppdCapabilities = printing.getPrinterCapabilities(ppdPrinter);
    console.log('       ppd capabilities ' + JSON.stringify(ppdCapabilities));
    ok('the PPD capabilities list A4', ppdCapabilities.paperSizes.includes('A4'));
    ok(
      'the PPD capabilities list the other page sizes',
      ['A5', 'LETTER', 'LEGAL'].every((size) => ppdCapabilities.paperSizes.includes(size))
    );
    ok(
      'the PPD capabilities include long edge duplex',
      ppdCapabilities.duplexModes.includes('VERTICAL') &&
        ppdCapabilities.duplexModes.includes('HORIZONTAL')
    );
    ok('the PPD capabilities list the trays', ppdCapabilities.inputSlots.includes('Tray 1'));
    ok('the PPD capabilities list the media types', ppdCapabilities.mediaTypes.includes('Glossy'));
    ok(
      'the PPD capabilities list the resolutions',
      ppdCapabilities.resolutions.some((entry) => entry.x === 600 && entry.y === 600)
    );
    ok('the PPD capabilities list the colour modes', ppdCapabilities.colorModes.includes('COLOR'));
    equal('the PPD capabilities report page range support', ppdCapabilities.pageRanges, true);
    ok(
      'the raw capabilities keep the PPD keywords',
      Array.isArray(ppdCapabilities.raw.PageSize) &&
        ppdCapabilities.raw.PageSize.includes('A4') &&
        ppdCapabilities.raw.Duplex.includes('DuplexNoTumble')
    );
  } else {
    console.log('no PRINTING_TEST_PPD_PRINTER set: PPD checks skipped');
  }

  /* ---------------------------------------------------------------- */
  /* printing                                                         */
  /* ---------------------------------------------------------------- */

  const payload = Buffer.from('node-printing e2e ' + Date.now() + '\n', 'utf8');
  const jobId = printing.printDirect(payload, testPrinter, 'node-printing raw probe', 'RAW');
  ok('printDirect() returns a job id', Number.isInteger(jobId) && jobId > 0);
  console.log('       job id ' + jobId);

  const job = await waitFor('the job shows up in getJobs()', () => {
    const jobs = printing.getJobs(testPrinter, true);
    return jobs.find((entry) => entry.id === jobId) || false;
  });
  if (verifyJobMetadata) {
    equal('the job title is reported', job.name, 'node-printing raw probe');
    ok('the submitting user is reported', job.user.length > 0);
  } else if (job.name === '') {
    console.log(
      '  note CUPS hides job-name/job-originating-user-name from non owners ' +
        '(JobPrivateValues), so the title is empty here'
    );
  } else {
    equal('the job title is reported', job.name, 'node-printing raw probe');
  }
  equal('the job belongs to the queue', job.printerName, testPrinter);
  ok('the job format is reported', job.format === 'RAW' || job.format.length > 0);
  ok('the job size matches the payload', job.size >= payload.length);
  ok('the job has a spooler state', typeof job.state === 'string');

  const fetched = printing.getJob(testPrinter, jobId);
  equal('getJob() returns the same job', fetched.id, jobId);

  // Listing every queue at once is a documented call: getJobs() without a name.
  const allJobs = printing.getJobs(true);
  ok(
    'getJobs() without a queue lists the jobs of every queue',
    Array.isArray(allJobs) && allJobs.some((entry) => entry.id === jobId)
  );

  /* ---------------------------------------------------------------- */
  /* per job print options                                            */
  /* ---------------------------------------------------------------- */

  // The CUPS backend receives the resolved attributes as "key=value" pairs and
  // the copy count as its fourth argument, so the queue output is the proof that
  // the options travelled from the library through IPP to the device.
  const supportsOptions = printing.getSupportedPrintOptions();
  ok('getSupportedPrintOptions() lists copies and duplex',
     supportsOptions.includes('copies') && supportsOptions.includes('duplex'));

  if (backendFile && supportsOptions.includes('pageRange')) {
    const optionsLog = backendFile + '.options';
    const marker = 'options-probe-' + Date.now();

    const optionsJob = printing.printDirect(Buffer.from(marker + '\n'), testPrinter, marker, 'RAW', {
      copies: 2,
      duplex: 'HORIZONTAL',
      paperSize: 'A5',
      mediaType: 'Plain',
      orientation: 'LANDSCAPE',
      pageRange: '1-2',
      collate: true,
    });
    ok('printDirect() accepts a full option set', Number.isInteger(optionsJob) && optionsJob > 0);

    const record = await waitFor('the queue ran with the requested attributes', () => {
      let text = '';
      try {
        text = fs.readFileSync(optionsLog, 'utf8');
      } catch (error) {
        return false;
      }
      const at = text.indexOf('document-name-supplied=' + marker);
      if (at === -1) {
        return false;
      }
      const start = text.lastIndexOf('--- job ---', at);
      return start === -1 ? false : text.slice(start, text.indexOf('--- job ---', at + 1) === -1 ? undefined : text.indexOf('--- job ---', at + 1));
    });

    ok('the copy count reached the queue', /^arg_copies=2$/m.test(record));
    equal('the duplex mode reached the queue', /sides=two-sided-short-edge/.test(record), true);
    equal('the paper size reached the queue', /media=A5/.test(record), true);
    equal('the media type reached the queue', /media-type=Plain/.test(record), true);
    equal('the orientation reached the queue', /orientation-requested=4/.test(record), true);
    equal('the page range reached the queue', /page-ranges=1-2/.test(record), true);
    equal(
      'the collation reached the queue',
      /multiple-document-handling=separate-documents-collated-copies/.test(record),
      true
    );

    // A job without options must not inherit any of them.
    const plainMarker = 'options-plain-' + Date.now();
    printing.printDirect(Buffer.from(plainMarker + '\n'), testPrinter, plainMarker, 'RAW');
    const plainRecord = await waitFor('the plain job ran without attributes', () => {
      let text = '';
      try {
        text = fs.readFileSync(optionsLog, 'utf8');
      } catch (error) {
        return false;
      }
      const at = text.indexOf('document-name-supplied=' + plainMarker);
      if (at === -1) {
        return false;
      }
      const start = text.lastIndexOf('--- job ---', at);
      return start === -1 ? false : text.slice(start, at + 80);
    });
    equal('a job without options sets no sides', /sides=/.test(plainRecord), false);
    equal('a job without options prints one copy', /^arg_copies=1$/m.test(plainRecord), true);
  } else if (backendFile) {
    console.log('no pageRange support on this platform: attribute checks skipped');
  } else {
    console.log('no PRINTING_TEST_BACKEND_FILE set: attribute checks skipped');
  }

  assert.throws(
    () => printing.getJob(testPrinter, 987654321),
    /not[- ]found|no such|unknown|does not exist/i,
    'an unknown job id must be reported'
  );
  checks++;
  console.log('  ok   unknown job ids are reported as errors');

  if (backendFile) {
    const written = await waitFor('the queue wrote the document to ' + backendFile, () => {
      const content = readBackendFile();
      return content.indexOf(payload) !== -1 ? content : false;
    });
    ok('the printed bytes contain the bytes that were sent', written.indexOf(payload) !== -1);
    equal('the document was written exactly once', countOccurrences(written, payload), 1);
  }

  const fixture = path.join(__dirname, 'fixtures', 'hello.txt');
  // TEXT is the natural type for a text file, but drivers are free to accept only
  // RAW and XPS_PASS (Microsoft Print to PDF does), so the fixture is retried as
  // RAW instead of turning a driver limitation into a library failure.
  let fileType = 'TEXT';
  let fileJobId;
  try {
    fileJobId = printing.printFile(fixture, 'node-printing file probe', testPrinter, fileType);
  } catch (error) {
    fileType = 'RAW';
    console.log('       the driver refused TEXT (' + error.message.split('\n')[0] + '), using RAW');
    fileJobId = printing.printFile(fixture, 'node-printing file probe', testPrinter, fileType);
  }
  ok('printFile(' + fileType + ') returns a job id', Number.isInteger(fileJobId) && fileJobId > 0);

  if (backendFile) {
    const fixtureBytes = fs.readFileSync(fixture);
    const written = await waitFor('the file document reached the queue', () => {
      const content = readBackendFile();
      return content.indexOf(fixtureBytes) !== -1 ? content : false;
    });
    ok('the file was printed byte for byte', written.indexOf(fixtureBytes) !== -1);
  }

  const asyncJobId = await printing.printDirectAsync(
    Buffer.from('async probe\n'),
    testPrinter,
    'node-printing async probe',
    'RAW'
  );
  ok('printDirectAsync() resolves with a job id', Number.isInteger(asyncJobId) && asyncJobId > 0);

  assert.throws(
    () => printing.printFile('/definitely/not/a/file', 'doc', testPrinter, 'TEXT'),
    /cannot read|no such|not[- ]found|does not exist|failed/i,
    'a missing file must be reported'
  );
  checks++;
  console.log('  ok   missing files are reported as errors');

  /* ---------------------------------------------------------------- */
  /* job control                                                      */
  /* ---------------------------------------------------------------- */

  if (heldPrinter) {
    const heldPayload = Buffer.from('held probe\n');
    const heldJobId = printing.printDirect(heldPayload, heldPrinter, 'held probe', 'RAW');
    ok('a job can be queued on a disabled queue', heldJobId > 0);

    const held = printing.getJobs(heldPrinter, true).find((entry) => entry.id === heldJobId);
    ok('the held job is visible', held !== undefined);
    console.log('       held job state: ' + (held && held.state));

    ok('setJob(HOLD) is accepted', printing.setJob(heldPrinter, heldJobId, 'HOLD') === true);
    ok('setJob(RELEASE) is accepted', printing.setJob(heldPrinter, heldJobId, 'RELEASE') === true);
    ok('setJob(CANCEL) is accepted', printing.cancelJob(heldPrinter, heldJobId) === true);

    await waitFor('the cancelled job is no longer active', () => {
      const active = printing.getJobs(heldPrinter, false);
      return active.find((entry) => entry.id === heldJobId) === undefined;
    });

    assert.throws(
      () => printing.setJob(heldPrinter, heldJobId, 'NOT-A-COMMAND'),
      /unsupported job command "NOT-A-COMMAND"; supported commands are /i,
      'an unknown job command must be reported'
    );
    checks++;
    console.log('  ok   unknown job commands are reported as errors');
  } else {
    console.log('no PRINTING_TEST_HELD_PRINTER set: job control checks skipped');
  }

  /* ---------------------------------------------------------------- */
  /* watching jobs                                                    */
  /* ---------------------------------------------------------------- */

  // A watch can only report a job that stays in the listing between two polls,
  // so this block runs against a paused queue: the job is queued and held there
  // instead of being rendered before the first poll. Pausing is an
  // administrative operation, and the same permission refusal that skips the
  // queue administration block below makes this block skip too.
  let canWatch = true;
  try {
    printing.pauseQueue(testPrinter);
  } catch (error) {
    if (!/cannot administer|queue administration requires/.test(error.message)) {
      throw error;
    }
    canWatch = false;
    console.log('SKIPPED job watching: ' + error.message);
  }

  if (canWatch) {
    const events = [];
    const handle = printing.watchJobs(testPrinter, (event) => events.push(event), { intervalMs: 100 });
    ok('watchJobs() returns a handle with a stop() method', typeof handle.stop === 'function');

    let watchJobId = 0;
    try {
      watchJobId = printing.printDirect(
        Buffer.from('watch probe\n'),
        testPrinter,
        'node-printing watch probe',
        'RAW'
      );
      ok('a job queued while watching gets an id', Number.isInteger(watchJobId) && watchJobId > 0);

      const added = await waitFor('the watch reports the new job as added', () => {
        return events.find((event) => event.type === 'added' && event.job.id === watchJobId) || false;
      }, 8000);
      equal('the added event belongs to the watched queue', added.job.printerName, testPrinter);
      equal('an added job carries no previous snapshot', added.previous, null);

      printing.cancelJob(testPrinter, watchJobId);

      // Winspool reports the cancellation by dropping the job from the listing,
      // while a queue that keeps its history may report a terminal state first:
      // both are accepted. The watcher polls with includeCompleted=false, so it is
      // its own listing that decides — CUPS keeps cancelled jobs in the history
      // for ever, which is why asking getJobs(name, true) here would never agree.
      const gone = await waitFor('the watch reports the cancelled job', () => {
        return (
          events.find(
            (entry) =>
              entry.job.id === watchJobId &&
              (entry.type === 'removed' ||
                (entry.type === 'changed' &&
                  ['canceled', 'aborted', 'completed'].includes(entry.job.state)))
          ) || false
        );
      }, 8000);
      if (gone.type === 'removed') {
        equal('a removed job is its own previous snapshot', gone.previous.id, watchJobId);
      } else {
        ok('the watch reported the cancellation as a state change', gone.previous !== null);
      }

      handle.stop();
      handle.stop(); // stopping twice must not throw
      ok('the watch reported no error events', events.every((event) => event.type !== 'error'));
    } finally {
      try {
        printing.setJob(testPrinter, watchJobId, 'DELETE');
      } catch (error) {
        // Already gone: the cancel above did it.
      }
      printing.resumeQueue(testPrinter);
    }
  }

  /* ---------------------------------------------------------------- */
  /* queue administration                                             */
  /* ---------------------------------------------------------------- */

  const queueActions = printing.getSupportedQueueActions();
  ok(
    'getSupportedQueueActions() lists PAUSE, RESUME and PURGE',
    ['PAUSE', 'RESUME', 'PURGE'].every((action) => queueActions.includes(action))
  );

  // A queue paused by this test keeps the jobs queued, so pause/purge can be
  // verified on a single queue, on any platform, without touching its config.
  // Pausing a queue is an administrative operation: on Windows some queues deny
  // it to non administrators (Microsoft Print to PDF does, even through WMI), so
  // a permission refusal is reported as skipped instead of failing the suite.
  let canAdminister = true;
  try {
    equal('pauseQueue() is accepted', printing.pauseQueue(testPrinter), true);
  } catch (error) {
    // Match the parts the addon writes itself ("cannot administer ..." on Windows,
    // "queue administration requires an authenticated CUPS administrator" on CUPS),
    // never the localized spooler text.
    if (!/cannot administer|queue administration requires/.test(error.message)) {
      throw error;
    }
    canAdminister = false;
    console.log('SKIPPED queue administration: ' + error.message);
  }

  if (canAdminister) {
    equal('a paused queue reports stopped', printing.getPrinter(testPrinter).state, 'stopped');
    // Pausing stops the device, not the acceptance of jobs: on Windows the spooler
    // also flips acceptsJobs, on CUPS that is a separate "Accept-Jobs" setting, so
    // the value is only reported here.
    console.log('       acceptsJobs while paused: ' + printing.getPrinter(testPrinter).acceptsJobs);

    const stalledId = printing.printDirect(Buffer.from('stalled probe\n'), testPrinter, 'stalled probe', 'RAW');
    ok(
      'a job can be queued on a paused queue',
      printing.getJobs(testPrinter, true).some((entry) => entry.id === stalledId)
    );

    equal('purgeQueue() is accepted', printing.purgeQueue(testPrinter), true);

    // The job has to disappear. Winspool documents PRINTER_CONTROL_PURGE as
    // deleting every queued job, but some drivers keep the document they are
    // already rendering (Microsoft Print to PDF on the CI runner does), so there
    // the outcome is reported instead of asserted; CUPS has to remove it.
    try {
      await waitFor(
        'the job queued while paused is gone after purge',
        (() => {
          const jobs = printing.getJobs(testPrinter, true);
          return jobs.some((entry) => entry.id === stalledId) === false;
        }),
        8000
      );
    } catch (error) {
      const left = printing.getJobs(testPrinter, true).length;
      if (process.platform !== 'win32') {
        throw error;
      }
      console.log(
        '       note: this driver kept the job after PRINTER_CONTROL_PURGE ' +
          '(' + left + ' job(s) left); the purge call itself was accepted'
      );
    }

    equal('resumeQueue() is accepted', printing.resumeQueue(testPrinter), true);
    equal('the queue is usable again', printing.getPrinter(testPrinter).state, 'idle');
  }

  // The default is changed and restored, so the machine ends as it started.
  const originalDefault = printing.getDefaultPrinterName();
  const otherQueue = printers.find((printer) => printer.name !== originalDefault);
  if (otherQueue) {
    equal('setDefaultPrinter() is accepted', printing.setDefaultPrinter(otherQueue.name), true);
    equal(
      'getDefaultPrinterName() reports the new default',
      printing.getDefaultPrinterName(),
      otherQueue.name
    );
    equal('the original default is restored', printing.setDefaultPrinter(originalDefault), true);
    equal('the default is back', printing.getDefaultPrinterName(), originalDefault);
  } else {
    console.log('only one queue on this machine: default destination check skipped');
  }

  assert.throws(
    () => printing.setQueueState(testPrinter, 'NOT-AN-ACTION'),
    /unsupported queue action "NOT-AN-ACTION"; supported actions are /i,
    'an unknown queue action must be reported'
  );
  checks++;
  console.log('  ok   unknown queue actions are reported as errors');

  assert.throws(
    () => printing.pauseQueue('node-printing-does-not-exist'),
    /printer not found: node-printing-does-not-exist/,
    'queue actions report an unknown queue'
  );
  checks++;
  console.log('  ok   queue actions report unknown queues');

  console.log('spooler test: ' + checks + ' checks passed');
}

main().catch((error) => {
  console.error('FAILED: ' + (error && error.stack ? error.stack : error));
  process.exit(1);
});
