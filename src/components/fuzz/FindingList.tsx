import React, { useId, useState } from 'react';
import { BookmarkPlus, Check, ChevronRight, ExternalLink } from 'lucide-react';
import type { Finding, FindingType } from '../../engine/fuzz/types';
import type { ApiRequest } from '../../types';
import { getStatusBadgeClass } from '../../utils/http-ui';
import { Button } from '../ui/Button';

const LABEL: Record<FindingType, string> = {
  'server-error': 'Crash',
  contract: 'Breaks the contract',
  'no-auth': 'No auth needed',
  timeout: 'No answer',
  connection: 'Dropped connection',
  'accepts-invalid': 'Accepts invalid input',
  'rejects-valid': 'Rejects valid input',
  undocumented: 'Undocumented status',
  blocked: 'Blocked or failed',
};

const MAX_TEXT = 1500;
const clip = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… ${text.length - MAX_TEXT} more characters` : text);
const asText = (body: unknown): string => {
  if (body === undefined || body === null || body === '') return '';
  let value = body;
  if (typeof body === 'string') {
    try {
      value = JSON.parse(body);
    } catch {
      return clip(body);
    }
  }
  return clip(JSON.stringify(value, null, 2) ?? '');
};

const Block: React.FC<{ label: string; children: string }> = ({ label, children }) => (
  <div>
    <p className="mb-1 text-xs font-medium text-muted-foreground">{label}</p>
    <pre tabIndex={0} className="max-h-48 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-xs whitespace-pre-wrap text-foreground [overflow-wrap:anywhere] focus-ring">
      {children}
    </pre>
  </div>
);

export interface FindingRow {
  finding: Finding;
  request: ApiRequest;
}

interface Props<T extends FindingRow> {
  title: string;
  rows: T[];
  saved: ReadonlySet<string>;
  operation: string;
  onOpen: (row: T) => void;
  onSave: (row: T) => void;
}

const Row = <T extends FindingRow>({ row, open: startOpen, saved, operation, onOpen, onSave }: Omit<Props<T>, 'title' | 'rows' | 'saved'> & { row: T; open: boolean; saved: boolean }) => {
  const { finding } = row;
  const [open, setOpen] = useState(startOpen);
  const id = useId();
  const answered = finding.status > 0;
  const body = asText(finding.response.body);
  return (
    <li>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className="flex w-full items-start gap-2 px-3 py-2.5 text-left hover:bg-accent focus-ring focus-visible:ring-inset">
        <ChevronRight className={`mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-body font-medium text-foreground [overflow-wrap:anywhere]">{finding.title[0].toUpperCase() + finding.title.slice(1)}</span>
          <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
            {LABEL[finding.type]}, {finding.cases} {finding.cases === 1 ? 'case' : 'cases'}
          </span>
        </span>
        <span className={`mt-0.5 inline-flex h-5 shrink-0 items-center rounded px-1.5 font-mono text-meta font-semibold tabular-nums ${getStatusBadgeClass(finding.status)}`}>
          {answered ? finding.status : 'No response'}
        </span>
      </button>
      <div id={id} hidden={!open} className="space-y-3 px-3 pb-3 pl-9">
        {finding.detail && <p className="text-body text-foreground [overflow-wrap:anywhere]">{finding.detail}</p>}
        <Block label="Sent">{`${finding.request.method} ${finding.request.url}${typeof finding.request.body === 'string' && finding.request.body ? `\n\n${asText(finding.request.body)}` : ''}`}</Block>
        <Block label="Answer">{answered ? `${finding.status} ${finding.statusText}${body ? `\n\n${body}` : ''}` : (finding.response.body?.message ?? finding.statusText)}</Block>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => onOpen(row)} aria-label={`Open in a tab: ${operation} ${finding.title}`}>
            <ExternalLink className="size-3.5" /> Open in a tab
          </Button>
          <Button size="sm" variant="secondary" onClick={() => onSave(row)} disabled={saved} aria-label={`${saved ? 'Saved as test' : 'Save as test'}: ${operation} ${finding.title}`}>
            {saved ? <Check className="size-3.5" /> : <BookmarkPlus className="size-3.5" />} {saved ? 'Saved' : 'Save as test'}
          </Button>
        </div>
      </div>
    </li>
  );
};

/** Findings of one severity. The first starts open, so what to do with one is visible. */
export const FindingList = <T extends FindingRow>({ title, rows, saved, ...rest }: Props<T>) => (
  <section aria-label={title}>
    <h3 className="mb-2 text-body font-semibold text-foreground">{title}</h3>
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
      {rows.map((row, i) => (
        <Row key={row.finding.id + row.finding.type} row={row} open={i === 0 && row.finding.level === 'fail'} saved={saved.has(row.finding.id + row.finding.type)} {...rest} />
      ))}
    </ul>
  </section>
);
