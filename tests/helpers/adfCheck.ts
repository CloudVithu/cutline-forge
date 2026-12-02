import type { AdfNode } from '../../src/adapters/adf';

/** Problems that Jira and Confluence reject: empty lists, tables, rows or text nodes. */
export function adfProblems(node: AdfNode, path = 'doc'): string[] {
  const out: string[] = [];
  const needsChildren = ['bulletList', 'orderedList', 'listItem', 'table', 'tableRow', 'panel', 'heading'];
  if (needsChildren.includes(node.type) && (node.content?.length ?? 0) === 0) out.push(`${path}: empty ${node.type}`);
  if (node.type === 'text' && !node.text) out.push(`${path}: empty text`);
  (node.content ?? []).forEach((c, i) => out.push(...adfProblems(c, `${path}.${node.type}[${i}]`)));
  return out;
}
