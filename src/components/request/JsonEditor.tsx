import React from 'react';
import { CodeEditor } from '../ui/CodeEditor';
import { AlertTriangle } from '../icons';
import { MessageSquareOff } from 'lucide-react';
import { commentedLineCount } from '../../utils/jsonc';
import { MOD_KEY } from '../Header';

interface JsonEditorProps {
  value: string;
  onChange: (value: string) => void;
  onValidationChange: (isInvalid: boolean) => void;
  placeholder?: string;
  'aria-label'?: string;
  minHeight?: number;
}

/**
 * JSON editor with live validation. `{{variables}}` are allowed anywhere, quoted or not,
 * and so are `//` and `/* *\/` comments, which are removed before sending.
 */
export const JsonEditor: React.FC<JsonEditorProps> = ({ value, onChange, onValidationChange, placeholder, minHeight, ...rest }) => {
  const [error, setError] = React.useState<string | null>(null);
  const showError = !!error && !!value.trim();
  const commented = React.useMemo(() => commentedLineCount(value), [value]);

  React.useEffect(() => {
    onValidationChange(showError);
  }, [showError, onValidationChange]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        <CodeEditor
          value={value}
          onChange={onChange}
          language="json"
          onError={setError}
          placeholder={placeholder ?? `{\n  "name": "{{name}}"\n  // ${MOD_KEY}+/ comments a line out. Comments aren't sent.\n}`}
          aria-label={rest['aria-label'] ?? 'JSON body'}
          minHeight={minHeight}
        />
      </div>
      {!showError && commented > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-t border-border px-3 py-1 text-meta text-muted-foreground" role="status">
          <MessageSquareOff className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">
            {commented} commented line{commented === 1 ? '' : 's'} not sent
          </span>
          <span className="hidden shrink-0 sm:inline">
            <kbd className="font-mono">{MOD_KEY}</kbd> <kbd className="font-mono">/</kbd> toggles
          </span>
        </div>
      )}
      {showError && (
        <div role="alert" className="flex shrink-0 items-start gap-2 border-t border-destructive/30 bg-destructive-bg px-3 py-1.5 font-mono text-xs text-destructive-text">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}
    </div>
  );
};
