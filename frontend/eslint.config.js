import { readFileSync } from "node:fs";
import tseslint from "typescript-eslint";

/**
 * T2.1 / P-NO-LOCAL-DATA R3 — the host boundary, in the editor and in CI.
 *
 * A screen may not import the Tauri API, call the shell's command channel, or
 * write browser storage: it calls `platform()` (src/lib/platform) or a preference
 * (src/lib/prefs, from T2.2). `platformBoundary.test.ts` scans the same rule in the
 * vitest run so the boundary holds even where eslint is not wired; this file is the
 * copy that stops a violation while it is being typed.
 *
 * Only these rules are enabled. The repo has never been linted, so switching on a
 * style preset would bury the boundary in thousands of unrelated findings.
 *
 * The debt lives in platformLedger.json — one entry per file, with the task that
 * clears it. Both this config and the scan read that file, and the scan fails on an
 * entry that no longer offends, so a listed path cannot quietly become permanent.
 */

const ledger = JSON.parse(readFileSync(new URL("./platformLedger.json", import.meta.url), "utf8"));
const ledgerFiles = [...Object.keys(ledger.shell), ...Object.keys(ledger.storage)].map((rel) => `src/${rel}`);

const SHELL_IMPORTS = [
  {
    group: ["@tauri-apps/**"],
    message: "Use platform() from src/lib/platform instead of the Tauri API directly (WEB-002).",
  },
  {
    group: ["**/lib/ipc/ipcBridge", "**/ipc/ipcBridge"],
    message: "Only src/lib/platform may drive the shell command channel; screens call platform().",
  },
];

const STORAGE_GLOBALS = ["localStorage", "sessionStorage", "indexedDB"].map((name) => ({
  name,
  message:
    "Preferences belong in lib/prefs and business data on the server; only src/lib/platform may touch the host store.",
}));

const HOST_SYNTAX = [
  {
    selector: "MemberExpression[property.name=/^__TAURI/]",
    message: "Do not read the Tauri window globals; ask platform() which host is running.",
  },
  {
    selector: "CallExpression[callee.name='invokeCommand']",
    message: "Call the adapter instead: platform().print / .tokens / .files / .updater / .window.",
  },
  {
    selector: "CallExpression[callee.name='getIpcBridge']",
    message: "Call the adapter instead: platform().print / .tokens / .files / .updater / .window.",
  },
  {
    selector: "MemberExpression[object.name='window'][property.name=/^(localStorage|sessionStorage|indexedDB)$/]",
    message: "Nothing but a preference persists on the device, and lib/prefs owns those.",
  },
];

const boundary = {
  "no-restricted-imports": ["error", { patterns: SHELL_IMPORTS }],
  "no-restricted-globals": ["error", ...STORAGE_GLOBALS],
  "no-restricted-syntax": ["error", ...HOST_SYNTAX],
};

const off = {
  "no-restricted-imports": "off",
  "no-restricted-globals": "off",
  "no-restricted-syntax": "off",
};

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "coverage/**", "src-tauri/**", "src-gen/**"] },
  {
    // Three files carry `eslint-disable-next-line react-hooks/exhaustive-deps`, and this
    // config registers no react-hooks rules — an unknown rule is an error, not a no-op.
    // Inline directives only make sense once the repo adopts a wider ruleset; until then
    // `npm run lint` reports them as warnings and gates on errors.
    linterOptions: { noInlineConfig: true },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaVersion: "latest", sourceType: "module" } },
    rules: boundary,
  },
  // The seam is where these calls are allowed to live.
  { files: ["src/lib/platform/**/*.{ts,tsx}", "src/lib/prefs/**/*.{ts,tsx}"], rules: off },
  // Recorded debt, cleared one file at a time by the task named in the ledger.
  { files: ledgerFiles, rules: off },
  // Tests drive the seam through mock handlers and stub the shell on purpose.
  { files: ["src/**/*.test.{ts,tsx}", "src/**/*.spec.{ts,tsx}", "src/test/**"], rules: off }
);
