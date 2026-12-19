import React, { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cn } from '../../lib/utils';
import { Check } from './icons';

export type ListboxFocusMode = 'activedescendant' | 'roving';

interface ListboxContextValue {
  listboxId: string;
  multiple: boolean;
  focusMode: ListboxFocusMode;
  externalFocus: boolean;
  activeValue: string | undefined;
  setActiveValue: (value: string | undefined) => void;
  getOptionId: (value: string) => string;
  registerOptionSelect: (value: string, handler: ((e: React.SyntheticEvent) => void) | undefined) => void;
  notifySelect: (value: string, e: React.SyntheticEvent) => void;
}

const ListboxContext = createContext<ListboxContextValue | null>(null);

const useListboxContext = (component: string): ListboxContextValue => {
  const ctx = useContext(ListboxContext);
  if (!ctx) {
    throw new Error(`${component} must be used inside a <Listbox>.`);
  }
  return ctx;
};

/** Sanitize an arbitrary option value into a valid, collision-resistant DOM id segment. */
const encodeOptionKey = (value: string) => {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  const safe = value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
  return `${safe}-${(hash >>> 0).toString(36)}`;
};

export interface ListboxProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  /** Enable multi-select (`aria-multiselectable="true"`). */
  multiple?: boolean;
  /**
   * Keyboard focus strategy:
   * - `activedescendant`: focus stays on the listbox (or an external combobox input when `externalFocus` is true)
   *   and `aria-activedescendant` tracks the active option.
   * - `roving`: roving `tabIndex` moves DOM focus directly between `role="option"` elements.
   */
  focusMode?: ListboxFocusMode;
  /**
   * Set to true when an external element (such as a combobox `<input>`) owns DOM focus
   * and `aria-activedescendant`. Omits `tabIndex` and `aria-activedescendant` on the listbox.
   */
  externalFocus?: boolean;
  /** Controlled active option value (highlighted / focused option). */
  activeValue?: string;
  /** Initial active option value when uncontrolled. */
  defaultActiveValue?: string;
  /** Called whenever the active option changes via keyboard or focus. */
  onActiveChange?: (value: string) => void;
  /** Called when an option is activated via click, Space, or Enter. */
  onSelect?: (value: string, event: React.SyntheticEvent) => void;
  /** Wrap around from last to first (and vice versa) on ArrowDown/ArrowUp. */
  loop?: boolean;
  /** Render a header slot outside `role="listbox"`. Auto-links via `aria-labelledby` if no label is provided. */
  header?: React.ReactNode;
  /** Optional explicit id for the header element. */
  headerId?: string;
  /** Optional className for the header wrapper. */
  headerClassName?: string;
  /** Render a footer slot outside `role="listbox"`. */
  footer?: React.ReactNode;
  /** Render an empty state outside `role="listbox"` when `isEmpty` is true. */
  empty?: React.ReactNode;
  /** Whether the listbox currently has zero options. When true and `empty` is provided, renders `empty` outside `role="listbox"`. */
  isEmpty?: boolean;
  /** ClassName applied to the outer container when wrapper slots (`header`, `footer`, `empty`) or `containerClassName` are used. */
  containerClassName?: string;
  /** Inline styles applied to the outer container (useful for positioned portals). */
  containerStyle?: React.CSSProperties;
  /** Optional ref to the `role="listbox"` DOM element. */
  listRef?: React.Ref<HTMLDivElement>;
}

export const Listbox: React.FC<ListboxProps> = ({
  id: idProp,
  multiple = false,
  focusMode = 'activedescendant',
  externalFocus = false,
  activeValue: controlledActiveValue,
  defaultActiveValue,
  onActiveChange,
  onSelect,
  loop = false,
  header,
  headerId: headerIdProp,
  headerClassName,
  footer,
  empty,
  isEmpty = false,
  containerClassName,
  containerStyle,
  listRef: externalListRef,
  className,
  style,
  children,
  onKeyDown,
  tabIndex,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  ...rest
}) => {
  const generatedId = useId();
  const listboxId = idProp ?? generatedId;
  const headingId = headerIdProp ?? `${listboxId}-heading`;

  const innerListRef = useRef<HTMLDivElement>(null);
  const optionSelectHandlers = useRef<Map<string, (e: React.SyntheticEvent) => void>>(new Map());
  const optionIdMap = useRef<Map<string, string>>(new Map());

  const [uncontrolledActive, setUncontrolledActive] = useState<string | undefined>(defaultActiveValue);
  const activeValue = controlledActiveValue !== undefined ? controlledActiveValue : uncontrolledActive;

  const setActiveValue = useCallback(
    (next: string | undefined) => {
      if (controlledActiveValue === undefined) {
        setUncontrolledActive(next);
      }
      if (next !== undefined) {
        onActiveChange?.(next);
      }
    },
    [controlledActiveValue, onActiveChange]
  );

  const setListRef = useCallback(
    (node: HTMLDivElement | null) => {
      innerListRef.current = node;
      if (typeof externalListRef === 'function') {
        externalListRef(node);
      } else if (externalListRef && 'current' in externalListRef) {
        (externalListRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
      }
    },
    [externalListRef]
  );

  const getOptionId = useCallback(
    (value: string) => {
      const existing = optionIdMap.current.get(value);
      if (existing) return existing;
      const computed = `${listboxId}-opt-${encodeOptionKey(value)}`;
      optionIdMap.current.set(value, computed);
      return computed;
    },
    [listboxId]
  );

  const registerOptionSelect = useCallback((value: string, handler: ((e: React.SyntheticEvent) => void) | undefined) => {
    if (handler) optionSelectHandlers.current.set(value, handler);
    else optionSelectHandlers.current.delete(value);
  }, []);

  const notifySelect = useCallback(
    (value: string, e: React.SyntheticEvent) => {
      onSelect?.(value, e);
    },
    [onSelect]
  );

  const getEnabledOptions = useCallback((): HTMLElement[] => {
    const root = innerListRef.current;
    if (!root) return [];
    return Array.from(root.querySelectorAll<HTMLElement>('[role="option"]:not([aria-disabled="true"])'));
  }, []);

  // Track the verified DOM id for aria-activedescendant so we never emit a dangling IDREF.
  const [resolvedActiveId, setResolvedActiveId] = useState<string | undefined>(undefined);

  useLayoutEffect(() => {
    if (isEmpty) {
      setResolvedActiveId(undefined);
      return;
    }
    const options = getEnabledOptions();
    if (options.length === 0) {
      setResolvedActiveId(undefined);
      return;
    }

    const activeEl = activeValue !== undefined ? options.find((el) => el.dataset.listboxValue === activeValue) : undefined;

    if (focusMode === 'roving' && !activeEl && controlledActiveValue === undefined) {
      const firstVal = options[0].dataset.listboxValue;
      if (firstVal !== undefined) {
        setUncontrolledActive(firstVal);
      }
    }

    if (focusMode === 'activedescendant' && !externalFocus) {
      setResolvedActiveId(activeEl?.id);
    } else {
      setResolvedActiveId(undefined);
    }
  }, [activeValue, isEmpty, focusMode, externalFocus, controlledActiveValue, getEnabledOptions, children]);

  // Keep the active option scrolled into view when it changes.
  useEffect(() => {
    if (isEmpty || activeValue === undefined) return;
    const options = getEnabledOptions();
    const activeEl = options.find((el) => el.dataset.listboxValue === activeValue);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeValue, isEmpty, getEnabledOptions]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented || externalFocus || isEmpty) return;

    const options = getEnabledOptions();
    if (options.length === 0) return;

    const currentIdx =
      focusMode === 'roving'
        ? options.indexOf(document.activeElement as HTMLElement)
        : options.findIndex((el) => el.dataset.listboxValue === activeValue);

    const moveTo = (targetIdx: number) => {
      const target = options[targetIdx];
      if (!target) return;
      const val = target.dataset.listboxValue;
      if (val !== undefined) setActiveValue(val);
      if (focusMode === 'roving') target.focus();
      target.scrollIntoView({ block: 'nearest' });
    };

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (currentIdx < 0) moveTo(0);
      else if (currentIdx < options.length - 1) moveTo(currentIdx + 1);
      else if (loop) moveTo(0);
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (currentIdx < 0) moveTo(options.length - 1);
      else if (currentIdx > 0) moveTo(currentIdx - 1);
      else if (loop) moveTo(options.length - 1);
      return;
    }

    if (e.key === 'Home') {
      e.preventDefault();
      moveTo(0);
      return;
    }

    if (e.key === 'End') {
      e.preventDefault();
      moveTo(options.length - 1);
      return;
    }

    if (e.key === ' ' || e.key === 'Enter') {
      const target = currentIdx >= 0 ? options[currentIdx] : options[0];
      const val = target?.dataset.listboxValue;
      if (val === undefined) return;
      e.preventDefault();
      const optionHandler = optionSelectHandlers.current.get(val);
      if (optionHandler) optionHandler(e);
      notifySelect(val, e);
    }
  };

  const ctx = useMemo<ListboxContextValue>(
    () => ({
      listboxId,
      multiple,
      focusMode,
      externalFocus,
      activeValue,
      setActiveValue,
      getOptionId,
      registerOptionSelect,
      notifySelect,
    }),
    [listboxId, multiple, focusMode, externalFocus, activeValue, setActiveValue, getOptionId, registerOptionSelect, notifySelect]
  );

  const effectiveLabelledBy = ariaLabelledBy ?? (header && !ariaLabel ? headingId : undefined);
  const listboxTabIndex = tabIndex !== undefined ? tabIndex : focusMode === 'activedescendant' && !externalFocus ? 0 : undefined;

  const hasWrapper = Boolean(header || footer || (isEmpty && empty) || containerClassName || containerStyle);

  const listboxNode = isEmpty && empty ? (
    <div id={listboxId} className={className} style={!hasWrapper ? style : undefined}>
      {empty}
    </div>
  ) : (
    <div
      ref={setListRef}
      id={listboxId}
      role="listbox"
      aria-multiselectable={multiple || undefined}
      aria-label={ariaLabel}
      aria-labelledby={effectiveLabelledBy}
      aria-activedescendant={focusMode === 'activedescendant' && !externalFocus ? resolvedActiveId : undefined}
      tabIndex={listboxTabIndex}
      onKeyDown={handleKeyDown}
      className={cn(focusMode === 'activedescendant' && !externalFocus && 'focus-ring', className)}
      style={!hasWrapper ? style : undefined}
      {...rest}
    >
      {children}
    </div>
  );

  if (!hasWrapper) {
    return <ListboxContext.Provider value={ctx}>{listboxNode}</ListboxContext.Provider>;
  }

  return (
    <ListboxContext.Provider value={ctx}>
      <div className={containerClassName} style={containerStyle}>
        {header && (
          <div id={headingId} className={cn('px-2 pb-1 pt-1.5 text-meta font-medium uppercase tracking-wide text-muted-foreground', headerClassName)}>
            {header}
          </div>
        )}
        {listboxNode}
        {footer}
      </div>
    </ListboxContext.Provider>
  );
};

export interface ListboxGroupProps extends React.HTMLAttributes<HTMLDivElement> {
  label: React.ReactNode;
  labelClassName?: string;
}

export const ListboxGroup: React.FC<ListboxGroupProps> = ({ label, labelClassName, className, children, ...rest }) => {
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId} className={className} {...rest}>
      <div
        id={labelId}
        aria-hidden="true"
        className={cn('truncate px-2 pb-1 pt-1.5 text-meta font-medium uppercase tracking-wide text-muted-foreground', labelClassName)}
      >
        {label}
      </div>
      {children}
    </div>
  );
};

export interface ListboxOptionProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  /** Stable unique value for this option within the listbox. */
  value: string;
  /** Whether this option is selected (`aria-selected`). */
  selected?: boolean;
  /** Whether this option is disabled (`aria-disabled`). */
  disabled?: boolean;
  /** Called when this option is clicked or activated via Space/Enter. */
  onSelect?: (value: string, event: React.SyntheticEvent) => void;
  /**
   * Whether to render the decorative check indicator.
   * Defaults to `true` when the parent `Listbox` has `multiple={true}`, otherwise `false`.
   */
  showIndicator?: boolean;
  /** Optional custom decorative indicator content (rendered inside an `aria-hidden="true"` box). */
  indicator?: React.ReactNode;
}

export const ListboxOption: React.FC<ListboxOptionProps> = ({
  id: idProp,
  value,
  selected = false,
  disabled = false,
  onSelect,
  showIndicator,
  indicator,
  className,
  children,
  onClick,
  onFocus,
  tabIndex: tabIndexProp,
  ...rest
}) => {
  const ctx = useListboxContext('ListboxOption');
  const optionId = idProp ?? ctx.getOptionId(value);
  const isActive = ctx.activeValue === value;

  useEffect(() => {
    if (disabled) {
      ctx.registerOptionSelect(value, undefined);
      return;
    }
    ctx.registerOptionSelect(value, onSelect ? (e) => onSelect(value, e) : undefined);
    return () => ctx.registerOptionSelect(value, undefined);
  }, [ctx, value, disabled, onSelect]);

  const computedTabIndex =
    tabIndexProp !== undefined
      ? tabIndexProp
      : ctx.focusMode === 'roving'
        ? disabled
          ? -1
          : isActive
            ? 0
            : -1
        : undefined;

  const shouldShowIndicator = showIndicator ?? ctx.multiple;

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    onClick?.(e);
    if (disabled || e.defaultPrevented) return;
    ctx.setActiveValue(value);
    onSelect?.(value, e);
    ctx.notifySelect(value, e);
  };

  const handleFocus = (e: React.FocusEvent<HTMLDivElement>) => {
    onFocus?.(e);
    if (!disabled && ctx.focusMode === 'roving') {
      ctx.setActiveValue(value);
    }
  };

  return (
    <div
      id={optionId}
      role="option"
      data-listbox-value={value}
      data-active={isActive ? 'true' : undefined}
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      tabIndex={computedTabIndex}
      onClick={handleClick}
      onFocus={handleFocus}
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-md outline-hidden select-none',
        ctx.focusMode === 'roving' && 'focus-ring',
        disabled && 'pointer-events-none opacity-50',
        className
      )}
      {...rest}
    >
      {shouldShowIndicator && (
        <span
          aria-hidden="true"
          className={cn(
            'flex h-4 w-4 shrink-0 items-center justify-center rounded border text-meta font-semibold tabular-nums transition-colors',
            selected ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background'
          )}
        >
          {indicator !== undefined ? indicator : selected && <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />}
        </span>
      )}
      {children}
    </div>
  );
};
