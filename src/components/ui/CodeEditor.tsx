import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

export type CodeLanguage = 'json' | 'javascript' | 'graphql' | 'xml' | 'text';

import { jsonTemplateForParse } from '../../utils/http-data';
import { toggleLineComments } from '../../utils/jsonc';

/** Line comment syntax per language, for Ctrl/Cmd + /. */
const COMMENT_PREFIX: Partial<Record<CodeLanguage, string>> = { json: '//', javascript: '//', graphql: '#' };

const escapeHtml = (str: string) => str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const VAR_HTML = (v: string) => `<span class="rounded-sm bg-info-bg text-info-text">${escapeHtml(v)}</span>`;

/** Tokenize with one regex; unmatched text is escaped verbatim. */
const tokenize = (code: string, re: RegExp, classify: (match: RegExpExecArray) => string | null): string => {
  let out = '';
  let last = 0;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    out += escapeHtml(code.slice(last, m.index));
    const cls = classify(m);
    if (cls === 'var') out += VAR_HTML(m[0]);
    else out += cls ? `<span class="token ${cls}">${escapeHtml(m[0])}</span>` : escapeHtml(m[0]);
    last = m.index + m[0].length;
  }
  return out + escapeHtml(code.slice(last));
};

const JSON_RE = /(\{\{[^{}\n]*\}\})|("(?:\\.|[^"\\\n])*")(\s*:)?|\b(true|false)\b|\b(null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],:])|(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))/g;
const highlightJson = (code: string) =>
  tokenize(code, JSON_RE, (m) => {
    if (m[1]) return 'var';
    if (m[2]) return m[3] ? 'key' : 'string';
    if (m[4]) return 'boolean';
    if (m[5]) return 'null';
    if (m[6]) return 'number';
    if (m[8]) return 'comment';
    return 'punctuation';
  }).replace(/<span class="token key">([^<]*?)(\s*:)<\/span>/g, '<span class="token key">$1</span><span class="token punctuation">$2</span>');

const JS_RE =
  /(\{\{[^{}\n]*\}\})|(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|(`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\b(function|return|if|else|const|let|var|for|while|of|in|async|await|try|catch|finally|throw|new|this|typeof|class|import|export|from)\b|\b(true|false|null|undefined)\b|\b(pm|expect|console|JSON|Math|Date)\b|(-?\b\d+(?:\.\d+)?\b)/g;
export const highlightJs = (code: string) =>
  tokenize(code, JS_RE, (m) => {
    if (m[1]) return 'var';
    if (m[2]) return 'comment';
    if (m[3]) return 'string';
    if (m[4]) return 'keyword';
    if (m[5]) return 'boolean';
    if (m[6]) return 'built-in';
    if (m[7]) return 'number';
    return null;
  });

const GQL_RE = /(\{\{[^{}\n]*\}\})|(#[^\n]*)|("(?:\\.|[^"\\\n])*")|\b(query|mutation|subscription|fragment|on|true|false|null)\b|(\$[A-Za-z_]\w*)|(-?\b\d+(?:\.\d+)?\b)|([{}()[\]:!,=@])/g;
const highlightGraphql = (code: string) =>
  tokenize(code, GQL_RE, (m) => {
    if (m[1]) return 'var';
    if (m[2]) return 'comment';
    if (m[3]) return 'string';
    if (m[4]) return 'keyword';
    if (m[5]) return 'built-in';
    if (m[6]) return 'number';
    return 'punctuation';
  });

const XML_RE = /(\{\{[^{}\n]*\}\})|(<!--[\s\S]*?-->)|(<\/?[A-Za-z][\w:.-]*)|("[^"\n]*"|'[^'\n]*')|(\/?>)|([A-Za-z_:][\w:.-]*)(?==)/g;
const highlightXml = (code: string) =>
  tokenize(code, XML_RE, (m) => {
    if (m[1]) return 'var';
    if (m[2]) return 'comment';
    if (m[3]) return 'keyword';
    if (m[4]) return 'string';
    if (m[5]) return 'keyword';
    if (m[6]) return 'key';
    return null;
  });

const TEXT_RE = /(\{\{[^{}\n]*\}\})/g;
const highlightText = (code: string) => tokenize(code, TEXT_RE, () => 'var');

const HIGHLIGHTERS: Record<CodeLanguage, (code: string) => string> = {
  json: highlightJson,
  javascript: highlightJs,
  graphql: highlightGraphql,
  xml: highlightXml,
  text: highlightText,
};

/** Turn a JSON.parse message into "line X, column Y" when it carries a position. */
export const describeJsonError = (message: string, source: string): string => {
  const lineCol = message.match(/line (\d+) column (\d+)/i);
  if (lineCol) return message;
  const pos = message.match(/position (\d+)/i);
  if (!pos) return message;
  const offset = Number(pos[1]);
  const before = source.slice(0, offset);
  const line = before.split('\n').length;
  const col = offset - before.lastIndexOf('\n');
  return `${message.replace(/\s*in JSON at position \d+.*$/i, '').replace(/\s*at position \d+.*$/i, '')} (line ${line}, column ${col})`;
};

export interface EditorCompletion {
  label: string;
  kind?: string;
  detail?: string;
  documentation?: string;
  deprecated?: boolean;
}

export interface EditorProblem {
  message: string;
  line?: number;
  column?: number;
}

interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  language: CodeLanguage;
  onError?: (error: string | null) => void;
  readOnly?: boolean;
  placeholder?: string;
  'aria-label'?: string;
  className?: string;
  /** Minimum editor height in px (default 200). */
  minHeight?: number;
  /** Autocomplete source: words to offer at the cursor. Opens while typing and with Ctrl+Space. */
  completions?: (text: string, cursor: number) => { from: number; items: EditorCompletion[] } | null;
  /** Problems to flag in the gutter (1-based lines). */
  problems?: EditorProblem[];
}

interface Popup {
  from: number;
  items: EditorCompletion[];
  index: number;
}

/** Fallback only: the real line height is read from the textarea (it is larger on touch screens). */
const LINE_HEIGHT = 20;
const PAD = 12;
const KIND_MARK: Record<string, string> = { field: 'f', argument: 'a', type: 'T', keyword: 'k', variable: '$', enum: 'e', fragment: '…' };

const INDENT = '  ';

/** Lightweight code editor: a native textarea over a highlighted mirror, with line numbers and indentation helpers. */
export const CodeEditor: React.FC<CodeEditorProps> = ({
  value,
  onChange,
  language,
  onError,
  readOnly = false,
  placeholder,
  'aria-label': ariaLabel,
  className = '',
  minHeight = 200,
  completions,
  problems,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [popup, setPopup] = useState<Popup | null>(null);
  /** Set while a suggestion is being inserted, so that insertion doesn't reopen the popup. */
  const accepting = useRef(false);
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const listId = useId();

  const problemLines = useMemo(() => {
    const map = new Map<number, string>();
    for (const p of problems ?? []) if (p.line && !map.has(p.line)) map.set(p.line, p.message);
    return map;
  }, [problems]);

  const refreshCompletions = (text: string, cursor: number, force = false) => {
    if (!completions) return;
    const result = completions(text, cursor);
    if (!result || !result.items.length || (!force && result.from === cursor && !/[$:(@.\s]$/.test(text.slice(0, cursor)))) {
      setPopup(null);
      return;
    }
    setPopup((prev) => ({ from: result.from, items: result.items, index: prev && prev.from === result.from ? Math.min(prev.index, result.items.length - 1) : 0 }));
  };

  const accept = (item: EditorCompletion) => {
    const ta = textareaRef.current;
    if (!ta || !popup) return;
    const end = ta.selectionStart;
    setPopup(null);
    accepting.current = true;
    insertText(item.label, popup.from, end);
    accepting.current = false;
  };

  useLayoutEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [popup?.index, popup?.items]);
  const preRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const escaped = useRef(false);

  const lineCount = useMemo(() => value.split('\n').length, [value]);
  const html = useMemo(() => HIGHLIGHTERS[language](value) + '\n', [value, language]);

  useEffect(() => {
    if (language !== 'json' || !onError) return;
    if (!value.trim()) return onError(null);
    try {
      // Comments and {{variables}} are fine: both are dealt with at send time.
      JSON.parse(jsonTemplateForParse(value));
      onError(null);
    } catch (e) {
      onError(describeJsonError(e instanceof Error ? e.message : 'Invalid JSON', value));
    }
  }, [value, language, onError]);

  const syncScroll = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) gutterRef.current.style.transform = `translateY(${-ta.scrollTop}px)`;
    if (popup) setScroll({ top: ta.scrollTop, left: ta.scrollLeft });
  };

  /** Insert text at the selection keeping the browser's undo stack where possible. */
  const insertText = (text: string, selectStart?: number, selectEnd?: number) => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (selectStart !== undefined && selectEnd !== undefined) ta.setSelectionRange(selectStart, selectEnd);
    const ok = typeof document.execCommand === 'function' && document.execCommand('insertText', false, text);
    if (!ok) {
      const { selectionStart: s, selectionEnd: e } = ta;
      const next = ta.value.slice(0, s) + text + ta.value.slice(e);
      onChange(next);
      requestAnimationFrame(() => ta.setSelectionRange(s + text.length, s + text.length));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (readOnly) return;
    const ta = e.currentTarget;
    if (popup) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setPopup({ ...popup, index: (popup.index + step + popup.items.length) % popup.items.length });
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        accept(popup.items[popup.index]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setPopup(null);
        return;
      }
    }
    if (completions && e.key === ' ' && e.ctrlKey) {
      e.preventDefault();
      refreshCompletions(ta.value, ta.selectionStart, true);
      return;
    }
    if (e.key === 'Escape') {
      escaped.current = true;
      return;
    }
    // Ctrl/Cmd + /: comment or uncomment the selected lines.
    const commentPrefix = COMMENT_PREFIX[language];
    if (commentPrefix && (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '/' || e.code === 'Slash')) {
      e.preventDefault();
      const r = toggleLineComments(ta.value, ta.selectionStart, ta.selectionEnd, commentPrefix);
      insertText(r.text, r.from, r.to);
      ta.setSelectionRange(r.selectionStart, r.selectionEnd);
      return;
    }
    if (e.key === 'Tab' && !escaped.current && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: end, value: v } = ta;
      const lineStart = v.lastIndexOf('\n', s - 1) + 1;
      if (s === end && !e.shiftKey) {
        insertText(INDENT);
        return;
      }
      // Indent / outdent every selected line.
      const blockEnd = v.indexOf('\n', end - (end > s && v[end - 1] === '\n' ? 1 : 0));
      const stop = blockEnd === -1 ? v.length : blockEnd;
      const block = v.slice(lineStart, stop);
      const lines = block.split('\n');
      const changed = e.shiftKey
        ? lines.map((l) => (l.startsWith(INDENT) ? l.slice(INDENT.length) : l.replace(/^ /, '')))
        : lines.map((l) => INDENT + l);
      const next = changed.join('\n');
      insertText(next, lineStart, stop);
      ta.setSelectionRange(lineStart, lineStart + next.length);
      return;
    }
    escaped.current = false;
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
      const { selectionStart: s, value: v } = ta;
      const lineStart = v.lastIndexOf('\n', s - 1) + 1;
      const line = v.slice(lineStart, s);
      const indent = line.match(/^\s*/)?.[0] ?? '';
      const opener = /[{[(]\s*$/.test(line);
      const closer = /^\s*[}\])]/.test(v.slice(s));
      e.preventDefault();
      if (opener && closer) {
        insertText(`\n${indent}${INDENT}\n${indent}`);
        const caret = s + 1 + indent.length + INDENT.length;
        ta.setSelectionRange(caret, caret);
      } else {
        insertText(`\n${indent}${opener ? INDENT : ''}`);
      }
    }
  };

  return (
    <div
      data-code-editor
      className={`relative flex h-full overflow-hidden bg-muted/40 font-mono text-xs leading-5 ${className}`}
      style={{ minHeight }}
    >
      <div aria-hidden="true" className="relative shrink-0 select-none overflow-hidden border-r border-border/60 text-right text-muted-foreground">
        <div ref={gutterRef} className="px-2 py-3" style={{ minWidth: `${Math.max(2, String(lineCount).length) + 2}ch` }}>
          {Array.from({ length: lineCount }, (_, i) =>
            problemLines.has(i + 1) ? (
              <div key={i} className="font-semibold text-destructive-text" title={problemLines.get(i + 1)}>
                {i + 1}
              </div>
            ) : (
              <div key={i}>{i + 1}</div>
            )
          )}
        </div>
      </div>
      <div className="relative min-w-0 flex-1">
        <pre
          ref={preRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre px-3 py-3 text-foreground"
        >
          <code dangerouslySetInnerHTML={{ __html: html }} />
        </pre>
        {!value && placeholder && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 whitespace-pre px-3 py-3 text-muted-foreground">
            {placeholder}
          </div>
        )}
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            if (!completions || accepting.current) return;
            const ta = e.target;
            const typed = (e.nativeEvent as InputEvent).data ?? '';
            if (popup || /^[_A-Za-z0-9$]$/.test(typed) || (typed === ' ' && /\bon $/.test(ta.value.slice(0, ta.selectionStart)))) {
              setScroll({ top: ta.scrollTop, left: ta.scrollLeft });
              refreshCompletions(ta.value, ta.selectionStart);
            }
          }}
          onBlur={() => setPopup(null)}
          onClick={() => setPopup(null)}
          role={completions ? 'combobox' : undefined}
          aria-autocomplete={completions ? 'list' : undefined}
          aria-expanded={completions ? !!popup : undefined}
          aria-controls={popup ? listId : undefined}
          aria-activedescendant={popup ? `${listId}-${popup.index}` : undefined}
          aria-invalid={problemLines.size ? true : undefined}
          onScroll={syncScroll}
          onKeyDown={handleKeyDown}
          readOnly={readOnly}
          aria-label={ariaLabel}
          wrap="off"
          className="absolute inset-0 h-full w-full resize-none overflow-auto whitespace-pre border-0 bg-transparent px-3 py-3 text-transparent caret-foreground outline-hidden selection:bg-primary/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
        />
        {completions && (
          <span ref={measureRef} aria-hidden="true" className="invisible absolute whitespace-pre">
            {'0'.repeat(20)}
          </span>
        )}
        {popup && (() => {
          const before = value.slice(0, popup.from);
          const line = before.split('\n').length - 1;
          const col = popup.from - (before.lastIndexOf('\n') + 1);
          const ch = (measureRef.current?.getBoundingClientRect().width ?? 144) / 20;
          const lineHeight = (textareaRef.current && parseFloat(getComputedStyle(textareaRef.current).lineHeight)) || LINE_HEIGHT;
          const top = PAD + (line + 1) * lineHeight - scroll.top + 2;
          const left = Math.max(4, PAD + col * ch - scroll.left - 22);
          const active = popup.items[popup.index];
          return (
            <div className="absolute z-30 w-[min(22rem,calc(100%-8px))] overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-lg" style={{ top, left }}>
              <ul ref={listRef} id={listId} role="listbox" aria-label="Suggestions" className="max-h-56 overflow-auto py-1">
                {popup.items.map((item, i) => (
                  <li
                    key={`${item.label}-${i}`}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === popup.index}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      accept(item);
                    }}
                    onMouseMove={() => i !== popup.index && setPopup({ ...popup, index: i })}
                    className={`flex cursor-default items-center gap-2 px-2 py-0.5 ${i === popup.index ? 'bg-accent text-accent-foreground' : ''}`}
                  >
                    <span className="w-3 shrink-0 text-center text-meta text-muted-foreground">{KIND_MARK[item.kind ?? ''] ?? '·'}</span>
                    <span className={`truncate ${item.deprecated ? 'text-muted-foreground line-through' : ''}`}>{item.label}</span>
                    {item.detail && <span className="ml-auto max-w-[50%] shrink-0 truncate text-meta text-muted-foreground">{item.detail}</span>}
                  </li>
                ))}
              </ul>
              {active?.documentation && <div className="border-t border-border px-2 py-1.5 font-sans text-meta leading-snug text-muted-foreground">{active.documentation}</div>}
            </div>
          );
        })()}
      </div>
    </div>
  );
};
