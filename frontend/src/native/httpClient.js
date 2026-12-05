import { getPlatform } from './platform';

function normalizeHeadersObject(headers) {
  if (!headers) return {};
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const out = {};
    headers.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    const out = {};
    for (const [k, v] of headers) {
      if (k != null && v != null) out[String(k)] = String(v);
    }
    return out;
  }
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v != null) out[k] = String(v);
  }
  return out;
}

function createHeadersShim(rawHeaders = {}) {
  const map = new Map();
  for (const [k, v] of Object.entries(rawHeaders || {})) {
    if (v != null) map.set(String(k).toLowerCase(), String(v));
  }
  return {
    get(name) {
      return map.get(String(name).toLowerCase()) ?? null;
    },
    has(name) {
      return map.has(String(name).toLowerCase());
    },
    forEach(cb) {
      map.forEach((v, k) => cb(v, k, this));
    },
    entries() {
      return map.entries();
    },
  };
}

function base64ToArrayBuffer(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

function wrapCapacitorResponse(res, fallbackUrl, responseType) {
  const status = Number(res?.status || 0);
  const ok = status >= 200 && status < 300;
  const headers = createHeadersShim(res?.headers || {});
  const rawData = res?.data;

  const getText = async () => {
    if (typeof rawData === 'string') {
      if (responseType === 'arraybuffer') {
        return new TextDecoder().decode(base64ToArrayBuffer(rawData));
      }
      return rawData;
    }
    if (rawData == null) return '';
    return JSON.stringify(rawData);
  };

  return {
    ok,
    status,
    statusText: ok ? 'OK' : `HTTP ${status}`,
    url: res?.url || fallbackUrl,
    headers,
    async text() {
      return getText();
    },
    async json() {
      if (rawData !== null && typeof rawData === 'object') return rawData;
      const txt = await getText();
      return JSON.parse(txt);
    },
    async arrayBuffer() {
      if (rawData instanceof ArrayBuffer) return rawData;
      if (ArrayBuffer.isView(rawData)) {
        return rawData.buffer.slice(rawData.byteOffset, rawData.byteOffset + rawData.byteLength);
      }
      if (responseType === 'arraybuffer' && typeof rawData === 'string') {
        return base64ToArrayBuffer(rawData);
      }
      const txt = await getText();
      return new TextEncoder().encode(txt).buffer;
    },
  };
}

let tauriFetchPromise = null;
async function getTauriFetch() {
  if (!tauriFetchPromise) {
    tauriFetchPromise = import('@tauri-apps/plugin-http').then((m) => m.fetch);
  }
  return tauriFetchPromise;
}

/**
 * CORS-free native HTTP client returning a fetch-compatible Response object.
 */
export async function nativeFetch(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 15000,
    responseType,
    signal: externalSignal,
  } = options;

  const platform = getPlatform();
  const normHeaders = normalizeHeadersObject(headers);
  const upperMethod = String(method || 'GET').toUpperCase();

  if (platform === 'capacitor') {
    const { CapacitorHttp } = await import('@capacitor/core');
    const reqOpts = {
      url,
      method: upperMethod,
      headers: normHeaders,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    };
    if (responseType) {
      reqOpts.responseType = responseType;
    }
    if (body !== undefined && body !== null && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      if (typeof body === 'string') {
        const ct = Object.entries(normHeaders).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '';
        if (ct.includes('application/json')) {
          try {
            reqOpts.data = JSON.parse(body);
          } catch {
            reqOpts.data = body;
          }
        } else {
          reqOpts.data = body;
        }
      } else {
        reqOpts.data = body;
      }
    }

    let res;
    if (timeoutMs > 0) {
      let timer;
      try {
        res = await Promise.race([
          CapacitorHttp.request(reqOpts),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Request timeout after ${timeoutMs}ms`)),
              timeoutMs + 1500
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    } else {
      res = await CapacitorHttp.request(reqOpts);
    }
    return wrapCapacitorResponse(res, url, responseType);
  }

  const controller = new AbortController();
  let timer = null;
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      controller.abort(new Error(`Request timeout after ${timeoutMs}ms`));
    }, timeoutMs);
  }
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(externalSignal.reason), { once: true });
    }
  }

  try {
    const fetchImpl = platform === 'tauri' ? await getTauriFetch() : fetch;
    const init = {
      method: upperMethod,
      headers: normHeaders,
      signal: controller.signal,
    };
    if (body !== undefined && body !== null && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      init.body = typeof body === 'string' || body instanceof FormData || body instanceof URLSearchParams
        ? body
        : JSON.stringify(body);
    }
    return await fetchImpl(url, init);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
