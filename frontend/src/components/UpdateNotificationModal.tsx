import React, { useState, useEffect } from "react";
import { Download, RefreshCw, AlertCircle, CheckCircle2, X, AlertTriangle, Layers } from "lucide-react";
import { autoUpdateService, type UpdateInfo } from "../lib/settings/autoUpdateService";

interface UpdateModalProps {
  updateInfo: UpdateInfo;
  onClose: () => void;
}

export const UpdateNotificationModal: React.FC<UpdateModalProps> = ({ updateInfo, onClose }) => {
  const [isInstalling, setIsInstalling] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unsyncedCount, setUnsyncedCount] = useState<number>(0);
  const [showUnsyncedWarning, setShowUnsyncedWarning] = useState<boolean>(false);

  useEffect(() => {
    const refreshCount = () => {
      autoUpdateService.getUnsyncedBillsCount().then((count) => {
        setUnsyncedCount(count);
      });
    };
    refreshCount();
  }, []);

  const handleStartUpdate = async (ignoreWarning: boolean = false) => {
    if (!ignoreWarning && unsyncedCount > 0) {
      setShowUnsyncedWarning(true);
      return;
    }

    setShowUnsyncedWarning(false);
    setIsInstalling(true);
    setError(null);
    setStatusMessage("Connecting to update server...");
    setDownloadProgress(null);

    try {
      await autoUpdateService.installAndRestart((event) => {
        if (event.status === "PENDING") {
          setStatusMessage("Downloading verified update package...");
          setDownloadProgress(30);
        } else if (event.status === "DONE") {
          setStatusMessage("Update verified. Restarting application...");
          setDownloadProgress(100);
        } else if (event.status === "ERROR") {
          setError(event.error || "Failed to download update.");
          setIsInstalling(false);
          setDownloadProgress(null);
        }
      }, true, updateInfo.manifest?.downloadUrl);
    } catch (err: any) {
      setError(err?.message || "An unexpected error occurred during update.");
      setIsInstalling(false);
      setDownloadProgress(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 duration-200">
      <div className="bg-surface border border-line rounded-xl shadow-dialog max-w-md w-full overflow-hidden text-ink">
        {/* Header */}
        <div className="px-5 py-4 border-b border-line flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-accent-soft text-accent rounded-lg border border-accent">
              <Download className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-semibold text-sm tracking-wide text-ink">Software Update Available</h3>
              <p className="text-xs text-ink-3">Version {updateInfo.manifest?.version || "New Release"}</p>
            </div>
          </div>
          {!isInstalling && (
            <button
              onClick={onClose}
              className="text-ink-3 hover:text-ink p-1 rounded-md hover:bg-surface-hover transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Content */}
        <div className="p-5 space-y-4 text-xs">
          {showUnsyncedWarning ? (
            <div className="p-3.5 rounded-lg bg-surface border border-line text-ink space-y-2.5">
              <div className="flex items-center gap-2 font-semibold text-warn">
                <AlertTriangle className="w-4 h-4 text-warn shrink-0" />
                <span>Pending Offline Sync Detected</span>
              </div>
              <p className="text-xs leading-relaxed text-ink">
                You have <strong className="font-semibold underline">{unsyncedCount} unsynced bill(s)</strong> waiting to sync to the server. Updating will close and restart LamSuite.
              </p>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowUnsyncedWarning(false)}
                  className="px-3 py-1.5 rounded bg-surface hover:bg-surface-hover text-ink text-xs font-semibold"
                >
                  Cancel & Sync First
                </button>
                <button
                  type="button"
                  onClick={() => handleStartUpdate(true)}
                  className="px-3 py-1.5 rounded bg-surface hover:bg-surface-hover text-ink text-xs font-semibold border border-line"
                >
                  Proceed Anyway
                </button>
              </div>
            </div>
          ) : (
            <>
              {unsyncedCount > 0 && (
                <div className="flex items-center gap-2 px-3 py-2 bg-warn-bg border border-warn-line rounded-lg text-warn text-xs">
                  <Layers className="w-3.5 h-3.5 shrink-0" />
                  <span>{unsyncedCount} unsynced transaction(s) pending sync.</span>
                </div>
              )}

              {updateInfo.manifest?.body && (
                <div className="bg-scrim p-3 rounded-lg border border-line text-ink-3 max-h-48 overflow-y-auto whitespace-pre-line font-mono text-xs">
                  {updateInfo.manifest.body}
                </div>
              )}

              {!updateInfo.manifest?.body && (
                <p className="text-ink-3 leading-relaxed">
                  A new release of <strong>LamSuite Billing</strong> is ready to install. Updating includes important
                  improvements, tax calculation updates, and offline engine enhancements.
                </p>
              )}

              {downloadProgress !== null && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs text-ink-3">
                    <span>Download & Verification</span>
                    <span>{downloadProgress}%</span>
                  </div>
                  <div className="w-full bg-surface rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-accent h-full rounded-full transition-colors duration-300"
                      style={{ width: `${downloadProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {statusMessage && (
                <div className="flex items-center gap-2 text-accent bg-accent-soft border border-accent p-2.5 rounded-lg">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{statusMessage}</span>
                </div>
              )}

              {error && (
                <div className="space-y-2">
                  <div className="flex items-start gap-2.5 text-danger bg-danger-bg border border-danger-line p-3 rounded text-xs leading-relaxed">
                    <AlertCircle className="w-4 h-4 shrink-0 text-danger mt-0.5" />
                    <div className="space-y-1 overflow-hidden">
                      <p className="font-semibold text-ink">Update Download Interrupted</p>
                      <p className="font-mono text-xs break-all text-danger select-all">{error}</p>
                      <p className="text-xs text-ink-3 pt-1">
                        Current version remains active and fully functional. You can retry the download or contact support.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-scrim border-t border-line flex justify-end gap-2.5">
          {!isInstalling && (
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg border border-line hover:bg-surface-hover text-ink-3 text-xs font-medium transition cursor-pointer"
            >
              {error ? "Keep Current Version Running" : "Remind Me Later"}
            </button>
          )}
          {error && !isInstalling ? (
            <button
              type="button"
              onClick={() => handleStartUpdate(true)}
              className="flex items-center gap-2 px-4 py-1.5 rounded-lg bg-accent hover:bg-accent active:bg-accent-hover text-accent-ink text-xs font-semibold shadow-lg shadow-blue-600/20 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          ) : (
            <button
              type="button"
              disabled={isInstalling || showUnsyncedWarning}
              onClick={() => handleStartUpdate(false)}
              className="flex items-center gap-2 px-4 py-1.5 rounded-lg bg-accent hover:bg-accent active:bg-accent-hover disabled:opacity-50 text-accent-ink text-xs font-semibold shadow-lg shadow-blue-600/20 transition cursor-pointer"
            >
              {isInstalling ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  Updating...
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  Update & Relaunch
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
