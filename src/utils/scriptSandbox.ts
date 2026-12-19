/**
 * Isolated script execution backends for Node.js (CLI / tests) and the browser.
 *
 * - Node.js: spawns a restricted child process with `--permission` (no fs, child
 *   process, worker, or native addon access), empty `env`, a pure guest `vm`
 *   context with zero host object references, and a hard SIGKILL timeout.
 * - Browser: creates a hidden opaque-origin `<iframe sandbox="allow-scripts">`
 *   (no `allow-same-origin`) with strict CSP (`connect-src 'none'`), running the
 *   guest runtime inside a dedicated Blob Web Worker (separate thread, inherits
 *   opaque origin + CSP) over `postMessage` with a hard timeout that removes the
 *   iframe and terminates the worker.
 */

import { GUEST_RUNTIME_SOURCE } from './scriptSandboxRuntime';

export const DEFAULT_SCRIPT_TIMEOUT_MS = 1000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

export interface SandboxExecutionOptions {
  timeoutMs?: number;
}

export type SandboxResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: string };

const isBrowserRuntime = (): boolean =>
  typeof window !== 'undefined' && typeof document !== 'undefined' && typeof document.createElement === 'function';

const isNodeRuntime = (): boolean =>
  typeof process !== 'undefined' && Boolean(process.versions?.node);

/* ------------------------------------------------------------------------- */
/* Node.js restricted subprocess backend                                     */
/* ------------------------------------------------------------------------- */

const NODE_BOOTSTRAP = `
const vm = require('node:vm');
const chunks = [];
let total = 0;
process.stdin.on('data', (chunk) => {
  total += chunk.length;
  if (total > ${MAX_OUTPUT_BYTES}) {
    process.stdout.write(JSON.stringify({ ok: false, error: 'Script input exceeded size limit' }));
    process.exit(0);
  }
  chunks.push(chunk);
});
process.stdin.on('end', () => {
  try {
    const req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const timeout = typeof req.timeoutMs === 'number' && req.timeoutMs > 0 ? req.timeoutMs : ${DEFAULT_SCRIPT_TIMEOUT_MS};
    const ctx = vm.createContext(Object.create(null), {
      codeGeneration: { strings: true, wasm: false },
    });
    Object.defineProperty(ctx, '__payload', { value: String(req.payloadJson), enumerable: false, configurable: true });
    const guestCode = ${JSON.stringify(GUEST_RUNTIME_SOURCE)} + '\\nconst __p = __payload; delete this.__payload; __runSmartReqSandbox(__p);';
    const out = vm.runInContext(guestCode, ctx, { timeout, microtaskMode: 'afterEvaluate' });
    process.stdout.write(typeof out === 'string' ? out : JSON.stringify({ ok: false, error: 'Invalid sandbox output' }));
  } catch (err) {
    const msg = err && typeof err.message === 'string' ? err.message : String(err);
    const code = err && typeof err.code === 'string' ? err.code : '';
    const isTimeout = code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' || /timed out/i.test(msg);
    process.stdout.write(JSON.stringify({ ok: false, error: isTimeout ? '__TIMEOUT__' : msg }));
  }
});
`;

const nodePermissionArgs = (): string[] => {
  const flags = (process as unknown as { allowedNodeEnvironmentFlags?: ReadonlySet<string> }).allowedNodeEnvironmentFlags;
  if (flags?.has('--permission')) return ['--permission'];
  if (flags?.has('--experimental-permission')) return ['--experimental-permission'];
  const [major, minor] = (process.versions.node || '0.0').split('.').map(Number);
  if (major > 22 || (major === 22 && minor >= 13)) return ['--permission'];
  if (major >= 20) return ['--experimental-permission'];
  return [];
};

const runInNodeSandbox = async (payloadJson: string, timeoutMs: number): Promise<SandboxResult> => {
  const cpModuleName = 'node:child_process';
  const { spawn } = (await import(/* @vite-ignore */ cpModuleName)) as typeof import('node:child_process');

  return new Promise<SandboxResult>((resolve) => {
    const args = [...nodePermissionArgs(), '-e', NODE_BOOTSTRAP];
    const child = spawn(process.execPath, args, {
      env: {},
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    let timedOut = false;
    let outBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const finish = (res: SandboxResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      resolve(res);
    };

    // Hard wall-clock kill timer: vm.runInContext enforces timeoutMs for CPU loops,
    // and this SIGKILL guarantees the subprocess cannot outlive timeoutMs + grace.
    const killTimer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* already exited */
      }
      finish({ ok: false, error: `Script timed out after ${timeoutMs}ms` });
    }, timeoutMs + 500);

    child.stdout.on('data', (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > MAX_OUTPUT_BYTES) {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
        finish({ ok: false, error: 'Script output exceeded size limit' });
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 16) stderrChunks.push(chunk);
    });

    child.stdin.on('error', () => {
      /* ignore EPIPE if child exits early */
    });

    child.on('error', (err) => {
      finish({ ok: false, error: `Sandbox failed to start: ${err.message}` });
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      if (timedOut) {
        finish({ ok: false, error: `Script timed out after ${timeoutMs}ms` });
        return;
      }
      const raw = Buffer.concat(stdoutChunks).toString('utf8').trim();
      if (!raw) {
        const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
        finish({
          ok: false,
          error: signal
            ? `Script terminated by signal ${signal}`
            : stderr || `Sandbox exited unexpectedly (code ${code ?? 'unknown'})`,
        });
        return;
      }
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed && parsed.ok === false) {
          const errMsg = parsed.error === '__TIMEOUT__' ? `Script timed out after ${timeoutMs}ms` : String(parsed.error || 'Script error');
          finish({ ok: false, error: errMsg });
          return;
        }
        finish({ ok: true, data: parsed });
      } catch {
        finish({ ok: false, error: 'Sandbox returned malformed output' });
      }
    });

    child.stdin.end(JSON.stringify({ payloadJson, timeoutMs }));
  });
};

/* ------------------------------------------------------------------------- */
/* Browser opaque-origin sandboxed iframe + Web Worker backend               */
/* ------------------------------------------------------------------------- */

const buildBrowserSandboxSrcdoc = (nonce: string): string => {
  // Never interpolate user script into HTML; user script arrives exclusively via postMessage.
  const workerScript = `${GUEST_RUNTIME_SOURCE}
const __post = self.postMessage.bind(self);
const __close = self.close.bind(self);
['fetch','XMLHttpRequest','WebSocket','EventSource','indexedDB','caches','importScripts'].forEach(function(k) {
  try { Object.defineProperty(self, k, { value: undefined, configurable: false, writable: false }); } catch (_e) { try { self[k] = undefined; } catch (_e2) {} }
});
self.onmessage = function(ev) {
  try {
    const out = __runSmartReqSandbox(ev.data);
    __post({ ok: true, resultJson: out });
  } catch (err) {
    __post({ ok: false, error: err instanceof Error ? err.message : String(err) });
  } finally {
    __close();
  }
};
`;

  const iframeScript = `
(function() {
  var NONCE = ${JSON.stringify(nonce)};
  var WORKER_CODE = ${JSON.stringify(workerScript)};
  window.addEventListener('message', function(ev) {
    if (ev.source !== window.parent || !ev.data || ev.data.id !== NONCE || ev.data.type !== 'run') return;
    var payloadJson = String(ev.data.payloadJson || '');
    var reply = function(msg) {
      window.parent.postMessage(Object.assign({ id: NONCE, type: 'result' }, msg), '*');
    };
    if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        var url = URL.createObjectURL(new Blob([WORKER_CODE], { type: 'text/javascript' }));
        var w = new Worker(url);
        w.onmessage = function(wev) {
          URL.revokeObjectURL(url);
          reply(wev.data);
        };
        w.onerror = function(err) {
          URL.revokeObjectURL(url);
          w.terminate();
          reply({ ok: false, error: (err && err.message) || 'Script worker error' });
        };
        w.postMessage(payloadJson);
        return;
      } catch (_workerErr) {
        /* Fall through to direct opaque-origin iframe execution below */
      }
    }
    try {
      ${GUEST_RUNTIME_SOURCE}
      var resultJson = __runSmartReqSandbox(payloadJson);
      reply({ ok: true, resultJson: resultJson });
    } catch (err) {
      reply({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  window.parent.postMessage({ id: NONCE, type: 'ready' }, '*');
})();
`;

  // Escape any closing script sequence defensively.
  const safeInline = iframeScript.replace(/<\/script/gi, '<\\/script');
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\' \'unsafe-eval\' blob:; worker-src blob:; connect-src \'none\';">',
    '</head><body><script>',
    safeInline,
    '</script></body></html>',
  ].join('');
};

const runInBrowserSandbox = (payloadJson: string, timeoutMs: number): Promise<SandboxResult> => {
  return new Promise<SandboxResult>((resolve) => {
    const nonce =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.style.display = 'none';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.srcdoc = buildBrowserSandboxSrcdoc(nonce);

    let settled = false;
    let sent = false;
    let execTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      clearTimeout(bootTimer);
      if (execTimer !== undefined) clearTimeout(execTimer);
      window.removeEventListener('message', onMessage);
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    };

    const finish = (res: SandboxResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== 'object' || data.id !== nonce) return;

      if (data.type === 'ready' && !sent) {
        sent = true;
        clearTimeout(bootTimer);
        execTimer = setTimeout(() => {
          finish({ ok: false, error: `Script timed out after ${timeoutMs}ms` });
        }, timeoutMs);
        iframe.contentWindow?.postMessage({ id: nonce, type: 'run', payloadJson }, '*');
        return;
      }

      if (data.type === 'result') {
        if (!data.ok) {
          finish({ ok: false, error: String(data.error || 'Script error') });
          return;
        }
        try {
          const parsed = JSON.parse(String(data.resultJson || '')) as Record<string, unknown>;
          if (parsed && parsed.ok === false) {
            finish({ ok: false, error: String(parsed.error || 'Script error') });
            return;
          }
          finish({ ok: true, data: parsed });
        } catch {
          finish({ ok: false, error: 'Sandbox returned malformed output' });
        }
      }
    };

    const bootTimer = setTimeout(() => {
      finish({ ok: false, error: `Script timed out after ${timeoutMs}ms` });
    }, Math.max(timeoutMs + 2000, 3000));

    window.addEventListener('message', onMessage);
    (document.body || document.documentElement).appendChild(iframe);
  });
};

/* ------------------------------------------------------------------------- */
/* Unified entry point                                                       */
/* ------------------------------------------------------------------------- */

export const executeInSandbox = async (
  payload: Record<string, unknown>,
  options: SandboxExecutionOptions = {}
): Promise<SandboxResult> => {
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_SCRIPT_TIMEOUT_MS;

  const payloadJson = JSON.stringify(payload);

  if (isBrowserRuntime()) {
    return runInBrowserSandbox(payloadJson, timeoutMs);
  }
  if (isNodeRuntime()) {
    return runInNodeSandbox(payloadJson, timeoutMs);
  }
  return { ok: false, error: 'No isolated script sandbox runtime is available in this environment' };
};
