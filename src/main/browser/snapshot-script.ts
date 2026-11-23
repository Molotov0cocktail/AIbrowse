// PageSnapshot collection IIFE, injected through PageReader's private isolated world.
// Contract source: doc/detailed-design.md §8.1–§8.4（只读遍历 DOM、纯 JSON 返回、elementId 双层映射）.
// 保持 TS 检查：采集逻辑为真实函数（下方 collectSnapshot），经 .toString() 序列化——
// 本文件用 <reference lib="dom" /> 单独引入 DOM 类型（已验证与 @types/node 共存无冲突），
// 编译期完整类型检查，运行时得到与源码一致的字符串（target ES2023 不降级语法）.
// 约束：函数必须自包含（不引用任何模块级标识符，序列化后独立运行）.
/// <reference lib="dom" />

import type { SourceProjectionEntry } from '../translation/source-projection-reader';
import type { SourceStructureNode } from '../translation/source-projection-structure';

function collectSnapshot(projection?: SourceProjectionEntry[]): unknown {
  'use strict';

  // ---------- 限额（§8.2，与 normalize 的第二道校验一致） ----------
  const LIMITS = {
    text: 1000,
    href: 2000,
    selection: 10000,
    visibleText: 100000,
    headings: 1000,
    links: 2000,
    buttons: 2000,
    inputs: 500,
    tables: 100,
    tableRows: 500,
  } as const;
  const MAX_ELEMENT_ID = 9999999999; // 与 normalize 的 el-<1–10 位数字> 格式一致

  try {
    const doc = document;
    const win = window;

    const mapped = new Map<Node, SourceProjectionEntry>();
    let editableText = '';
    let editableSelection = '';
    if (projection) {
      for (const entry of projection) {
        if (entry.mode === 'current-ui') {
          editableText = entry.text;
          editableSelection = entry.selection;
          continue;
        }
        let node: Node = doc;
        for (const index of entry.path) {
          const child = node.childNodes.item(index);
          if (!child) throw new Error('原文投影节点路径失效');
          node = child;
        }
        if (entry.mode === 'text' && node.nodeType !== Node.TEXT_NODE)
          throw new Error('原文投影节点类型失效');
        if (
          entry.mode === 'attribute' &&
          (entry.name === 'title'
            ? !(node instanceof HTMLTitleElement)
            : !(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement))
        )
          throw new Error('原文属性节点类型失效');
        mapped.set(node, entry);
      }
    }
    const excluded = (node: Node): boolean => {
      for (let current: Node | null = node; current; current = current.parentNode) {
        const mode = mapped.get(current)?.mode;
        if (mode === 'exclude' || (mode === 'structure' && current !== node)) return true;
      }
      return false;
    };
    let traversed = 0;
    let sourceInteractionOmitted = false;
    const virtualText = (nodes: SourceStructureNode[], visible = false, depth = 0): string => {
      if (depth >= 128) throw Error('原文结构深度预算耗尽');
      let text = '';
      for (const node of nodes) {
        if (++traversed > 200000) throw Error('原文采集遍历预算耗尽');
        if (visible && !node.visible) continue;
        text +=
          node.kind === 'text'
            ? node.text
            : virtualText(node.children, visible, depth + 1) +
              (visible && (node.block || node.tag === 'BR') ? ' ' : '');
        if (text.length > 200000) throw Error('原文采集字符预算耗尽');
      }
      return text;
    };
    const virtualElements: {
      node: Extract<SourceStructureNode, { kind: 'element' }>;
      target: Node;
    }[] = [];
    const visitVirtual = (nodes: SourceStructureNode[], target: Node) => {
      for (const node of nodes) {
        if (!node.visible) continue;
        if (node.kind === 'element') {
          virtualElements.push({ node, target });
          visitVirtual(node.children, target);
        }
      }
    };
    for (const [target, entry] of mapped)
      if (entry.mode === 'structure') visitVirtual(entry.forest, target);
    const sourceText = (node: Node, visible = false, depth = 0): string => {
      if (++traversed > 200000 || depth > 256) throw new Error('原文采集遍历预算耗尽');
      if (excluded(node)) return '';
      const entry = mapped.get(node);
      if (entry?.mode === 'attribute' && entry.name === 'title') {
        if (
          visible &&
          node instanceof Element &&
          (isSkippable(node, true) || win.getComputedStyle(node).visibility !== 'visible')
        )
          return '';
        return entry.text;
      }
      if (entry?.mode === 'structure') {
        if (
          visible &&
          node instanceof Element &&
          (isSkippable(node, true) || win.getComputedStyle(node).visibility !== 'visible')
        )
          return '';
        return virtualText(entry.forest, visible);
      }
      if (node.nodeType === Node.TEXT_NODE) {
        if (visible) {
          const range = doc.createRange();
          range.selectNodeContents(node);
          if (!range.getClientRects().length) return '';
          if (
            node.parentElement &&
            win.getComputedStyle(node.parentElement).visibility !== 'visible'
          )
            return '';
        }
        return entry?.text ?? node.nodeValue ?? '';
      }
      if (
        visible &&
        node instanceof Element &&
        (isSkippable(node) || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(node.tagName))
      )
        return '';
      let result = '';
      for (const child of node.childNodes) {
        result += sourceText(child, visible, depth + 1);
        if (result.length > 200000) throw new Error('原文采集字符预算耗尽');
      }
      if (
        visible &&
        node instanceof Element &&
        (node.tagName === 'BR' ||
          !['inline', 'contents', 'inline-block'].includes(win.getComputedStyle(node).display))
      )
        result += ' ';
      return result;
    };

    // Only the private reader state can reuse an id, and only for the same live node.
    const elementMap = new Map<number, Element>();
    const projectedLinks = new Map<number, { element: HTMLAnchorElement; href: string }>();
    const nodeIds = new WeakMap<Element, number>();
    const stored = (
      win as typeof win & {
        __aibrowsePage?: {
          nextId: number;
          elementMap: Map<number, Element>;
        };
      }
    ).__aibrowsePage;
    let nextId = stored?.nextId ?? 0;
    if (!Number.isSafeInteger(nextId) || nextId < 0 || nextId > MAX_ELEMENT_ID + 1)
      throw Error('交互元素身份计数已失效');
    if (stored?.elementMap) for (const [id, element] of stored.elementMap) nodeIds.set(element, id);
    function elementIdOf(el: Element): string {
      const previous = nodeIds.get(el);
      if (previous !== undefined) {
        elementMap.set(previous, el);
        return `el-${previous}`;
      }
      if (nextId > MAX_ELEMENT_ID) throw Error('交互元素身份预算耗尽');
      const id = nextId++;
      nodeIds.set(el, id);
      elementMap.set(id, el);
      try {
        if (!projection) el.setAttribute('data-aibrowse-el', String(id));
      } catch {
        /* The attribute is optional diagnostics, never an identity authority. */
      }
      return `el-${id}`;
    }

    // ---------- 通用工具 ----------
    const truncated: string[] = [];
    const textOf = (el: Element): string =>
      (projection ? sourceText(el) : (el.textContent ?? '')).trim().replace(/\s+/g, ' ');
    const cap = (s: string, n: number, channel: string): string => {
      if (s.length <= n) return s;
      if (!truncated.includes(channel)) truncated.push(channel);
      return s.slice(0, n);
    };

    // 可见性粗筛（§8.2，O(n) 零副作用）：aria-hidden/hidden 属性跳过；
    // 无 offsetParent 且无布局盒跳过（position:fixed 无 offsetParent 但有盒，保留）.
    function isSkippable(el: Element, ignoreProjection = false): boolean {
      if (!ignoreProjection && projection && (excluded(el) || mapped.get(el)?.mode === 'structure'))
        return true;
      const ariaHidden = el.getAttribute('aria-hidden');
      if (ariaHidden !== null && ariaHidden.toLowerCase() === 'true') return true;
      if (el.hasAttribute('hidden')) return true;
      if (el.closest('svg') !== null) return true; // svg 内文不采集（§8.2）
      const html = el as HTMLElement;
      return html.offsetParent === null && el.getClientRects().length === 0;
    }

    // ---------- 基础字段 ----------
    const viewport = {
      scrollX: win.scrollX,
      scrollY: win.scrollY,
      width: win.innerWidth,
      height: win.innerHeight,
    };
    let sourceSelectionOmitted = false;
    let rawSelection = projection ? '' : (win.getSelection()?.toString() ?? '');
    if (projection) {
      rawSelection = '';
      const selection = win.getSelection();
      let uncertain = false;
      if (selection)
        for (let i = 0; i < selection.rangeCount; i++) {
          const range = selection.getRangeAt(i);
          for (const [target, entry] of mapped)
            if (entry.mode === 'structure' && range.intersectsNode(target)) uncertain = true;
          if (uncertain) break;
          const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
          let count = 0;
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (++count > 20000) throw new Error('原文选区预算耗尽');
            if (excluded(node) || !range.intersectsNode(node)) continue;
            const current = node.nodeValue ?? '';
            const start = range.startContainer === node ? range.startOffset : 0;
            const end = range.endContainer === node ? range.endOffset : current.length;
            const entry = mapped.get(node);
            if (entry && (start !== 0 || end !== current.length)) {
              uncertain = true;
              break;
            }
            rawSelection += entry ? entry.text : current.slice(start, end);
          }
        }
      if (uncertain) {
        rawSelection = '';
        sourceSelectionOmitted = true;
        truncated.push('selection');
      }
    }
    const selection =
      editableSelection !== ''
        ? ''
        : rawSelection.length > LIMITS.selection
          ? rawSelection.slice(0, LIMITS.selection)
          : rawSelection;
    const bodyText =
      doc.body !== null ? (projection ? sourceText(doc.body, true) : doc.body.innerText) : ''; // 布局感知，天然跳过 display:none
    const visibleText = bodyText.trim().replace(/\s+/g, ' ');
    if (rawSelection.length > LIMITS.selection) truncated.push('selection');
    if (visibleText.length > LIMITS.visibleText) truncated.push('visibleText');

    // ---------- headings ----------
    const headings: Array<{ level: number; text: string }> = [];
    const headingEls = doc.querySelectorAll('h1, h2, h3, h4, h5, h6');
    for (const el of headingEls) {
      if (headings.length >= LIMITS.headings) {
        truncated.push('headings');
        break;
      }
      if (isSkippable(el)) continue;
      const level = Number(el.tagName.slice(1));
      const text = cap(textOf(el), LIMITS.text, 'headings');
      if (text !== '') headings.push({ level, text });
    }
    for (const { node, target } of virtualElements) {
      if (!/^H[1-6]$/.test(node.tag) || (target instanceof Element && isSkippable(target, true)))
        continue;
      if (headings.length >= LIMITS.headings) {
        truncated.push('headings');
        break;
      }
      const text = cap(
        virtualText(node.children).trim().replace(/\s+/g, ' '),
        LIMITS.text,
        'headings',
      );
      if (text) headings.push({ level: Number(node.tag.slice(1)), text });
    }

    // ---------- links ----------
    const links: Array<{ id: string; text: string; href: string }> = [];
    const linkEls = doc.querySelectorAll('a[href]');
    for (const el of linkEls) {
      if (links.length >= LIMITS.links) {
        truncated.push('links');
        break;
      }
      if (isSkippable(el)) continue;
      const href = cap((el as HTMLAnchorElement).href, LIMITS.href, 'links'); // 取解析后的绝对 URL
      if (href === '') continue;
      links.push({ id: elementIdOf(el), text: cap(textOf(el), LIMITS.text, 'links'), href });
    }
    const usedVirtualLinks = new Set<Element>();
    for (const { node, target } of virtualElements) {
      if (['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT'].includes(node.tag) || node.role === 'button')
        sourceInteractionOmitted = true;
      if (node.tag !== 'A' || !node.href) continue;
      if (links.length >= LIMITS.links) {
        truncated.push('links');
        break;
      }
      const candidates: HTMLAnchorElement[] = [];
      if (target instanceof HTMLAnchorElement && target.href === node.href) candidates.push(target);
      if (target instanceof Element)
        for (const child of target.querySelectorAll('a[href]'))
          if ((child as HTMLAnchorElement).href === node.href)
            candidates.push(child as HTMLAnchorElement);
      if (
        candidates.length !== 1 ||
        usedVirtualLinks.has(candidates[0]) ||
        isSkippable(candidates[0], true)
      ) {
        sourceInteractionOmitted = true;
        continue;
      }
      const element = candidates[0];
      usedVirtualLinks.add(element);
      const id = elementIdOf(element);
      projectedLinks.set(Number(id.slice(3)), { element, href: node.href });
      links.push({
        id,
        text: cap(virtualText(node.children).trim().replace(/\s+/g, ' '), LIMITS.text, 'links'),
        href: node.href,
      });
    }

    // ---------- buttons（§8.2：button / input[type=button|submit|reset] / [role=button]） ----------
    // A3（§5.4）：click 语义元数据——isSubmit（升级 L2 唯一依据）与 ariaExpanded
    // （字段存在 = 显式声明展开状态，true/false 均保留；字段缺失 = 无法证明）。
    // isSubmit 判定与 interaction-script 的 submit 复核同源：
    //   INPUT → type=submit；BUTTON → type=submit，或（无显式 type 且位于 form 内）。
    // 非布尔形状不产出字段（敌手输入纪律，fail-closed）。
    const buttons: Array<{ id: string; text: string; isSubmit?: boolean; ariaExpanded?: boolean }> =
      [];
    const buttonEls = doc.querySelectorAll(
      'button, input[type=button], input[type=submit], input[type=reset], [role=button]',
    );
    for (const el of buttonEls) {
      if (buttons.length >= LIMITS.buttons) {
        truncated.push('buttons');
        break;
      }
      if (isSkippable(el)) continue;
      // input 类按钮的可见文案是 value 属性而非 textContent
      const text =
        el.tagName === 'INPUT'
          ? cap((el as HTMLInputElement).value.trim().replace(/\s+/g, ' '), LIMITS.text, 'buttons')
          : cap(textOf(el), LIMITS.text, 'buttons');
      const entry: { id: string; text: string; isSubmit?: boolean; ariaExpanded?: boolean } = {
        id: elementIdOf(el),
        text,
      };
      const tag = el.tagName;
      const typeAttr = el.getAttribute('type');
      const isSubmitValue =
        tag === 'INPUT'
          ? typeAttr === 'submit'
          : tag === 'BUTTON'
            ? typeAttr === 'submit' ||
              ((typeAttr === null || typeAttr === '') && el.closest('form') !== null)
            : false;
      if (isSubmitValue) entry.isSubmit = true;
      const ariaExpandedAttr = el.getAttribute('aria-expanded');
      if (ariaExpandedAttr === 'true') entry.ariaExpanded = true;
      else if (ariaExpandedAttr === 'false') entry.ariaExpanded = false;
      buttons.push(entry);
    }

    // ---------- inputs（§8.2：input:not([type=hidden]) / textarea / select） ----------
    const inputs: Array<{
      id: string;
      type: string;
      placeholder?: string;
      value?: string;
      isSubmit?: boolean;
    }> = [];
    const inputEls = doc.querySelectorAll('input:not([type=hidden]), textarea, select');
    for (const el of inputEls) {
      if (inputs.length >= LIMITS.inputs) {
        truncated.push('inputs');
        break;
      }
      if (isSkippable(el)) continue;
      const tag = el.tagName;
      const type =
        tag === 'INPUT'
          ? (el as HTMLInputElement).type
          : tag === 'TEXTAREA'
            ? 'textarea'
            : 'select';
      const entry: {
        id: string;
        type: string;
        placeholder?: string;
        value?: string;
        isSubmit?: boolean;
      } = {
        id: elementIdOf(el),
        type,
      };
      if (type === 'submit') entry.isSubmit = true; // A3（§5.4）：inputs 提交类标志
      const projectedAttribute = mapped.get(el);
      const placeholder =
        projectedAttribute?.mode === 'attribute' && projectedAttribute.name === 'placeholder'
          ? projectedAttribute.text
          : el.getAttribute('placeholder');
      if (placeholder !== null && placeholder !== '') {
        entry.placeholder = cap(placeholder.trim().replace(/\s+/g, ' '), LIMITS.text, 'inputs');
      }
      // type=password 不采集 value（敏感信息不得进入快照）
      if (type !== 'password') {
        let value: string | null = null;
        if (tag === 'SELECT') {
          const selected = (el as HTMLSelectElement).selectedOptions;
          if (selected.length > 0 && selected[0])
            value = projection ? textOf(selected[0]) : selected[0].textContent; // 取选中项文本
        } else {
          value = (el as HTMLInputElement | HTMLTextAreaElement).value;
        }
        if (value !== null && value !== '') {
          entry.value = cap(value.trim().replace(/\s+/g, ' '), LIMITS.text, 'inputs');
        }
      }
      inputs.push(entry);
    }

    // ---------- tables（§8.2：table 与 [role=table]） ----------
    const tables: Array<{ headers: string[]; rows: string[][] }> = [];
    const tableEls = doc.querySelectorAll('table, [role=table]');
    for (const table of tableEls) {
      if (tables.length >= LIMITS.tables) {
        truncated.push('tables');
        break;
      }
      if (isSkippable(table)) continue;
      // :scope 限定直接行/单元格，避免嵌套表格的行混入
      const trs = table.querySelectorAll(
        ':scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr, :scope > tr',
      );
      const rows: string[][] = [];
      let rowCount = 0;
      for (const tr of trs) {
        if (projection && excluded(tr)) continue;
        if (rowCount >= LIMITS.tableRows) {
          truncated.push('tableRows');
          break;
        }
        const cells = tr.querySelectorAll(
          ':scope > th, :scope > td, :scope > [role=gridcell], :scope > [role=columnheader]',
        );
        const rowTexts: string[] = [];
        for (const cell of cells)
          if (!projection || !excluded(cell))
            rowTexts.push(cap(textOf(cell), LIMITS.text, 'tables'));
        rows.push(rowTexts);
        rowCount++;
      }
      if (rows.length === 0) continue;
      // 表头取首行 th/[role=columnheader]（该行不再作为数据行重复出现）；缺失时 headers 留空，
      // 列数对齐由主进程 normalize 补齐/截断（§8.2）
      const firstRow = projection ? Array.from(trs).find((tr) => !excluded(tr)) : trs[0];
      const headers: string[] = [];
      if (
        firstRow !== undefined &&
        firstRow.querySelector(':scope > th, :scope > [role=columnheader]') !== null
      ) {
        const headerCells = firstRow.querySelectorAll(
          ':scope > th, :scope > td, :scope > [role=gridcell], :scope > [role=columnheader]',
        );
        for (const cell of headerCells)
          if (!projection || !excluded(cell))
            headers.push(cap(textOf(cell), LIMITS.text, 'tables'));
        rows.shift();
      }
      tables.push({ headers, rows });
    }
    for (const { node, target } of virtualElements) {
      if (
        (node.tag !== 'TABLE' && node.role !== 'table') ||
        (target instanceof Element && isSkippable(target, true))
      )
        continue;
      if (tables.length >= LIMITS.tables) {
        truncated.push('tables');
        break;
      }
      const rows: Extract<SourceStructureNode, { kind: 'element' }>[] = [];
      for (const child of node.children) {
        if (child.kind !== 'element' || !child.visible) continue;
        if (child.tag === 'TR' || child.role === 'row') rows.push(child);
        else if (['THEAD', 'TBODY', 'TFOOT'].includes(child.tag))
          for (const row of child.children)
            if (row.kind === 'element' && row.visible && (row.tag === 'TR' || row.role === 'row'))
              rows.push(row);
      }
      const values: string[][] = [];
      let headers: string[] = [];
      for (const row of rows.slice(0, LIMITS.tableRows)) {
        const cells = row.children.filter(
          (child): child is Extract<SourceStructureNode, { kind: 'element' }> =>
            child.kind === 'element' &&
            child.visible &&
            (['TH', 'TD'].includes(child.tag) || ['gridcell', 'columnheader'].includes(child.role)),
        );
        const text = cells.map((cell) =>
          cap(virtualText(cell.children).trim().replace(/\s+/g, ' '), LIMITS.text, 'tables'),
        );
        if (
          row === rows[0] &&
          cells.some((cell) => cell.tag === 'TH' || cell.role === 'columnheader')
        )
          headers = text;
        else values.push(text);
      }
      if (rows.length) tables.push({ headers, rows: values });
      if (rows.length > LIMITS.tableRows) truncated.push('tableRows');
    }

    // ---------- iframe 统计（§8.2：v1 仅主文档，全部跳过；跨域计数尽力而为） ----------
    let iframeTotal = 0;
    let iframeCrossOrigin = 0;
    const iframeEls = doc.querySelectorAll('iframe');
    for (const frame of iframeEls) {
      iframeTotal++;
      try {
        // 跨域（或未加载）时 contentDocument 不可读：null 或直接抛 SecurityError
        if (frame.contentDocument === null) iframeCrossOrigin++;
      } catch {
        iframeCrossOrigin++;
      }
    }

    // ---------- 持久化本快照的 elementId 上下文（§8.4：每次快照重建，有界无泄漏） ----------
    try {
      (win as { __aibrowsePage?: unknown }).__aibrowsePage = { nextId, elementMap, projectedLinks };
    } catch {
      // 页面封死属性写入（敌手行为）：Map 不持久——本次快照 id 仍有效，
      // 后续快照经 data-aibrowse-el 属性仍可找回同一元素
    }

    return {
      ok: true,
      url: location.href,
      title: projection
        ? doc.querySelector('title')
          ? textOf(doc.querySelector('title')!)
          : ''
        : doc.title,
      readyState: doc.readyState,
      viewport,
      selection,
      editableText,
      editableSelection,
      sourceSelectionOmitted,
      sourceInteractionOmitted,
      visibleText:
        visibleText.length > LIMITS.visibleText
          ? visibleText.slice(0, LIMITS.visibleText)
          : visibleText,
      headings,
      links,
      buttons,
      inputs,
      tables,
      iframes: { total: iframeTotal, crossOrigin: iframeCrossOrigin },
      truncated,
    };
  } catch (err) {
    // 页面异常（篡改原型/抛异常的 getter/节点被并发删除）→ 由主进程走 L2 降级（§8.5）
    return { ok: false, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
  }
}

// 自安装 IIFE：注入后在页面主世界立即执行并返回纯 JSON（结构化克隆安全，无函数/节点引用）
export const SNAPSHOT_SCRIPT_SOURCE: string = `(${collectSnapshot.toString()})();`;

export function buildProjectedSnapshotSource(entries: SourceProjectionEntry[]): string {
  return `(${collectSnapshot.toString()})(${JSON.stringify(entries)});`;
}
