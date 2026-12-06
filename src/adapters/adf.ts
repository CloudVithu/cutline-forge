/**
 * Minimal Atlassian Document Format (ADF) builders and readers.
 * Builders produce plain, valid ADF for Jira comments and Confluence pages.
 * Readers pull plain text out of table cells.
 */

export interface AdfNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

export function text(value: string, bold = false): AdfNode {
  const n: AdfNode = { type: 'text', text: value };
  if (bold) n.marks = [{ type: 'strong' }];
  return n;
}

/** A paragraph; empty strings are dropped because ADF forbids empty text nodes. */
export function paragraph(...parts: (string | AdfNode)[]): AdfNode {
  const content = parts.filter((p) => p !== '').map((p) => (typeof p === 'string' ? text(p) : p));
  return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
}

export function heading(level: 1 | 2 | 3 | 4, value: string): AdfNode {
  return { type: 'heading', attrs: { level }, content: [text(value)] };
}

export function bulletList(items: string[]): AdfNode {
  return { type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [paragraph(i)] })) };
}

export function infoPanel(panelType: 'info' | 'note' | 'success' | 'warning', ...content: AdfNode[]): AdfNode {
  return { type: 'panel', attrs: { panelType }, content };
}

export function table(header: string[], rows: string[][]): AdfNode {
  const cell = (type: 'tableHeader' | 'tableCell', value: string): AdfNode => ({ type, attrs: {}, content: [paragraph(value)] });
  return {
    type: 'table',
    attrs: { isNumberColumnEnabled: false, layout: 'default' },
    content: [
      { type: 'tableRow', content: header.map((h) => cell('tableHeader', h)) },
      ...rows.map((r) => ({ type: 'tableRow', content: r.map((v) => cell('tableCell', v)) })),
    ],
  };
}

/** ADF documents carry version 1 at the top level. */
export function adfDocument(...content: AdfNode[]): { type: 'doc'; version: 1; content: AdfNode[] } {
  return { type: 'doc', version: 1, content };
}

/** All text in a node, with block nodes separated by spaces. */
export function nodeText(node: AdfNode | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return ' ';
  if (node.type === 'inlineCard' || node.type === 'blockCard') {
    const url = String(node.attrs?.url ?? '');
    // A Jira smart link reads as its issue key, e.g. .../browse/MKT-201 -> MKT-201.
    const m = /\/browse\/([A-Z][A-Z0-9_]{1,9}-[1-9][0-9]{0,8})(?:[/?#]|$)/.exec(url);
    return m ? m[1]! : url;
  }
  if (node.type === 'mention') return String(node.attrs?.text ?? '');
  if (node.type === 'emoji') return String(node.attrs?.text ?? node.attrs?.shortName ?? '');
  if (node.type === 'status' || node.type === 'date') return String(node.attrs?.text ?? node.attrs?.timestamp ?? '');
  const parts = (node.content ?? []).map(nodeText).filter((s) => s !== '');
  return parts.join(node.type === 'paragraph' ? '' : ' ');
}

/** The text of every paragraph and heading in the document, one line each, in order. */
export function adfLines(root: AdfNode | undefined): string[] {
  const out: string[] = [];
  const walk = (n: AdfNode | undefined): void => {
    if (!n) return;
    if (n.type === 'paragraph' || n.type === 'heading') {
      const line = nodeText(n).trim();
      if (line !== '') out.push(line);
      return;
    }
    for (const c of n.content ?? []) walk(c);
  };
  walk(root);
  return out;
}

/** Every table in the document, as rows of plain-text cells (first row first). */
export function extractTables(root: AdfNode): string[][][] {
  const out: string[][][] = [];
  const walk = (n: AdfNode): void => {
    if (n.type === 'table') {
      const rows = (n.content ?? [])
        .filter((r) => r.type === 'tableRow')
        .map((r) => (r.content ?? []).map((c) => nodeText(c).replace(/\s+/g, ' ').trim()));
      out.push(rows);
      return;
    }
    for (const c of n.content ?? []) walk(c);
  };
  walk(root);
  return out;
}
