#ifndef PRINTER_MANAGER_HPP
#define PRINTER_MANAGER_HPP

#include <cctype>
#include <map>
#include <string>
#include <vector>

/**
 * Cross-platform printer interface, implemented once per platform:
 *
 *   src/win/WinPrinterManager.cpp      Windows  (Winspool / GDI / DEVMODE)
 *   src/posix/PosixPrinterManager.cpp  Linux & macOS (CUPS + PPD)
 *
 * Only one of the two is compiled; binding.gyp selects it by OS and both
 * provide createPrinterManager(). The N-API layer (src/node_printer.cpp) only
 * ever talks to PrinterManager, so it stays platform independent.
 *
 * Conventions every implementation must follow:
 *   - every std::string is UTF-8; the Windows implementation converts to and
 *     from UTF-16 internally (CP_UTF8), CUPS is UTF-8 natively
 *   - a method returns an empty string on success, or a human readable error
 *     message on failure; exceptions never cross this interface
 *   - out parameters are only meaningful when the returned error is empty
 *   - no method may abort the process or leak memory on an error path
 *   - job commands are normalised with normaliseJobCommand() before dispatch,
 *     so callers may pass any case or surrounding whitespace
 */

typedef std::string PrinterName; // UTF-8 printer queue name

enum Orientation
{
    PORTRAIT = 0,
    LANDSCAPE
};

enum Duplex
{
    SIMPLEX = 0,
    VERTICAL,  // long edge binding
    HORIZONTAL // short edge binding
};

enum Color
{
    MONOCHROME = 0,
    COLOR
};

enum PrintQuality
{
    DRAFT = 0,
    LOW,
    MEDIUM,
    HIGH
};

/** A print job, normalised across platforms. */
struct JobInfo
{
    int id = 0;
    std::string name;        // document title
    std::string printerName; // queue the job belongs to
    std::string user;        // submitting user, as reported by the spooler
    std::string format;      // RAW, TEXT, PDF, POSTSCRIPT, ... or the raw MIME type
    std::string state;       // pending|processing|held|stopped|canceled|aborted|completed|unknown
    std::string status;      // human readable summary, e.g. "PRINTING"
    std::vector<std::string> statusArray; // canonical reasons, e.g. {"PRINTING","PENDING"}
    int priority = 0;
    double size = 0;         // document size in bytes
    int position = 0;        // 1 based position in the queue, 0 when unknown
    int totalPages = 0;      // pages, 0 when unknown
    int pagesPrinted = 0;    // pages already printed, 0 when unknown
    double submittedTime = -1;  // milliseconds since epoch, -1 when unknown
    double completedTime = -1;  // milliseconds since epoch, -1 when unknown
    double processingTime = -1; // milliseconds since epoch, -1 when unknown
};

/** A printer queue, normalised across platforms. */
struct PrinterInfo
{
    std::string name;
    std::string instance;    // CUPS instance, empty on Windows
    std::string server;      // print server / host, empty for local queues
    std::string shareName;
    std::string portName;
    std::string driverName;  // driver name (Windows), make and model (CUPS)
    std::string location;
    std::string comment;
    std::string uri;         // device URI (CUPS), port based URI on Windows
    std::string state;       // idle|processing|stopped|unknown
    bool isDefault = false;
    bool isShared = false;
    bool isLocal = true;
    bool acceptsJobs = true;
    int status = 0;          // raw platform status code
    std::vector<std::string> statusArray;    // canonical status names
    int attributes = 0;      // raw platform attribute bitmask (Windows), 0 on posix
    std::vector<std::string> attributeArray; // canonical attribute names (Windows)
    int averagePPM = 0;      // pages per minute, 0 when unknown (Windows)
    int cJobs = 0;           // jobs currently queued for this printer
    int defaultPriority = 0;
    int startTime = 0;
    int untilTime = 0;
    std::map<std::string, std::string> options; // raw platform options
};

/** Printer default configuration (Windows DEVMODE / CUPS PPD defaults). */
struct PrinterDevMode
{
    std::string deviceName;
    std::string paperSize;    // "A4", "LETTER", ... empty when unknown
    int paperSizeCode = 0;    // raw platform code (DMPAPER_* / media keyword)
    std::string mediaType;    // e.g. "Plain", "Glossy", empty when unknown
    Orientation orientation = PORTRAIT;
    Duplex duplex = SIMPLEX;
    Color color = MONOCHROME;
    PrintQuality printQuality = MEDIUM;
    int copies = 1;
    bool collate = false;
    int scale = 100;
    std::string defaultSource; // "Auto", "Tray 1", ... empty when unknown
    int defaultSourceCode = 0; // raw platform code (DMBIN_* / InputSlot keyword)
    int resolutionX = 0;       // dpi, 0 when unknown
    int resolutionY = 0;       // dpi, 0 when unknown
};

/** One resolution the device supports, in dots per inch. */
struct Resolution
{
    int x = 0;
    int y = 0;
};

/**
 * What a queue can do, as opposed to how it is configured (PrinterDevMode).
 *
 * Every list is empty when the queue does not report the capability, so a caller
 * can offer a drop-down from a non empty list and fall back to free text
 * otherwise. Two values are always present because every device can do them:
 * SIMPLEX in duplexModes and MONOCHROME in colorModes.
 */
struct PrinterCapabilities
{
    std::vector<std::string> paperSizes;  // canonical names: "A4", "LETTER"... or the driver text
    std::vector<std::string> mediaTypes;  // "Plain", "Glossy"...
    std::vector<std::string> inputSlots;  // "Auto", "Tray 1", "Manual"...
    std::vector<std::string> duplexModes; // subset of SIMPLEX | VERTICAL | HORIZONTAL
    std::vector<std::string> colorModes;  // subset of MONOCHROME | COLOR
    std::vector<Resolution> resolutions;  // dpi pairs, empty when unknown
    bool pageRanges = false;              // can page ranges be set per job?
    // What the platform reports, without normalisation: PPD option keywords,
    // IPP attribute values or the driver's own strings.
    std::map<std::string, std::vector<std::string> > raw;
};

/**
 * Per job overrides of the queue configuration.
 *
 * The vocabulary is deliberately the same one PrinterDevMode uses, so a caller
 * can read getPrinterDevMode(), change a field and pass it back. An empty
 * string means "keep the queue default", which is why an all-default
 * PrintOptions produces exactly the behaviour of the 2.0 API.
 */
struct PrintOptions
{
    int copies = 0;           // 0 = queue default
    std::string duplex;       // "" | SIMPLEX | VERTICAL (long edge) | HORIZONTAL (short edge)
    std::string paperSize;    // "" | A4 | LETTER | ... (see getPrinterDevMode)
    std::string mediaType;    // "" | Plain | Glossy | ...
    std::string orientation;  // "" | PORTRAIT | LANDSCAPE
    std::string pageRange;    // "" | "1-3,7" (CUPS only: no Winspool equivalent)
    int collate = -1;         // -1 = queue default
    std::string color;        // "" | COLOR | MONOCHROME
    int numberUp = 0;         // 0 = queue default; 1, 2, 4, 6, 9, 16 pages per sheet

    /** True when the caller asked for anything at all. */
    bool empty() const
    {
        return copies <= 0 && duplex.empty() && paperSize.empty() && mediaType.empty() &&
               orientation.empty() && pageRange.empty() && collate < 0 && color.empty() &&
               numberUp == 0;
    }
};

/* ------------------------------------------------------------------ */
/* shared header-only helpers                                         */
/* ------------------------------------------------------------------ */

/** Upper case ASCII copy, used to normalise job commands and formats. */
inline std::string toUpperAscii(const std::string &value)
{
    std::string result(value);
    for (size_t i = 0; i < result.size(); ++i)
    {
        if (result[i] >= 'a' && result[i] <= 'z')
        {
            result[i] = static_cast<char>(result[i] - 'a' + 'A');
        }
    }
    return result;
}

/** Trim ASCII whitespace: "  resume " -> "resume". Uses isspace, so the
 *  whitespace set is not spelled out as escapes in the source. */
inline std::string trimAscii(const std::string &value)
{
    size_t begin = 0;
    size_t end = value.size();
    while (begin < end && std::isspace(static_cast<unsigned char>(value[begin])) != 0)
    {
        ++begin;
    }
    while (end > begin && std::isspace(static_cast<unsigned char>(value[end - 1])) != 0)
    {
        --end;
    }
    return value.substr(begin, end - begin);
}

/** Trim ASCII whitespace and upper case: "  resume " -> "RESUME". */
inline std::string normaliseJobCommand(const std::string &value)
{
    return toUpperAscii(trimAscii(value));
}

/**
 * Validates and normalises per job print options, once for both backends.
 *
 * Returns an empty string when the options are usable, or a message naming the
 * offending field. The accepted values are the ones getPrinterDevMode() reports,
 * plus the usual aliases (ONE-SIDED, LONG-EDGE, SHORT-EDGE), so a value read
 * from the queue can always be passed straight back.
 */
inline std::string normalisePrintOptions(PrintOptions &options)
{
    if (options.copies < 0)
    {
        return "copies must be a positive number";
    }
    if (options.copies > 9999)
    {
        return "copies must not be greater than 9999";
    }

    if (!options.duplex.empty())
    {
        std::string duplex = normaliseJobCommand(options.duplex);
        if (duplex == "ONE-SIDED" || duplex == "SINGLE-SIDED")
        {
            duplex = "SIMPLEX";
        }
        else if (duplex == "LONG-EDGE" || duplex == "DUPLEX")
        {
            duplex = "VERTICAL";
        }
        else if (duplex == "SHORT-EDGE")
        {
            duplex = "HORIZONTAL";
        }
        if (duplex != "SIMPLEX" && duplex != "VERTICAL" && duplex != "HORIZONTAL")
        {
            return "unsupported duplex \"" + options.duplex +
                   "\"; accepted values are SIMPLEX, VERTICAL, HORIZONTAL";
        }
        options.duplex = duplex;
    }

    if (!options.orientation.empty())
    {
        std::string orientation = normaliseJobCommand(options.orientation);
        if (orientation != "PORTRAIT" && orientation != "LANDSCAPE")
        {
            return "unsupported orientation \"" + options.orientation +
                   "\"; accepted values are PORTRAIT, LANDSCAPE";
        }
        options.orientation = orientation;
    }

    options.paperSize = trimAscii(options.paperSize);
    options.mediaType = trimAscii(options.mediaType);

    if (!options.color.empty())
    {
        std::string color = normaliseJobCommand(options.color);
        if (color == "GREY" || color == "GRAY" || color == "B/W" || color == "BW")
        {
            color = "MONOCHROME";
        }
        else if (color == "COLOUR")
        {
            color = "COLOR";
        }
        if (color != "COLOR" && color != "MONOCHROME")
        {
            return "unsupported color \"" + options.color +
                   "\"; accepted values are COLOR, MONOCHROME";
        }
        options.color = color;
    }

    if (options.numberUp != 0)
    {
        // N-up is a layout the pages get rearranged into: only the values the
        // printing systems implement are accepted, so a typo cannot silently print
        // one page per sheet when four were asked for.
        const int accepted[] = {1, 2, 4, 6, 9, 16};
        bool known = false;
        for (size_t i = 0; i < sizeof(accepted) / sizeof(accepted[0]); ++i)
        {
            if (options.numberUp == accepted[i])
            {
                known = true;
                break;
            }
        }
        if (!known)
        {
            return "unsupported numberUp \"" + std::to_string(options.numberUp) +
                   "\"; accepted values are 1, 2, 4, 6, 9, 16 pages per sheet";
        }
    }

    if (!options.pageRange.empty())
    {
        std::string range = trimAscii(options.pageRange);
        bool valid = !range.empty();
        for (size_t i = 0; i < range.size() && valid; ++i)
        {
            const char c = range[i];
            valid = (c >= '0' && c <= '9') || c == '-' || c == ',' || c == ' ';
        }
        if (!valid)
        {
            return "invalid pageRange \"" + options.pageRange +
                   "\"; use page numbers and ranges, e.g. \"1-3,7\"";
        }
        options.pageRange = range;
    }

    return std::string();
}

/** Canonical job commands; implementations support a documented subset. */
inline const std::vector<std::string> &allJobCommands()
{
    static const std::vector<std::string> commands = {
        "CANCEL", "PAUSE", "RESUME", "RESTART", "DELETE", "HOLD", "RELEASE",
        "RETAIN", "SENT-TO-PRINTER", "LAST-PAGE-EJECTED"};
    return commands;
}

/** Canonical queue actions; implementations support a documented subset. */
inline const std::vector<std::string> &allQueueActions()
{
    static const std::vector<std::string> actions = {"PAUSE", "RESUME", "PURGE"};
    return actions;
}

inline const char *orientationToString(Orientation value)
{
    return value == LANDSCAPE ? "LANDSCAPE" : "PORTRAIT";
}

inline const char *duplexToString(Duplex value)
{
    switch (value)
    {
    case VERTICAL:
        return "VERTICAL";
    case HORIZONTAL:
        return "HORIZONTAL";
    default:
        return "SIMPLEX";
    }
}

inline const char *colorToString(Color value)
{
    return value == COLOR ? "COLOR" : "MONOCHROME";
}

inline const char *printQualityToString(PrintQuality value)
{
    switch (value)
    {
    case DRAFT:
        return "DRAFT";
    case LOW:
        return "LOW";
    case HIGH:
        return "HIGH";
    default:
        return "MEDIUM";
    }
}

/* ------------------------------------------------------------------ */
/* the platform interface                                             */
/* ------------------------------------------------------------------ */

class PrinterManager
{
public:
    virtual ~PrinterManager() {}

    /** Every print queue known to the spooler. */
    virtual std::string getPrinters(std::vector<PrinterInfo> &printers) = 0;

    /** Name of the default queue; empty when none is configured. */
    virtual std::string getDefaultPrinterName(PrinterName &printerName) = 0;

    /** One queue by name ("queue/instance" accepted on posix). */
    virtual std::string getOnePrinter(const PrinterName &name, PrinterInfo &printer) = 0;

    /** Default configuration of a queue (paper, duplex, colour, quality...). */
    virtual std::string getPrinterDevMode(const PrinterName &name, PrinterDevMode &devMode) = 0;

    /** What a queue can do: available paper, trays, duplex, colour, resolutions.
     *  Empty lists when the queue reports nothing; a missing queue or a dead
     *  spooler is the only failure. */
    virtual std::string getPrinterCapabilities(const PrinterName &name,
                                               PrinterCapabilities &capabilities) = 0;

    /** Driver options: Windows printer data / CUPS PPD choices. Best effort. */
    virtual std::string getPrinterDriverOptions(const PrinterName &name,
                                                std::map<std::string, std::map<std::string, bool> > &options) = 0;

    /** Jobs of a queue; an empty printerName means every queue.
     *  includeCompleted adds finished and cancelled jobs. */
    virtual std::string getJobs(const PrinterName &name, bool includeCompleted,
                                std::vector<JobInfo> &jobs) = 0;

    /** One job of a queue by id. */
    virtual std::string getOneJob(const PrinterName &name, int jobId, JobInfo &job) = 0;

    /** Control a job: CANCEL, PAUSE, RESUME, RESTART, DELETE, HOLD, RELEASE...
     *  The command outcome is reported in `done`. */
    virtual std::string setJob(const PrinterName &name, int jobId,
                               const std::string &command, bool &done) = 0;

    /** Control a whole queue: PAUSE, RESUME or PURGE (delete every queued job).
     *  The outcome is reported in `done`. */
    virtual std::string setQueueState(const PrinterName &name, const std::string &action,
                                      bool &done) = 0;

    /** Makes the queue the default destination of the system. */
    virtual std::string setDefaultPrinter(const PrinterName &name) = 0;

    /** Queue actions accepted by setQueueState on this platform. */
    virtual std::vector<std::string> getSupportedQueueActions() = 0;

    /** Send a buffer/text to a queue; returns the spooler job id.
     *  `options` overrides the queue configuration for this job only. */
    virtual std::string printDirect(const PrinterName &name, const std::string &docName,
                                    const std::string &type, const std::string &data,
                                    const PrintOptions &options, int &jobId) = 0;

    /** Send a file to a queue; returns the spooler job id. */
    virtual std::string printFile(const PrinterName &name, const std::string &docName,
                                  const std::string &type, const std::string &filename,
                                  const PrintOptions &options, int &jobId) = 0;

    /** Data types accepted by printDirect/printFile on this platform. */
    virtual std::vector<std::string> getSupportedPrintFormats() = 0;

    /** Job commands accepted by setJob on this platform. */
    virtual std::vector<std::string> getSupportedJobCommands() = 0;

    /** Print options honoured by printDirect/printFile on this platform. */
    virtual std::vector<std::string> getSupportedPrintOptions() = 0;
};

/** Factory implemented by each platform file. Caller owns the pointer. */
PrinterManager *createPrinterManager();

#endif // PRINTER_MANAGER_HPP
