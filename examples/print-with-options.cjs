'use strict';

/**
 * Two jobs on the same queue, each with its own settings, without touching the
 * queue defaults.
 *
 *   node examples/print-with-options.cjs [printerName] [type]
 *
 * `type` defaults to RAW, which every driver accepts. A RAW document goes
 * straight to the device and Windows ignores its DEVMODE, so only `copies` is
 * applied there; pass a driver rendered type such as XPS_PASS to also use
 * duplex, paper or orientation.
 */

const printing = require('..');

const printerName = process.argv[2] || printing.getDefaultPrinterName();
const type = (process.argv[3] || 'RAW').toUpperCase();
if (!printerName) {
  console.error('no printer name given and no default queue configured');
  process.exit(1);
}

const supported = printing.getSupportedPrintOptions();
const driverRendered = type !== 'RAW';
const before = printing.getPrinterDevMode(printerName);
console.log('queue defaults:', before.paperSize, before.duplex, before.copies + ' copie(s)');

const payload = Buffer.from('node-printing per job options example\n', 'utf8');
console.log('queue:', printerName, '| type:', type);
console.log('options on this platform:', supported.join(', '));

// Copies work with every data type, RAW included.
const copiesJob = printing.printDirect(payload, printerName, 'two copies', type, { copies: 2 });
console.log('two copies -> job', copiesJob);

// Paper, duplex and orientation need a driver rendered document on Windows.
const options = { copies: 1 };
const skipped = [];
for (const [name, value] of [
  ['paperSize', 'A4'],
  ['duplex', supported.includes('duplex') ? 'VERTICAL' : null],
  ['orientation', 'PORTRAIT'],
]) {
  if (value === null) {
    skipped.push(name);
  } else if (driverRendered || process.platform !== 'win32') {
    options[name] = value;
  } else {
    skipped.push(name);
  }
}

const configuredJob = printing.printDirect(payload, printerName, 'configured', type, options);
console.log('with options', JSON.stringify(options), '-> job', configuredJob);
if (skipped.length > 0) {
  console.log('skipped on this platform/data type:', skipped.join(', '), '(see README)');
}

const after = printing.getPrinterDevMode(printerName);
console.log(
  'queue defaults unchanged:',
  after.paperSize === before.paperSize && after.duplex === before.duplex
);

for (const job of printing.getJobs(printerName)) {
  console.log(`  #${job.id} ${job.name} ${job.state} ${job.size} bytes`);
}
