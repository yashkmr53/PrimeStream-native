const fs = require("fs");
const path = require("path");
const vm = require("vm");
const cheerio = require("cheerio");
const CryptoJS = require("crypto-js");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");

function loadEnvFallback() {
    for (const candidate of [path.join(PROJECT_ROOT, ".env"), path.join(PROJECT_ROOT, "backend", ".env")]) {
        if (!fs.existsSync(candidate)) continue;
        for (const rawLine of fs.readFileSync(candidate, "utf8").split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith("#") || !line.includes("=")) continue;
            const eqIdx = line.indexOf("=");
            const key = line.slice(0, eqIdx).trim();
            let val = line.slice(eqIdx + 1).trim();
            if (val.length >= 2 && val[0] === val[val.length - 1] && (val[0] === '"' || val[0] === "'")) {
                val = val.slice(1, -1);
            }
            if (key && !(key in process.env)) {
                process.env[key] = val;
            }
        }
    }
}

loadEnvFallback();

const PLUGIN_DIR = (process.env.NUVIO_PLUGIN_DIR || "").trim() || path.join(PROJECT_ROOT, "nuvio-plugin");
const MANIFEST_PATH = path.join(PLUGIN_DIR, "manifest.json");
const PROVIDERS_DIR = path.join(PLUGIN_DIR, "providers");
const DEFAULT_TMDB_KEY = (process.env.TMDB_API_KEY || "").trim();

function listProviders() {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
    const byId = new Map();

    for (const item of manifest.scrapers || []) {
        const filePath = path.join(PROVIDERS_DIR, `${item.id}.js`);
        byId.set(item.id, {
            id: item.id,
            name: item.name || item.id,
            description: item.description || "",
            version: item.version || "1.0.0",
            supportedTypes: item.supportedTypes || ["movie", "tv"],
            formats: item.formats || [],
            contentLanguage: item.contentLanguage || [],
            enabled: item.enabled !== false,
            hasSettings: Boolean(item.hasSettings),
            fileExists: fs.existsSync(filePath),
        });
    }

    if (fs.existsSync(PROVIDERS_DIR)) {
        for (const entry of fs.readdirSync(PROVIDERS_DIR)) {
            if (!entry.endsWith(".js")) continue;
            const id = entry.slice(0, -3);
            if (!byId.has(id)) {
                byId.set(id, {
                    id,
                    name: id,
                    description: "Unlisted local provider",
                    version: "dev",
                    supportedTypes: ["movie", "tv"],
                    formats: [],
                    contentLanguage: [],
                    enabled: true,
                    hasSettings: false,
                    fileExists: true,
                });
            }
        }
    }

    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function loadProvider(providerId, options = {}) {
    if (!/^[a-zA-Z0-9_-]+$/.test(providerId)) {
        throw new Error(`Invalid provider id: ${providerId}`);
    }
    const filePath = path.join(PROVIDERS_DIR, `${providerId}.js`);
    if (!fs.existsSync(filePath)) {
        throw new Error(`Provider file not found: ${providerId}.js`);
    }

    const code = fs.readFileSync(filePath, "utf8");
    const trace = options.trace || [];
    const logs = options.logs || [];
    const moduleObj = { exports: {} };

    const customRequire = (modName) => {
        if (modName === "cheerio" || modName === "cheerio-without-node-native") return cheerio;
        if (modName === "crypto-js") return CryptoJS;
        return require(modName);
    };

    const fetchTimeoutMs = options.fetchTimeoutMs ?? 15000;
    const tracedFetch = async (input, init = {}) => {
        const url = typeof input === "string" ? input : (input && input.url) || String(input);
        const method = (init && init.method) || (input && input.method) || "GET";
        const start = Date.now();
        let signal = init.signal;
        let timer = null;
        if (!signal && fetchTimeoutMs > 0) {
            const controller = new AbortController();
            signal = controller.signal;
            timer = setTimeout(
                () => controller.abort(new Error(`Request timeout after ${fetchTimeoutMs}ms`)),
                fetchTimeoutMs
            );
        }
        try {
            const res = await fetch(input, { ...init, signal });
            trace.push({ url, method: method.toUpperCase(), status: res.status, ok: res.ok, durationMs: Date.now() - start });
            return res;
        } catch (err) {
            trace.push({
                url,
                method: method.toUpperCase(),
                status: 0,
                ok: false,
                durationMs: Date.now() - start,
                error: err && err.message ? err.message : String(err),
            });
            throw err;
        } finally {
            if (timer) clearTimeout(timer);
        }
    };

    const formatArg = (arg) => {
        if (typeof arg === "string") return arg;
        try { return JSON.stringify(arg); } catch { return String(arg); }
    };

    const sandbox = {
        module: moduleObj,
        exports: moduleObj.exports,
        require: customRequire,
        console: {
            log: (...args) => logs.push({ level: "log", message: args.map(formatArg).join(" ") }),
            info: (...args) => logs.push({ level: "info", message: args.map(formatArg).join(" ") }),
            warn: (...args) => logs.push({ level: "warn", message: args.map(formatArg).join(" ") }),
            error: (...args) => logs.push({ level: "error", message: args.map(formatArg).join(" ") }),
            debug: (...args) => logs.push({ level: "debug", message: args.map(formatArg).join(" ") }),
        },
        fetch: tracedFetch,
        Headers,
        Request,
        Response,
        FormData,
        URL,
        URLSearchParams,
        TextEncoder,
        TextDecoder,
        AbortController,
        AbortSignal,
        Buffer,
        atob,
        btoa,
        crypto: globalThis.crypto,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        structuredClone,
        CryptoJS,
        cheerio,
        TMDB_API_KEY: options.tmdbApiKey || DEFAULT_TMDB_KEY,
        SCRAPER_SETTINGS: options.settings || {},
    };
    sandbox.globalThis = sandbox;
    sandbox.global = sandbox;

    const context = vm.createContext(sandbox);
    new vm.Script(code, { filename: filePath }).runInContext(context);
    return { exports: moduleObj.exports, trace, logs };
}

async function getProviderSettingsSchema(providerId) {
    try {
        const { exports } = loadProvider(providerId);
        if (typeof exports.onSettings !== "function") return [];
        const schema = await exports.onSettings();
        return Array.isArray(schema) ? schema : [];
    } catch {
        return [];
    }
}

async function runProvider(providerId, params) {
    const { tmdbId, mediaType = "movie", season, episode, tmdbApiKey, settings, timeoutMs = 25000 } = params;
    const start = Date.now();
    const trace = [];
    const logs = [];

    try {
        const { exports } = loadProvider(providerId, {
            tmdbApiKey,
            settings,
            trace,
            logs,
            fetchTimeoutMs: Math.min(timeoutMs, 15000),
        });

        if (typeof exports.getStreams !== "function") {
            throw new Error(`Provider "${providerId}" does not export getStreams()`);
        }

        const parsedSeason = mediaType === "tv" && season != null && season !== "" ? Number(season) : undefined;
        const parsedEpisode = mediaType === "tv" && episode != null && episode !== "" ? Number(episode) : undefined;

        let timer;
        const result = await Promise.race([
            Promise.resolve(exports.getStreams(String(tmdbId), mediaType, parsedSeason, parsedEpisode)),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`Provider timed out after ${timeoutMs}ms`)), timeoutMs);
            }),
        ]).finally(() => {
            if (timer) clearTimeout(timer);
        });

        const streams = Array.isArray(result) ? result : [];
        return {
            providerId,
            ok: true,
            durationMs: Date.now() - start,
            streamCount: streams.length,
            streams,
            trace,
            logs,
        };
    } catch (err) {
        return {
            providerId,
            ok: false,
            durationMs: Date.now() - start,
            streamCount: 0,
            streams: [],
            trace,
            logs,
            error: err && err.message ? err.message : String(err),
        };
    }
}

async function runWithConcurrency(items, concurrency, worker) {
    const results = new Array(items.length);
    let nextIndex = 0;
    async function next() {
        while (nextIndex < items.length) {
            const idx = nextIndex++;
            results[idx] = await worker(items[idx], idx);
        }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => next()));
    return results;
}

async function main() {
    const raw = fs.readFileSync(0, "utf8").trim();
    const payload = raw ? JSON.parse(raw) : {};

    if (payload.command === "list") {
        const providers = listProviders();
        const enriched = await Promise.all(
            providers.map(async (p) => {
                const settingsSchema = p.fileExists ? await getProviderSettingsSchema(p.id) : [];
                return {
                    ...p,
                    hasSettings: p.hasSettings || settingsSchema.length > 0,
                    settingsSchema,
                };
            })
        );
        process.stdout.write(JSON.stringify({ providers: enriched }));
        return;
    }

    if (payload.command === "run") {
        const providerIds = Array.isArray(payload.providerIds) ? payload.providerIds : [];
        const settingsByProvider = payload.settingsByProvider || {};
        const startedAt = Date.now();
        const results = await runWithConcurrency(providerIds, Math.min(6, Math.max(1, providerIds.length)), (providerId) =>
            runProvider(providerId, {
                tmdbId: payload.tmdbId,
                mediaType: payload.mediaType || "movie",
                season: payload.season,
                episode: payload.episode,
                tmdbApiKey: payload.tmdbApiKey,
                settings: settingsByProvider[providerId] || {},
                timeoutMs: Number(payload.timeoutMs) || 25000,
            })
        );
        process.stdout.write(JSON.stringify({ totalDurationMs: Date.now() - startedAt, results }));
        return;
    }

    throw new Error(`Unknown command: ${payload.command}`);
}

main().catch((err) => {
    process.stderr.write(err && err.stack ? err.stack : String(err));
    process.exit(1);
});
