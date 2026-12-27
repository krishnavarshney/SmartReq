import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MenuItemComponent } from './menu';
import { Collection, Folder, RequestItem, RequestNode } from '../../types';
import { ArrowDown, ArrowUp, ChevronRight, Copy, Trash2, FilePlus, FolderPlus, ExternalLink, FolderKanban, Link, Search } from '../icons';
import { BookOpenText, FlaskConical, FolderClosed, FolderInput, CopyPlus, GitCompareArrows, Settings2 } from 'lucide-react';
import { FolderOpen, MoreHorizontal, Pencil, Plus } from './icons';
import { useToast } from '../../context/ToastContext';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from './ContextMenu';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './DropdownMenu';
import { ActionRow, ActionRowActions } from './ActionRow';
import { Button } from './Button';
import { Input } from './Input';
import { Modal } from './Modal';
import { Tooltip } from './Tooltip';
import { getMethodClass, getMethodShort, requestLabel } from '../../utils/http-ui';
import { countRequests, findAncestorIds, DropPosition } from '../../utils/collection';
import { useWindowedList } from '../../hooks/useWindowedList';
import { useMediaQuery } from '../../hooks/useMediaQuery';

type TreeNode = Collection | Folder | RequestItem;

interface TreeViewProps {
  nodes: TreeNode[];
  selectedNodeId: string | null;
  editingNodeId: string | null;
  onNodeSelect: (nodeId: string | null) => void;
  /** Double click or Enter on a request. */
  onNodeDoubleClick: (node: RequestNode) => void;
  onRenameNode: (nodeId: string, newName: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onCreateNode: (type: 'folder' | 'request', parentId: string) => void;
  onStartEdit: (nodeId: string) => void;
  onEndEdit: () => void;
  /** Enables row actions (hover menu, context menu, F2 / Delete keys). Off for pickers. */
  editable?: boolean;
  /** Request currently open in the active tab. */
  activeNodeId?: string | null;
  /** Text to highlight in names. While set, every container is shown expanded. */
  highlight?: string;
  onDuplicateNode?: (nodeId: string) => void;
  /** Adds a "Copy share link" item for requests. */
  onShareNode?: (node: RequestItem) => void;
  /** Adds a "Fuzz…" item for HTTP requests. */
  onFuzzNode?: (node: RequestItem) => void;
  /** Adds a "Settings…" item for collections (and folders, when `settingsForFolders`). */
  onOpenSettings?: (nodeId: string) => void;
  /** Compare a folder's or collection's requests between two environments. */
  onCompareNode?: (nodeId: string) => void;
  settingsForFolders?: boolean;
  /** Adds a "Publish docs…" item for collections. */
  onPublishDocs?: (nodeId: string) => void;
  /** Providing this enables drag and drop (disabled while `highlight` is set). */
  onMoveNode?: (dragId: string, targetId: string, position: DropPosition) => void;
  canMoveNode?: (dragId: string, targetId: string, position: DropPosition) => boolean;
  /** Controlled collapsed state; uncontrolled (all expanded) when omitted. */
  collapsedIds?: string[];
  onCollapsedIdsChange?: (ids: string[]) => void;
  'aria-label'?: string;
  /** Hide the request-count meta on containers. */
  hideCounts?: boolean;
}

interface Row {
  node: TreeNode;
  level: number;
  parentId: string | null;
  posinset: number;
  setsize: number;
  isContainer: boolean;
  expanded: boolean;
}

const Highlight: React.FC<{ text: string; query?: string }> = ({ text, query }) => {
  const q = query?.trim();
  if (!q) return <>{text}</>;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: React.ReactNode[] = [];
  let i = 0;
  let at = lower.indexOf(needle);
  while (at !== -1) {
    if (at > i) parts.push(text.slice(i, at));
    parts.push(<mark key={at}>{text.slice(at, at + needle.length)}</mark>);
    i = at + needle.length;
    at = lower.indexOf(needle, i);
  }
  if (i < text.length) parts.push(text.slice(i));
  return <>{parts}</>;
};

const RenameInput: React.FC<{ initial: string; onCommit: (name: string) => void; onCancel: () => void }> = ({ initial, onCommit, onCancel }) => {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, []);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    const name = value.trim();
    if (name && name !== initial) onCommit(name);
    else onCancel();
  };
  return (
    <input
      ref={ref}
      value={value}
      aria-label="Name"
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') {
          done.current = true;
          onCancel();
        }
      }}
      className="h-6 min-w-0 flex-1 rounded border border-ring bg-background px-1.5 text-body text-foreground outline-hidden ring-2 ring-ring/25"
    />
  );
};

interface MoveDestination {
  id: string;
  name: string;
  depth: number;
  path: string;
  isCollection: boolean;
}

const containsNodeId = (node: TreeNode, id: string): boolean =>
  node.id === id || (node.type !== 'request' && node.children.some((c) => containsNodeId(c, id)));

const collectMoveDestinations = (
  nodes: TreeNode[],
  movingNode: TreeNode,
  canMoveNode?: (dragId: string, targetId: string, position: DropPosition) => boolean
): MoveDestination[] => {
  const out: MoveDestination[] = [];
  const allowed = (target: Collection | Folder) =>
    canMoveNode ? canMoveNode(movingNode.id, target.id, 'inside') : movingNode.type !== 'collection' && !containsNodeId(movingNode, target.id);

  const walk = (list: (TreeNode | RequestNode)[], depth: number, prefix: string) => {
    for (const item of list) {
      if (item.type === 'request') continue;
      const path = prefix ? `${prefix} / ${item.name}` : item.name;
      if (allowed(item)) {
        out.push({ id: item.id, name: item.name, depth, path, isCollection: item.type === 'collection' });
      }
      walk(item.children, depth + 1, path);
    }
  };
  walk(nodes, 0, '');
  return out;
};

const MoveToDialog: React.FC<{
  node: TreeNode;
  destinations: MoveDestination[];
  onConfirm: (targetId: string) => void;
  onClose: () => void;
}> = ({ node, destinations, onConfirm, onClose }) => {
  const id = useId();
  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(destinations[0]?.id ?? null);
  const q = filter.trim().toLowerCase();
  const visible = useMemo(() => (q ? destinations.filter((d) => d.path.toLowerCase().includes(q)) : destinations), [destinations, q]);
  const activeId = visible.some((d) => d.id === selectedId) ? selectedId : (visible[0]?.id ?? null);
  const selected = visible.find((d) => d.id === activeId);

  const submit = () => {
    if (activeId) onConfirm(activeId);
  };

  return (
    <Modal
      show
      onClose={onClose}
      size="md"
      icon={<FolderInput />}
      title={`Move “${node.name}”`}
      description="Choose a collection or folder to move this item into."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!activeId}>
            Move{selected ? ` to ${selected.name}` : ''}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {destinations.length > 6 && (
          <Input
            size="sm"
            icon={<Search />}
            placeholder="Filter destinations"
            aria-label="Filter destinations"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            autoFocus
          />
        )}
        <div className="space-y-1">
          <span id={`${id}-label`} className="text-xs font-medium text-muted-foreground">
            Destination
          </span>
          {visible.length === 0 ? (
            <p className="rounded-md border border-border px-3 py-4 text-center text-xs text-muted-foreground">No matching destinations.</p>
          ) : (
            <ul
              aria-labelledby={`${id}-label`}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                e.preventDefault();
                const idx = visible.findIndex((d) => d.id === activeId);
                const nextIdx = Math.max(0, Math.min(visible.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)));
                const next = visible[nextIdx];
                if (next) {
                  setSelectedId(next.id);
                  const btn = e.currentTarget.querySelector<HTMLButtonElement>(`[data-dest-id="${CSS.escape(next.id)}"]`);
                  btn?.focus();
                }
              }}
              className="max-h-60 space-y-0.5 overflow-auto rounded-md border border-border p-1"
            >
              {visible.map((d) => {
                const isSelected = d.id === activeId;
                return (
                  <li key={d.id}>
                    <button
                      type="button"
                      data-dest-id={d.id}
                      aria-pressed={isSelected}
                      autoFocus={destinations.length <= 6 && isSelected}
                      onClick={() => setSelectedId(d.id)}
                      onDoubleClick={() => onConfirm(d.id)}
                      style={{ paddingLeft: 8 + (q ? 0 : d.depth * 16) }}
                      className={`flex h-8 w-full items-center gap-2 rounded-md pr-2 text-left text-body transition-colors focus-ring ${
                        isSelected ? 'bg-primary/10 font-medium text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                      }`}
                    >
                      {d.isCollection ? <FolderKanban className="h-3.5 w-3.5 shrink-0 text-primary" /> : <FolderClosed className="h-3.5 w-3.5 shrink-0" />}
                      <span className="min-w-0 flex-1 truncate">{q ? d.path : d.name}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
};

export const TreeView: React.FC<TreeViewProps> = ({
  nodes,
  selectedNodeId,
  editingNodeId,
  onNodeSelect,
  onNodeDoubleClick,
  onRenameNode,
  onDeleteNode,
  onCreateNode,
  onStartEdit,
  onEndEdit,
  editable = false,
  activeNodeId = null,
  highlight,
  onDuplicateNode,
  onShareNode,
  onFuzzNode,
  onOpenSettings,
  onCompareNode,
  settingsForFolders = false,
  onPublishDocs,
  onMoveNode,
  canMoveNode,
  collapsedIds,
  onCollapsedIdsChange,
  hideCounts = false,
  'aria-label': ariaLabel = 'Collections',
}) => {
  const { addToast } = useToast();
  const [internalCollapsed, setInternalCollapsed] = useState<string[]>([]);
  const collapsed = collapsedIds ?? internalCollapsed;
  const setCollapsed = useCallback(
    (next: string[]) => (onCollapsedIdsChange ? onCollapsedIdsChange(next) : setInternalCollapsed(next)),
    [onCollapsedIdsChange]
  );
  const collapsedSet = useMemo(() => new Set(collapsed), [collapsed]);
  const forceExpand = !!highlight?.trim();

  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [movingNode, setMovingNode] = useState<TreeNode | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const pendingFocusId = useRef<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; position: DropPosition } | null>(null);
  const hoverExpandTimer = useRef<number | undefined>(undefined);
  const dndEnabled = editable && !!onMoveNode && !forceExpand;

  const siblingMap = useMemo(() => {
    const map = new Map<string, { prevId: string | null; nextId: string | null }>();
    const walk = (list: (TreeNode | RequestNode)[]) => {
      list.forEach((node, i) => {
        map.set(node.id, { prevId: i > 0 ? list[i - 1].id : null, nextId: i < list.length - 1 ? list[i + 1].id : null });
        if (node.type !== 'request') walk(node.children);
      });
    };
    walk(nodes);
    return map;
  }, [nodes]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (list: (TreeNode | RequestNode)[], level: number, parentId: string | null) => {
      list.forEach((node, i) => {
        const isContainer = node.type !== 'request';
        const expanded = isContainer && (forceExpand || !collapsedSet.has(node.id));
        out.push({ node, level, parentId, posinset: i + 1, setsize: list.length, isContainer, expanded });
        if (isContainer && expanded) walk(node.children, level + 1, node.id);
      });
    };
    walk(nodes, 0, null);
    return out;
  }, [nodes, collapsedSet, forceExpand]);

  // Large trees render only the rows in view. Row heights are fixed (h-8, md:h-7).
  const isDesktop = useMediaQuery('(min-width: 768px)');
  const rowHeight = isDesktop ? 28 : 32;
  const heights = useMemo(() => rows.map(() => rowHeight), [rows, rowHeight]);
  const win = useWindowedList(heights);

  /** Bring a row into the rendered window, then run `then` once it exists. */
  const withRow = (id: string, then: (el: HTMLElement) => void) => {
    const index = rows.findIndex((r) => r.node.id === id);
    if (index >= 0) win.scrollToIndex(index);
    requestAnimationFrame(() => {
      const el = rowRefs.current.get(id);
      if (el) then(el);
    });
  };

  const expand = useCallback(
    (ids: string[]) => {
      const toOpen = ids.filter((id) => collapsedSet.has(id));
      if (toOpen.length) setCollapsed(collapsed.filter((id) => !toOpen.includes(id)));
    },
    [collapsed, collapsedSet, setCollapsed]
  );

  const toggle = (id: string, open?: boolean) => {
    const isOpen = !collapsedSet.has(id);
    const next = open ?? !isOpen;
    if (next === isOpen) return;
    setCollapsed(next ? collapsed.filter((c) => c !== id) : [...collapsed, id]);
  };

  // Reveal the open request and any node being renamed.
  useEffect(() => {
    const target = editingNodeId ?? activeNodeId;
    if (!target) return;
    expand(findAncestorIds(nodes, target));
    const raf = requestAnimationFrame(() => withRow(target, (el) => el.scrollIntoView({ block: 'nearest' })));
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNodeId, editingNodeId]);

  const tabStopId =
    (focusedId && rows.some((r) => r.node.id === focusedId) && focusedId) ||
    (selectedNodeId && rows.some((r) => r.node.id === selectedNodeId) && selectedNodeId) ||
    rows[0]?.node.id;

  const focusRow = (id: string | undefined) => {
    if (!id) return;
    setFocusedId(id);
    const el = rowRefs.current.get(id);
    if (el) el.focus();
    else withRow(id, (row) => row.focus());
  };

  useEffect(() => {
    const id = pendingFocusId.current;
    if (!id) return;
    pendingFocusId.current = null;
    const raf = requestAnimationFrame(() => focusRow(id));
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const canMoveDirection = (nodeId: string, dir: 'up' | 'down'): boolean => {
    if (!dndEnabled) return false;
    const info = siblingMap.get(nodeId);
    const targetId = dir === 'up' ? info?.prevId : info?.nextId;
    if (!targetId) return false;
    const position: DropPosition = dir === 'up' ? 'before' : 'after';
    return !canMoveNode || canMoveNode(nodeId, targetId, position);
  };

  const moveRelative = (nodeId: string, dir: 'up' | 'down'): boolean => {
    if (!dndEnabled || !onMoveNode) return false;
    const info = siblingMap.get(nodeId);
    const targetId = dir === 'up' ? info?.prevId : info?.nextId;
    if (!targetId) return false;
    const position: DropPosition = dir === 'up' ? 'before' : 'after';
    if (canMoveNode && !canMoveNode(nodeId, targetId, position)) return false;
    pendingFocusId.current = nodeId;
    onMoveNode(nodeId, targetId, position);
    return true;
  };

  const copyUrl = (node: TreeNode) => {
    if (node.type !== 'request') return;
    navigator.clipboard.writeText(node.request.url).then(
      () => addToast('URL copied', 'success'),
      () => addToast('Could not copy to clipboard', 'error')
    );
  };

  const handleKeyDown = (e: React.KeyboardEvent, row: Row, index: number) => {
    const { node } = row;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (e.altKey && dndEnabled) moveRelative(node.id, 'down');
        else focusRow(rows[Math.min(index + 1, rows.length - 1)]?.node.id);
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (e.altKey && dndEnabled) moveRelative(node.id, 'up');
        else focusRow(rows[Math.max(index - 1, 0)]?.node.id);
        break;
      case 'Home':
        e.preventDefault();
        focusRow(rows[0]?.node.id);
        break;
      case 'End':
        e.preventDefault();
        focusRow(rows[rows.length - 1]?.node.id);
        break;
      case 'ArrowRight':
        if (!row.isContainer) break;
        e.preventDefault();
        if (!row.expanded) toggle(node.id, true);
        else if (rows[index + 1]?.parentId === node.id) focusRow(rows[index + 1].node.id);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        if (row.isContainer && row.expanded && !forceExpand) toggle(node.id, false);
        else if (row.parentId) focusRow(row.parentId);
        break;
      case 'Enter':
        e.preventDefault();
        onNodeSelect(node.id);
        if (node.type === 'request') onNodeDoubleClick(node);
        else toggle(node.id);
        break;
      case ' ':
        e.preventDefault();
        onNodeSelect(node.id);
        break;
      case 'F2':
        if (!editable) break;
        e.preventDefault();
        onStartEdit(node.id);
        break;
      case 'F10':
        if (!editable || !e.shiftKey) break;
        e.preventDefault();
        setOpenMenuId(node.id);
        break;
      case 'ContextMenu':
        if (!editable) break;
        e.preventDefault();
        setOpenMenuId(node.id);
        break;
      case 'Delete':
      case 'Backspace':
        if (!editable) break;
        e.preventDefault();
        onDeleteNode(node.id);
        break;
    }
  };

  // ---- Drag and drop ----
  const positionFor = (e: React.DragEvent, row: Row): DropPosition => {
    const rect = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - rect.top) / rect.height;
    if (row.isContainer) {
      if (row.node.type === 'collection' && dragId && rows.find((r) => r.node.id === dragId)?.node.type === 'collection') {
        return y < 0.5 ? 'before' : 'after';
      }
      if (row.node.type === 'collection') return 'inside';
      return y < 0.25 ? 'before' : y > 0.75 && !row.expanded ? 'after' : 'inside';
    }
    return y < 0.5 ? 'before' : 'after';
  };

  const onDragOver = (e: React.DragEvent, row: Row) => {
    if (!dragId) return;
    const position = positionFor(e, row);
    if (canMoveNode && !canMoveNode(dragId, row.node.id, position)) {
      if (drop) setDrop(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (drop?.id !== row.node.id || drop.position !== position) {
      setDrop({ id: row.node.id, position });
      window.clearTimeout(hoverExpandTimer.current);
      if (position === 'inside' && row.isContainer && !row.expanded) {
        hoverExpandTimer.current = window.setTimeout(() => toggle(row.node.id, true), 600);
      }
    }
  };

  const endDrag = () => {
    window.clearTimeout(hoverExpandTimer.current);
    setDragId(null);
    setDrop(null);
  };

  const renderMenu = (
    node: TreeNode,
    Item: MenuItemComponent,
    Separator: React.ComponentType
  ) => {
    const canUp = dndEnabled && canMoveDirection(node.id, 'up');
    const canDown = dndEnabled && canMoveDirection(node.id, 'down');
    const canMoveInto = dndEnabled && collectMoveDestinations(nodes, node, canMoveNode).length > 0;

    return (
      <>
        {node.type === 'request' && (
          <Item onClick={() => onNodeDoubleClick(node)}>
            <ExternalLink /> Open
          </Item>
        )}
        {node.type !== 'request' && (
          <>
            <Item onClick={() => onCreateNode('request', node.id)}>
              <FilePlus /> New request
            </Item>
            <Item onClick={() => onCreateNode('folder', node.id)}>
              <FolderPlus /> New folder
            </Item>
            <Separator />
          </>
        )}
        <Item onClick={() => onStartEdit(node.id)}>
          <Pencil /> Rename
          <span className="ml-auto pl-4 text-meta text-muted-foreground">F2</span>
        </Item>
        {onDuplicateNode && (
          <Item onClick={() => onDuplicateNode(node.id)}>
            <CopyPlus /> Duplicate
          </Item>
        )}
        {node.type === 'request' && (
          <Item onClick={() => copyUrl(node)} disabled={!node.request.url}>
            <Copy /> Copy URL
          </Item>
        )}
        {node.type === 'request' && onShareNode && (
          <Item onClick={() => onShareNode(node)} disabled={!node.request.url}>
            <Link /> Copy share link
          </Item>
        )}
        {node.type === 'request' && onFuzzNode && (!node.request.protocol || node.request.protocol === 'http') && (
          <Item onClick={() => onFuzzNode(node)} disabled={!node.request.url}>
            <FlaskConical /> Fuzz…
          </Item>
        )}
        {onCompareNode && node.type !== 'request' && (
          <Item onClick={() => onCompareNode(node.id)}>
            <GitCompareArrows /> Compare environments…
          </Item>
        )}
        {onOpenSettings && (node.type === 'collection' || (settingsForFolders && node.type === 'folder')) && (
          <Item onClick={() => onOpenSettings(node.id)}>
            <Settings2 /> Settings…
          </Item>
        )}
        {node.type === 'collection' && onPublishDocs && (
          <Item onClick={() => onPublishDocs(node.id)}>
            <BookOpenText /> Publish docs…
          </Item>
        )}
        {dndEnabled && (
          <>
            <Separator />
            <Item onClick={() => moveRelative(node.id, 'up')} disabled={!canUp}>
              <ArrowUp /> Move up
              <span className="ml-auto pl-4 text-meta text-muted-foreground">Alt+↑</span>
            </Item>
            <Item onClick={() => moveRelative(node.id, 'down')} disabled={!canDown}>
              <ArrowDown /> Move down
              <span className="ml-auto pl-4 text-meta text-muted-foreground">Alt+↓</span>
            </Item>
            <Item onClick={() => setMovingNode(node)} disabled={!canMoveInto}>
              <FolderInput /> Move to…
            </Item>
          </>
        )}
        <Separator />
        <Item destructive onClick={() => onDeleteNode(node.id)}>
          <Trash2 /> Delete
        </Item>
      </>
    );
  };

  if (rows.length === 0) return null;

  return (
    <div ref={win.listRef} role="tree" aria-label={ariaLabel} className="flex flex-col py-0.5" onDragEnd={endDrag}>
      {win.padTop > 0 && <div aria-hidden="true" style={{ height: win.padTop }} className="shrink-0" />}
      {rows.slice(win.start, win.end).map((row, i) => {
        const index = win.start + i;
        const { node, level, isContainer, expanded } = row;
        const isSelected = selectedNodeId === node.id;
        const isActive = activeNodeId === node.id;
        const isEditing = editingNodeId === node.id;
        const isDropInside = drop?.id === node.id && drop.position === 'inside';
        const method = node.type === 'request' ? requestLabel(node.request) : '';
        const count = isContainer && !hideCounts ? countRequests(node) : null;
        const ContainerIcon = node.type === 'collection' ? FolderKanban : expanded ? FolderOpen : FolderClosed;

        const actionPadClass =
          editable && !isEditing
            ? isContainer
              ? 'group-hover:pr-14 group-focus-within:pr-14 group-has-[[aria-expanded=true]]:pr-14 [@media(pointer:coarse)]:pr-20'
              : 'group-hover:pr-8 group-focus-within:pr-8 group-has-[[aria-expanded=true]]:pr-8 [@media(pointer:coarse)]:pr-11'
            : '';

        const rowEl = (
          <ActionRow className="h-8 shrink-0 md:h-7">
            <div
              ref={(el) => {
                if (el) rowRefs.current.set(node.id, el);
                else rowRefs.current.delete(node.id);
              }}
              role="treeitem"
              aria-level={level + 1}
              aria-posinset={row.posinset}
              aria-setsize={row.setsize}
              aria-expanded={isContainer ? expanded : undefined}
              aria-selected={isSelected}
              aria-current={isActive ? 'page' : undefined}
              tabIndex={node.id === tabStopId ? 0 : -1}
              title={node.type === 'request' && node.request.url ? `${node.name}\n${node.request.method} ${node.request.url}` : node.name}
              draggable={dndEnabled && !isEditing}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', node.id);
                setDragId(node.id);
              }}
              onDragOver={(e) => onDragOver(e, row)}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node) && drop?.id === node.id) setDrop(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragId && drop) {
                  onMoveNode?.(dragId, drop.id, drop.position);
                  if (drop.position === 'inside') expand([drop.id]);
                }
                endDrag();
              }}
              onFocus={(e) => {
                if (e.target === e.currentTarget) setFocusedId(node.id);
              }}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                handleKeyDown(e, row, index);
              }}
              onClick={() => {
                if (isEditing) return;
                setFocusedId(node.id);
                onNodeSelect(node.id);
                if (isContainer) toggle(node.id);
              }}
              onDoubleClick={() => {
                if (!isEditing && node.type === 'request') onNodeDoubleClick(node);
              }}
              style={{ paddingLeft: 6 + level * 14 }}
              className={`relative flex h-full w-full cursor-pointer select-none items-center gap-1.5 rounded-md pr-1 text-body outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${actionPadClass} ${
                isDropInside
                  ? 'bg-primary/10 ring-1 ring-inset ring-primary'
                  : isActive
                    ? 'bg-primary/10 text-foreground'
                    : isSelected
                      ? 'bg-accent text-foreground'
                      : 'text-foreground/90 hover:bg-accent/60'
              } ${dragId === node.id ? 'opacity-50' : ''}`}
            >
              {isActive && <span aria-hidden="true" className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-primary" />}
              {drop?.id === node.id && drop.position !== 'inside' && (
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute left-2 right-1 h-0.5 rounded-full bg-primary ${drop.position === 'before' ? '-top-px' : '-bottom-px'}`}
                />
              )}
              {isContainer ? (
                <span className="flex w-[34px] shrink-0 items-center gap-0.5 text-muted-foreground">
                  <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${expanded ? 'rotate-90' : ''}`} />
                  <ContainerIcon className={`h-4 w-4 shrink-0 ${node.type === 'collection' ? 'text-primary' : ''}`} />
                </span>
              ) : (
                <span className={`w-[34px] shrink-0 pl-0.5 font-mono text-meta font-semibold tracking-tight ${getMethodClass(method)}`}>
                  {getMethodShort(method)}
                </span>
              )}
              {isEditing ? (
                <RenameInput
                  initial={node.name}
                  onCommit={(name) => {
                    onRenameNode(node.id, name);
                    onEndEdit();
                    requestAnimationFrame(() => rowRefs.current.get(node.id)?.focus());
                  }}
                  onCancel={() => {
                    onEndEdit();
                    requestAnimationFrame(() => rowRefs.current.get(node.id)?.focus());
                  }}
                />
              ) : (
                <span className={`min-w-0 flex-1 truncate ${node.type === 'collection' ? 'font-medium' : ''}`}>
                  <Highlight text={node.name} query={highlight} />
                </span>
              )}
              {!isEditing && count !== null && (
                <span
                  className={`shrink-0 px-1 text-meta tabular-nums text-muted-foreground ${
                    editable ? 'group-hover:hidden group-focus-within:hidden group-has-[[aria-expanded=true]]:hidden [@media(pointer:coarse)]:hidden' : ''
                  }`}
                >
                  {count}
                </span>
              )}
            </div>
            {editable && !isEditing && (
              <ActionRowActions alwaysOnTouch className="absolute right-1 top-1/2 -translate-y-1/2">
                {isContainer && (
                  <Tooltip content="New request" side="bottom">
                    <button
                      type="button"
                      tabIndex={0}
                      aria-label={`New request in ${node.name}`}
                      onClick={() => onCreateNode('request', node.id)}
                      className="flex h-6 w-6 touch:h-9 touch:w-9 items-center justify-center rounded text-muted-foreground hover:bg-background/60 hover:text-foreground focus-ring"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                )}
                <DropdownMenu
                  open={openMenuId === node.id}
                  onOpenChange={(open) => setOpenMenuId((prev) => (open ? node.id : prev === node.id ? null : prev))}
                >
                  <Tooltip content="More actions" side="bottom">
                    <DropdownMenuTrigger
                      tabIndex={0}
                      aria-label={`Actions for ${node.name}`}
                      className="flex h-6 w-6 touch:h-9 touch:w-9 items-center justify-center rounded text-muted-foreground hover:bg-background/60 hover:text-foreground focus-ring aria-expanded:bg-background/60 aria-expanded:text-foreground"
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </DropdownMenuTrigger>
                  </Tooltip>
                  <DropdownMenuContent className="w-48">{renderMenu(node, DropdownMenuItem, DropdownMenuSeparator)}</DropdownMenuContent>
                </DropdownMenu>
              </ActionRowActions>
            )}
          </ActionRow>
        );

        if (!editable) return <React.Fragment key={node.id}>{rowEl}</React.Fragment>;
        return (
          <ContextMenu key={node.id}>
            <ContextMenuTrigger>{rowEl}</ContextMenuTrigger>
            <ContextMenuContent className="w-52">{renderMenu(node, ContextMenuItem, ContextMenuSeparator)}</ContextMenuContent>
          </ContextMenu>
        );
      })}
      {win.padBottom > 0 && <div aria-hidden="true" style={{ height: win.padBottom }} className="shrink-0" />}
      {movingNode && onMoveNode && (
        <MoveToDialog
          node={movingNode}
          destinations={collectMoveDestinations(nodes, movingNode, canMoveNode)}
          onConfirm={(targetId) => {
            const movedId = movingNode.id;
            setMovingNode(null);
            pendingFocusId.current = movedId;
            onMoveNode(movedId, targetId, 'inside');
            expand([targetId]);
          }}
          onClose={() => {
            const id = movingNode.id;
            setMovingNode(null);
            requestAnimationFrame(() => focusRow(id));
          }}
        />
      )}
    </div>
  );
};
