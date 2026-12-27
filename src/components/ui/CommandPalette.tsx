import React, { useEffect, useMemo, useState } from 'react';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem as ShadCommandItem,
  CommandList,
  CommandShortcut,
} from '../shadcn/command';
import { paletteScore } from '../../utils/paletteFilter';
import { Kbd } from './Tooltip';

export interface CommandItem {
  id: string;
  title: string;
  shortcut?: string;
  group?: string;
  icon?: React.ReactNode;
  /** Extra search terms not shown in the UI. */
  keywords?: string;
  action: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
}

const GROUP_ORDER = ['Actions', 'Navigate', 'Requests', 'View', 'App'];

/**
 * shadcn Command (cmdk) in a dialog. paletteScore ranks by title, then
 * keywords; cmdk does keyboard navigation and grouping; the dialog handles focus and Escape.
 * Opens without an entrance animation: it's keyboard-triggered and frequent.
 */
export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, onClose, items }) => {
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  const groups = useMemo(() => {
    const map = new Map<string, CommandItem[]>();
    for (const item of items) {
      const g = item.group ?? 'Other';
      map.set(g, [...(map.get(g) ?? []), item]);
    }
    return [...map.entries()].sort(([a], [b]) => {
      const ia = GROUP_ORDER.indexOf(a);
      const ib = GROUP_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
  }, [items]);

  const run = (item: CommandItem) => {
    onClose();
    item.action();
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Command palette"
      description="Search requests, switch modes and run commands"
      showCloseButton={false}
      filter={(_value, search, [title = '', ...rest] = []) => paletteScore(title, rest.join(' '), search)}
      className="top-[12vh] bottom-auto rounded-xl bg-popover data-[state=closed]:animate-none data-[state=open]:animate-none sm:max-w-xl"
    >
      <CommandInput value={query} onValueChange={setQuery} placeholder="Search requests and commands…" className="text-body" />
      <CommandList className="max-h-[min(440px,60vh)] [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:border-t [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:border-border [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-1!">
        <CommandEmpty className="py-8 text-center text-body text-muted-foreground">No results for “{query.trim()}”</CommandEmpty>
        {groups.map(([group, groupItems]) => (
          <CommandGroup key={group} heading={group}>
            {groupItems.map((item) => (
              <ShadCommandItem
                key={item.id}
                value={`${item.title} ${item.id}`}
                keywords={[item.title, item.keywords ?? '', group]}
                onSelect={() => run(item)}
                className="h-8 py-0! text-body touch:h-10 [&_svg]:size-4! [&_svg]:text-muted-foreground"
              >
                {item.icon}
                <span className="truncate">{item.title}</span>
                {item.shortcut && <CommandShortcut>{item.shortcut}</CommandShortcut>}
              </ShadCommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
      <div className="flex items-center gap-3 border-t border-border px-3 py-2 text-meta text-muted-foreground">
        <span className="flex items-center gap-1">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> navigate
        </span>
        <span className="flex items-center gap-1">
          <Kbd>↵</Kbd> run
        </span>
        <span className="flex items-center gap-1">
          <Kbd>Esc</Kbd> close
        </span>
      </div>
    </CommandDialog>
  );
};
