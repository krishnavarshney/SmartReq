import { afterEach, describe, expect, it } from 'vitest';
import { __resetProtected, answerProtected, askProtected, getProtectedPrompt, hostOf, needsConfirmation, skipKeyFor } from './protectedEnv';

afterEach(() => __resetProtected());

describe('needsConfirmation', () => {
  it('asks only for mutating methods on a protected environment', () => {
    const prod = { protected: true };
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'post']) expect(needsConfirmation(m, prod)).toBe(true);
    for (const m of ['GET', 'HEAD', 'OPTIONS']) expect(needsConfirmation(m, prod)).toBe(false);
    expect(needsConfirmation('POST', { protected: false })).toBe(false);
    expect(needsConfirmation('POST', {})).toBe(false);
    expect(needsConfirmation('DELETE', null)).toBe(false);
    expect(needsConfirmation('DELETE', undefined)).toBe(false);
  });
});

describe('hostOf', () => {
  it('returns the host, or the raw text when it is not a URL', () => {
    expect(hostOf('https://api.example.com:8443/users?x=1')).toBe('api.example.com:8443');
    expect(hostOf('{{base}}/users')).toBe('{{base}}/users');
  });
});

describe('askProtected', () => {
  const prompt = { kind: 'send' as const, envName: 'Prod', method: 'POST', host: 'api.test', skipKey: skipKeyFor('tab1', 'env1') };

  it('resolves with the answer and clears the prompt', async () => {
    const answer = askProtected(prompt);
    expect(getProtectedPrompt()).toEqual(prompt);
    answerProtected(true);
    await expect(answer).resolves.toBe(true);
    expect(getProtectedPrompt()).toBeNull();

    const cancelled = askProtected(prompt);
    answerProtected(false);
    await expect(cancelled).resolves.toBe(false);
  });

  it('cancels an open question when a new one arrives', async () => {
    const first = askProtected(prompt);
    const second = askProtected({ kind: 'run', envName: 'Prod', what: 'bulk' });
    await expect(first).resolves.toBe(false);
    answerProtected(true);
    await expect(second).resolves.toBe(true);
  });

  it("remembers \"don't ask again\" for the same tab and environment only", async () => {
    const first = askProtected(prompt);
    answerProtected(true, true);
    await first;
    await expect(askProtected(prompt)).resolves.toBe(true);
    expect(getProtectedPrompt()).toBeNull();
    const otherTab = askProtected({ ...prompt, skipKey: skipKeyFor('tab2', 'env1') });
    expect(getProtectedPrompt()).not.toBeNull();
    answerProtected(false);
    await expect(otherTab).resolves.toBe(false);
  });

  it('never skips a blocked run', async () => {
    const run = askProtected({ kind: 'run', envName: 'Prod', what: 'flow' });
    answerProtected(true, true);
    await run;
    void askProtected({ kind: 'run', envName: 'Prod', what: 'flow' });
    expect(getProtectedPrompt()).not.toBeNull();
  });
});
