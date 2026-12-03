'use strict';

/**
 * Smoke test: needs no printer and no spooler daemon.
 *
 * It checks that the addon loads, that the whole documented API is exported,
 * that both module systems work (CommonJS and ESM) and that bad arguments are
 * rejected with a helpful message. Run it with `npm run test:smoke`.
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const printing = require('../index.cjs');

let failures = 0;

function check(name, fn) {
  try {
    fn();
    console.log('  ok   ' + name);
  } catch (error) {
    failures++;
    console.error('  FAIL ' + name + ': ' + error.message);
  }
}

const api = [
  'getPrinters',
  'getDefaultPrinterName',
  'getDefaultPrinter',
  'getPrinter',
  'getPrinterDevMode',
  'getPrinterCapabilities',
  'getPrinterDriverOptions',
  'getJobs',
  'getJob',
  'setJob',
  'cancelJob',
  'setQueueState',
  'pauseQueue',
  'resumeQueue',
  'purgeQueue',
  'setDefaultPrinter',
  'getSupportedJobCommands',
  'getSupportedQueueActions',
  'getSupportedPrintFormats',
  'getSupportedPrintOptions',
  'watchJobs',
  'printDirect',
  'printDirectAsync',
  'printFile',
  'printFileAsync',
];

console.log('node-printing smoke test (' + process.platform + '-' + process.arch + ')');

check('the native addon loads and exports the documented API', () => {
  for (const name of api) {
    assert.equal(typeof printing[name], 'function', name + ' must be a function');
  }
});

check('getSupportedPrintFormats returns data types', () => {
  const formats = printing.getSupportedPrintFormats();
  assert.ok(Array.isArray(formats), 'must be an array');
  assert.ok(formats.length > 0, 'must not be empty');
  for (const format of formats) {
    assert.equal(typeof format, 'string');
  }
  assert.ok(formats.includes('RAW'), 'RAW must always be supported');
});

check('getSupportedJobCommands returns job commands', () => {
  const commands = printing.getSupportedJobCommands();
  assert.ok(Array.isArray(commands) && commands.length > 0, 'must be a non-empty array');
  assert.ok(commands.includes('CANCEL'), 'CANCEL must always be supported');
});

check('getPrinters returns an array (or reports a spooler problem)', () => {
  try {
    const printers = printing.getPrinters();
    assert.ok(Array.isArray(printers), 'must be an array');
    console.log('       printers found: ' + printers.length);
    for (const printer of printers) {
      assert.equal(typeof printer.name, 'string');
      assert.equal(typeof printer.state, 'string');
      assert.ok(Array.isArray(printer.statusArray), 'statusArray must be an array');
      assert.ok(Array.isArray(printer.attributeArray), 'attributeArray must be an array');
      assert.equal(typeof printer.isDefault, 'boolean');
      assert.equal(typeof printer.options, 'object');
    }
  } catch (error) {
    // no spooler daemon in this environment: the error must still be useful
    assert.ok(error instanceof Error, 'must throw an Error');
    assert.ok(error.message.length > 0, 'the error must carry a message');
    console.log('       no usable spooler here: ' + error.message);
  }
});

check('getDefaultPrinterName returns a string', () => {
  try {
    assert.equal(typeof printing.getDefaultPrinterName(), 'string');
  } catch (error) {
    // No spooler at all is an error, not an empty default queue: the message
    // is the same actionable one getPrinters() throws.
    assert.ok(error instanceof Error, 'must throw an Error');
    assert.ok(error.message.length > 0, 'the error must carry a message');
    console.log('       no spooler, so no default queue: ' + error.message);
  }
});

check('getDefaultPrinter returns an object or null', () => {
  try {
    const printer = printing.getDefaultPrinter();
    assert.ok(printer === null || typeof printer === 'object', 'must be an object or null');
  } catch (error) {
    assert.ok(error instanceof Error, 'must throw an Error');
    assert.ok(error.message.length > 0, 'the error must carry a message');
    console.log('       no spooler, so no default queue: ' + error.message);
  }
});

check('an unknown queue is reported, naming the queue', () => {
  try {
    printing.getPrinter('node-printing-no-such-queue');
    throw new Error('an unknown queue must not be returned');
  } catch (error) {
    // The spooler text is localized (Win32 formats it in the OS language), so
    // only the queue name written by the addon itself is asserted here.
    assert.ok(
      error.message.includes('node-printing-no-such-queue'),
      'the message must name the queue: ' + error.message
    );
  }
});

check('missing or wrong arguments are rejected', () => {
  assert.throws(() => printing.getPrinter(), /required/);
  assert.throws(() => printing.getPrinter(123), /must be a string/);
  assert.throws(() => printing.getJob('printer'), /required and must be a number/);
  assert.throws(() => printing.getJob('printer', 'not-a-number'), /must be a number/);
  assert.throws(() => printing.setJob('printer', 0, 'CANCEL'), /positive/);
  assert.throws(() => printing.setJob('printer', 1), /required/);
  assert.throws(() => printing.getPrinterDevMode(), /required/);
  assert.throws(() => printing.printDirect(42, 'printer', 'doc', 'RAW'), /string, a Buffer/);
  assert.throws(() => printing.printDirect('data', 'printer', 'doc'), /required/);
  assert.throws(() => printing.printFile('file', 'doc', 'printer'), /required/);
});

check('an unsupported data type is refused with the supported list', () => {
  assert.throws(
    () => printing.printDirect('data', 'definitely-not-a-printer', 'doc', 'NOT-A-FORMAT'),
    /unsupported print format "NOT-A-FORMAT"; supported formats are /i
  );
});

check('empty documents are refused', () => {
  assert.throws(() => printing.printDirect(Buffer.alloc(0), 'printer', 'doc', 'RAW'), /empty/i);
});

check('getPrinterCapabilities validates its arguments and reports an unknown queue', () => {
  assert.throws(() => printing.getPrinterCapabilities(), /required/);
  assert.throws(() => printing.getPrinterCapabilities(123), /must be a string/);
  // Argument problems are checked before the spooler is touched, so this works
  // on a machine without one. The queue check needs a spooler: when there is
  // none the error still has to be an Error with a message.
  try {
    printing.getPrinterCapabilities('node-printing-no-such-queue');
    throw new Error('an unknown queue must not be returned');
  } catch (error) {
    assert.ok(error instanceof Error, 'must throw an Error');
    assert.ok(error.message.length > 0, 'the error must carry a message');
    if (!error.message.includes('node-printing-no-such-queue')) {
      console.log('       no usable spooler here: ' + error.message);
    }
  }
});

check('getSupportedPrintOptions returns the per job options', () => {
  const options = printing.getSupportedPrintOptions();
  assert.ok(Array.isArray(options) && options.length > 0, 'must be a non-empty array');
  for (const name of ['copies', 'duplex', 'paperSize', 'orientation', 'collate']) {
    assert.ok(options.includes(name), name + ' must be supported on every platform');
  }
  console.log('       options: ' + options.join(', '));
});

check('a per job option object is validated before anything is spooled', () => {
  const printer = 'definitely-not-a-printer';
  assert.throws(
    () => printing.printDirect('data', printer, 'doc', 'RAW', { copy: 2 }),
    /unknown print option "copy"/
  );
  assert.throws(
    () => printing.printDirect('data', printer, 'doc', 'RAW', { duplex: 'SIDEWAYS' }),
    /unsupported duplex/
  );
  assert.throws(
    () => printing.printDirect('data', printer, 'doc', 'RAW', { orientation: 'DIAGONAL' }),
    /unsupported orientation/
  );
  assert.throws(
    () => printing.printDirect('data', printer, 'doc', 'RAW', { copies: -1 }),
    /copies must be a positive/
  );
  assert.throws(
    () => printing.printDirect('data', printer, 'doc', 'RAW', 'copies=2'),
    /printOptions must be an object/
  );
  assert.throws(
    () => printing.printDirect('data', printer, 'doc', 'RAW', { copies: 'two' }),
    /printOptions\.copies must be a number/
  );
});

check('the print options are refused when the platform cannot honour them', () => {
  const printer = 'definitely-not-a-printer';
  if (process.platform === 'win32') {
    // Winspool has no page range for a document.
    assert.throws(
      () => printing.printDirect('data', printer, 'doc', 'XPS_PASS', { pageRange: '1-2' }),
      /pageRange is not supported on Windows/
    );
    // A RAW document ignores the DEVMODE on Windows.
    assert.throws(
      () => printing.printDirect('data', printer, 'doc', 'RAW', { duplex: 'VERTICAL' }),
      /RAW documents go straight to the device/
    );
  }
  // Either way the error has to name the offending option, never fail silently.
  assert.ok(!printing.getSupportedPrintOptions().includes('pageRange') === (process.platform === 'win32'));
});

check('getSupportedQueueActions returns the queue actions', () => {
  const actions = printing.getSupportedQueueActions();
  assert.ok(Array.isArray(actions) && actions.length > 0, 'must be a non-empty array');
  for (const name of ['PAUSE', 'RESUME', 'PURGE']) {
    assert.ok(actions.includes(name), name + ' must be supported on every platform');
  }
});

check('queue administration validates its arguments', () => {
  assert.throws(() => printing.setQueueState(), /printerName is required/);
  assert.throws(() => printing.pauseQueue(42), /must be a string/);
  assert.throws(() => printing.setQueueState('printer'), /action is required/);
  assert.throws(() => printing.setDefaultPrinter(), /printerName is required/);
  // The action itself is validated by the backend, before any spooler call.
  assert.throws(
    () => printing.setQueueState('printer', 'SIDEWAYS'),
    /unsupported queue action "SIDEWAYS"/
  );
});

check('the async print functions return promises', () => {
  const promise = printing.printDirectAsync(Buffer.from('x'), 'definitely-not-a-printer', 'doc', 'RAW');
  assert.ok(promise instanceof Promise, 'must return a promise');
  return promise.then(
    () => {
      throw new Error('printing to a missing queue must not succeed');
    },
    () => undefined
  );
});

check('watchJobs validates its arguments', () => {
  assert.throws(() => printing.watchJobs(42, () => {}), /printerName must be a string or undefined/);
  assert.throws(() => printing.watchJobs(), /callback must be a function/);
  assert.throws(() => printing.watchJobs('printer'), /callback must be a function/);
  assert.throws(() => printing.watchJobs('printer', 'not-a-function'), /callback must be a function/);
  assert.throws(() => printing.watchJobs(undefined, () => {}, 'soon'), /options must be an object/);
  assert.throws(() => printing.watchJobs(undefined, () => {}, []), /options must be an object/);
  assert.throws(() => printing.watchJobs(undefined, () => {}, { intervalMs: 50 }), /intervalMs must be a number >= 100/);
  assert.throws(() => printing.watchJobs(undefined, () => {}, { intervalMs: '1000' }), /intervalMs must be a number/);
  assert.throws(() => printing.watchJobs(undefined, () => {}, { intervalMs: NaN }), /intervalMs must be a number/);
  assert.throws(
    () => printing.watchJobs(undefined, () => {}, { includeCompleted: 'yes' }),
    /includeCompleted must be a boolean/
  );
});

check('watchJobs returns a handle whose stop() is idempotent', () => {
  const events = [];
  const handle = printing.watchJobs(undefined, (event) => events.push(event), { intervalMs: 100 });
  assert.equal(typeof handle, 'object', 'the handle must be an object');
  assert.equal(typeof handle.stop, 'function', 'the handle must have a stop() method');
  handle.stop();
  handle.stop(); // stopping twice must not throw
  assert.equal(events.length, 0, 'a stopped watch must not deliver events');
});

// Without a printer, an unknown queue is the cheapest way to reach the error
// path: the watch must report it and give up after five failures in a row.
const watchErrorCheck = new Promise((resolve) => {
  const events = [];
  let timeout;
  const handle = printing.watchJobs(
    'node-printing-no-such-queue',
    (event) => {
      events.push(event);
      if (events.length === 5) {
        handle.stop();
        clearTimeout(timeout);
        resolve(events);
      }
    },
    { intervalMs: 100 }
  );
  timeout = setTimeout(() => {
    handle.stop();
    resolve(events);
  }, 5000);
});

const esmEntry = path.join(__dirname, '..', 'index.js');
const esmCheck = import(pathToFileURL(esmEntry).href).then((module) => {
  check('the ES module entry point exposes the same API', () => {
    for (const name of api) {
      assert.equal(typeof module[name], 'function', 'esm ' + name + ' must be a function');
    }
    assert.equal(typeof module.default, 'object');
  });
});

Promise.resolve(esmCheck)
  .catch((error) => {
    failures++;
    console.error('  FAIL esm entry point: ' + error.message);
  })
  .then(() =>
    watchErrorCheck.then((events) => {
      check('watchJobs reports spooler errors and stops after five in a row', () => {
        assert.equal(events.length, 5, 'five consecutive failures must be reported, got ' + events.length);
        for (const event of events) {
          assert.equal(event.type, 'error', 'every event must be an error');
          assert.ok(event.error instanceof Error, 'the error must be an Error');
          assert.ok(event.error.message.length > 0, 'the error must carry a message');
        }
        assert.equal(events[0].fatal, false, 'a first failure must not be fatal');
        assert.equal(events[4].fatal, true, 'the fifth failure must be fatal');
      });
    })
  )
  .then(() => {
    if (failures > 0) {
      console.error('smoke test: ' + failures + ' failure(s)');
      process.exit(1);
    }
    console.log('smoke test: all checks passed');
  });
