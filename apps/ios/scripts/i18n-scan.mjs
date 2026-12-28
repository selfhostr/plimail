// Swift string literal scanner for the iOS translation tooling (no dependency, no network).
// `scanSwift(source)` returns every string literal with the call it sits in; `scanFiles` walks the app's folders.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const IDENT_START = /[A-Za-z_]/;
const IDENT = /[A-Za-z0-9_]/;

// Tokenises a piece of Swift source. `i` is the start, `close` is true inside a string interpolation (stops at the
// matching ")"). Returns { tokens, end }.
function lex(src, i, close, lineRef) {
  const tokens = [];
  let depth = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { lineRef.n++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      let nest = 1; i += 2;
      while (i < src.length && nest > 0) {
        if (src[i] === '\n') lineRef.n++;
        if (src[i] === '/' && src[i + 1] === '*') { nest++; i += 2; }
        else if (src[i] === '*' && src[i + 1] === '/') { nest--; i += 2; }
        else i++;
      }
      continue;
    }
    // string start: #*"..." or "..." or """..."""
    let hashes = 0;
    let j = i;
    while (src[j] === '#') { hashes++; j++; }
    if (src[j] === '"') {
      const startLine = lineRef.n;
      const r = lexString(src, j, hashes, lineRef);
      tokens.push({ t: 'str', parts: r.parts, line: startLine, start: i, end: r.end, multiline: r.multiline });
      i = r.end;
      continue;
    }
    if (IDENT_START.test(c) || c === '`') {
      let k = i + 1;
      while (k < src.length && (IDENT.test(src[k]) || src[k] === '`')) k++;
      tokens.push({ t: 'id', v: src.slice(i, k), line: lineRef.n, start: i, end: k });
      i = k;
      continue;
    }
    if (c === '$' && IDENT.test(src[i + 1] ?? '')) {
      let k = i + 1;
      while (k < src.length && IDENT.test(src[k])) k++;
      tokens.push({ t: 'id', v: src.slice(i, k), line: lineRef.n, start: i, end: k });
      i = k;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let k = i + 1;
      while (k < src.length && /[0-9A-Za-z_.]/.test(src[k]) && !(src[k] === '.' && !/[0-9]/.test(src[k + 1] ?? ''))) k++;
      tokens.push({ t: 'num', v: src.slice(i, k), line: lineRef.n, start: i, end: k });
      i = k;
      continue;
    }
    if (close) {
      if (c === '(') depth++;
      if (c === ')') {
        if (depth === 0) return { tokens, end: i };
        depth--;
      }
    }
    tokens.push({ t: 'p', v: c, line: lineRef.n, start: i, end: i + 1 });
    i++;
  }
  return { tokens, end: i };
}

function lexString(src, i, hashes, lineRef) {
  const multiline = src.startsWith('"""', i);
  const delim = multiline ? '"""' : '"';
  const closing = delim + '#'.repeat(hashes);
  const esc = '\\' + '#'.repeat(hashes);
  i += delim.length;
  const parts = [];
  let cur = '';
  while (i < src.length) {
    if (src.startsWith(closing, i)) { i += closing.length; break; }
    if (src.startsWith(esc, i)) {
      const k = i + esc.length;
      if (src[k] === '(') {
        const startLine = lineRef.n;
        const r = lex(src, k + 1, true, lineRef);
        if (cur) parts.push({ s: cur });
        cur = '';
        parts.push({ i: src.slice(k + 1, r.end), tokens: r.tokens, line: startLine });
        i = r.end + 1;
        continue;
      }
      const e = src[k];
      const map = { n: '\n', t: '\t', r: '\r', '"': '"', "'": "'", '\\': '\\', 0: '\0' };
      if (e === 'u' && src[k + 1] === '{') {
        const close = src.indexOf('}', k);
        cur += String.fromCodePoint(parseInt(src.slice(k + 2, close), 16));
        i = close + 1;
        continue;
      }
      if (e === '\n') { lineRef.n++; i = k + 1; continue; } // line continuation
      cur += map[e] ?? e;
      i = k + 1;
      continue;
    }
    if (src[i] === '\n') lineRef.n++;
    cur += src[i];
    i++;
  }
  if (cur || parts.length === 0) parts.push({ s: cur });
  let out = parts;
  if (multiline) out = dedent(parts);
  return { parts: out, end: i, multiline };
}

// A multi-line literal drops the indentation of its closing delimiter and the newline after the opening one.
function dedent(parts) {
  const last = parts[parts.length - 1];
  if (parts[0].s !== undefined) parts[0] = { s: parts[0].s.replace(/^[ \t]*\n/, '') };
  let indent = '';
  if (last.s !== undefined) {
    const m = /\n([ \t]*)$/.exec(last.s);
    if (m) { indent = m[1]; last.s = last.s.slice(0, last.s.length - m[0].length); }
  }
  if (!indent) return parts;
  return parts.map((p) => (p.s === undefined ? p : { s: p.s.split('\n').map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l)).join('\n') }));
}

// First positional string argument is a LocalizedStringKey in these SwiftUI calls.
const KEY_CALLEES = new Set([
  'Text', 'Button', 'Label', 'Toggle', 'Section', 'Picker', 'TextField', 'SecureField', 'Menu', 'NavigationLink', 'DisclosureGroup',
  'LabeledContent', 'ContentUnavailableView', 'Link', 'ProgressView', 'Stepper', 'DatePicker', 'GroupBox', 'ShareLink', 'Gauge',
  'ControlGroup', 'MultiDatePicker', 'ColorPicker', 'Tab', 'Slider',
  'navigationTitle', 'navigationBarTitle', 'accessibilityLabel', 'accessibilityHint', 'accessibilityValue', 'accessibilityInputLabels',
  'alert', 'confirmationDialog', 'help', 'badge', 'searchable', 'configurationDisplayName', 'description', 'navigationSubtitle',
  'dialogTitle', 'toolbarTitleMenu',
]);
// App Intents and widget texts typed LocalizedStringResource: the compiler localizes them.
const RESOURCE_LINE = /typeDisplayRepresentation|LocalizedStringResource|@Parameter\(title|IntentItemSection|DisplayRepresentation\(title|configurationDisplayName|\.description\(/;
// Custom views of the app whose parameter is a LocalizedStringKey.
const CUSTOM_KEY = new Set(['StepScreen:title', 'FieldBox:label', 'actionRow:', 'OfflineBanner:text']);
// Argument labels that also take a LocalizedStringKey.
const KEY_LABELS = new Set(['titleKey', 'prompt', 'title', 'message', 'header', 'footer', 'label', 'description', 'placeholder', 'subtitle']);

function lineOf(src, pos) {
  const a = src.lastIndexOf('\n', pos - 1) + 1;
  const b = src.indexOf('\n', pos);
  return src.slice(a, b < 0 ? src.length : b);
}

function findLiterals(tokens, src, file, base, out, ctxInfo) {
  // stack of brackets
  const stack = [];
  const top = () => stack[stack.length - 1];
  for (let k = 0; k < tokens.length; k++) {
    const tk = tokens[k];
    const prev = tokens[k - 1];
    const next = tokens[k + 1];
    if (tk.t === 'p') {
      if (tk.v === '(' || tk.v === '[' || tk.v === '{') {
        let callee = null;
        if (tk.v === '(' && prev && prev.t === 'id' && src[prev.end] === '(') callee = prev.v;
        else if (tk.v === '(' && prev && prev.t === 'id') callee = prev.v;
        // a generic call such as Foo<Bar>(...)
        stack.push({ open: tk.v, callee, argIndex: 0, label: null, ternary: false, prevTok: prev, anyStr: 0 });
      } else if (tk.v === ')' || tk.v === ']' || tk.v === '}') {
        stack.pop();
      } else if (tk.v === ',') {
        const t = top();
        if (t) { t.argIndex++; t.label = null; t.ternary = false; }
      } else if (tk.v === '?') {
        const t = top();
        const before = src[tk.start - 1];
        const after = src[tk.start + 1];
        if (t && /\s/.test(before ?? '') && /\s/.test(after ?? '')) t.ternary = true;
      }
      continue;
    }
    if (tk.t === 'id' && next && next.t === 'p' && next.v === ':' && prev && prev.t === 'p' && (prev.v === '(' || prev.v === ',')) {
      const t = top();
      if (t && t.open === '(') t.label = tk.v;
      continue;
    }
    if (tk.t !== 'str') continue;
    const t = top();
    const inCall = t && t.open === '(';
    const bareStart = prev && prev.t === 'p' && (prev.v === '(' || prev.v === ',');
    const labelled = prev && prev.t === 'p' && prev.v === ':' && tokens[k - 2] && tokens[k - 2].t === 'id';
    const lit = {
      file,
      line: tk.line,
      callee: inCall ? t.callee : null,
      label: inCall ? t.label : null,
      argIndex: inCall ? t.argIndex : null,
      first: inCall ? (bareStart || labelled) : false,
      ternary: inCall ? t.ternary : false,
      concat: !!((prev && prev.t === 'p' && prev.v === '+') || (next && next.t === 'p' && next.v === '+')),
      parts: tk.parts,
      start: tk.start,
      lineText: lineOf(src, tk.start),
      prevLineText: lineOf(src, Math.max(0, src.lastIndexOf('\n', tk.start - 1))),
      end: tk.end,
      multiline: tk.multiline,
      prevId: prev && prev.t === 'id' ? prev.v : null,
      ctx: ctxInfo,
    };
    out.push(lit);
    for (const part of tk.parts) {
      if (part.tokens) findLiterals(part.tokens, src, file, base, out, { within: lit });
    }
  }
}

export function scanSwift(src, file = '') {
  const lineRef = { n: 1 };
  const { tokens } = lex(src, 0, false, lineRef);
  const out = [];
  findLiterals(tokens, src, file, 0, out, null);
  return out;
}

export function classify(lit) {
  // How the literal reaches the screen: 'wrapped' (String(localized:)), 'resource' (LocalizedStringResource/Key),
  // 'swiftui' (a LocalizedStringKey parameter of a SwiftUI call), 'verbatim' or 'plain' (a String, never localized).
  const { callee, label, first } = lit;
  if (lit.ctx && lit.ctx.within) return 'plain';
  if (callee === 'String' && label === 'localized') return 'wrapped';
  if (callee === 'String' && label === 'format') return 'plain';
  if (callee === 'LocalizedStringResource' || callee === 'LocalizedStringKey') return 'resource';
  if (callee && KEY_CALLEES.has(callee) && !lit.ternary && !lit.concat) {
    if (label === 'verbatim') return 'verbatim';
    if (label === null && first && lit.argIndex === 0) return 'swiftui';
    if (label !== null && KEY_LABELS.has(label) && first) return 'swiftui';
  }
  if (lit.prevId === 'LocalizedStringResource') return 'resource';
  if (RESOURCE_LINE.test(lit.lineText) || (/caseDisplayRepresentations/.test(lit.prevLineText) && /^\s*\[/.test(lit.lineText)) || (/IntentItemSection/.test(lit.prevLineText) && /^\s*"/.test(lit.lineText))) return 'resource';
  if (CUSTOM_KEY.has(`${callee}:${label ?? ''}`) || (callee === 'row' && /SendLaterSheet/.test(lit.file))) return 'swiftui';
  return 'plain';
}

export function walk(dir, filter) {
  const files = [];
  const rec = (d) => {
    for (const name of readdirSync(d)) {
      if (name.startsWith('.') || name === 'node_modules' || name === 'Vendor' || name === 'Pods') continue;
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) rec(p);
      else if (filter(p)) files.push(p);
    }
  };
  rec(dir);
  return files.sort();
}

export function scanFiles(root, filter) {
  const all = [];
  for (const f of walk(root, filter)) {
    for (const lit of scanSwift(readFileSync(f, 'utf8'), relative(root, f))) all.push(lit);
  }
  return all;
}
