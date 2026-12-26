import { useMemo, useRef } from 'react';
import { useListReorderAnimation } from '@shared/motion/useListReorderAnimation';
import type { AttributeDefinitionItem, GraphViewNode, GraphViewResult } from '../pensieveApi';
import { dedupeLinks, formatAttributeCellValue, formatEntityType, formatWorkState } from '../pensieveFormat';
import { EntityTypeSwatch } from '../constellation/ConstellationHeaderParts';
import { LIST_MAX_LEAVING_COPIES, LIST_MAX_SLIDE_PX } from '../pensieveViews';
import { ListItemMark, RuleDot } from './ItemMarks';
import ItemRowTools, { canOpenRecord, rowMenuHandlers, rowRenderStyle, rowStateClasses } from './ItemRowTools';
import ItemStateTags from './ItemStateTags';
import NodeLinksChips, { PendingAgentPill, StagedAnswerPill, type PensieveListViewProps } from './NodeLinksChips';
import { usePensieveListActions } from './pensieveListContext';
import { nodeStateSignature, useStateChangeFlash } from './useStateChangeFlash';

const INLINE_LINK_LIMIT_TABLE = 2;

interface PensieveTableViewProps extends PensieveListViewProps {
  nodes: GraphViewNode[];
  attributeDefinitions: GraphViewResult['attribute_definitions'];
  specColumns: string[] | null | undefined;
  onOpenNode: (node: GraphViewNode) => void;
}

/** Columns come from the view spec when it names them (attribute keys or `links:<type>`), otherwise the first custom attributes of the visible types. */
function useTableColumns(
  nodes: GraphViewNode[],
  attributeDefinitions: GraphViewResult['attribute_definitions'],
  specColumns: string[] | null | undefined,
) {
  return useMemo(() => {
    const requestedColumns = specColumns ?? [];
    const activeTypes = new Set(nodes.map((n) => n.entity_type));
    const attrDefs = (attributeDefinitions ?? []).filter((def) => {
      if (def.is_builtin) return false;
      if (!def.entity_type) return true;
      return activeTypes.has(def.entity_type);
    });
    const attrByKey = new Map<string, AttributeDefinitionItem>();
    for (const def of attrDefs) {
      if (!attrByKey.has(def.key)) {
        attrByKey.set(def.key, def);
      }
    }
    const selectedAttrCols: Array<{ key: string; label: string }> = [];
    const selectedLinkTypeCols: string[] = [];

    if (requestedColumns.length > 0) {
      for (const col of requestedColumns) {
        if (col.startsWith('links:')) {
          const targetType = col.slice('links:'.length).trim();
          if (targetType && selectedLinkTypeCols.length < 2) {
            selectedLinkTypeCols.push(targetType);
          }
        } else if (attrByKey.has(col)) {
          const def = attrByKey.get(col)!;
          selectedAttrCols.push({ key: def.key, label: def.label || def.key });
        } else {
          selectedAttrCols.push({ key: col, label: col.replace(/_/g, ' ') });
        }
      }
    } else {
      for (const def of Array.from(attrByKey.values()).slice(0, 4)) {
        selectedAttrCols.push({ key: def.key, label: def.label || def.key });
      }
    }

    return {
      attrCols: selectedAttrCols.slice(0, 5),
      linkTypeCols: selectedLinkTypeCols.slice(0, 2),
      hasExternalNodes: nodes.some((n) => n.entity_type === 'external_record' || Boolean(n.last_synced_at)),
    };
  }, [attributeDefinitions, specColumns, nodes]);
}

export default function PensieveTableView({
  nodes,
  attributeDefinitions,
  specColumns,
  onOpenNode,
  expandedLinksByKey,
  onToggleLinksExpanded,
  onSelectLink,
}: PensieveTableViewProps) {
  const columns = useTableColumns(nodes, attributeDefinitions, specColumns);
  const actions = usePensieveListActions();
  const reservedTypes = new Set(columns.linkTypeCols);
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  useListReorderAnimation(bodyRef, nodes.map((node) => node.id), { maxSlidePx: LIST_MAX_SLIDE_PX, maxLeavingCopies: LIST_MAX_LEAVING_COPIES });
  useStateChangeFlash(bodyRef, nodes.map((node) => [node.id, nodeStateSignature(node)] as const));

  return (
    <div className="pensieve-table-wrap">
      <table className="pensieve-table">
        <thead>
          <tr>
            <th>Item</th>
            <th>Type</th>
            {columns.attrCols.map((col) => (
              <th key={`attr-${col.key}`}>{col.label}</th>
            ))}
            {columns.linkTypeCols.map((relType) => (
              <th key={`rel-${relType}`}>{formatEntityType(relType)}</th>
            ))}
            <th>State</th>
            {columns.attrCols.length === 0 && <th>Waiting</th>}
            <th>Links</th>
            {columns.hasExternalNodes && <th>Synced</th>}
            <th>Due</th>
            <th className="pensieve-table__actions-col"><span className="pensieve-visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody ref={bodyRef}>
          {nodes.map((node) => {
            const links = dedupeLinks(node.links);
            const canOpenNode = canOpenRecord(node);
            const remainingLinks = reservedTypes.size > 0
              ? links.filter((lnk) => !reservedTypes.has(lnk.entity_type))
              : links;
            return (
              <tr
                key={node.id}
                data-flip-key={node.id}
                className={rowStateClasses(actions, node).trim() || undefined}
                style={rowRenderStyle(actions, node)}
                aria-current={actions?.selectedId === node.id ? 'true' : undefined}
                {...rowMenuHandlers(actions, node)}
              >
                <td>
                  <div className="pensieve-table-title-cell">
                    <ListItemMark node={node} />
                    <div className="pensieve-table-title-cell__text">
                      {actions || canOpenNode ? (
                        <button
                          type="button"
                          className="pensieve-node-title-btn"
                          onClick={() => (actions ? actions.select(node) : onOpenNode(node))}
                        >
                          {node.display_name}
                        </button>
                      ) : (
                        node.display_name
                      )}
                      {node.entity_type === 'checklist_item' && node.owner_task_title && (
                        <span className="pensieve-node-meta">Task: {node.owner_task_title}</span>
                      )}
                    </div>
                    <RuleDot style={actions?.renderStyleOf(node.id)} />
                  </div>
                </td>
                <td>
                  <span className="pensieve-type-cell">
                    <EntityTypeSwatch entityType={node.entity_type} />
                    {formatEntityType(node.entity_type)}
                  </span>
                </td>
                {columns.attrCols.map((col) => (
                  <td key={`${node.id}-attr-${col.key}`}>{formatAttributeCellValue(node.attributes?.[col.key])}</td>
                ))}
                {columns.linkTypeCols.map((relType) => {
                  const matchedLinks = links.filter((lnk) => lnk.entity_type === relType);
                  const expandKey = `${node.id}:${relType}`;
                  return (
                    <td key={`${node.id}-rel-${relType}`}>
                      {matchedLinks.length > 0 ? (
                        <NodeLinksChips
                          links={matchedLinks}
                          limit={2}
                          expanded={Boolean(expandedLinksByKey[expandKey])}
                          onToggleExpand={() => onToggleLinksExpanded(expandKey)}
                          onSelectLink={onSelectLink}
                        />
                      ) : (
                        <span className="pensieve-muted-count">—</span>
                      )}
                    </td>
                  );
                })}
                <td>{node.pending_agent_action ? <PendingAgentPill /> : formatWorkState(node.work_state)}{node.decision_staged && <StagedAnswerPill />}<ItemStateTags node={node} /></td>
                {columns.attrCols.length === 0 && (
                  <td>{node.pending_agent_action ? 'Sent' : (node.waiting_on_user ? 'Yes' : 'No')}</td>
                )}
                <td>
                  {remainingLinks.length > 0 ? (
                    <NodeLinksChips
                      links={remainingLinks}
                      limit={INLINE_LINK_LIMIT_TABLE}
                      expanded={Boolean(expandedLinksByKey[node.id])}
                      onToggleExpand={() => onToggleLinksExpanded(node.id)}
                      onSelectLink={onSelectLink}
                    />
                  ) : (
                    <span className="pensieve-muted-count">{node.degree}</span>
                  )}
                </td>
                {columns.hasExternalNodes && (
                  <td>
                    {node.last_synced_at ? (
                      <span className="pensieve-stat-pill">
                        {node.last_synced_at.slice(0, 16).replace('T', ' ')}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                )}
                <td>{node.due_at ?? '—'}</td>
                <td className="pensieve-table__actions-col"><ItemRowTools node={node} onOpen={onOpenNode} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
