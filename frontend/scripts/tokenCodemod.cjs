#!/usr/bin/env node
/**
 * UI redesign Phase 5 — moves screens off the old Tailwind palette onto the
 * Direction A tokens. Purely class names: no markup, logic or text changes.
 *
 *   node scripts/tokenCodemod.cjs [--dry] [files...]   (default: every src/**\/*.tsx, tests skipped)
 *
 * Rules (see docs/ui-redesign/proposal.md §4 tokens):
 *  - arbitrary px font sizes → the 5-step type scale (xs 12 / sm 13 / base 14 / lg 16 / display 28)
 *  - arbitrary px radii → the one radius
 *  - Tailwind palette colours → neutral ink/line/surface, accent, or ok/warn/danger by hue family
 *  - opacity-tinted tokens (bg-accent/10 …) → the matching soft/line token
 *  - dark: variants dropped (light theme first; tokens carry theming)
 *  - gradients dropped; "uppercase tracking-*" label styling dropped (sentence case)
 *  - bg-black/N scrims → bg-scrim
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../src");
const dry = process.argv.includes("--dry");
const explicit = process.argv.slice(2).filter((a) => !a.startsWith("--"));

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      if (name === "node_modules" || name === "dev") continue;
      walk(p, out);
    } else if (/\.tsx$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

const NEUTRAL = ["slate", "gray", "zinc", "neutral", "stone"];
const DANGER = ["red", "rose", "pink"];
const OK = ["green", "emerald", "teal", "lime"];
const WARN = ["amber", "yellow", "orange"];
const ACCENT = ["blue", "indigo", "violet", "purple", "sky", "cyan", "fuchsia"];
const family = (h) =>
  NEUTRAL.includes(h) ? "neutral" : DANGER.includes(h) ? "danger" : OK.includes(h) ? "ok" : WARN.includes(h) ? "warn" : ACCENT.includes(h) ? "accent" : null;

function mapColour(prop, hue, shade, opacity) {
  const f = family(hue);
  if (!f) return null;
  // A faint tint (bg-amber-500/10) is a soft background, not a solid fill.
  const s = opacity !== undefined && opacity <= 40 && (prop === "bg" || prop === "border" || prop === "divide") ? 100 : Number(shade);
  if (f === "neutral") {
    // Dark translucent overlays (bg-slate-900/60) are dialog scrims.
    if (prop === "bg" && opacity !== undefined && opacity >= 40 && Number(shade) >= 700) return "bg-scrim";
    if (prop === "bg") {
      if (s <= 50) return "bg-surface-subtle";
      if (s <= 100) return "bg-canvas";
      if (s <= 300) return "bg-surface-hover";
      if (s <= 600) return "bg-ink-3";
      return "bg-ink";
    }
    if (prop === "text" || prop === "placeholder") {
      if (s <= 200) return `${prop}-accent-ink`; // light text on a dark surface
      if (s <= 400) return `${prop}-ink-3`;
      if (s <= 500) return `${prop}-ink-3`;
      if (s <= 600) return `${prop}-ink-2`;
      return `${prop}-ink`;
    }
    if (prop === "border" || prop === "divide") {
      if (s <= 100) return `${prop}-line-soft`;
      if (s <= 400) return `${prop}-line`;
      if (s <= 600) return `${prop}-ink-3`;
      return `${prop}-ink`;
    }
    if (prop === "ring") return "ring-line";
    return null;
  }
  // status families and accent share one shape
  const base = f;
  const soft = f === "accent" ? "accent-soft" : `${f}-bg`;
  const line = f === "accent" ? "accent" : `${f}-line`;
  if (prop === "bg") {
    if (s <= 200) return `bg-${soft}`;
    return f === "accent" ? (s >= 700 ? "bg-accent-hover" : "bg-accent") : `bg-${base}`;
  }
  if (prop === "text" || prop === "placeholder") {
    if (s <= 200) return `${prop}-accent-ink`;
    return `${prop}-${base}`;
  }
  if (prop === "border" || prop === "divide") {
    if (s <= 400) return `${prop}-${line}`;
    return `${prop}-${base}`;
  }
  if (prop === "ring") return f === "accent" ? "ring-accent" : `ring-${base}`;
  return null;
}

function fontPx(px) {
  const n = Number(px);
  if (n <= 12) return "text-xs";
  if (n <= 13) return "text-sm";
  if (n <= 15) return "text-base";
  if (n <= 22) return "text-lg";
  return "text-display";
}

const TINT = {
  // token/N → solid token equivalents (opacity modifiers do not apply to var() colours)
  bg: {
    accent: (n) => (n >= 80 ? "bg-accent-hover" : "bg-accent-soft"),
    canvas: () => "bg-canvas",
    "status-danger": () => "bg-danger-bg",
    "status-warning": () => "bg-warn-bg",
    "status-success": () => "bg-ok-bg",
    danger: () => "bg-danger-bg",
    warn: () => "bg-warn-bg",
    ok: () => "bg-ok-bg",
    surface: () => "bg-surface",
  },
  border: {
    accent: (n) => (n >= 60 ? "border-accent" : "border-accent"),
    "status-danger": () => "border-danger-line",
    "status-warning": () => "border-warn-line",
    "status-success": () => "border-ok-line",
    "border-main": () => "border-line-soft",
    line: () => "border-line-soft",
  },
  text: {
    "text-muted": () => "text-ink-3",
    "text-main": () => "text-ink-2",
    accent: () => "text-accent",
  },
  ring: {
    accent: () => "ring-accent",
  },
};

const PREFIX = "((?:[a-z0-9-]+:)*)"; // variant chain such as hover: or md:focus:

function transformClassText(src) {
  let s = src;
  let n = 0;
  const rep = (re, fn) => {
    s = s.replace(re, (...m) => {
      const out = fn(...m);
      if (out !== m[0]) n++;
      return out;
    });
  };

  // dark: variants (dead: the app has no dark switch) — remove with their leading space
  rep(/(\s?)dark:[^\s"'`{}]+/g, () => "");
  // gradients
  rep(new RegExp(`(\\s?)${PREFIX}(bg-gradient-to-[a-z]+|from-[a-z]+-[0-9]+(?:/[0-9]+)?|via-[a-z]+-[0-9]+(?:/[0-9]+)?|to-[a-z]+-[0-9]+(?:/[0-9]+)?)(?=[\\s"'\`])`, "g"), () => "");
  // label styling
  rep(/\buppercase(\s+)tracking-(?:wide|wider|widest|\[[^\]]+\])\b/g, () => "");
  rep(/\btracking-(?:wide|wider|widest|\[[^\]]+\])(\s+)uppercase\b/g, () => "");
  // scrims
  rep(new RegExp(`${PREFIX}bg-black/[0-9]+\\b`, "g"), (_m, pre) => `${pre}bg-scrim`);
  // arbitrary font sizes / radii
  rep(new RegExp(`${PREFIX}text-\\[([0-9.]+)px\\]`, "g"), (_m, pre, px) => `${pre}${fontPx(px)}`);
  rep(new RegExp(`${PREFIX}rounded(-[trblxyse]{1,2})?-\\[[0-9.]+px\\]`, "g"), (_m, pre, side) => `${pre}rounded${side || ""}`);
  // palette colours (with optional /opacity)
  rep(
    new RegExp(`${PREFIX}(bg|text|border(?:-[trblxy])?|ring|divide|placeholder)-([a-z]+)-([0-9]{2,3})(?:/([0-9]+))?(?![\\w-])`, "g"),
    (m, pre, prop, hue, shade, op) => {
      const sideMatch = /^border-([trblxy])$/.exec(prop);
      const baseProp = sideMatch ? "border" : prop;
      const mapped = mapColour(baseProp, hue, shade, op === undefined ? undefined : Number(op));
      if (!mapped) return m;
      const out = sideMatch ? mapped.replace(/^border-/, `border-${sideMatch[1]}-`) : mapped;
      return pre + out;
    },
  );
  // tinted tokens
  rep(
    new RegExp(`${PREFIX}(bg|border|text|ring)-([a-z-]+?)/([0-9]+)(?![\\w-])`, "g"),
    (m, pre, prop, token, op) => {
      const fn = TINT[prop] && TINT[prop][token];
      return fn ? pre + fn(Number(op)) : m;
    },
  );
  // white/black as text/background on working surfaces
  rep(new RegExp(`${PREFIX}text-white\\b(?!/)`, "g"), (_m, pre) => `${pre}text-accent-ink`);
  rep(new RegExp(`${PREFIX}bg-white\\b(?!/)`, "g"), (_m, pre) => `${pre}bg-surface`);
  rep(new RegExp(`${PREFIX}text-black\\b(?!/)`, "g"), (_m, pre) => `${pre}text-ink`);
  // tidy doubled spaces inside class strings we touched
  return { out: s, n };
}

/** Only rewrite inside string-ish class contexts: className="…", '…', `…`, cx(…) args. */
function transformFile(code) {
  let total = 0;
  const out = code.replace(/(["'`])((?:(?!\1)[^\\\n]|\\.)*?)\1/g, (whole, q, body) => {
    // skip strings that clearly are not class lists
    if (!/(^|\s)(?:[a-z0-9-]+:)*(?:bg|text|border|ring|divide|rounded|uppercase|tracking|from|via|to|placeholder|dark)[-:\[]/.test(body) &&
        !/\buppercase\b/.test(body)) return whole;
    if (/^(?:https?:|\.{0,2}\/|@)/.test(body)) return whole; // urls/imports
    const { out: b, n } = transformClassText(body);
    total += n;
    return q + b.replace(/ {2,}/g, " ") + q;
  });
  return { code: out, total };
}

const files = explicit.length ? explicit.map((f) => path.resolve(f)) : walk(ROOT);
let grand = 0;
const changed = [];
for (const f of files) {
  const before = fs.readFileSync(f, "utf8");
  const { code, total } = transformFile(before);
  if (code !== before) {
    grand += total;
    changed.push([path.relative(ROOT, f), total]);
    if (!dry) fs.writeFileSync(f, code);
  }
}
changed.sort((a, b) => b[1] - a[1]);
for (const [f, n] of changed.slice(0, 40)) console.log(String(n).padStart(5), f);
console.log(`${dry ? "[dry] " : ""}${grand} class changes in ${changed.length} files`);

// Second pass: class tokens inside template literals with ${} the string pass could not isolate.
if (process.argv.includes("--whole")) {
  let extra = 0;
  for (const f of files) {
    const before = fs.readFileSync(f, "utf8");
    const { out, n } = transformClassText(before);
    if (out !== before) {
      extra += n;
      if (!dry) fs.writeFileSync(f, out);
    }
  }
  console.log(`${dry ? "[dry] " : ""}whole-file pass: ${extra} more class changes`);
}
