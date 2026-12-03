/**
 * N-API layer of node-printing.
 *
 * This file is platform independent: it only talks to PrinterManager
 * (src/PrinterManager.hpp), which has one implementation per platform
 * (Winspool on Windows, CUPS on Linux and macOS).
 *
 * A successful call returns data. A failing call throws a JS Error whose
 * message comes straight from the spooler, so the caller always knows why a
 * print, a cancel or a listing failed.
 */

#include "node_printer.hpp"

#include "PrinterManager.hpp"

#include <napi.h>

#include <map>
#include <memory>
#include <string>
#include <vector>

namespace
{

/* ------------------------------------------------------------------ */
/* argument helpers                                                   */
/* ------------------------------------------------------------------ */

/** Reads a string argument as UTF-8 (mandatory or optional). */
bool readString(const Napi::CallbackInfo &info, size_t index, const char *name,
                std::string &out, bool mandatory)
{
    Napi::Env env = info.Env();
    if (info.Length() <= index || info[index].IsUndefined() || info[index].IsNull())
    {
        if (!mandatory)
        {
            out.clear();
            return true;
        }
        Napi::TypeError::New(env, std::string(name) + " is required and must be a string")
            .ThrowAsJavaScriptException();
        return false;
    }
    if (!info[index].IsString())
    {
        Napi::TypeError::New(env, std::string(name) + " must be a string")
            .ThrowAsJavaScriptException();
        return false;
    }
    out = info[index].As<Napi::String>().Utf8Value();
    return true;
}

/** Reads a mandatory integer argument. */
bool readInt(const Napi::CallbackInfo &info, size_t index, const char *name, int &out)
{
    Napi::Env env = info.Env();
    if (info.Length() <= index || !info[index].IsNumber())
    {
        Napi::TypeError::New(env, std::string(name) + " is required and must be a number")
            .ThrowAsJavaScriptException();
        return false;
    }
    out = info[index].As<Napi::Number>().Int32Value();
    return true;
}

/** Reads an optional boolean argument. */
bool readBool(const Napi::CallbackInfo &info, size_t index, bool fallback, bool &out)
{
    if (info.Length() <= index || info[index].IsUndefined() || info[index].IsNull())
    {
        out = fallback;
        return true;
    }
    if (!info[index].IsBoolean())
    {
        Napi::TypeError::New(info.Env(), "argument must be a boolean")
            .ThrowAsJavaScriptException();
        return false;
    }
    out = info[index].As<Napi::Boolean>().Value();
    return true;
}

/** Reads a string property of an options object, if present. */
bool readOptionString(Napi::Object options, const char *key, std::string &out,
                      std::string &error)
{
    if (!options.Has(key))
    {
        return true;
    }
    Napi::Value value = options.Get(key);
    if (value.IsUndefined() || value.IsNull())
    {
        out.clear();
        return true;
    }
    if (!value.IsString())
    {
        error = std::string("printOptions.") + key + " must be a string";
        return false;
    }
    out = value.As<Napi::String>().Utf8Value();
    return true;
}

/** Reads a numeric property that accepts a number, only when it is present. */
bool readOptionNumber(Napi::Object options, const char *key, int &out, std::string &error)
{
    if (!options.Has(key) || options.Get(key).IsUndefined() || options.Get(key).IsNull())
    {
        return true;
    }
    Napi::Value value = options.Get(key);
    if (!value.IsNumber())
    {
        error = std::string("printOptions.") + key + " must be a number";
        return false;
    }
    const double number = value.As<Napi::Number>().DoubleValue();
    if (number < 0 || number != static_cast<int>(number))
    {
        error = std::string("printOptions.") + key + " must be a whole number";
        return false;
    }
    out = static_cast<int>(number);
    return true;
}

/**
 * Reads the optional per job options object.
 *
 * Unknown keys are refused: a typo (duplexe, copy) would otherwise be ignored
 * silently and the document would print with the queue defaults, which is the
 * worst possible outcome for a printing library.
 */
bool readPrintOptions(const Napi::CallbackInfo &info, size_t index, PrintOptions &out,
                      std::string &error)
{
    out = PrintOptions();
    error.clear();

    if (info.Length() <= index || info[index].IsUndefined() || info[index].IsNull())
    {
        return true;
    }
    if (!info[index].IsObject() || info[index].IsArray())
    {
        error = "printOptions must be an object";
        return false;
    }

    Napi::Object options = info[index].As<Napi::Object>();
    if (!readOptionString(options, "duplex", out.duplex, error) ||
        !readOptionString(options, "paperSize", out.paperSize, error) ||
        !readOptionString(options, "mediaType", out.mediaType, error) ||
        !readOptionString(options, "orientation", out.orientation, error) ||
        !readOptionString(options, "pageRange", out.pageRange, error) ||
        !readOptionString(options, "color", out.color, error) ||
        !readOptionNumber(options, "numberUp", out.numberUp, error))
    {
        return false;
    }

    if (options.Has("copies") && !options.Get("copies").IsUndefined())
    {
        Napi::Value copies = options.Get("copies");
        if (!copies.IsNumber())
        {
            error = "printOptions.copies must be a number";
            return false;
        }
        out.copies = copies.As<Napi::Number>().Int32Value();
    }

    if (options.Has("collate") && !options.Get("collate").IsUndefined())
    {
        Napi::Value collate = options.Get("collate");
        if (!collate.IsBoolean())
        {
            error = "printOptions.collate must be a boolean";
            return false;
        }
        out.collate = collate.As<Napi::Boolean>().Value() ? 1 : 0;
    }

    static const char *known[] = {"copies",      "duplex",     "paperSize", "mediaType",
                                  "orientation", "pageRange",  "collate",   "color",
                                  "numberUp"};
    Napi::Array keys = options.GetPropertyNames();
    for (uint32_t i = 0; i < keys.Length(); ++i)
    {
        const std::string key = keys.Get(i).As<Napi::String>().Utf8Value();
        bool accepted = false;
        for (size_t k = 0; k < sizeof(known) / sizeof(known[0]); ++k)
        {
            if (key == known[k])
            {
                accepted = true;
                break;
            }
        }
        if (!accepted)
        {
            error = "unknown print option \"" + key +
                    "\"; accepted options are copies, duplex, paperSize, mediaType, "
                    "orientation, pageRange, collate";
            return false;
        }
    }

    return true;
}

/** Reads a string, a Buffer or a TypedArray as raw bytes. */
bool readData(const Napi::CallbackInfo &info, size_t index, const char *name, std::string &out)
{
    Napi::Env env = info.Env();
    if (info.Length() <= index)
    {
        Napi::TypeError::New(env, std::string(name) + " is required").ThrowAsJavaScriptException();
        return false;
    }
    if (info[index].IsString())
    {
        out = info[index].As<Napi::String>().Utf8Value();
        return true;
    }
    if (info[index].IsBuffer())
    {
        Napi::Buffer<char> buffer = info[index].As<Napi::Buffer<char> >();
        out.assign(buffer.Data(), buffer.Length());
        return true;
    }
    if (info[index].IsTypedArray())
    {
        Napi::TypedArray array = info[index].As<Napi::TypedArray>();
        Napi::ArrayBuffer buffer = array.ArrayBuffer();
        out.assign(static_cast<const char *>(buffer.Data()) + array.ByteOffset(),
                   array.ByteLength());
        return true;
    }
    Napi::TypeError::New(env, std::string(name) + " must be a string, a Buffer or a TypedArray")
        .ThrowAsJavaScriptException();
    return false;
}

/* ------------------------------------------------------------------ */
/* JS object builders                                                 */
/* ------------------------------------------------------------------ */

Napi::Value toDate(Napi::Env env, double milliseconds)
{
    if (milliseconds < 0)
    {
        return env.Null();
    }
    return Napi::Date::New(env, milliseconds);
}

Napi::Array toArray(Napi::Env env, const std::vector<std::string> &values)
{
    Napi::Array result = Napi::Array::New(env, values.size());
    for (size_t i = 0; i < values.size(); ++i)
    {
        result.Set(static_cast<uint32_t>(i), Napi::String::New(env, values[i]));
    }
    return result;
}

Napi::Object printerToObject(Napi::Env env, const PrinterInfo &printer)
{
    Napi::Object result = Napi::Object::New(env);
    result.Set("name", Napi::String::New(env, printer.name));
    result.Set("instance", printer.instance.empty()
                               ? Napi::Value(env.Null())
                               : Napi::Value(Napi::String::New(env, printer.instance)));
    result.Set("server", Napi::String::New(env, printer.server));
    result.Set("shareName", Napi::String::New(env, printer.shareName));
    result.Set("portName", Napi::String::New(env, printer.portName));
    result.Set("driverName", Napi::String::New(env, printer.driverName));
    result.Set("location", Napi::String::New(env, printer.location));
    result.Set("comment", Napi::String::New(env, printer.comment));
    result.Set("uri", Napi::String::New(env, printer.uri));
    result.Set("state", Napi::String::New(env, printer.state));
    result.Set("isDefault", Napi::Boolean::New(env, printer.isDefault));
    result.Set("isShared", Napi::Boolean::New(env, printer.isShared));
    result.Set("isLocal", Napi::Boolean::New(env, printer.isLocal));
    result.Set("acceptsJobs", Napi::Boolean::New(env, printer.acceptsJobs));
    result.Set("status", Napi::Number::New(env, printer.status));
    result.Set("statusArray", toArray(env, printer.statusArray));
    result.Set("attributes", Napi::Number::New(env, printer.attributes));
    result.Set("attributeArray", toArray(env, printer.attributeArray));
    result.Set("averagePPM", Napi::Number::New(env, printer.averagePPM));
    result.Set("cJobs", Napi::Number::New(env, printer.cJobs));
    result.Set("defaultPriority", Napi::Number::New(env, printer.defaultPriority));
    result.Set("startTime", Napi::Number::New(env, printer.startTime));
    result.Set("untilTime", Napi::Number::New(env, printer.untilTime));

    Napi::Object options = Napi::Object::New(env);
    for (std::map<std::string, std::string>::const_iterator it = printer.options.begin();
         it != printer.options.end(); ++it)
    {
        options.Set(it->first, Napi::String::New(env, it->second));
    }
    result.Set("options", options);
    return result;
}

Napi::Object jobToObject(Napi::Env env, const JobInfo &job)
{
    Napi::Object result = Napi::Object::New(env);
    result.Set("id", Napi::Number::New(env, job.id));
    result.Set("name", Napi::String::New(env, job.name));
    result.Set("printerName", Napi::String::New(env, job.printerName));
    result.Set("user", Napi::String::New(env, job.user));
    result.Set("format", Napi::String::New(env, job.format));
    result.Set("state", Napi::String::New(env, job.state));
    result.Set("status", Napi::String::New(env, job.status));
    result.Set("statusArray", toArray(env, job.statusArray));
    result.Set("priority", Napi::Number::New(env, job.priority));
    result.Set("size", Napi::Number::New(env, job.size));
    result.Set("position", Napi::Number::New(env, job.position));
    result.Set("totalPages", Napi::Number::New(env, job.totalPages));
    result.Set("pagesPrinted", Napi::Number::New(env, job.pagesPrinted));
    result.Set("submittedTime", toDate(env, job.submittedTime));
    result.Set("completedTime", toDate(env, job.completedTime));
    result.Set("processingTime", toDate(env, job.processingTime));
    return result;
}

Napi::Object devModeToObject(Napi::Env env, const PrinterDevMode &devMode)
{
    Napi::Object result = Napi::Object::New(env);
    result.Set("deviceName", Napi::String::New(env, devMode.deviceName));
    result.Set("paperSize", Napi::String::New(env, devMode.paperSize));
    result.Set("paperSizeCode", Napi::Number::New(env, devMode.paperSizeCode));
    result.Set("mediaType", Napi::String::New(env, devMode.mediaType));
    result.Set("orientation", Napi::String::New(env, orientationToString(devMode.orientation)));
    result.Set("duplex", Napi::String::New(env, duplexToString(devMode.duplex)));
    result.Set("color", Napi::String::New(env, colorToString(devMode.color)));
    result.Set("printQuality", Napi::String::New(env, printQualityToString(devMode.printQuality)));
    result.Set("copies", Napi::Number::New(env, devMode.copies));
    result.Set("collate", Napi::Boolean::New(env, devMode.collate));
    result.Set("scale", Napi::Number::New(env, devMode.scale));
    result.Set("defaultSource", Napi::String::New(env, devMode.defaultSource));
    result.Set("defaultSourceCode", Napi::Number::New(env, devMode.defaultSourceCode));
    result.Set("resolutionX", Napi::Number::New(env, devMode.resolutionX));
    result.Set("resolutionY", Napi::Number::New(env, devMode.resolutionY));
    return result;
}

Napi::Object capabilitiesToObject(Napi::Env env, const PrinterCapabilities &capabilities)
{
    Napi::Object result = Napi::Object::New(env);
    result.Set("paperSizes", toArray(env, capabilities.paperSizes));
    result.Set("mediaTypes", toArray(env, capabilities.mediaTypes));
    result.Set("inputSlots", toArray(env, capabilities.inputSlots));
    result.Set("duplexModes", toArray(env, capabilities.duplexModes));
    result.Set("colorModes", toArray(env, capabilities.colorModes));

    Napi::Array resolutions = Napi::Array::New(env, capabilities.resolutions.size());
    for (size_t i = 0; i < capabilities.resolutions.size(); ++i)
    {
        Napi::Object resolution = Napi::Object::New(env);
        resolution.Set("x", Napi::Number::New(env, capabilities.resolutions[i].x));
        resolution.Set("y", Napi::Number::New(env, capabilities.resolutions[i].y));
        resolutions.Set(static_cast<uint32_t>(i), resolution);
    }
    result.Set("resolutions", resolutions);

    result.Set("pageRanges", Napi::Boolean::New(env, capabilities.pageRanges));

    // The unnormalised lists the platform reported: PPD keywords, IPP values or
    // the driver strings. Always an object, empty when there is nothing to say.
    Napi::Object raw = Napi::Object::New(env);
    for (std::map<std::string, std::vector<std::string> >::const_iterator it =
             capabilities.raw.begin();
         it != capabilities.raw.end(); ++it)
    {
        raw.Set(it->first, toArray(env, it->second));
    }
    result.Set("raw", raw);
    return result;
}

/* ------------------------------------------------------------------ */
/* error plumbing                                                     */
/* ------------------------------------------------------------------ */

std::unique_ptr<PrinterManager> newManager()
{
    return std::unique_ptr<PrinterManager>(createPrinterManager());
}

/** Throws a JS Error carrying the spooler message. */
Napi::Value fail(Napi::Env env, const std::string &message)
{
    Napi::Error::New(env, message).ThrowAsJavaScriptException();
    return env.Undefined();
}

/* ------------------------------------------------------------------ */
/* asynchronous printing                                              */
/* ------------------------------------------------------------------ */

/** Runs a print on the libuv thread pool so the event loop keeps running. */
class PrintWorker : public Napi::AsyncWorker
{
public:
    PrintWorker(Napi::Env env, const Napi::Promise::Deferred &deferred, bool fromFile,
                const std::string &printer, const std::string &docName,
                const std::string &type, const std::string &payload,
                const PrintOptions &options)
        : Napi::AsyncWorker(env),
          _deferred(deferred),
          _fromFile(fromFile),
          _printer(printer),
          _docName(docName),
          _type(type),
          _payload(payload),
          _options(options),
          _jobId(0)
    {
    }

    void Execute() override
    {
        std::unique_ptr<PrinterManager> manager = newManager();
        std::string error =
            _fromFile ? manager->printFile(_printer, _docName, _type, _payload, _options, _jobId)
                      : manager->printDirect(_printer, _docName, _type, _payload, _options, _jobId);
        if (!error.empty())
        {
            SetError(error);
        }
    }

    void OnOK() override
    {
        _deferred.Resolve(Napi::Number::New(Env(), _jobId));
    }

    void OnError(const Napi::Error &error) override
    {
        _deferred.Reject(error.Value());
    }

private:
    Napi::Promise::Deferred _deferred;
    bool _fromFile;
    std::string _printer;
    std::string _docName;
    std::string _type;
    std::string _payload;
    PrintOptions _options;
    int _jobId;
};

} // namespace

/* ------------------------------------------------------------------ */
/* exported functions                                                 */
/* ------------------------------------------------------------------ */

Napi::Value GetPrinters(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::unique_ptr<PrinterManager> manager = newManager();

    std::vector<PrinterInfo> printers;
    std::string error = manager->getPrinters(printers);
    if (!error.empty())
    {
        return fail(env, error);
    }

    Napi::Array result = Napi::Array::New(env, printers.size());
    for (size_t i = 0; i < printers.size(); ++i)
    {
        result.Set(static_cast<uint32_t>(i), printerToObject(env, printers[i]));
    }
    return result;
}

Napi::Value GetDefaultPrinterName(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::unique_ptr<PrinterManager> manager = newManager();

    PrinterName name;
    std::string error = manager->getDefaultPrinterName(name);
    if (!error.empty())
    {
        return fail(env, error);
    }
    return Napi::String::New(env, name);
}

Napi::Value GetPrinter(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::string name;
    if (!readString(info, 0, "printerName", name, true))
    {
        return env.Undefined();
    }

    std::unique_ptr<PrinterManager> manager = newManager();
    PrinterInfo printer;
    std::string error = manager->getOnePrinter(name, printer);
    if (!error.empty())
    {
        return fail(env, error);
    }
    return printerToObject(env, printer);
}

Napi::Value GetPrinterDevMode(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::string name;
    if (!readString(info, 0, "printerName", name, true))
    {
        return env.Undefined();
    }

    std::unique_ptr<PrinterManager> manager = newManager();
    PrinterDevMode devMode;
    std::string error = manager->getPrinterDevMode(name, devMode);
    if (!error.empty())
    {
        return fail(env, error);
    }
    return devModeToObject(env, devMode);
}

Napi::Value GetPrinterCapabilities(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::string name;
    if (!readString(info, 0, "printerName", name, true))
    {
        return env.Undefined();
    }

    std::unique_ptr<PrinterManager> manager = newManager();
    PrinterCapabilities capabilities;
    std::string error = manager->getPrinterCapabilities(name, capabilities);
    if (!error.empty())
    {
        return fail(env, error);
    }
    return capabilitiesToObject(env, capabilities);
}

Napi::Value GetPrinterDriverOptions(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::string name;
    if (!readString(info, 0, "printerName", name, true))
    {
        return env.Undefined();
    }

    std::unique_ptr<PrinterManager> manager = newManager();
    std::map<std::string, std::map<std::string, bool> > options;
    std::string error = manager->getPrinterDriverOptions(name, options);
    if (!error.empty())
    {
        return fail(env, error);
    }

    Napi::Object result = Napi::Object::New(env);
    for (std::map<std::string, std::map<std::string, bool> >::const_iterator it = options.begin();
         it != options.end(); ++it)
    {
        Napi::Object choices = Napi::Object::New(env);
        for (std::map<std::string, bool>::const_iterator choice = it->second.begin();
             choice != it->second.end(); ++choice)
        {
            choices.Set(choice->first, Napi::Boolean::New(env, choice->second));
        }
        result.Set(it->first, choices);
    }
    return result;
}

/** getJobs([printerName][, includeCompleted]) */
Napi::Value GetJobs(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::string name;
    bool includeCompleted = false;

    if (info.Length() > 0 && info[0].IsBoolean())
    {
        if (!readBool(info, 0, false, includeCompleted))
        {
            return env.Undefined();
        }
    }
    else
    {
        if (!readString(info, 0, "printerName", name, false))
        {
            return env.Undefined();
        }
        if (!readBool(info, 1, false, includeCompleted))
        {
            return env.Undefined();
        }
    }

    std::unique_ptr<PrinterManager> manager = newManager();
    std::vector<JobInfo> jobs;
    std::string error = manager->getJobs(name, includeCompleted, jobs);
    if (!error.empty())
    {
        return fail(env, error);
    }

    Napi::Array result = Napi::Array::New(env, jobs.size());
    for (size_t i = 0; i < jobs.size(); ++i)
    {
        result.Set(static_cast<uint32_t>(i), jobToObject(env, jobs[i]));
    }
    return result;
}

Napi::Value GetJob(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::string name;
    int jobId = 0;
    if (!readString(info, 0, "printerName", name, true) || !readInt(info, 1, "jobId", jobId))
    {
        return env.Undefined();
    }

    std::unique_ptr<PrinterManager> manager = newManager();
    JobInfo job;
    std::string error = manager->getOneJob(name, jobId, job);
    if (!error.empty())
    {
        return fail(env, error);
    }
    return jobToObject(env, job);
}

/** setJob(printerName, jobId, command) */
Napi::Value SetJob(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::string name;
    std::string command;
    int jobId = 0;
    if (!readString(info, 0, "printerName", name, true) || !readInt(info, 1, "jobId", jobId) ||
        !readString(info, 2, "command", command, true))
    {
        return env.Undefined();
    }
    if (jobId <= 0)
    {
        return fail(env, "jobId must be a positive number");
    }

    std::unique_ptr<PrinterManager> manager = newManager();
    bool done = false;
    std::string error = manager->setJob(name, jobId, command, done);
    if (!error.empty())
    {
        return fail(env, error);
    }
    return Napi::Boolean::New(env, done);
}

/** setQueueState(printerName, action) */
Napi::Value SetQueueState(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::string name;
    std::string action;
    if (!readString(info, 0, "printerName", name, true) ||
        !readString(info, 1, "action", action, true))
    {
        return env.Undefined();
    }
    if (action.empty())
    {
        return fail(env, "action is required");
    }

    std::unique_ptr<PrinterManager> manager = newManager();
    bool done = false;
    std::string error = manager->setQueueState(name, action, done);
    if (!error.empty())
    {
        return fail(env, error);
    }
    return Napi::Boolean::New(env, done);
}

/** setDefaultPrinter(printerName) */
Napi::Value SetDefaultPrinter(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::string name;
    if (!readString(info, 0, "printerName", name, true))
    {
        return env.Undefined();
    }

    std::unique_ptr<PrinterManager> manager = newManager();
    std::string error = manager->setDefaultPrinter(name);
    if (!error.empty())
    {
        return fail(env, error);
    }
    return Napi::Boolean::New(env, true);
}

Napi::Value GetSupportedQueueActions(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::unique_ptr<PrinterManager> manager = newManager();
    return toArray(env, manager->getSupportedQueueActions());
}

/** printDirect(data, printerName, docName, type[, options]) */
Napi::Value PrintDirect(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::string data;
    std::string name;
    std::string docName;
    std::string type;
    PrintOptions options;
    std::string optionsError;
    if (!readData(info, 0, "data", data) || !readString(info, 1, "printerName", name, true) ||
        !readString(info, 2, "docName", docName, false) ||
        !readString(info, 3, "type", type, true) ||
        !readPrintOptions(info, 4, options, optionsError))
    {
        return optionsError.empty() ? env.Undefined() : fail(env, optionsError);
    }

    std::unique_ptr<PrinterManager> manager = newManager();
    int jobId = 0;
    std::string error = manager->printDirect(name, docName, type, data, options, jobId);
    if (!error.empty())
    {
        return fail(env, error);
    }
    return Napi::Number::New(env, jobId);
}

/** printDirectAsync(data, printerName, docName, type[, options]) -> Promise<jobId> */
Napi::Value PrintDirectAsync(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    Napi::Promise::Deferred deferred = Napi::Promise::Deferred::New(env);

    std::string data;
    std::string name;
    std::string docName;
    std::string type;
    PrintOptions options;
    std::string optionsError;
    if (!readData(info, 0, "data", data) || !readString(info, 1, "printerName", name, true) ||
        !readString(info, 2, "docName", docName, false) ||
        !readString(info, 3, "type", type, true) ||
        !readPrintOptions(info, 4, options, optionsError))
    {
        if (optionsError.empty())
        {
            deferred.Reject(env.Undefined());
        }
        else
        {
            deferred.Reject(Napi::Error::New(env, optionsError).Value());
        }
        return deferred.Promise();
    }

    PrintWorker *worker = new PrintWorker(env, deferred, false, name, docName, type, data, options);
    worker->Queue();
    return deferred.Promise();
}

/** printFile(filename, docName, printerName, type[, options]) */
Napi::Value PrintFile(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::string filename;
    std::string docName;
    std::string name;
    std::string type;
    PrintOptions options;
    std::string optionsError;
    if (!readString(info, 0, "filename", filename, true) ||
        !readString(info, 1, "docName", docName, false) ||
        !readString(info, 2, "printerName", name, true) ||
        !readString(info, 3, "type", type, true) ||
        !readPrintOptions(info, 4, options, optionsError))
    {
        return optionsError.empty() ? env.Undefined() : fail(env, optionsError);
    }

    std::unique_ptr<PrinterManager> manager = newManager();
    int jobId = 0;
    std::string error = manager->printFile(name, docName, type, filename, options, jobId);
    if (!error.empty())
    {
        return fail(env, error);
    }
    return Napi::Number::New(env, jobId);
}

/** printFileAsync(filename, docName, printerName, type[, options]) -> Promise<jobId> */
Napi::Value PrintFileAsync(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    Napi::Promise::Deferred deferred = Napi::Promise::Deferred::New(env);

    std::string filename;
    std::string docName;
    std::string name;
    std::string type;
    PrintOptions options;
    std::string optionsError;
    if (!readString(info, 0, "filename", filename, true) ||
        !readString(info, 1, "docName", docName, false) ||
        !readString(info, 2, "printerName", name, true) ||
        !readString(info, 3, "type", type, true) ||
        !readPrintOptions(info, 4, options, optionsError))
    {
        if (optionsError.empty())
        {
            deferred.Reject(env.Undefined());
        }
        else
        {
            deferred.Reject(Napi::Error::New(env, optionsError).Value());
        }
        return deferred.Promise();
    }

    PrintWorker *worker = new PrintWorker(env, deferred, true, name, docName, type, filename, options);
    worker->Queue();
    return deferred.Promise();
}

Napi::Value GetSupportedPrintFormats(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::unique_ptr<PrinterManager> manager = newManager();
    return toArray(env, manager->getSupportedPrintFormats());
}

Napi::Value GetSupportedPrintOptions(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::unique_ptr<PrinterManager> manager = newManager();
    return toArray(env, manager->getSupportedPrintOptions());
}

Napi::Value GetSupportedJobCommands(const Napi::CallbackInfo &info)
{
    Napi::Env env = info.Env();
    std::unique_ptr<PrinterManager> manager = newManager();
    return toArray(env, manager->getSupportedJobCommands());
}

Napi::Object Init(Napi::Env env, Napi::Object exports)
{
    exports.Set("getPrinters", Napi::Function::New(env, GetPrinters));
    exports.Set("getDefaultPrinterName", Napi::Function::New(env, GetDefaultPrinterName));
    exports.Set("getPrinter", Napi::Function::New(env, GetPrinter));
    exports.Set("getPrinterDevMode", Napi::Function::New(env, GetPrinterDevMode));
    exports.Set("getPrinterCapabilities", Napi::Function::New(env, GetPrinterCapabilities));
    exports.Set("getPrinterDriverOptions", Napi::Function::New(env, GetPrinterDriverOptions));
    exports.Set("getJobs", Napi::Function::New(env, GetJobs));
    exports.Set("getJob", Napi::Function::New(env, GetJob));
    exports.Set("setJob", Napi::Function::New(env, SetJob));
    exports.Set("printDirect", Napi::Function::New(env, PrintDirect));
    exports.Set("printDirectAsync", Napi::Function::New(env, PrintDirectAsync));
    exports.Set("printFile", Napi::Function::New(env, PrintFile));
    exports.Set("printFileAsync", Napi::Function::New(env, PrintFileAsync));
    exports.Set("getSupportedPrintFormats", Napi::Function::New(env, GetSupportedPrintFormats));
    exports.Set("getSupportedJobCommands", Napi::Function::New(env, GetSupportedJobCommands));
    exports.Set("getSupportedPrintOptions", Napi::Function::New(env, GetSupportedPrintOptions));
    exports.Set("getSupportedQueueActions", Napi::Function::New(env, GetSupportedQueueActions));
    exports.Set("setQueueState", Napi::Function::New(env, SetQueueState));
    exports.Set("setDefaultPrinter", Napi::Function::New(env, SetDefaultPrinter));
    return exports;
}

NODE_API_MODULE(nodeprinting, Init)
