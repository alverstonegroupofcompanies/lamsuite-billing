/** @type {import('tailwindcss').Config} */

// Design tokens: Direction A "Ledger" (docs/ui-redesign/proposal.md §4).
// Colours live as CSS custom properties in src/index.css; this file maps them
// into Tailwind v3 and pins the type, spacing, radius and shadow scales so
// existing class names resolve to the new tokens.

// 4 px spacing scale in px, so spacing stays on the grid whatever text size
// the user picks (the text size setting changes the root font size).
const spacingKeys = [
  0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52,
  56, 60, 64, 72, 80, 96,
];
const spacing = { 0: "0px", px: "1px" };
// --ui-space is the machine's screen size setting (lib/settings/displayScaleService).
for (const key of spacingKeys) spacing[String(key)] = `calc(${key * 4}px * var(--ui-space, 1))`;

// Five text sizes: 12 / 13 / 14 / 16 / 28 px at the standard 14 px root.
// In rem so the Small / Standard / Large text setting still scales them.
const size = {
  xs: ["0.8572rem", { lineHeight: "1.3334" }], // 12
  sm: ["0.9286rem", { lineHeight: "1.3847" }], // 13
  base: ["1rem", { lineHeight: "1.4286" }], // 14
  lg: ["1.1429rem", { lineHeight: "1.375" }], // 16
  display: ["2rem", { lineHeight: "1.1429" }], // 28: grand total only
};

const radius = "var(--radius)";
const ring = "0 0 0 2px var(--surface), 0 0 0 4px var(--accent)";
const shadowDropdown = "var(--shadow-dropdown)";
const shadowDialog = "var(--shadow-dialog)";

export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      spacing,
      fontFamily: {
        sans: ["'IBM Plex Sans'", "'Noto Sans Malayalam'", "sans-serif"],
        // One family: "mono" now means Plex Sans, whose figures are tabular by default.
        mono: ["'IBM Plex Sans'", "'Noto Sans Malayalam'", "sans-serif"],
      },
      fontSize: {
        "2xs": size.xs,
        xs: size.xs,
        sm: size.sm,
        base: size.base,
        lg: size.lg,
        xl: size.lg,
        "2xl": size.lg,
        "3xl": size.display,
        "4xl": size.display,
        "5xl": size.display,
        "6xl": size.display,
        display: size.display,
      },
      fontWeight: {
        thin: "400",
        extralight: "400",
        light: "400",
        normal: "400",
        medium: "500",
        semibold: "600",
        bold: "600",
        extrabold: "600",
        black: "600",
      },
      borderRadius: {
        none: "0px",
        xs: radius,
        sm: radius,
        DEFAULT: radius,
        md: radius,
        lg: radius,
        xl: radius,
        "2xl": radius,
        "3xl": radius,
        card: radius,
        btn: radius,
        input: radius,
        full: "9999px",
      },
      boxShadow: {
        none: "none",
        "2xs": "none",
        xs: "none",
        sm: "none",
        DEFAULT: "none",
        inner: "none",
        blue: "none",
        md: shadowDropdown,
        lg: shadowDropdown,
        dropdown: shadowDropdown,
        xl: shadowDialog,
        "2xl": shadowDialog,
        modal: shadowDialog,
        dialog: shadowDialog,
        focus: ring,
      },
      transitionDuration: {
        DEFAULT: "var(--motion)",
        75: "var(--motion)",
        100: "100ms",
        150: "var(--motion)",
        200: "var(--motion)",
        300: "var(--motion)",
        500: "var(--motion)",
        700: "var(--motion)",
        1000: "var(--motion)",
      },
      colors: {
        // New token names (use these in new components).
        canvas: "var(--canvas)",
        scrim: "rgba(21, 26, 34, 0.45)",
        surface: {
          DEFAULT: "var(--surface)",
          subtle: "var(--surface-subtle)",
          hover: "var(--surface-hover)",
        },
        line: {
          DEFAULT: "var(--line)",
          soft: "var(--line-soft)",
        },
        ink: {
          DEFAULT: "var(--ink)",
          2: "var(--ink-2)",
          3: "var(--ink-3)",
          disabled: "var(--ink-disabled)",
        },
        accent: {
          DEFAULT: "var(--accent)",
          hover: "var(--accent-hover)",
          soft: "var(--accent-soft)",
          ink: "var(--accent-ink)",
        },
        ok: { DEFAULT: "var(--ok)", bg: "var(--ok-bg)", line: "var(--ok-line)" },
        warn: { DEFAULT: "var(--warn)", bg: "var(--warn-bg)", line: "var(--warn-line)" },
        danger: { DEFAULT: "var(--danger)", bg: "var(--danger-bg)", line: "var(--danger-line)" },

      },
    },
  },
  plugins: [],
};
