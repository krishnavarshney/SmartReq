/**
 * Isolated script execution backends for Node.js (CLI / tests) and the browser.
 *
 * - Node.js: maintains a lazy, bounded pool of persistent restricted child
 *   processes with `--permission` (no fs, child process, worker, or native
 *   addon access) and empty `env`. Each script runs inside a fresh `vm` context
 *   with zero host object references using a pre-compiled `vm.Script`, bounded
 *   output, and a hard SIGKILL timeout that recycles the worker on timeout or
 *   failure. Idle workers are unref'd so they never block CLI/test exit.
 * - Browser: creates a hidden opaque-origin `<iframe sandbox="allow-scripts">`
 *   (no `allow-same-origin`) with strict CSP (`connect-src 'none'`), running the
 *   guest runtime inside a dedicated Blob Web Worker (separate thread, inherits
 *   opaque origin + CSP) over `postMessage` with a hard timeout that removes the
 *   iframe and terminates the worker.
 */

import { GUEST_RUNTIME_SOURCE } from './scriptSandboxRuntime';

export const DEFAULT_SCRIPT_TIMEOUT_MS = 1000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
const WORKER_IDLE_TIMEOUT_MS = 5000;
const MAX_POOL_WORKERS = 4;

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
/* Node.js pooled restricted worker backend                                  */
/* ------------------------------------------------------------------------- */

const NODE_WORKER_BOOTSTRAP = `
const vm = require('node:vm');
const readline = require('node:readline');
const compiled = new vm.Script(
  ${JSON.stringify(GUEST_RUNTIME_SOURCE)} + '\\n(() => { const __p = __payload; delete this.__payload; return __runSmartReqSandbox(__p); })()'
);
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line) return;
  let id = 0;
  try {
    if (Buffer.byteLength(line, 'utf8') > ${MAX_OUTPUT_BYTES}) {
      process.stdout.write(JSON.stringify({ id, ok: false, error: 'Script input exceeded size limit' }) + '\\n');
      return;
    }
    const req = JSON.parse(line);
    id = req.id || 0;
    if (req.ping) {
      process.stdout.write(JSON.stringify({ id, pong: true }) + '\\n');
      return;
    }
    const timeout = typeof req.timeoutMs === 'number' && req.timeoutMs > 0 ? req.timeoutMs : ${DEFAULT_SCRIPT_TIMEOUT_MS};
    const ctx = vm.createContext(Object.create(null), {
      codeGeneration: { strings: true, wasm: false },
    });
    Object.defineProperty(ctx, '__payload', { value: String(req.payloadJson), enumerable: false, configurable: true });
    const out = compiled.runInContext(ctx, { timeout, microtaskMode: 'afterEvaluate' });
    if (typeof out === 'string') {
      process.stdout.write(JSON.stringify({ id, raw: out }) + '\\n');
    } else {
      process.stdout.write(JSON.stringify({ id, ok: false, error: 'Invalid sandbox output' }) + '\\n');
    }
  } catch (err) {
    const msg = err && typeof err.message === 'string' ? err.message : String(err);
    const code = err && typeof err.code === 'string' ? err.code : '';
    const isTimeout = code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' || /timed out/i.test(msg);
    process.stdout.write(JSON.stringify({ id, ok: false, error: isTimeout ? '__TIMEOUT__' : msg }) + '\\n');
  }
});
rl.on('close', () => {
  process.exit(0);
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

type Refable = { ref?: () => unknown; unref?: () => unknown };
const setRef = (target: unknown, ref: boolean) => {
  const r = target as Refable | null | undefined;
  if (ref) r?.ref?.();
  else r?.unref?.();
};

interface PendingJob {
  id: number;
  payloadJson: string;
  timeoutMs: number;
  ping?: boolean;
  resolve: (result: SandboxResult) => void;
}

interface PoolWorker {
  child: import('node:child_process').ChildProcess;
  busy: boolean;
  dead: boolean;
  handledCount: number;
  activeJob: PendingJob | null;
  killTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  stdoutChunks: Buffer[];
  stdoutBytes: number;
  stderrChunks: Buffer[];
}

interface NodeSandboxDeps {
  spawn: typeof import('node:child_process').spawn;
  maxWorkers: number;
}

let nodeDepsPromise: Promise<NodeSandboxDeps> | null = null;
const loadNodeDeps = (): Promise<NodeSandboxDeps> => {
  if (!nodeDepsPromise) {
    nodeDepsPromise = (async () => {
      const cpModuleName = 'node:child_process';
      const osModuleName = 'node:os';
      const [{ spawn }, osMod] = (await Promise.all([
        import(/* @vite-ignore */ cpModuleName),
        import(/* @vite-ignore */ osModuleName),
      ])) as [typeof import('node:child_process'), typeof import('node:os')];
      const cpus = typeof osMod.availableParallelism === 'function' ? osMod.availableParallelism() : osMod.cpus().length || 2;
      const maxWorkers = Math.min(MAX_POOL_WORKERS, Math.max(2, cpus));
      return { spawn, maxWorkers };
    })();
  }
  return nodeDepsPromise;
};

class NodeSandboxPool {
  private readonly workers = new Set<PoolWorker>();
  private readonly queue: PendingJob[] = [];
  private nextJobId = 1;
  private exitHookRegistered = false;

  private ensureExitHook() {
    if (this.exitHookRegistered) return;
    this.exitHookRegistered = true;
    process.once('exit', () => {
      this.dispose();
    });
  }

  private setWorkerRef(worker: PoolWorker, ref: boolean) {
    setRef(worker.child, ref);
    setRef(worker.child.stdin, ref);
    setRef(worker.child.stdout, ref);
    setRef(worker.child.stderr, ref);
  }

  private destroyWorker(worker: PoolWorker) {
    if (worker.dead) return;
    worker.dead = true;
    if (worker.killTimer) {
      clearTimeout(worker.killTimer);
      worker.killTimer = null;
    }
    if (worker.idleTimer) {
      clearTimeout(worker.idleTimer);
      worker.idleTimer = null;
    }
    this.workers.delete(worker);
    try {
      worker.child.kill('SIGKILL');
    } catch {
      /* already exited */
    }
  }

  private failActiveJob(worker: PoolWorker, error: string, recycle = true) {
    const job = worker.activeJob;
    worker.activeJob = null;
    worker.busy = false;
    if (worker.killTimer) {
      clearTimeout(worker.killTimer);
      worker.killTimer = null;
    }
    if (recycle) {
      this.destroyWorker(worker);
    }
    if (job) job.resolve({ ok: false, error });
    void this.drainQueue();
  }

  private releaseWorker(worker: PoolWorker) {
    if (worker.dead) {
      void this.drainQueue();
      return;
    }
    worker.busy = false;
    worker.activeJob = null;
    if (worker.killTimer) {
      clearTimeout(worker.killTimer);
      worker.killTimer = null;
    }

    if (this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.dispatch(worker, next);
      return;
    }

    // Unref idle workers so they never prevent the Node CLI or test runner from exiting.
    this.setWorkerRef(worker, false);
    worker.idleTimer = setTimeout(() => {
      if (!worker.busy && !worker.dead) this.destroyWorker(worker);
    }, WORKER_IDLE_TIMEOUT_MS);
    setRef(worker.idleTimer, false);
  }

  private handleLine(worker: PoolWorker, line: string) {
    const job = worker.activeJob;
    if (!job || !line) return;

    let envelope: { id?: number; raw?: string; ok?: boolean; error?: string; pong?: boolean };
    try {
      envelope = JSON.parse(line) as { id?: number; raw?: string; ok?: boolean; error?: string; pong?: boolean };
    } catch {
      this.failActiveJob(worker, 'Sandbox returned malformed output', true);
      return;
    }

    if (envelope.id !== undefined && envelope.id !== job.id) {
      // Unexpected out-of-sync response; recycle worker defensively.
      this.failActiveJob(worker, 'Sandbox returned out-of-order response', true);
      return;
    }

    worker.handledCount++;

    if (job.ping && envelope.pong) {
      worker.activeJob = null;
      this.releaseWorker(worker);
      job.resolve({ ok: true, data: {} });
      return;
    }

    if (envelope.ok === false) {
      const isTimeout = envelope.error === '__TIMEOUT__';
      const errMsg = isTimeout ? `Script timed out after ${job.timeoutMs}ms` : String(envelope.error || 'Script error');
      // Recycle the worker on timeout to guarantee no lingering state or runaway work.
      this.failActiveJob(worker, errMsg, isTimeout);
      if (!isTimeout) this.releaseWorker(worker);
      return;
    }

    if (typeof envelope.raw !== 'string') {
      this.failActiveJob(worker, 'Sandbox returned malformed output', true);
      return;
    }

    try {
      const parsed = JSON.parse(envelope.raw) as Record<string, unknown>;
      if (parsed && parsed.ok === false) {
        const errMsg = String(parsed.error || 'Script error');
        worker.activeJob = null;
        this.releaseWorker(worker);
        job.resolve({ ok: false, error: errMsg });
        return;
      }
      worker.activeJob = null;
      this.releaseWorker(worker);
      job.resolve({ ok: true, data: parsed });
    } catch {
      this.failActiveJob(worker, 'Sandbox returned malformed output', true);
    }
  }

  private spawnWorker(deps: NodeSandboxDeps): PoolWorker {
    this.ensureExitHook();
    const args = [...nodePermissionArgs(), '-e', NODE_WORKER_BOOTSTRAP];
    const child = deps.spawn(process.execPath, args, {
      env: {},
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const worker: PoolWorker = {
      child,
      busy: false,
      dead: false,
      handledCount: 0,
      activeJob: null,
      killTimer: null,
      idleTimer: null,
      stdoutChunks: [],
      stdoutBytes: 0,
      stderrChunks: [],
    };
    this.workers.add(worker);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (worker.dead) return;
      worker.stdoutBytes += chunk.length;
      if (worker.stdoutBytes > MAX_OUTPUT_BYTES) {
        this.failActiveJob(worker, 'Script output exceeded size limit', true);
        return;
      }
      worker.stdoutChunks.push(chunk);

      // Fast check for newline delimiter (0x0a) before concatenating buffers.
      if (!chunk.includes(0x0a)) return;
      const combined = worker.stdoutChunks.length === 1 ? worker.stdoutChunks[0] : Buffer.concat(worker.stdoutChunks);
      let start = 0;
      let nl = combined.indexOf(0x0a, start);
      while (nl !== -1) {
        const line = combined.subarray(start, nl).toString('utf8').trim();
        start = nl + 1;
        this.handleLine(worker, line);
        if (worker.dead) return;
        nl = combined.indexOf(0x0a, start);
      }
      if (start < combined.length) {
        const remainder = combined.subarray(start);
        worker.stdoutChunks = [remainder];
        worker.stdoutBytes = remainder.length;
      } else {
        worker.stdoutChunks = [];
        worker.stdoutBytes = 0;
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (worker.stderrChunks.length < 16) worker.stderrChunks.push(chunk);
    });

    child.stdin?.on('error', () => {
      /* ignore EPIPE if child exits early */
    });

    child.on('error', (err) => {
      if (worker.activeJob) {
        this.failActiveJob(worker, `Sandbox failed to start: ${err.message}`, true);
      } else {
        this.destroyWorker(worker);
      }
    });

    child.on('close', (code, signal) => {
      if (worker.dead) return;
      if (worker.activeJob) {
        const stderr = Buffer.concat(worker.stderrChunks).toString('utf8').trim();
        const errMsg = signal
          ? `Script terminated by signal ${signal}`
          : stderr || `Sandbox exited unexpectedly (code ${code ?? 'unknown'})`;
        this.failActiveJob(worker, errMsg, true);
      } else {
        this.destroyWorker(worker);
      }
    });

    return worker;
  }

  private dispatch(worker: PoolWorker, job: PendingJob) {
    worker.busy = true;
    worker.activeJob = job;
    worker.stderrChunks = [];
    if (worker.idleTimer) {
      clearTimeout(worker.idleTimer);
      worker.idleTimer = null;
    }
    this.setWorkerRef(worker, true);

    // Hard wall-clock kill timer: vm.runInContext enforces timeoutMs for CPU loops,
    // and this SIGKILL guarantees a hung worker cannot outlive timeoutMs + grace.
    // Allow slightly more grace on the worker's first job to accommodate Node startup.
    const graceMs = worker.handledCount === 0 ? 1500 : 500;
    worker.killTimer = setTimeout(() => {
      this.failActiveJob(worker, `Script timed out after ${job.timeoutMs}ms`, true);
    }, job.timeoutMs + graceMs);

    const frame = job.ping
      ? JSON.stringify({ id: job.id, ping: true }) + '\n'
      : JSON.stringify({ id: job.id, payloadJson: job.payloadJson, timeoutMs: job.timeoutMs }) + '\n';
    try {
      worker.child.stdin?.write(frame);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.failActiveJob(worker, `Sandbox failed to receive script: ${msg}`, true);
    }
  }

  private async drainQueue() {
    if (this.queue.length === 0) return;
    const deps = await loadNodeDeps();
    while (this.queue.length > 0) {
      let idle: PoolWorker | undefined;
      for (const w of this.workers) {
        if (!w.busy && !w.dead) {
          idle = w;
          break;
        }
      }
      if (!idle) {
        if (this.workers.size < deps.maxWorkers) {
          idle = this.spawnWorker(deps);
        } else {
          return;
        }
      }
      const job = this.queue.shift()!;
      this.dispatch(idle, job);
    }
  }

  async run(payloadJson: string, timeoutMs: number): Promise<SandboxResult> {
    if (Buffer.byteLength(payloadJson, 'utf8') > MAX_OUTPUT_BYTES) {
      return { ok: false, error: 'Script input exceeded size limit' };
    }
    const deps = await loadNodeDeps();
    return new Promise<SandboxResult>((resolve) => {
      const job: PendingJob = {
        id: this.nextJobId++,
        payloadJson,
        timeoutMs,
        resolve,
      };
      for (const w of this.workers) {
        if (!w.busy && !w.dead) {
          this.dispatch(w, job);
          return;
        }
      }
      if (this.workers.size < deps.maxWorkers) {
        const w = this.spawnWorker(deps);
        this.dispatch(w, job);
        return;
      }
      this.queue.push(job);
    });
  }

  async warmup(): Promise<void> {
    const deps = await loadNodeDeps();
    const toSpawn = Math.max(0, deps.maxWorkers - this.workers.size);
    const pings: Promise<SandboxResult>[] = [];
    for (let i = 0; i < toSpawn; i++) {
      const worker = this.spawnWorker(deps);
      pings.push(
        new Promise<SandboxResult>((resolve) => {
          this.dispatch(worker, { id: this.nextJobId++, payloadJson: '', timeoutMs: DEFAULT_SCRIPT_TIMEOUT_MS, ping: true, resolve });
        })
      );
    }
    if (pings.length) await Promise.all(pings);
  }

  dispose() {
    for (const w of [...this.workers]) {
      this.destroyWorker(w);
    }
    while (this.queue.length > 0) {
      const job = this.queue.shift()!;
      job.resolve({ ok: false, error: 'Sandbox pool disposed' });
    }
  }
}

const nodePool = new NodeSandboxPool();

/** Pre-warm the Node.js sandbox worker pool (no-op in browser). */
export const warmupScriptSandbox = async (): Promise<void> => {
  if (!isBrowserRuntime() && isNodeRuntime()) {
    await nodePool.warmup();
  }
};

/** Dispose any idle or active Node.js sandbox worker processes (no-op in browser). */
export const disposeScriptSandboxPool = (): void => {
  nodePool.dispose();
};

const runInNodeSandbox = (payloadJson: string, timeoutMs: number): Promise<SandboxResult> =>
  nodePool.run(payloadJson, timeoutMs);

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
