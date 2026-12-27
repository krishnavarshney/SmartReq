import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookOpenText, FolderDown, TriangleAlert } from 'lucide-react';
import { Check, Copy } from '../ui/icons';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Spinner } from '../ui/Spinner';
import { Switch } from '../ui/Switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { useToast } from '../../context/ToastContext';
import { useWorkspace } from '../../context/WorkspaceContext';
import { siteAssets } from '../../engine/docs/assets';
import { buildDocs, type DocsBuild } from '../../engine/docs/model';
import { previewPage, previewTarget } from '../../engine/docs/preview';
import { buildSite, type SiteFiles } from '../../engine/docs/site';
import { saveDocsTo } from '../../storage/docsFolder';
import { isFolderSyncSupported } from '../../storage/folderSync';
import type { Collection, RequestNode } from '../../types';

const NONE = 'none';
const quote = (s: string) => (/^[\w./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
const requestIds = (node: Collection | RequestNode): string[] => (node.type === 'request' ? [node.id] : node.children.flatMap(requestIds));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const Option: React.FC<{ label: string; hint: string; checked: boolean; onChange: (on: boolean) => void }> = ({ label, hint, checked, onChange }) => {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <label id={id} htmlFor={`${id}-switch`} className="text-body text-foreground">
          {label}
        </label>
        <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      </div>
      <span className="pt-0.5">
        <Switch id={`${id}-switch`} aria-labelledby={id} checked={checked} onCheckedChange={onChange} />
      </span>
    </div>
  );
};

const Fact: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex flex-col gap-1 border-t border-border py-2.5 text-body">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="min-w-0 wrap-anywhere text-foreground">{children}</dd>
  </div>
);

const Rows: React.FC<{ items: React.ReactNode[] }> = ({ items }) => (
  <ul className="flex flex-col gap-1">
    {items.slice(0, 50).map((x, i) => (
      <li key={i}>{x}</li>
    ))}
    {items.length > 50 && <li className="text-muted-foreground">and {items.length - 50} more</li>}
  </ul>
);

/** A page of the site in a frame that runs no scripts. Links between pages are followed here. */
const Preview: React.FC<{ files: SiteFiles }> = ({ files }) => {
  const [place, setPlace] = useState({ path: 'index.html', hash: '' });
  const path = files[place.path] === undefined ? 'index.html' : place.path;
  const theme = document.documentElement.classList.contains('light') ? 'light' : 'dark';
  const html = useMemo(() => previewPage(files, path, theme), [files, path, theme]);
  const now = useRef({ files, path, hash: place.hash });
  now.current = { files, path, hash: place.hash };

  const onLoad = (e: React.SyntheticEvent<HTMLIFrameElement>) => {
    const doc = e.currentTarget.contentDocument;
    if (!doc) return;
    const show = (hash: string) => {
      if (hash) doc.getElementById(hash)?.scrollIntoView();
    };
    show(now.current.hash);
    doc.addEventListener('click', (event) => {
      const link = (event.target as Element | null)?.closest?.('a[href]');
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute('href')!;
      const target = previewTarget(now.current.files, now.current.path, href);
      if (target && target.path === now.current.path) show(target.hash);
      else if (target) setPlace(target);
      else if (/^https?:/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
    });
  };
  return <iframe title="Preview of the docs" sandbox="allow-same-origin" srcDoc={html} onLoad={onLoad} className="size-full bg-background" />;
};

/** Shows what a collection's docs will make public, previews them, and saves them to a folder. */
export const PublishDocsModal: React.FC<{ collection: Collection; onClose: () => void }> = ({ collection, onClose }) => {
  const { workspace } = useWorkspace();
  const { addToast } = useToast();
  const titleId = useId();
  const envId = useId();
  const [title, setTitle] = useState('');
  const [envName, setEnvName] = useState(NONE);
  const [includeExamples, setIncludeExamples] = useState(false);
  const [tryIt, setTryIt] = useState(false);
  const [built, setBuilt] = useState<{ build: DocsBuild; files: SiteFiles } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const environment = workspace.environments.find((e) => e.id === envName) ?? null;

  useEffect(() => {
    let current = true;
    // A pause while typing a title, so every key doesn't rebuild the site.
    const timer = setTimeout(() => {
      buildDocs(workspace, { only: new Set(requestIds(collection)), title, environment, includeExamples, tryIt })
        .then((build) => current && setBuilt({ build, files: buildSite(build, siteAssets()) }))
        .catch((e) => current && setError(`The docs couldn't be built: ${e instanceof Error ? e.message : String(e)}`));
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [workspace, collection, title, environment, includeExamples, tryIt]);

  const summary = built?.build.summary;
  // The same value in many requests is one thing to check.
  const values = useMemo(() => {
    const byText = new Map<string, string[]>();
    for (const v of summary?.values ?? []) {
      const text = `${v.name}: ${v.value}`;
      byText.set(text, [...(byText.get(text) ?? []), v.where]);
    }
    return [...byText];
  }, [summary]);
  const empty = !!summary && summary.requests === 0;
  const command = [
    'npx smartreq docs ./api',
    quote(collection.name.replace(/\//g, ' ')),
    '-o site',
    ...(environment ? [`-e ${quote(environment.name)}`] : []),
    ...(title.trim() ? [`--title ${quote(title.trim())}`] : []),
    ...(includeExamples ? ['--include-examples'] : []),
    ...(tryIt ? ['--try-it'] : []),
  ].join(' ');

  const save = async () => {
    if (!built) return;
    setError(null);
    let folder;
    try {
      folder = await window.showDirectoryPicker!({ id: 'smartreq-docs', mode: 'readwrite' });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(`The folder couldn't be opened: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setSaving(true);
    try {
      const { refused } = await saveDocsTo(folder, built.files);
      if (refused) setError(refused);
      else {
        addToast(`Docs saved to “${folder.name}”. Open index.html, or upload the folder to a web host.`, 'success');
        onClose();
      }
    } catch (e) {
      setError(`Saving stopped: ${e instanceof Error ? e.message : String(e)}. Save again to finish.`);
    } finally {
      setSaving(false);
    }
  };

  const copy = () =>
    navigator.clipboard.writeText(command).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => setError("The command couldn't be copied. Select it and copy it yourself.")
    );

  return (
    <Modal
      show
      onClose={onClose}
      size="full"
      flush
      icon={<BookOpenText />}
      title={`Publish docs for “${collection.name}”`}
      description="A website with a page per request. Check what goes public, then save it."
      dismissible={!saving}
      className="md:h-[min(860px,calc(100dvh-2rem))]"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          {isFolderSyncSupported() && (
            <Button onClick={() => void save()} disabled={!built || empty} isLoading={saving}>
              <FolderDown className="size-4" /> Save to a folder…
            </Button>
          )}
        </>
      }
    >
      <div className="grid md:h-full md:grid-cols-[340px_minmax(0,1fr)]">
        <div className="flex flex-col gap-5 p-5 md:overflow-y-auto md:border-r md:border-border">
          {error && (
            <p role="alert" className="text-body text-destructive-text">
              {error}
            </p>
          )}
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={titleId} className="text-xs font-medium text-foreground">
                Title
              </label>
              <Input id={titleId} value={title} placeholder={collection.name} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label id={envId} className="text-xs font-medium text-foreground">
                Address from
              </label>
              <Select value={envName} onValueChange={setEnvName}>
                <SelectTrigger aria-labelledby={envId} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No environment, show the variable</SelectItem>
                  {workspace.environments.map((e) => (
                    <SelectItem key={e.id} value={e.id}>
                      {e.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">Only its address is published, never another value.</p>
            </div>
            <Option label="Include examples" hint="Saved responses and the spec's own examples. Known secrets are removed, other data is published as it is." checked={includeExamples} onChange={setIncludeExamples} />
            <Option label="Let readers try requests" hint="Adds a form that calls the API from the page. Needs an address." checked={tryIt} onChange={setTryIt} />
          </div>

          <section aria-labelledby={`${titleId}-public`} aria-busy={!built}>
            <h3 id={`${titleId}-public`} className="pb-2.5 text-body font-semibold text-foreground">
              What goes public
            </h3>
            {summary && (
              <>
                {summary.warnings.length > 0 && (
                  <ul className="mb-3 flex flex-col gap-2 rounded-lg bg-warning/10 p-3 text-xs leading-relaxed text-foreground">
                    {summary.warnings.map((w) => (
                      <li key={w} className="flex gap-2 wrap-anywhere">
                        <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning-text" />
                        <span className="min-w-0">{w}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <dl>
                  <Fact label="Pages">{plural(summary.requests, 'request')}, with names, descriptions, paths and field types</Fact>
                  <Fact label="Address">
                    {summary.bases.length ? <Rows items={summary.bases.map((b) => <code className="font-mono text-xs">{b}</code>)} /> : 'None'}
                  </Fact>
                  <Fact label="Values written in requests">
                    {values.length ? (
                      <Rows
                        items={values.map(([text, where]) => (
                          <span title={where.join('\n')}>
                            <code className="font-mono text-xs">{text}</code>
                            {where.length > 1 && <span className="text-xs text-muted-foreground"> in {where.length} requests</span>}
                          </span>
                        ))}
                      />
                    ) : (
                      'None'
                    )}
                  </Fact>
                  {includeExamples && (
                    <Fact label="Examples">{summary.examples.length ? <Rows items={summary.examples.map((e) => `${e.where}: ${e.name}${e.redacted ? ' (secrets removed)' : ''}`)} /> : 'None'}</Fact>
                  )}
                  <Fact label="Left out">{summary.hidden.length ? <Rows items={summary.hidden} /> : 'Nothing. Turn off “Publish in docs” beside a description to leave something out.'}</Fact>
                </dl>
                <p className="border-t border-border pt-2.5 text-xs leading-relaxed text-muted-foreground">Variable values, tokens, scripts, history and other environments are never published.</p>
              </>
            )}
          </section>

          <section aria-labelledby={`${titleId}-cli`} className="flex flex-col gap-2">
            <h3 id={`${titleId}-cli`} className="text-body font-semibold text-foreground">
              Publish from CI
            </h3>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {isFolderSyncSupported() ? '' : "This browser can't save to a folder. Use the command, or open SmartReq in Chrome or Edge. "}
              Run this where the workspace is saved as a folder, here <code className="font-mono">./api</code>. It can also show when each request last passed, and what changed.
            </p>
            <div className="flex items-start gap-1 rounded-lg border border-border bg-muted/40 py-1 pr-1 pl-3">
              <code className="min-w-0 flex-1 py-1.5 font-mono text-xs leading-5 wrap-anywhere text-foreground">{command}</code>
              <Button size="sm" variant="ghost" onClick={() => void copy()} aria-label={copied ? 'Copied' : 'Copy command'}>
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              </Button>
            </div>
          </section>
        </div>

        <div className="relative h-[70dvh] border-t border-border md:h-auto md:border-t-0">
          {!built ? (
            <div className="flex size-full items-center justify-center gap-2 text-body text-muted-foreground">
              <Spinner /> Building the preview…
            </div>
          ) : empty ? (
            <p className="flex size-full items-center justify-center p-6 text-center text-body text-muted-foreground">Nothing to publish. Every request here is left out of the docs, or there are none yet.</p>
          ) : (
            <Preview files={built.files} />
          )}
        </div>
      </div>
    </Modal>
  );
};
