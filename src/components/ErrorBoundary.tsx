import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Name of the area, shown in the fallback ("Bulk mode", "Sidebar"). */
  area: string;
  /** Full-screen fallback for the outermost boundary. */
  fullscreen?: boolean;
  /** Changing this value clears the error (e.g. switching modes retries). */
  resetKey?: unknown;
}

interface ErrorBoundaryState {
  error: Error | null;
  componentStack: string;
  copied: boolean;
}

/**
 * Contains a render crash to one area of the app instead of unmounting everything.
 * The fallback is plain markup on purpose: it must not depend on components that
 * might be the thing that crashed.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, componentStack: '', copied: false };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    this.setState({ componentStack: info.componentStack ?? '' });
    console.error(`[SmartReq] ${this.props.area} crashed:`, error, info.componentStack);
  }

  componentDidUpdate(prev: ErrorBoundaryProps) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.reset();
  }

  reset = () => this.setState({ error: null, componentStack: '', copied: false });

  private details() {
    const { error, componentStack } = this.state;
    return [
      `SmartReq ${this.props.area} error`,
      `${error?.name}: ${error?.message}`,
      error?.stack ?? '',
      componentStack ? `Component stack:${componentStack}` : '',
      `URL: ${window.location.href}`,
      `User agent: ${navigator.userAgent}`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  copy = async () => {
    try {
      await navigator.clipboard.writeText(this.details());
      this.setState({ copied: true });
    } catch {
      /* clipboard unavailable; details are visible below */
    }
  };

  render() {
    const { error, copied } = this.state;
    if (!error) return this.props.children;
    const { area, fullscreen } = this.props;
    const btn =
      'inline-flex h-8 items-center justify-center rounded-md px-3 text-body font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]';

    return (
      <div role="alert" className={`flex items-center justify-center bg-background p-6 ${fullscreen ? 'h-screen' : 'h-full'}`}>
        <div className="w-full max-w-md text-left">
          <h2 className="text-title font-semibold text-foreground">{area} hit an error</h2>
          <p className="mt-1 text-body text-muted-foreground">
            {fullscreen
              ? 'SmartReq could not render. Your saved collections and history are stored in this browser and are not affected.'
              : 'The rest of SmartReq still works. Your saved data is not affected.'}
          </p>
          <pre className="mt-3 max-h-40 overflow-auto rounded-md border border-border bg-muted p-2.5 font-mono text-xs whitespace-pre-wrap break-words text-foreground">
            {error.name}: {error.message}
          </pre>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" onClick={this.reset} className={`${btn} bg-primary text-primary-foreground hover:bg-primary/90`}>
              Try again
            </button>
            <button type="button" onClick={() => window.location.reload()} className={`${btn} border border-border bg-secondary text-secondary-foreground hover:bg-accent`}>
              Reload SmartReq
            </button>
            <button type="button" onClick={this.copy} className={`${btn} text-muted-foreground hover:bg-accent hover:text-foreground`}>
              {copied ? 'Copied' : 'Copy error details'}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
