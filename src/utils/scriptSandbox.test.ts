// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildFinalRequest } from '../api';
import { createDefaultRequest } from './collection';
import { runPreRequestScript, runTestScript } from './scripting';
import type { ApiResponse } from '../types';

const sampleResponse = (): ApiResponse => ({
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ok: true }),
  duration: 12,
});

describe('sandboxed script isolation', () => {
  it('blocks host Node.js globals and constructor-chain escapes in preRequestScript', async () => {
    const out = await runPreRequestScript(
      `
      const seen = [];
      if (typeof process !== 'undefined') seen.push('process');
      if (typeof require !== 'undefined') seen.push('require');
      if (typeof global !== 'undefined') seen.push('global');
      if (typeof Buffer !== 'undefined') seen.push('Buffer');
      if (typeof globalThis !== 'undefined' && globalThis && globalThis.process) seen.push('globalThis.process');
      try {
        const p = ({}).constructor.constructor('return process')();
        if (p) seen.push('obj-ctor');
      } catch (_e) {}
      try {
        const p = pm.constructor.constructor('return process')();
        if (p) seen.push('pm-ctor');
      } catch (_e) {}
      try {
        const p = pm.request.headers.add.constructor('return process')();
        if (p) seen.push('fn-ctor');
      } catch (_e) {}
      pm.variables.set('seen', seen.join(','));
      `,
      { method: 'GET', url: 'http://example.test', headers: [], variables: {} }
    );
    expect(out.error).toBeUndefined();
    expect(out.variables.seen).toBe('');
  });

  it('blocks host Node.js globals and constructor-chain escapes in testScript', async () => {
    const results = await runTestScript(
      `
      pm.test('no host globals', () => {
        pm.expect(typeof process).to.equal('undefined');
        pm.expect(typeof require).to.equal('undefined');
        pm.expect(typeof global).to.equal('undefined');
        pm.expect(typeof Buffer).to.equal('undefined');
        let escaped = false;
        try {
          if (({}).constructor.constructor('return process')()) escaped = true;
        } catch (_e) {}
        try {
          if (pm.test.constructor('return process')()) escaped = true;
        } catch (_e) {}
        try {
          pm.expect(1).to.equal(2);
        } catch (err) {
          try {
            if (err.constructor.constructor('return process')()) escaped = true;
          } catch (_e2) {}
        }
        pm.expect(escaped).to.be.false;
      });
      `,
      sampleResponse(),
      {}
    );
    expect(results).toEqual([{ name: 'no host globals', passed: true }]);
  });

  it('terminates runaway infinite loops in preRequestScript on timeout', async () => {
    const start = Date.now();
    const out = await runPreRequestScript(
      'while (true) {}',
      { method: 'GET', url: 'http://example.test', headers: [], variables: {} },
      { timeoutMs: 150 }
    );
    const elapsed = Date.now() - start;
    expect(out.error).toMatch(/timed out/i);
    expect(elapsed).toBeLessThan(3000);
  });

  it('terminates runaway infinite loops in testScript on timeout', async () => {
    const start = Date.now();
    const results = await runTestScript('while (true) {}', sampleResponse(), {}, undefined, { timeoutMs: 150 });
    const elapsed = Date.now() - start;
    expect(results).toHaveLength(1);
    expect(results[0].name).toBe('Script error');
    expect(results[0].passed).toBe(false);
    expect(results[0].error).toMatch(/timed out/i);
    expect(elapsed).toBeLessThan(3000);
  });

  it('supports pm.variables.replaceIn with variables and dynamic tokens inside the sandbox', async () => {
    const out = await runPreRequestScript(
      `pm.variables.set('greeting', pm.variables.replaceIn('hi {{name}} {{$timestamp}}'));`,
      { method: 'GET', url: 'http://example.test', headers: [], variables: { name: 'ada' } }
    );
    expect(out.error).toBeUndefined();
    expect(out.variables.greeting).toMatch(/^hi ada \d+$/);
  });
});

describe('confirmProtectedSend does not run preRequestScript before confirmation', () => {
  it('passes { runScripts: false } in App.tsx confirmProtectedSend and skips preRequestScript', () => {
    const appSource = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const match = appSource.match(/const confirmProtectedSend = useCallback\(([\s\S]*?)\n  \);/);
    expect(match).not.toBeNull();
    expect(match![1]).toContain('{ runScripts: false }');

    // Verify buildFinalRequest with { runScripts: false } is synchronous and never executes preRequestScript
    // (even an infinite loop or throwing script).
    const req = {
      ...createDefaultRequest(),
      method: 'DELETE' as const,
      url: 'https://prod.example.com/items/1',
      preRequestScript: 'while (true) {}',
    };
    const preview = buildFinalRequest(req, {}, [], { runScripts: false });
    expect(preview.url).toBe('https://prod.example.com/items/1');
    expect(preview.preRequestError).toBeUndefined();
  });
});
