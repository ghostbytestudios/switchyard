'use client';

import { useMemo, useState, type DragEvent } from 'react';
import type { NodeType } from '@switchyard/shared';
import { isEntry, kindLabel, nodeCatalog, paletteGroups } from '@/lib/graph-edit';
import { NodeIcon } from '../icons';

export const NODE_DRAG_TYPE = 'application/x-switchyard-node';

type Props = {
  external: boolean;
  codeNodes: boolean;
  hasEntry: boolean;
  focusSearch: boolean;
  onAdd: (type: NodeType) => void;
  onClose: () => void;
};

export function NodePalette({ external, codeNodes, hasEntry, focusSearch, onAdd, onClose }: Props) {
  const [query, setQuery] = useState('');
  const groups = useMemo(() => paletteGroups(query, external, codeNodes), [query, external, codeNodes]);

  function startDrag(e: DragEvent<HTMLDivElement>, type: NodeType) {
    e.dataTransfer.setData(NODE_DRAG_TYPE, type);
    e.dataTransfer.effectAllowed = 'copy';
  }

  return (
    <aside className="palette" aria-label="Node palette">
      <div className="palette-head">
        <h2>Add a node</h2>
        <button type="button" className="btn btn-sm icon-btn" aria-label="Close the node palette" onClick={onClose}>
          ×
        </button>
      </div>
      <input
        type="search"
        className="palette-search"
        aria-label="Search nodes"
        placeholder="Search nodes"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoFocus={focusSearch}
      />
      <p className="palette-hint">Drag a node to the canvas, or click it. To connect two nodes, drag from an output dot to an input dot.</p>
      <div className="palette-list">
        {groups.length === 0 && <p className="palette-hint" role="status">No node agrees with this search.</p>}
        {groups.map((group) => (
          <section key={group.category} aria-label={group.category}>
            <h3>{group.category}</h3>
            <ul>
              {group.types.map((type) => {
                const blocked = isEntry(type) && hasEntry;
                const hintId = `palette-${type}`;
                return (
                  <li key={type}>
                    <div
                      role="button"
                      tabIndex={0}
                      className="palette-item"
                      aria-label={kindLabel[type]}
                      aria-describedby={hintId}
                      aria-disabled={blocked || undefined}
                      draggable={!blocked}
                      onDragStart={(e) => startDrag(e, type)}
                      onClick={() => !blocked && onAdd(type)}
                      onKeyDown={(e) => {
                        if (blocked || (e.key !== 'Enter' && e.key !== ' ')) return;
                        e.preventDefault();
                        onAdd(type);
                      }}
                    >
                      <NodeIcon type={type} size={16} />
                      <span className="palette-text">
                        <span className="palette-name">{kindLabel[type]}</span>
                        <span className="palette-desc" id={hintId}>
                          {blocked ? 'The workflow already has a start node. Delete it to add a different one.' : nodeCatalog[type].description}
                        </span>
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </aside>
  );
}
