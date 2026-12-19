import React, { useEffect, useRef, useState } from 'react';
import { Ban } from 'lucide-react';
import { WifiOff, Clock } from '../ui/icons';
import { AlertTriangle, Check, Code2, ExternalLink, Globe, Copy } from '../icons';
import { ApiResponse, FinalApiRequest } from '../../types';
import { Button } from '../ui/Button';
import { getMethodClass } from '../../utils/http-ui';
import { formatDuration } from '../../utils/formatters';
import { useToast } from '../../context/ToastContext';
import { useApp } from '../../context/AppContext';
import { useAgentSettings } from '../../hooks/useAgentSettings';
import { agentCommandForOrigin } from '../../agent/protocol';

interface ResponseErrorViewProps {
    response: ApiResponse;
    request?: FinalApiRequest;
    onOpenScriptTab?: () => void;
}

export type ResponseErrorKind =
    | 'unresolved-variable'
    | 'script-error'
    | 'invalid-url'
    | 'timeout'
    | 'cancelled'
    | 'agent'
    | 'network';

export interface ClassifiedResponseError {
    kind: ResponseErrorKind;
    title: string;
    lead: string;
    message: string;
    hint: string;
    agentTip: boolean;
    isPrecheck: boolean;
    target: URL | null;
    mixedContent: boolean;
    canOpenUrl: boolean;
}

export interface ClassifyOptions {
    agentEnabled?: boolean;
    pageProtocol?: string;
}

const getMessage = (body: unknown): string => {
    if (body && typeof body === 'object') {
        const b = body as Record<string, unknown>;
        if (typeof b.message === 'string' && b.message) return b.message;
        if (typeof b.error === 'string' && b.error) return b.error;
    }
    if (typeof body === 'string' && body) return body;
    return 'The request did not complete.';
};

const getField = (body: unknown, key: 'error' | 'hint'): string => {
    const v = body && typeof body === 'object' ? (body as Record<string, unknown>)[key] : undefined;
    return typeof v === 'string' ? v : '';
};

export const classifyResponseError = (
    response: ApiResponse,
    request?: FinalApiRequest,
    options: ClassifyOptions = {}
): ClassifiedResponseError => {
    const viaAgent = response.via === 'agent';
    const message = getMessage(response.body);
    const hint = getField(response.body, 'hint');
    const bodyError = getField(response.body, 'error');
    const statusText = (response.statusText || '').trim().toLowerCase();
    const url = request?.url || '';
    let target: URL | null = null;
    try {
        target = url ? new URL(url) : null;
    } catch {
        target = null;
    }
    const invalidUrl = !!url && !target;
    const isHttpTarget = !!target && (target.protocol === 'http:' || target.protocol === 'https:');
    const pageProtocol = options.pageProtocol ?? (typeof window !== 'undefined' ? window.location.protocol : '');
    const mixedContent = pageProtocol === 'https:' && target?.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(target.hostname);
    const timeoutMs = request?.settings?.timeoutMs;

    if (statusText === 'unresolved variable') {
        return {
            kind: 'unresolved-variable',
            title: bodyError || 'Unresolved variable',
            lead: 'This request was stopped before it was sent because one or more variables in the URL are not defined.',
            message,
            hint,
            agentTip: false,
            isPrecheck: true,
            target,
            mixedContent: false,
            canOpenUrl: false,
        };
    }

    if (statusText === 'script error') {
        return {
            kind: 'script-error',
            title: bodyError || 'Pre-request script failed',
            lead: 'This request was stopped before it was sent because the pre-request script threw an error.',
            message,
            hint,
            agentTip: false,
            isPrecheck: true,
            target,
            mixedContent: false,
            canOpenUrl: false,
        };
    }

    if (statusText === 'invalid url') {
        return {
            kind: 'invalid-url',
            title: bodyError || 'Invalid URL',
            lead: 'The URL could not be parsed. Make sure it starts with http:// or https:// and that all variables resolve.',
            message,
            hint,
            agentTip: false,
            isPrecheck: true,
            target,
            mixedContent: false,
            canOpenUrl: false,
        };
    }

    const isTimeout = statusText.includes('timeout') || /timed? ?out/i.test(message);
    if (isTimeout) {
        return {
            kind: 'timeout',
            title: 'Request timed out',
            lead: `No response arrived within ${timeoutMs ? formatDuration(timeoutMs) : 'the time limit'}.`,
            message,
            hint,
            agentTip: false,
            isPrecheck: false,
            target,
            mixedContent,
            canOpenUrl: isHttpTarget,
        };
    }

    const isCancelled = statusText.includes('cancel') || statusText.includes('abort') || /aborted|cancel/i.test(message);
    if (isCancelled) {
        return {
            kind: 'cancelled',
            title: 'Request cancelled',
            lead: 'The request was stopped before a response arrived.',
            message,
            hint,
            agentTip: false,
            isPrecheck: false,
            target,
            mixedContent,
            canOpenUrl: isHttpTarget,
        };
    }

    if (viaAgent) {
        return {
            kind: 'agent',
            title: bodyError || 'The agent could not complete this request',
            lead: 'This request went through the SmartReq agent on your computer.',
            message,
            hint,
            agentTip: false,
            isPrecheck: false,
            target,
            mixedContent,
            canOpenUrl: isHttpTarget,
        };
    }

    if (invalidUrl) {
        return {
            kind: 'invalid-url',
            title: bodyError || 'Invalid URL',
            lead: 'The URL could not be parsed. Make sure it starts with http:// or https:// and that all variables resolve.',
            message,
            hint,
            agentTip: false,
            isPrecheck: true,
            target,
            mixedContent: false,
            canOpenUrl: false,
        };
    }

    return {
        kind: 'network',
        title: 'Could not get a response',
        lead: "The browser couldn't complete this request, and for security reasons it doesn't say exactly why. The most common causes:",
        message,
        hint,
        agentTip: !options.agentEnabled && isHttpTarget,
        isPrecheck: false,
        target,
        mixedContent,
        canOpenUrl: isHttpTarget,
    };
};

const Code: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <code className="rounded bg-muted px-1 font-mono text-xs text-foreground">{children}</code>
);

/** Shown when the request never produced an HTTP response (status 0). */
export const ResponseErrorView: React.FC<ResponseErrorViewProps> = ({ response, request, onOpenScriptTab }) => {
    const { addToast } = useToast();
    const { openSettings, revealSidebarPanel } = useApp();
    const agent = useAgentSettings();
    const [copiedCmd, setCopiedCmd] = useState(false);
    const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const agentCommand = agentCommandForOrigin(window.location.origin);

    useEffect(() => {
        return () => {
            if (copyTimer.current) clearTimeout(copyTimer.current);
        };
    }, []);

    const copyAgentCommand = () => {
        navigator.clipboard.writeText(agentCommand).then(
            () => {
                setCopiedCmd(true);
                if (copyTimer.current) clearTimeout(copyTimer.current);
                copyTimer.current = setTimeout(() => setCopiedCmd(false), 1500);
                addToast('Agent command copied.', 'success');
            },
            () => addToast('Could not copy to the clipboard.', 'error')
        );
    };
    const url = request?.url || '';
    const classified = classifyResponseError(response, request, {
        agentEnabled: agent.enabled,
        pageProtocol: typeof window !== 'undefined' ? window.location.protocol : undefined,
    });

    const { kind, title, lead, message, hint, agentTip, target, mixedContent, canOpenUrl } = classified;

    let Icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }> = WifiOff;
    const hints: React.ReactNode[] = [];

    if (kind === 'unresolved-variable') {
        Icon = AlertTriangle;
        if (hint) hints.push(<>{hint}</>);
    } else if (kind === 'script-error') {
        Icon = Code2;
        if (hint) hints.push(<>{hint}</>);
    } else if (kind === 'invalid-url') {
        Icon = AlertTriangle;
        if (hint) hints.push(<>{hint}</>);
    } else if (kind === 'timeout') {
        Icon = Clock;
        hints.push(<>The server may be slow or unreachable. Check that it is running and responding.</>);
        hints.push(<>Increase the timeout in the request's Settings tab if this endpoint is expected to be slow.</>);
    } else if (kind === 'cancelled') {
        Icon = Ban;
    } else if (kind === 'agent') {
        if (hint) hints.push(<>{hint}</>);
        hints.push(<>The terminal running the agent logs each request it sends or refuses.</>);
    } else {
        hints.push(
            <>
                <span className="font-medium text-foreground">Server unreachable.</span> Check that the URL is right and that the server
                {target ? (
                    <>
                        {' '}at <Code>{target.host}</Code>
                    </>
                ) : null}{' '}
                is running.
            </>
        );
        hints.push(
            <>
                <span className="font-medium text-foreground">CORS.</span> Cross-origin APIs must answer with <Code>Access-Control-Allow-Origin</Code> allowing{' '}
                <Code>{window.location.origin}</Code>, and handle the <Code>OPTIONS</Code> preflight for custom headers or methods.
            </>
        );
        if (mixedContent) {
            hints.push(
                <>
                    <span className="font-medium text-foreground">Mixed content.</span> This page is served over HTTPS, so the browser blocks plain{' '}
                    <Code>http://</Code> requests. Use the HTTPS endpoint.
                </>
            );
        }
        if (target?.protocol === 'https:') {
            hints.push(
                <>
                    <span className="font-medium text-foreground">Certificate.</span> Self-signed or invalid TLS certificates are rejected. Open the URL in a
                    new tab to inspect or accept it.
                </>
            );
        }
        hints.push(<>The browser console (DevTools) shows the exact reason the request was blocked.</>);
    }

    const copyDetails = () => {
        const text = [`${request?.method ?? ''} ${url}`.trim(), `${response.statusText}: ${message}`].join('\n');
        navigator.clipboard.writeText(text).then(
            () => addToast('Error details copied.', 'success'),
            () => addToast('Could not copy to the clipboard.', 'error')
        );
    };

    return (
        <div className="h-full min-h-0 overflow-auto">
            <div className="mx-auto flex max-w-xl flex-col gap-4 px-4 py-8 sm:py-10 animate-fade-in">
                <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-destructive/25 bg-destructive-bg text-destructive-text">
                        <Icon className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                        <h3 className="text-title font-semibold text-foreground">{title}</h3>
                        <p className="mt-0.5 text-body text-muted-foreground">{lead}</p>
                    </div>
                </div>

                <div className="overflow-hidden rounded-lg border border-border">
                    {url && (
                        <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-3 py-2 font-mono text-xs">
                            {request?.method && <span className={`font-semibold ${getMethodClass(request.method)}`}>{request.method}</span>}
                            <span className="min-w-0 truncate text-foreground" title={url}>
                                {url}
                            </span>
                        </div>
                    )}
                    <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                        <p className="min-w-0 break-words font-mono text-xs text-destructive-text">{message}</p>
                        <span className="shrink-0 font-mono text-meta tabular-nums text-muted-foreground">after {formatDuration(response.duration)}</span>
                    </div>
                </div>

                {hints.length > 0 && (
                    <ul className="space-y-2 text-body leading-relaxed text-muted-foreground">
                        {hints.map((h, i) => (
                            <li key={i} className="flex gap-2.5">
                                <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-muted-foreground/60" aria-hidden="true" />
                                <span>{h}</span>
                            </li>
                        ))}
                    </ul>
                )}

                {agentTip && (
                    <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-body leading-relaxed text-muted-foreground" data-testid="agent-tip">
                        <div>
                            <span className="font-medium text-foreground">Blocked by CORS?</span> Start the local agent in a terminal and turn it on in{' '}
                            <button type="button" className="rounded text-primary hover:underline focus-ring" onClick={() => openSettings('agent')}>
                                Settings › Agent
                            </button>
                            . Requests then go from your computer instead of the browser, so CORS, forbidden headers and self-signed certificates stop being a problem.
                        </div>
                        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5">
                            <code className="min-w-0 truncate font-mono text-xs text-foreground" title={agentCommand}>
                                {agentCommand}
                            </code>
                            <Button size="xs" variant="secondary" className="shrink-0" onClick={copyAgentCommand}>
                                {copiedCmd ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                                {copiedCmd ? 'Copied' : 'Copy'}
                            </Button>
                        </div>
                    </div>
                )}

                <div className="flex flex-wrap gap-2">
                    {kind === 'unresolved-variable' && (
                        <Button size="sm" variant="primary" onClick={() => revealSidebarPanel('environment')}>
                            <Globe className="h-3.5 w-3.5" />
                            Open Environments
                        </Button>
                    )}
                    {kind === 'script-error' && onOpenScriptTab && (
                        <Button size="sm" variant="primary" onClick={onOpenScriptTab}>
                            <Code2 className="h-3.5 w-3.5" />
                            Open Scripts tab
                        </Button>
                    )}
                    <Button size="sm" variant="secondary" onClick={copyDetails}>
                        <Copy className="h-3.5 w-3.5" />
                        Copy error
                    </Button>
                    {canOpenUrl && target && (
                        <Button size="sm" variant="ghost" onClick={() => window.open(target.href, '_blank', 'noopener,noreferrer')}>
                            <ExternalLink className="h-3.5 w-3.5" />
                            Open URL in new tab
                        </Button>
                    )}
                </div>
            </div>
        </div>
    );
};
