import { useCallback, useEffect, useRef, useState } from 'react';
import { generate, partialCode, stripFences, type GenerateOptions } from './client';
import { aiErrorMessage, isAbort } from './errors';

export interface AiDraft {
  /** `writing`: the model is answering. `stopped`: it ended early and the person decides what to do with it. */
  status: 'writing' | 'stopped';
  /** Code so far. Empty until the model starts answering. */
  code: string;
  /** Why it stopped. */
  note?: string;
}

/**
 * Code the model is writing, shown while it arrives. Only a complete answer reaches `onDone`:
 * half a script must never end up in a request by itself, where Send would run it.
 */
export function useAiDraft() {
  const [draft, setDraft] = useState<AiDraft | null>(null);
  const controller = useRef<AbortController | null>(null);

  /** Drop the draft, and stop the model if it's still writing. */
  const discard = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    setDraft(null);
  }, []);

  /** Stop the model but keep what it wrote so far on screen. */
  const stop = useCallback(() => {
    controller.current?.abort();
  }, []);

  useEffect(() => () => controller.current?.abort(), []);

  const run = useCallback(async (options: Omit<GenerateOptions, 'signal' | 'onText'>, onDone: (code: string) => void, onError: (message: string) => void) => {
    controller.current?.abort();
    const own = new AbortController();
    controller.current = own;
    let code = '';
    setDraft({ status: 'writing', code: '' });
    const current = () => controller.current === own;
    try {
      const result = await generate({
        ...options,
        signal: own.signal,
        onText: (text) => {
          if (!current()) return;
          code = partialCode(text);
          setDraft({ status: 'writing', code });
        },
      });
      if (!current()) return;
      const final = stripFences(result.text);
      if (!final) throw new Error('The model returned no code.');
      if (result.truncated) {
        setDraft({ status: 'stopped', code: partialCode(result.text), note: 'The model stopped before it finished, so this may be incomplete.' });
        return;
      }
      setDraft(null);
      onDone(final);
    } catch (e) {
      if (!current()) return;
      const stopped = isAbort(e) || own.signal.aborted;
      if (code.trim()) setDraft({ status: 'stopped', code, note: stopped ? 'Stopped. This may be incomplete.' : `${aiErrorMessage(e)} This may be incomplete.` });
      else {
        setDraft(null);
        if (!stopped) onError(aiErrorMessage(e));
      }
    } finally {
      if (current()) controller.current = null;
    }
  }, []);

  return { draft, run, stop, discard };
}
