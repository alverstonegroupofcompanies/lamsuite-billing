import React, { useState, useEffect } from "react";
import {
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Server,
  Layers,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  ShieldCheck,
  Radio,
  Clock,
} from "lucide-react";
import {
  autoUpdateService,
  isWindows7,
  type UpdateChannel,
  type UpdateCheckDiagnostic,
  type UpdateInfo,
  type UpdateSettingsConfig,
} from "../../lib/settings/autoUpdateService";
import { platform } from "../../lib/platform";

interface SoftwareUpdatesTabProps {
  onFoundUpdate: (info: UpdateInfo) => void;
  showNotification: (msg: string, type?: "success" | "error") => void;
}

export const SoftwareUpdatesTab: React.FC<SoftwareUpdatesTabProps> = ({
  onFoundUpdate,
  showNotification,
}) => {
  const [config, setConfig] = useState<UpdateSettingsConfig>(autoUpdateService.getConfig());
  const [isChecking, setIsChecking] = useState<boolean>(false);
  const [lastResult, setLastResult] = useState<UpdateInfo | null>(null);
  const [lastDiagnostic, setLastDiagnostic] = useState<UpdateCheckDiagnostic | null>(null);
  const [showDetails, setShowDetails] = useState<boolean>(false);
  const [copiedDiag, setCopiedDiag] = useState<boolean>(false);
  const [isFetchingPackage, setIsFetchingPackage] = useState<boolean>(false);
  const currentVersion = autoUpdateService.getCurrentVersion();
  const primaryEndpoint = autoUpdateService.getPrimaryEndpoint(config.channel);

  useEffect(() => {
    const cfg = autoUpdateService.getConfig();
    setConfig(cfg);
    if (cfg.lastCheckResult) {
      setLastResult(cfg.lastCheckResult);
    }
    const diag = autoUpdateService.getLastDiagnostic();
    if (diag) {
      setLastDiagnostic(diag);
    }

  }, []);

  const handleCheckNow = async () => {
    setIsChecking(true);
    try {
      const result = await autoUpdateService.checkForUpdates();
      setLastResult(result);
      if (result.diagnostic) {
        setLastDiagnostic(result.diagnostic);
      }
      if (result.shouldUpdate) {
        onFoundUpdate(result);
        showNotification(`Update available: version ${result.manifest?.version || "New Release"}`, "success");
      } else {
        showNotification(result.message || `You are on the latest version (${currentVersion})`, "success");
      }
    } catch (err: any) {
      const diag = err?.diagnostic || autoUpdateService.getLastDiagnostic();
      if (diag) {
        setLastDiagnostic(diag);
      }
      const msg = err?.message || "Failed to query update feed";
      showNotification(`Update check failed: ${msg}`, "error");
    } finally {
      setIsChecking(false);
    }
  };

  const handleManualDownload = async () => {
    setIsFetchingPackage(true);
    try {
      const { url, version } = await autoUpdateService.getManualDownload();
      if (!(await platform().window.openExternal(url))) {
        throw new Error(`Could not open the browser. Download from ${url}`);
      }
      showNotification(
        `Downloading version ${version}. Open the downloaded zip and run the setup file inside it.`,
        "success"
      );
    } catch (err: any) {
      showNotification(`Download failed: ${err?.message || "Server unreachable"}`, "error");
    } finally {
      setIsFetchingPackage(false);
    }
  };

  const handleChannelChange = (newChannel: UpdateChannel) => {
    const updated = autoUpdateService.saveConfig({ channel: newChannel });
    setConfig(updated);
    showNotification(`Release channel switched to ${newChannel.toUpperCase()}`, "success");
  };

  const handleStartupToggle = (enabled: boolean) => {
    const updated = autoUpdateService.saveConfig({ autoCheckOnStartup: enabled });
    setConfig(updated);
  };

  const handleIntervalChange = (hours: number) => {
    const updated = autoUpdateService.saveConfig({ backgroundCheckIntervalHours: hours });
    setConfig(updated);
    showNotification(`Background check schedule updated`, "success");
  };

  const copyDiagnosticText = () => {
    if (!lastDiagnostic) return;
    const jsonStr = JSON.stringify(lastDiagnostic, null, 2);
    navigator.clipboard.writeText(jsonStr);
    setCopiedDiag(true);
    setTimeout(() => setCopiedDiag(false), 2000);
    showNotification("Diagnostic details copied to clipboard", "success");
  };

  return (
    <div className="max-w-3xl space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-base font-semibold text-ink">Software Updates & Channel Management</h2>
        <p className="text-xs text-ink-3">
          Manage workstation updates, switch release channels, and inspect update diagnostics.
        </p>
      </div>

      {/* Main Release Card */}
      <div className="rounded-xl border border-line bg-surface p-6 shadow-xs space-y-5">
        <div className="flex items-center justify-between border-b border-line-soft pb-4">
          <div>
            <span className="text-xs font-semibold text-ink-3">Current Workstation Release</span>
            <div className="flex items-center gap-2.5 mt-1">
              <span className="text-lg font-mono font-semibold text-ink">v{currentVersion}</span>
              <span className="inline-flex items-center gap-1 rounded-full bg-ok-bg border border-ok-line px-2.5 py-0.5 text-xs font-semibold text-ok">
                <CheckCircle2 className="w-3 h-3 text-ok" />
                Active Build
              </span>
            </div>
          </div>

          <div className="text-right">
            <span className="text-xs font-semibold text-ink-3">Selected Channel</span>
            <div className="mt-1 font-semibold text-xs text-accent uppercase">
              {config.channel === "legacy_win7" ? "Windows 7/8.1 Legacy" : config.channel}
            </div>
          </div>
        </div>

        {/* Action Buttons & Status */}
        <div className="flex items-center justify-between pt-1">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-ink-2">
              <Server className="w-3.5 h-3.5 text-ink-3" />
              <span className="font-mono text-xs">{primaryEndpoint}</span>
            </div>
            {config.lastCheckTimestamp && (
              <div className="flex items-center gap-1.5 text-xs text-ink-3">
                <Clock className="w-3 h-3" />
                <span>Last checked: {new Date(config.lastCheckTimestamp).toLocaleString()}</span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleManualDownload}
              disabled={isFetchingPackage}
              className="flex items-center gap-2 rounded-lg border border-line bg-surface px-4 py-2 text-xs font-semibold text-ink hover:bg-surface-hover disabled:opacity-50 transition shadow-xs cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{isFetchingPackage ? "Preparing..." : "Download Manually"}</span>
            </button>
            <button
              onClick={handleCheckNow}
              disabled={isChecking}
              className="flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50 transition shadow-xs cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isChecking ? "animate-spin" : ""}`} />
              <span>{isChecking ? "Checking Feed..." : "Check for Software Updates Now"}</span>
            </button>
          </div>
        </div>

        {/* Diagnostic Accordion */}
        {lastDiagnostic && (
          <div className="rounded-lg border border-line-soft bg-surface-subtle overflow-hidden text-xs">
            <button
              type="button"
              onClick={() => setShowDetails(!showDetails)}
              className="w-full flex items-center justify-between px-4 py-2.5 hover:bg-canvas text-ink font-medium transition cursor-pointer"
            >
              <div className="flex items-center gap-2">
                <span
                  className={`inline-block w-2 h-2 rounded-full ${
                    lastDiagnostic.errorCategory === "success" ? "bg-ok" : "bg-danger"
                  }`}
                />
                <span>Diagnostic Status: {lastDiagnostic.readableMessage}</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs text-ink-3">
                <span>{showDetails ? "Hide details" : "Show details"}</span>
                {showDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </div>
            </button>

            {showDetails && (
              <div className="p-4 border-t border-line bg-surface space-y-3 font-mono text-xs">
                <div className="grid grid-cols-2 gap-3 text-ink-2">
                  <div>
                    <span className="font-semibold text-ink-3 block text-xs uppercase">Query URL</span>
                    <span className="text-ink break-all">{lastDiagnostic.url}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-ink-3 block text-xs uppercase">HTTP Response Status</span>
                    <span className="text-ink">
                      {lastDiagnostic.status !== null ? `${lastDiagnostic.status} ${lastDiagnostic.statusText || ""}` : "No response / Network error"}
                    </span>
                  </div>
                  <div>
                    <span className="font-semibold text-ink-3 block text-xs uppercase">Response Time</span>
                    <span className="text-ink">{lastDiagnostic.responseTimeMs ? `${lastDiagnostic.responseTimeMs} ms` : "—"}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-ink-3 block text-xs uppercase">Error Classification</span>
                    <span className="text-ink">{lastDiagnostic.errorCategory}</span>
                  </div>
                </div>

                {lastDiagnostic.rawError && (
                  <div>
                    <span className="font-semibold text-ink-3 block text-xs uppercase">Raw Error Payload</span>
                    <pre className="p-2.5 rounded bg-danger-bg text-danger overflow-x-auto text-xs whitespace-pre-wrap">
                      {lastDiagnostic.rawError}
                    </pre>
                  </div>
                )}

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={copyDiagnosticText}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-canvas hover:bg-surface-hover text-ink text-xs font-sans font-semibold transition cursor-pointer"
                  >
                    {copiedDiag ? <Check className="w-3.5 h-3.5 text-ok" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedDiag ? "Copied" : "Copy Diagnostic Info"}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Release Channel & Preferences */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Release Channel Selector */}
        <div className="rounded-xl border border-line bg-surface p-5 shadow-xs space-y-3">
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 text-accent" />
            <h3 className="text-xs font-semibold text-ink ">Release Channel</h3>
          </div>
          <p className="text-xs text-ink-3">
            Select the build channel appropriate for this workstation OS and stability preference.
          </p>

          <div className="space-y-2 pt-1">
            <label
              className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition ${
                config.channel === "stable" ? "bg-accent-soft border-accent" : "bg-surface border-line hover:bg-surface-subtle"
              }`}
            >
              <input
                type="radio"
                name="update_channel"
                checked={config.channel === "stable"}
                disabled={isWindows7()}
                onChange={() => handleChannelChange("stable")}
                className="mt-0.5 text-accent focus:ring-accent"
              />
              <div>
                <div className="font-semibold text-xs text-ink">Production (Stable)</div>
                <div className="text-xs text-ink-3">Standard release stream tested for production retail environments.</div>
              </div>
            </label>

            <label
              className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition ${
                config.channel === "legacy_win7" ? "bg-warn-bg border-warn-line" : "bg-surface border-line hover:bg-surface-subtle"
              }`}
            >
              <input
                type="radio"
                name="update_channel"
                checked={config.channel === "legacy_win7"}
                onChange={() => handleChannelChange("legacy_win7")}
                className="mt-0.5 text-warn focus:ring-warn"
              />
              <div>
                <div className="font-semibold text-xs text-ink">Legacy Windows (Win 7/8.1)</div>
                <div className="text-xs text-ink-3">Dedicated channel bundled with Fixed WebView2 109 and Win7 compatibility.</div>
              </div>
            </label>

            <label
              className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition ${
                config.channel === "beta" ? "bg-accent-soft border-accent" : "bg-surface border-line hover:bg-surface-subtle"
              }`}
            >
              <input
                type="radio"
                name="update_channel"
                checked={config.channel === "beta"}
                disabled={isWindows7()}
                onChange={() => handleChannelChange("beta")}
                className="mt-0.5 text-accent focus:ring-accent"
              />
              <div>
                <div className="font-semibold text-xs text-ink">Preview (Beta)</div>
                <div className="text-xs text-ink-3">Early access builds to test preview features before general rollout.</div>
              </div>
            </label>
          </div>
        </div>

        {/* Automated Background Checking */}
        <div className="rounded-xl border border-line bg-surface p-5 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-accent" />
            <h3 className="text-xs font-semibold text-ink ">Automated Verification</h3>
          </div>
          <p className="text-xs text-ink-3">
            Control automated background update queries and cashier notification policies.
          </p>

          <div className="space-y-4 pt-1">
            <label className="flex items-center justify-between p-3 rounded-lg border border-line bg-surface-subtle cursor-pointer">
              <div>
                <div className="font-semibold text-xs text-ink">Check on App Startup</div>
                <div className="text-xs text-ink-3">Silently check update server when LamSuite launches.</div>
              </div>
              <input
                type="checkbox"
                checked={config.autoCheckOnStartup}
                onChange={(e) => handleStartupToggle(e.target.checked)}
                className="rounded border-line text-accent focus:ring-accent h-4 w-4"
              />
            </label>

            <div className="p-3 rounded-lg border border-line bg-surface-subtle space-y-2">
              <div className="font-semibold text-xs text-ink">Background Check Frequency</div>
              <div className="text-xs text-ink-3">Periodic query interval while workstation is active.</div>
              <select
                value={config.backgroundCheckIntervalHours}
                onChange={(e) => handleIntervalChange(parseInt(e.target.value, 10))}
                className="w-full mt-1 rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink focus:outline-hidden focus:ring-2 focus:ring-accent"
              >
                <option value={0}>Disabled (Manual only)</option>
                <option value={4}>Every 4 Hours</option>
                <option value={12}>Every 12 Hours</option>
                <option value={24}>Daily (Every 24 Hours)</option>
              </select>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
