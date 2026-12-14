const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/csv,application/json,text/plain,*/*',
};

/**
 * Fetch URL with timeout and simple retry for transient 429/5xx/network errors.
 */
export async function fetchText(url, { timeoutMs = 15000, retries = 2, allow404 = false } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers: DEFAULT_HEADERS, signal: controller.signal });
      if (allow404 && res.status === 404) {
        return { status: 404, text: null };
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} for ${url}`);
        // Only 429 and 5xx are transient; other 4xx (403, 401, ...) fail immediately
        err.retryable = res.status === 429 || res.status >= 500;
        throw err;
      }
      const text = await res.text();
      return { status: res.status, text };
    } catch (err) {
      lastError = err;
      if (err.retryable === false) break;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/**
 * Run async tasks over items with bounded concurrency.
 */
export async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let index = 0;

  async function worker() {
    while (index < items.length) {
      const current = index++;
      results[current] = await fn(items[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

