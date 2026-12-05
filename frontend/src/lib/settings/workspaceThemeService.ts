import { prefs } from "../prefs";
import type { WorkspaceSettings } from "./companySettingsService";

const PREF_NAME = "workspace_settings";

const DEFAULTS: WorkspaceSettings = {
  theme: "light",
  density: "comfortable",
  fontSize: "base",
  notificationsEnabled: true,
  autoUpdateCheck: true,
  wifiStrengthSimulator: 100,
  defaultLandingPage: "dashboard",
};

/**
 * Private mode and a full quota make the device store refuse writes, so the
 * session keeps its own copy and a remount still reads the operator's choices.
 */
let sessionCopy: WorkspaceSettings | null = null;

export function clearWorkspaceMemoryCache(): void {
  sessionCopy = null;
  prefs.remove(PREF_NAME);
}

/**
 * Dark mode is disabled product-wide: whatever theme is requested or stored,
 * the workspace always renders in the light palette.
 */
export function applyWorkspaceTheme(_theme?: "light" | "dark" | "system"): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  const root = document.documentElement;
  root.classList.remove("dark");
  root.style.colorScheme = "light";
}

/**
 * Apply grid density (compact vs comfortable)
 */
export function applyWorkspaceDensity(density: "compact" | "comfortable"): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  document.documentElement.setAttribute("data-density", density || "comfortable");
}

/**
 * Apply font size (sm: 12px, base: 14px, lg: 16px)
 */
export function applyWorkspaceFontSize(fontSize: "sm" | "base" | "lg"): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  document.documentElement.setAttribute("data-font-size", fontSize || "base");
}

/**
 * Apply full workspace settings live and cache
 */
export function applyWorkspaceSettings(settings: Partial<WorkspaceSettings>): void {
  if (settings.theme) {
    applyWorkspaceTheme(settings.theme);
  }
  if (settings.density) {
    applyWorkspaceDensity(settings.density);
  }
  if (settings.fontSize) {
    applyWorkspaceFontSize(settings.fontSize);
  }

  // Cache settings
  const merged = { ...getCachedWorkspaceSettings(), ...settings };
  sessionCopy = merged;
  prefs.setJSON(PREF_NAME, merged);

  // Broadcast event for active components
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent("lamsuite-workspace-changed", { detail: settings }));
  }
}

/**
 * Read cached workspace settings
 */
export function getCachedWorkspaceSettings(): WorkspaceSettings {
  return prefs.getJSON<WorkspaceSettings>(PREF_NAME, sessionCopy ?? DEFAULTS);
}

/**
 * Initialize workspace settings on app boot
 */
export function initWorkspaceSettings(initial?: Partial<WorkspaceSettings>): void {
  const cached = getCachedWorkspaceSettings();
  const active = { ...cached, ...initial };
  applyWorkspaceSettings(active);
}
