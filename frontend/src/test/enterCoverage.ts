/**
 * Static check that form fields sit where Enter traversal works
 * (lib/keyboard/enterFlow): inside a form-like scope that has a Save button.
 * Reads the JSX of one file at a time.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const FIELD_TAGS = /^(input|select|textarea|Input|NumberInput|Textarea|Select|Combobox|DatePicker)$/;
const SCOPE_TAGS = /^(form|FormFlow|Dialog|Drawer|ModalLayer)$/;
const NOT_TYPED_INTO = /^(hidden|button|submit|reset|file|checkbox|radio|search)$/;

export interface ScopeReport {
  file: string;
  line: number;
  fields: number;
  hasPrimary: boolean;
  parent: ScopeReport | null;
}

export interface FileReport {
  file: string;
  /** Lines of text-entry fields with no scope around them in this file. */
  loose: number[];
  scopes: ScopeReport[];
}

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

function attr(el: Opening, name: string): string | undefined {
  for (const p of el.attributes.properties) {
    if (ts.isJsxAttribute(p) && p.name.getText() === name) return p.initializer?.getText() ?? "true";
  }
  return undefined;
}

const tagOf = (el: Opening) => el.tagName.getText();

function isScope(el: Opening): boolean {
  if (SCOPE_TAGS.test(tagOf(el))) return true;
  if (attr(el, "data-enter-scope") !== undefined || attr(el, "data-enter-off") !== undefined) return true;
  if (attr(el, "aria-modal") !== undefined || attr(el, "role") === '"dialog"') return true;
  return /fixed inset-0/.test(attr(el, "className") ?? "");
}

function isPrimary(el: Opening): boolean {
  if (attr(el, "data-enter-primary") !== undefined) return true;
  if (attr(el, "type") === '"submit"') return true;
  return tagOf(el) === "Button" && attr(el, "variant") === '"primary"';
}

export function scanFile(path: string, root: string): FileReport {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const report: FileReport = { file: relative(root, path), loose: [], scopes: [] };
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;

  const visit = (node: ts.Node, scope: ScopeReport | null) => {
    let current = scope;
    const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    if (opening) {
      if (isScope(opening)) {
        current = { file: report.file, line: lineOf(opening), fields: 0, hasPrimary: false, parent: scope };
        // `data-enter-off` blocks and fixed-footer dialogs are not asked for a Save button.
        if (attr(opening, "data-enter-off") === undefined) report.scopes.push(current);
        // <Dialog footer={...}> keeps its buttons in an attribute.
        for (const p of opening.attributes.properties) visit(p, current);
      }
      const typed = FIELD_TAGS.test(tagOf(opening)) && !NOT_TYPED_INTO.test((attr(opening, "type") ?? "").replace(/"/g, ""));
      if (typed && attr(opening, "readOnly") !== "true") {
        if (current) current.fields += 1;
        else report.loose.push(lineOf(opening));
      }
      // A button anywhere inside a scope is that scope's, as at run time.
      if (isPrimary(opening)) for (let s = current; s; s = s.parent) s.hasPrimary = true;
    }
    ts.forEachChild(node, (child) => {
      // The opening element was handled with its parent; only its children remain.
      if (opening && child === opening && ts.isJsxElement(node)) {
        if (!isScope(opening)) ts.forEachChild(child, (c) => visit(c, current));
        return;
      }
      visit(child, current);
    });
  };
  visit(source, null);
  return report;
}

/** A section without its own Save uses the enclosing one. */
export const hasSave = (scope: ScopeReport): boolean =>
  scope.hasPrimary || (scope.parent !== null && hasSave(scope.parent));

export function scanTree(dir: string, root: string): FileReport[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return scanTree(path, root);
    return /(?<!\.test)\.tsx$/.test(entry.name) ? [scanFile(path, root)] : [];
  });
}
