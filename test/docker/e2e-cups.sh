#!/usr/bin/env bash
#
# End to end test for Linux: compiles the addon and runs it against a real CUPS
# daemon with two virtual queues backed by the file: backend, so the printed
# bytes can be verified on disk.
#
#   docker build -t node-printing-build test/docker
#   docker run --rm -v "$PWD":/work node-printing-build bash test/docker/e2e-cups.sh
#
# Inside the container the repository is expected at /work (override WORKDIR).

set -euo pipefail

WORKDIR="${WORKDIR:-/work}"
OUT_ACTIVE="${OUT_ACTIVE:-/tmp/nodeprinting-active.prn}"
OUT_HELD="${OUT_HELD:-/tmp/nodeprinting-held.prn}"
QUEUE_ACTIVE="${QUEUE_ACTIVE:-nodeprinting-active}"
QUEUE_HELD="${QUEUE_HELD:-nodeprinting-held}"
QUEUE_PPD="${QUEUE_PPD:-nodeprinting-ppd}"
OUT_PPD="${OUT_PPD:-/tmp/nodeprinting-ppd.prn}"
# A queue whose backend reports the rendered document (pages, bytes) instead of
# keeping it, used for the PDF and n-up checks.
QUEUE_PDF="${QUEUE_PDF:-nodeprinting-render}"
OUT_PDF="${OUT_PDF:-/tmp/nodeprinting-render.log}"

cd "$WORKDIR"

echo "### 1/8 compile the addon"
# binding.gyp asks node-addon-api for its include directory, so the dependency
# has to exist before gyp parses the file: a source-only mount would fail with
# "Cannot find module 'node-addon-api'".
if [ ! -d node_modules/node-addon-api ]; then
    echo "installing node dependencies (node_modules is missing)"
    if [ -f package-lock.json ]; then
        npm ci --ignore-scripts --no-audit --no-fund
    else
        npm install --ignore-scripts --no-audit --no-fund
    fi
fi
NODEDIR_ARGS=()
if [ -n "${npm_config_nodedir:-}" ]; then
    NODEDIR_ARGS=(--nodedir="${npm_config_nodedir}")
fi
rm -rf build
if [ -x ./node_modules/.bin/node-gyp ]; then
    ./node_modules/.bin/node-gyp rebuild "${NODEDIR_ARGS[@]}" >/tmp/node-printing-build.log 2>&1 || {
        echo "compilation failed:"
        tail -40 /tmp/node-printing-build.log
        exit 1
    }
else
    npx node-gyp rebuild "${NODEDIR_ARGS[@]}" >/tmp/node-printing-build.log 2>&1 || {
        echo "compilation failed:"
        tail -40 /tmp/node-printing-build.log
        exit 1
    }
fi
ls -l build/Release/nodeprinting.node

echo "### 2/8 start cupsd"
mkdir -p /run/cups
# A probe backend that writes the received document to the path in the device
# URI: Debian no longer ships the file: backend, and this makes the printed
# bytes verifiable.
install -m 755 -o root -g root "$WORKDIR/test/docker/backend-probe.sh" /usr/lib/cups/backend/npprobe
# Same script, second name: this one reports the page count of what reached the
# device instead of keeping the bytes, which is how a PDF and its n-up layout are
# checked. See the mode switch in backend-probe.sh.
install -m 755 -o root -g root "$WORKDIR/test/docker/backend-probe.sh" /usr/lib/cups/backend/nppdfprobe
ls -l /usr/lib/cups/backend/npprobe /usr/lib/cups/backend/nppdfprobe
if [ -f /etc/cups/cups-files.conf ]; then
    # FileDevice is needed for file: URIs.
    sed -i 's/^#*FileDevice.*/FileDevice yes/' /etc/cups/cups-files.conf
    grep -q "^FileDevice yes" /etc/cups/cups-files.conf || echo "FileDevice yes" >>/etc/cups/cups-files.conf
    grep -E "^(FileDevice)" /etc/cups/cups-files.conf
fi
# CUPS hides job-name and job-originating-user-name from everybody but the job
# owner (JobPrivateValues default). The test verifies those fields, so privacy
# is turned off here; the README documents the stock behaviour.
if [ -f /etc/cups/cupsd.conf ]; then
    sed -i 's/^\( *\)JobPrivateAccess .*/\1JobPrivateAccess all/;
            s/^\( *\)JobPrivateValues .*/\1JobPrivateValues none/' /etc/cups/cupsd.conf
    grep -E "^ *Job(PrivateAccess|PrivateValues)" /etc/cups/cupsd.conf
fi
# `lpstat -r` always exits 0, so the output has to be checked.
cups_is_up() { lpstat -r 2>/dev/null | grep -q "is running"; }
# A bad configuration makes cupsd exit immediately without a message.
cupsd -t 2>&1 | sed 's/^/config: /' || true
if command -v cupsd >/dev/null 2>&1 && ! cups_is_up; then
    # Launched directly: the init script does not work in every container.
    { nohup cupsd >/tmp/cupsd.out 2>&1 & }
fi
for _ in $(seq 1 40); do
    if cups_is_up; then
        break
    fi
    sleep 0.5
done
if ! cups_is_up; then
    echo "CUPS did not start" >&2
    echo "--- /var/log/cups/error_log" >&2
    tail -20 /var/log/cups/error_log 2>/dev/null >&2
    echo "--- /tmp/cupsd.out" >&2
    tail -20 /tmp/cupsd.out 2>/dev/null >&2
    exit 1
fi
lpstat -r

echo "### 3/8 create the virtual queues"
rm -f "$OUT_ACTIVE" "$OUT_HELD"
lpadmin -p "$QUEUE_ACTIVE" -E -v "npprobe:$OUT_ACTIVE" -m raw \
    -D "node-printing e2e queue" -L "test lab" 2>&1
lpadmin -p "$QUEUE_HELD" -E -v "npprobe:$OUT_HELD" -m raw \
    -D "node-printing disabled queue" 2>&1
lpadmin -d "$QUEUE_ACTIVE" 2>&1
# Defaults reported by Get-Printer-Attributes (raw queues have no PPD).
lpadmin -p "$QUEUE_ACTIVE" -o print-color-mode=monochrome 2>&1
# A disabled queue keeps its jobs pending, which is what job control needs.
cupsdisable "$QUEUE_HELD" 2>&1
# A queue with a real PPD: its defaults and driver options are read from the
# page description file, which is how actual printers are configured.
rm -f "$OUT_PPD"
lpadmin -p "$QUEUE_PPD" -E -v "npprobe:$OUT_PPD" \
    -P "$WORKDIR/test/fixtures/generic-printer.ppd" \
    -D "node-printing PPD queue" 2>&1
lpadmin -p "$QUEUE_PPD" -o Duplex=DuplexNoTumble -o cupsPrintQuality=High -o PageSize=A4 2>&1
# A queue whose backend reports what the device receives, used for the PDF and
# n-up checks: the same PPD, so cupsd runs pdftopdf and the document is laid out
# before it reaches the backend.
rm -f "$OUT_PDF"
lpadmin -p "$QUEUE_PDF" -E -v "nppdfprobe:$OUT_PDF" \
    -P "$WORKDIR/test/fixtures/generic-printer.ppd" \
    -D "node-printing rendered queue" 2>&1
lpstat -p "$QUEUE_ACTIVE" -p "$QUEUE_HELD" -p "$QUEUE_PPD" -p "$QUEUE_PDF"

if [ "${SKIP_TESTS:-0}" = "1" ]; then
    echo "SKIP_TESTS=1: environment ready, not running the test suite"
    exit 0
fi

echo "### 4/8 smoke test (no printer required)"
node --test --test-reporter=spec test/smoke.cjs

echo "### 5/8 the layout filter honours number-up (CUPS itself)"
# N-up is cupsd's pdftopdf rearranging the pages before the driver sees them, so
# it is checked against the filter the daemon runs, not against the queue: the
# chain a queue uses is its own business and not every PPD ends in PDF.
layout_pages() {
    # The filters live in CUPS' private directory, not in PATH.
    /usr/lib/cups/filter/pdftopdf 1 root docs 1 "number-up=$1 PageSize=A4" \
        "$WORKDIR/test/fixtures/pages-4.pdf" >/tmp/nup.pdf 2>/dev/null
    pdfinfo /tmp/nup.pdf 2>/dev/null | awk '/^Pages:/ {print $2}'
}
for n in 1 2 4; do
    pages=$(layout_pages "$n")
    expected=$((4 / n))
    if [ "$pages" != "$expected" ]; then
        echo "number-up=$n produced $pages page(s), expected $expected" >&2
        exit 1
    fi
    echo "number-up=$n: 4 pages -> $pages page(s)"
done

echo "### 6/8 spooler test against the real queues"
PRINTING_REQUIRE_SPOOLER=1 \
PRINTING_TEST_PRINTER="$QUEUE_ACTIVE" \
PRINTING_TEST_HELD_PRINTER="$QUEUE_HELD" \
PRINTING_TEST_PPD_PRINTER="$QUEUE_PPD" \
PRINTING_TEST_VERIFY_JOB_METADATA=1 \
PRINTING_TEST_BACKEND_FILE="$OUT_ACTIVE" \
PRINTING_TEST_RENDER_PRINTER="$QUEUE_PDF" \
PRINTING_TEST_RENDER_LOG="$OUT_PDF" \
node --test --test-reporter=spec test/spooler.cjs

echo "### 7/8 what the queues wrote to disk"
ls -l "$OUT_ACTIVE" "$OUT_HELD" 2>&1 || true
echo "--- first bytes of the active queue output ---"
head -c 240 "$OUT_ACTIVE" | cat -v

echo "### 8/8 spooler state after the test"
lpstat -W all -o 2>&1 | tail -20

echo "E2E OK"
