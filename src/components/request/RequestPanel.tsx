import React, { useMemo } from 'react';
import { HttpMethod, KeyValueItem, RequestProtocol } from '../../types';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '../ui/Select';
import { Send, X, Zap } from '../icons';
import { VariablePreviewInput } from '../ui/VariablePreviewInput';
import { getMethodClass } from '../../utils/http-ui';
import { resolveVariable } from '../../utils/interpolation';
import { MOD_KEY } from '../Header';
import { useWorkspace } from '../../context/WorkspaceContext';
import { cn } from '../../lib/utils';

interface RequestPanelProps {
  url: string;
  onUrlChange: (url: string) => void;
  method: HttpMethod;
  onMethodChange: (method: HttpMethod) => void;
  onSend: () => void;
  isLoading: boolean;
  isBodyInvalid: boolean;
  globals: KeyValueItem[];
  sendButtonLabel?: string;
  dataVariables?: Record<string, string>;
  /** When provided, the Send button becomes Cancel while a request is in flight. */
  onCancel?: () => void;
  /** Handle a pasted `curl ...` command. Return true when imported. */
  onPasteCurl?: (command: string) => boolean | Promise<boolean>;
  /** Extra controls rendered after the Send button (e.g. Save). */
  actions?: React.ReactNode;
  /** WebSocket / SSE: offer them in the method picker and show Connect / Disconnect. */
  protocol?: RequestProtocol;
  onProtocolChange?: (protocol: RequestProtocol, method?: HttpMethod) => void;
  /** Connection state of a WebSocket / SSE request. */
  realtimeStatus?: 'connecting' | 'open' | 'closed';
}

const httpMethods: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/** Resolve env/data variables for display; dynamic ones stay as typed since they change per send. */
const previewUrl = (url: string, globals: KeyValueItem[], data?: Record<string, string>) =>
  url.replace(/\{\{([^{}]+)\}\}/g, (whole, name: string) => {
    const v = resolveVariable(name, globals, data);
    return v.source === 'environment' || v.source === 'data' ? (v.value ?? '') : whole;
  });

export const RequestPanel: React.FC<RequestPanelProps> = ({
  url,
  onUrlChange,
  method,
  onMethodChange,
  onSend,
  isLoading,
  isBodyInvalid,
  globals,
  sendButtonLabel,
  dataVariables,
  onCancel,
  onPasteCurl,
  actions,
  protocol = 'http',
  onProtocolChange,
  realtimeStatus,
}) => {
  const realtime = protocol === 'ws' || protocol === 'sse';
  const live = realtime && (realtimeStatus === 'open' || realtimeStatus === 'connecting');
  const pickerValue = protocol === 'ws' ? 'WS' : protocol === 'sse' ? 'SSE' : method;
  const onPick = (value: string) => {
    if (value === 'WS') onProtocolChange?.('ws');
    else if (value === 'SSE') onProtocolChange?.('sse', method === 'POST' ? 'POST' : 'GET');
    else if (realtime && onProtocolChange) onProtocolChange('http', value as HttpMethod);
    else onMethodChange(value as HttpMethod);
  };
  const { environments, activeEnvironmentId } = useWorkspace();
  const protectedEnv = environments.find((e) => e.id === activeEnvironmentId && e.protected);
  const resolved = useMemo(() => (url.includes('{{') ? previewUrl(url, globals, dataVariables) : null), [url, globals, dataVariables]);
  const label = sendButtonLabel || 'Send';

  const sendButton = realtime ? (
    <Tooltip content={live ? 'Close the connection' : protocol === 'ws' ? 'Open the WebSocket' : 'Start streaming events'} shortcut={`${MOD_KEY} Enter`} side="bottom">
      <Button
        variant={live ? 'secondary' : 'primary'}
        onClick={onSend}
        className="h-9 w-9 px-0 sm:w-auto sm:min-w-[104px] sm:px-4"
        aria-label={live ? 'Disconnect' : 'Connect'}
      >
        {live ? <X className="h-3.5 w-3.5" /> : <Zap className="h-3.5 w-3.5" />}
        <span className="hidden sm:inline">{live ? 'Disconnect' : 'Connect'}</span>
      </Button>
    </Tooltip>
  ) : isLoading && onCancel ? (
      <Button variant="secondary" onClick={onCancel} className="h-9 px-2.5 sm:min-w-[84px]" aria-label="Cancel request">
        <X className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Cancel</span>
      </Button>
    ) : (
      <Tooltip content={isBodyInvalid ? 'Fix the invalid JSON body first' : `Send request`} shortcut={isBodyInvalid ? undefined : `${MOD_KEY} Enter`} side="bottom">
        <Button onClick={onSend} isLoading={isLoading} disabled={isLoading || isBodyInvalid} className={`h-9 ${sendButtonLabel ? "px-3" : "w-9 px-0 sm:w-auto sm:min-w-[84px] sm:px-4"}`} aria-label={label}>
          {!isLoading && <Send className="h-3.5 w-3.5" />}
          <span className={sendButtonLabel ? '' : 'hidden sm:inline'}>{isLoading ? 'Sending' : label}</span>
        </Button>
      </Tooltip>
    );

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-2">
        <div
          data-protected={protectedEnv ? '' : undefined}
          title={protectedEnv ? `Protected environment: ${protectedEnv.name}` : undefined}
          className={cn(
            'flex h-9 min-w-0 flex-1 items-stretch rounded-md border border-input bg-background transition-[border-color,box-shadow] duration-150 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/25',
            protectedEnv &&
              'border-destructive/50 border-l-[3px] border-l-destructive ring-1 ring-destructive/20 focus-within:border-destructive/70 focus-within:border-l-destructive focus-within:ring-destructive/25'
          )}
        >
          <Select value={pickerValue} onValueChange={onPick}>
            <SelectTrigger
              aria-label={onProtocolChange ? 'Method or protocol' : 'HTTP method'}
              className={`!h-full w-[70px] shrink-0 !rounded-r-none !border-0 !border-r !border-border bg-transparent pl-2.5 pr-2 font-mono text-xs font-semibold sm:w-[96px] ${getMethodClass(pickerValue)} focus-visible:!ring-0`}
            >
              <SelectValue>{pickerValue}</SelectValue>
            </SelectTrigger>
            <SelectContent className="max-h-[min(26rem,var(--radix-select-content-available-height))] min-w-[13rem]">
              {httpMethods.map((m) => (
                <SelectItem key={m} value={m}>
                  <span className={`font-mono text-xs font-semibold ${getMethodClass(m)}`}>{m}</span>
                </SelectItem>
              ))}
              {onProtocolChange && (
                <>
                  <SelectSeparator />
                  <SelectGroup>
                    <SelectLabel className="text-meta">Realtime</SelectLabel>
                    <SelectItem value="WS" textValue="WebSocket">
                      <span className={`font-mono text-xs font-semibold ${getMethodClass('WS')}`}>WS</span>
                      <span className="ml-2 text-xs text-muted-foreground">WebSocket</span>
                    </SelectItem>
                    <SelectItem value="SSE" textValue="Server-Sent Events">
                      <span className={`font-mono text-xs font-semibold ${getMethodClass('SSE')}`}>SSE</span>
                      <span className="ml-2 text-xs text-muted-foreground">Server-Sent Events</span>
                    </SelectItem>
                  </SelectGroup>
                </>
              )}
            </SelectContent>
          </Select>
          <VariablePreviewInput
            url={url}
            onUrlChange={onUrlChange}
            globals={globals}
            dataVariables={dataVariables}
            placeholder={protocol === 'ws' ? 'wss://example.com/socket' : protocol === 'sse' ? 'https://example.com/events' : 'Enter a URL or paste a cURL command'}
            aria-label="Request URL"
            inputMode="url"
            enterKeyHint={realtime ? 'go' : 'send'}
            onSubmit={() => (realtime || (!isLoading && !isBodyInvalid)) && onSend()}
            onPasteCurl={onPasteCurl}
            className="h-full flex-1"
          />
        </div>
        {sendButton}
        {actions}
      </div>
      {resolved !== null && (
        <div className="mt-1.5 flex min-w-0 items-center gap-1.5 pl-1 text-meta text-muted-foreground" title={resolved}>
          <span className="shrink-0">Resolves to</span>
          <span className="truncate font-mono text-foreground/80">{resolved || ' '}</span>
        </div>
      )}
    </div>
  );
};
