import React, { useCallback, useState } from 'react';
import { Copy, FlaskConical, Variable } from 'lucide-react';
import { ContextMenuItem, ContextMenuLabel, ContextMenuSeparator } from '../ui/ContextMenu';
import { Popover, PopoverAnchor, PopoverContent } from '../shadcn/popover';
import { Input } from '../ui/Input';
import { Button } from '../ui/Button';
import { useToast } from '../../context/ToastContext';
import type { MenuAnchor } from './CodeView';
import {
  JsonPath,
  assertionOptions,
  formatPath,
  getAtPath,
  isValidVariableName,
  suggestVariableName,
  truncatePath,
  valueLabel,
  variableValue,
} from '../../utils/responseActions';

export interface ValueActionHandlers {
  /** Append a line to the request's test script. Without it, no test items are shown. */
  onAddTest?: (code: string, name: string) => void;
  /** Save a variable. Without it, "Save as variable" is not shown. */
  onSaveVariable?: (name: string, value: string) => void;
  /** Where saved variables go, e.g. `environment "Dev"`. */
  variableTarget?: string;
}

interface PromptState {
  path: JsonPath;
  value: unknown;
  anchor: MenuAnchor;
}

const copy = (text: string, done: string, addToast: ReturnType<typeof useToast>['addToast']) => {
  if (!navigator.clipboard) {
    addToast('Could not copy to the clipboard', 'error');
    return;
  }
  navigator.clipboard.writeText(text).then(
    () => addToast(done, 'success'),
    () => addToast('Could not copy to the clipboard', 'error')
  );
};

/**
 * Actions on one value of a JSON response: add a test, save it as a variable, copy its path or
 * value. Returns `menu` (items for CodeView's shared line menu) and `prompt` (the name prompt for
 * "Save as variable", rendered once, next to where the menu opened).
 */
export const useValueActions = (json: unknown, { onAddTest, onSaveVariable, variableTarget }: ValueActionHandlers) => {
  const { addToast } = useToast();
  const [prompt, setPrompt] = useState<PromptState | null>(null);

  const menu = useCallback(
    (path: JsonPath, anchor: MenuAnchor) => {
      const value = getAtPath(json, path);
      const pathText = formatPath(path);
      const tests = onAddTest ? assertionOptions(path, value) : [];
      return (
        <>
          <ContextMenuLabel className="truncate py-1 font-mono font-normal">
            {pathText ? truncatePath(pathText, 40) : 'Response body'}
          </ContextMenuLabel>
          {tests.length > 0 && (
            <>
              <ContextMenuSeparator />
              <ContextMenuLabel className="flex items-center gap-1.5 py-1">
                <FlaskConical className="size-3.5" aria-hidden="true" /> Add test
              </ContextMenuLabel>
              {tests.map((t) => (
                <ContextMenuItem key={t.kind} className="pl-7" onSelect={() => onAddTest?.(t.code, t.name)}>
                  <span className="truncate">{t.label}</span>
                </ContextMenuItem>
              ))}
            </>
          )}
          <ContextMenuSeparator />
          {onSaveVariable && (
            // Opened once the menu has closed, so its dismissal can't take the prompt down with it.
            <ContextMenuItem onSelect={() => window.setTimeout(() => setPrompt({ path, value, anchor }), 0)}>
              <Variable /> Save as variable…
            </ContextMenuItem>
          )}
          <ContextMenuItem disabled={!pathText} onSelect={() => copy(pathText, 'Copied path', addToast)}>
            <Copy /> Copy path
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => copy(variableValue(value), 'Copied value', addToast)}>
            <Copy /> Copy value
          </ContextMenuItem>
        </>
      );
    },
    [json, onAddTest, onSaveVariable, addToast]
  );

  const promptEl =
    prompt && onSaveVariable ? (
      <SaveVariablePrompt
        key={`${prompt.anchor.x},${prompt.anchor.y}`}
        state={prompt}
        target={variableTarget}
        onSave={(name) => {
          onSaveVariable(name, variableValue(prompt.value));
          setPrompt(null);
        }}
        onClose={() => setPrompt(null)}
      />
    ) : null;

  return { menu, prompt: promptEl };
};

const SaveVariablePrompt: React.FC<{
  state: PromptState;
  target?: string;
  onSave: (name: string) => void;
  onClose: () => void;
}> = ({ state, target, onSave, onClose }) => {
  const [name, setName] = useState(() => suggestVariableName(state.path));
  const valid = isValidVariableName(name);
  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor asChild>
        <span aria-hidden="true" style={{ position: 'fixed', left: state.anchor.x, top: state.anchor.y, width: 0, height: 0 }} />
      </PopoverAnchor>
      <PopoverContent align="start" collisionPadding={8} className="w-72 max-w-[calc(100vw-16px)] p-3" aria-label="Save as variable">
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) onSave(name.trim());
          }}
        >
          <label htmlFor="save-variable-name" className="text-body font-medium">
            Save as variable
          </label>
          <Input
            id="save-variable-name"
            autoFocus
            spellCheck={false}
            autoComplete="off"
            value={name}
            invalid={!valid}
            onChange={(e) => setName(e.target.value)}
            className="font-mono"
          />
          <p className="text-meta text-muted-foreground">
            Saves <span className="font-mono text-foreground">{valueLabel(state.value, 24)}</span> to {target ?? 'globals'}. Use it as{' '}
            <span className="font-mono text-foreground">{`{{${valid ? name.trim() : 'name'}}}`}</span>.
          </p>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!valid}>
              Save
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
};
