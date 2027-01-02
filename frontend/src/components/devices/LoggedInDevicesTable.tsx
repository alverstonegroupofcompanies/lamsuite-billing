import React, { useState, useEffect, useCallback } from "react";
import {
  Laptop,
  Monitor,
  Search,
  RefreshCw,
  MapPin,
  Clock,
  Activity,
  AlertCircle,
  PowerOff,
  Filter,
  Lock,
  Unlock,
  Edit2,
  Trash2,
  ShieldAlert,
  Layers,
  CheckCircle2,
  XCircle,
  Globe,
  Building2,
} from "lucide-react";
import {
  deviceSessionService,
  type LoggedInDevice,
  type DeviceStatus,
} from "../../lib/devices/deviceSessionService";
import { storeRegistryService } from "../../lib/auth/storeRegistryService";
import { publicIpService } from "../../lib/network/publicIpService";
import { deviceIpService } from "../../lib/network/deviceIpService";

export interface LoggedInDevicesTableProps {
  autoRefreshIntervalMs?: number;
  onDeviceCountChange?: (online: number, total: number) => void;
}

export const LoggedInDevicesTable: React.FC<LoggedInDevicesTableProps> = ({
  autoRefreshIntervalMs = 15000,
  onDeviceCountChange,
}) => {
  const [devices, setDevices] = useState<LoggedInDevice[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [successMsg, setSuccessMsg] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [storeFilter, setStoreFilter] = useState<string>("current");
  const [callerPublicIp, setCallerPublicIp] = useState<string | null>(null);
  const [thisDeviceIpv4, setThisDeviceIpv4] = useState<string | null>(null);
  const [otherStoresActiveCount, setOtherStoresActiveCount] = useState<number>(0);
  const [otherActiveStores, setOtherActiveStores] = useState<any[]>([]);
  const [activeActionId, setActiveActionId] = useState<string | null>(null);

  // Rename modal state
  const [renameDevice, setRenameDevice] = useState<LoggedInDevice | null>(null);
  const [renameForm, setRenameForm] = useState({ device_name: "", counter_name: "" });

  const activeStore = storeRegistryService.getActiveStore();

  const fetchDevices = useCallback(
    async (isBackground = false) => {
      if (!isBackground) setIsLoading(true);
      else setIsRefreshing(true);
      setErrorMsg("");

      try {
        const list = await deviceSessionService.getLoggedInDevices({
          search: searchQuery.trim() || undefined,
          status: statusFilter,
          // "current" lets the service resolve the paired profile's server
          // store id; the local registry id may be an unresolvable "store_*" key.
          store_id: storeFilter === "all" ? "all" : undefined,
        });
        setDevices(list);

        const fetchError = deviceSessionService.getLastError();
        if (fetchError) {
          setErrorMsg(fetchError);
        }

        const meta = deviceSessionService.getMetadata();
        let pubIp = meta.caller_public_ip || publicIpService.getCachedIp();
        if (!pubIp) {
          pubIp = await publicIpService.getPublicIp().catch(() => null);
        }
        setCallerPublicIp(pubIp);

        const localIpv4 = await deviceIpService.getLocalIpv4().catch(() => null);
        setThisDeviceIpv4(localIpv4);

        setOtherStoresActiveCount(meta.other_stores_active_count || 0);
        setOtherActiveStores(meta.other_active_stores || []);

        if (onDeviceCountChange) {
          const activeCount = list.filter((d) => d.status === "Active").length;
          onDeviceCountChange(activeCount, list.length);
        }
      } catch (err: any) {
        setErrorMsg(err?.message || "Failed to retrieve logged-in devices.");
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [searchQuery, statusFilter, storeFilter, onDeviceCountChange]
  );

  useEffect(() => {
    fetchDevices(false);
    const interval = setInterval(() => {
      fetchDevices(true);
    }, autoRefreshIntervalMs);

    return () => clearInterval(interval);
  }, [fetchDevices, autoRefreshIntervalMs]);

  const handleForceLogout = async (deviceId: string, name: string | null) => {
    if (!window.confirm(`Force log out session for "${name || 'this workstation'}"? The device will be disconnected immediately.`)) {
      return;
    }

    setActiveActionId(deviceId);
    try {
      await deviceSessionService.forceLogout(deviceId);
      setSuccessMsg(`Session terminated for "${name || 'workstation'}".`);
      setTimeout(() => setSuccessMsg(""), 4000);
      await fetchDevices(true);
    } catch (err: any) {
      alert(err?.message || "Failed to force logout.");
    } finally {
      setActiveActionId(null);
    }
  };

  const handleToggleLock = async (device: LoggedInDevice) => {
    const isLocked = device.status === "Locked";
    const promptMsg = isLocked
      ? `Unlock workstation "${device.device_name || device.counter_name}"?`
      : `Lock workstation "${device.device_name || device.counter_name}"? Cashier will require authorization to unlock.`;

    if (!window.confirm(promptMsg)) return;

    setActiveActionId(device.id);
    try {
      if (isLocked) {
        await deviceSessionService.unlockDevice(device.id);
        setSuccessMsg(`Workstation "${device.device_name}" unlocked.`);
      } else {
        await deviceSessionService.lockDevice(device.id);
        setSuccessMsg(`Workstation "${device.device_name}" locked.`);
      }
      setTimeout(() => setSuccessMsg(""), 4000);
      await fetchDevices(true);
    } catch (err: any) {
      alert(err?.message || "Lock action failed.");
    } finally {
      setActiveActionId(null);
    }
  };

  const handleRevokeDevice = async (device: LoggedInDevice) => {
    const reason = window.prompt(
      `Revoke workstation "${device.device_name || device.counter_name}" permanently? Enter revocation reason:`,
      "Decommissioned or unauthorized device"
    );
    if (reason === null) return;

    setActiveActionId(device.id);
    try {
      await deviceSessionService.revokeDevice(device.id, reason);
      setSuccessMsg(`Workstation "${device.device_name}" revoked permanently.`);
      setTimeout(() => setSuccessMsg(""), 4000);
      await fetchDevices(true);
    } catch (err: any) {
      alert(err?.message || "Failed to revoke device.");
    } finally {
      setActiveActionId(null);
    }
  };

  const openRenameModal = (device: LoggedInDevice) => {
    setRenameDevice(device);
    setRenameForm({
      device_name: device.device_name || "",
      counter_name: device.counter_name || "",
    });
  };

  const handleSaveRename = async () => {
    if (!renameDevice) return;
    try {
      await deviceSessionService.renameDevice(renameDevice.id, {
        device_name: renameForm.device_name.trim() || undefined,
        counter_name: renameForm.counter_name.trim() || undefined,
      });
      setRenameDevice(null);
      setSuccessMsg("Device / Counter renamed successfully.");
      setTimeout(() => setSuccessMsg(""), 4000);
      await fetchDevices(true);
    } catch (err: any) {
      alert(err?.message || "Failed to rename device.");
    }
  };

  const formatDate = (isoString: string | null): string => {
    if (!isoString) return "N/A";
    try {
      const date = new Date(isoString);
      if (isNaN(date.getTime())) return "N/A";
      return date.toLocaleString(undefined, {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      });
    } catch {
      return "N/A";
    }
  };

  const formatRelativeTime = (isoString: string | null): string => {
    if (!isoString) return "Never";
    try {
      const date = new Date(isoString);
      if (isNaN(date.getTime())) return "Never";
      const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
      if (diffSec < 15) return "Just now";
      if (diffSec < 60) return `${diffSec}s ago`;
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return `${diffMin}m ago`;
      const diffHour = Math.floor(diffMin / 60);
      if (diffHour < 24) return `${diffHour}h ago`;
      return formatDate(isoString);
    } catch {
      return "Never";
    }
  };

  const renderStatusBadge = (status: DeviceStatus) => {
    switch (status) {
      case "Active":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-ok-bg text-ok border border-ok-line">
            <span className="w-1.5 h-1.5 rounded-full bg-ok" />
            Active
          </span>
        );
      case "Idle":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-warn-bg text-warn border border-warn-line">
            <span className="w-1.5 h-1.5 rounded-full bg-warn" />
            Idle
          </span>
        );
      case "Locked":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-accent-soft text-accent border border-accent">
            <Lock className="w-3 h-3 text-accent" />
            Locked
          </span>
        );
      case "Revoked":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-danger-bg text-danger border border-danger-line">
            <XCircle className="w-3 h-3 text-danger" />
            Revoked
          </span>
        );
      case "Offline":
      default:
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-canvas text-ink-2 border border-line">
            <span className="w-1.5 h-1.5 rounded-full bg-ink-3" />
            Offline
          </span>
        );
    }
  };

  return (
    <div className="space-y-4">
      {/* Header & Controls Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-surface p-4 rounded-xl border border-line shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <Laptop className="h-5 w-5 text-ok" />
            <h3 className="text-sm font-semibold text-ink">Logged-In Workstations & Counters</h3>
            <span className="bg-surface-subtle text-ink-2 text-xs px-2 py-0.5 rounded-full font-mono font-medium">
              {devices.length}
            </span>
          </div>
          <p className="text-xs text-ink-2 mt-0.5">
            Real-time backend connection status, signed-in cashiers, app versions, and synchronization health.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* This Workstation Local IPv4 Badge */}
          {thisDeviceIpv4 && (
            <div
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-accent bg-accent-soft text-accent text-xs font-mono font-medium shadow-2xs"
              title="This workstation's detected local network IPv4 address"
            >
              <span className="text-xs font-semibold uppercase px-1 py-0.2 rounded bg-accent-soft text-accent">
                IPv4
              </span>
              <span>This Device:</span>
              <span className="font-semibold">{thisDeviceIpv4}</span>
            </div>
          )}

          {/* Public IP Badge */}
          {callerPublicIp && (
            <div
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-ok-line bg-ok-bg text-ok text-xs font-mono font-medium shadow-2xs"
              title="Your workstation's detected Public WAN IP address"
            >
              <Globe className="w-3.5 h-3.5 text-ok shrink-0" />
              <span>Public IP:</span>
              <span className="font-semibold">{callerPublicIp}</span>
            </div>
          )}

          {/* Search Box */}
          <div className="relative min-w-[180px]">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search workstation, counter, user..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-surface-subtle border border-line rounded-lg text-ink placeholder-ink-2 focus:outline-none focus:border-ok transition-colors"
            />
          </div>

          {/* Store Filter */}
          <div className="flex items-center gap-1.5 bg-surface-subtle border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink-2">
            <Building2 className="w-3.5 h-3.5 text-ink-2" />
            <select
              value={storeFilter}
              onChange={(e) => setStoreFilter(e.target.value)}
              className="bg-transparent focus:outline-none cursor-pointer text-xs font-medium text-ink"
            >
              <option value="current">Current Store ({activeStore?.code || "STORE-01"})</option>
              <option value="all">All Stores (Cross-Branch)</option>
            </select>
          </div>

          {/* Status Filter */}
          <div className="flex items-center gap-1.5 bg-surface-subtle border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink-2">
            <Filter className="w-3.5 h-3.5 text-ink-2" />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-transparent focus:outline-none cursor-pointer text-xs font-medium text-ink"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="idle">Idle</option>
              <option value="offline">Offline</option>
              <option value="locked">Locked</option>
              <option value="revoked">Revoked</option>
            </select>
          </div>

          {/* Refresh Button */}
          <button
            type="button"
            onClick={() => fetchDevices(false)}
            disabled={isLoading || isRefreshing}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-line bg-surface text-ink text-xs font-semibold hover:bg-surface-subtle disabled:opacity-50 transition-colors shadow-xs"
            title="Refresh device list"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-ink-2 ${isRefreshing || isLoading ? "animate-spin text-ok" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Other Stores Active Devices Alert */}
      {storeFilter === "current" && otherStoresActiveCount > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3.5 bg-accent-soft border border-accent rounded-xl text-xs text-accent shadow-2xs">
          <div className="flex items-center gap-2.5">
            <Building2 className="w-4 h-4 text-accent shrink-0" />
            <div>
              <span className="font-semibold">Other Store Sessions Detected:</span>{" "}
              <span>
                {otherStoresActiveCount} workstation{otherStoresActiveCount > 1 ? "s are" : " is"} currently logged in to{" "}
                <strong>
                  {Array.from(new Set(otherActiveStores.map((s) => s.store_name || s.store_code || `Store ${s.store_id}`))).join(", ")}
                </strong>
                .
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStoreFilter("all")}
            className="self-start sm:self-auto shrink-0 px-2.5 py-1 text-xs font-semibold bg-accent hover:bg-accent-hover text-accent-ink rounded-lg transition-colors cursor-pointer shadow-2xs"
          >
            Show All Stores ({otherStoresActiveCount + devices.length})
          </button>
        </div>
      )}

      {/* Notifications */}
      {successMsg && (
        <div className="flex items-center gap-2 p-3 bg-ok-bg border border-ok-line rounded-xl text-xs text-ok">
          <CheckCircle2 className="w-4 h-4 text-ok shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="flex items-center justify-between p-3.5 bg-danger-bg border border-danger-line rounded-xl text-xs text-danger">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-danger shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => fetchDevices(false)}
            className="text-xs font-semibold text-danger underline hover:text-danger"
          >
            Retry
          </button>
        </div>
      )}

      {/* Devices Table */}
      {isLoading && devices.length === 0 ? (
        <div className="bg-surface border border-line rounded-xl p-8 space-y-3">
          <div className="flex items-center justify-center gap-2 text-xs text-ink-2">
            <RefreshCw className="h-4 w-4 animate-spin text-ok" />
            <span>Retrieving connected workstations from backend...</span>
          </div>
        </div>
      ) : devices.length === 0 ? (
        errorMsg ? (
          <div className="bg-surface border border-dashed border-danger-line rounded-xl p-10 text-center space-y-2">
            <AlertCircle className="h-8 w-8 text-danger mx-auto opacity-70" />
            <h4 className="text-xs font-semibold text-ink">Unable to Load Workstations</h4>
            <p className="text-xs text-ink-2 max-w-sm mx-auto">
              The server could not return this store&apos;s device roster. Check the connection and store pairing, then retry.
            </p>
          </div>
        ) : (
          <div className="bg-surface border border-dashed border-line rounded-xl p-10 text-center space-y-2">
            <Monitor className="h-8 w-8 text-ink-2 mx-auto opacity-40" />
            <h4 className="text-xs font-semibold text-ink">No Connected Workstations Found</h4>
            <p className="text-xs text-ink-2 max-w-sm mx-auto">
              {searchQuery || statusFilter !== "all"
                ? "No devices match the applied filter criteria. Try clearing your search."
                : "When cash counters and workstations log in to the server, their active sessions will appear here in real time."}
            </p>
          </div>
        )
      ) : (
        <div className="bg-surface border border-line rounded-xl shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="app-sheet w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-surface-subtle border-b border-line text-xs font-semibold text-ink-2 ">
                  <th className="py-3 px-4">Workstation / Counter</th>
                  <th className="py-3 px-4">Signed-In User</th>
                  <th className="py-3 px-4">Device IPv4</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Sign-In Time</th>
                  <th className="py-3 px-4">Last Seen</th>
                  <th className="py-3 px-4">Version & Queue</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-soft">
                {devices.map((device) => {
                  return (
                    <tr
                      key={device.id}
                      className={`hover:bg-surface-subtle transition-colors ${
                        device.is_this_device ? "bg-ok-bg" : ""
                      }`}
                    >
                      {/* Workstation / Counter */}
                      <td className="py-3 px-4">
                        <div className="flex items-start gap-2">
                          <Laptop className="w-4 h-4 text-ok mt-0.5 shrink-0" />
                          <div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-semibold text-ink">
                                {device.device_name || "Workstation"}
                              </span>
                              {device.is_this_device && (
                                <span className="inline-flex items-center px-1.5 py-0.2 rounded text-xs font-semibold bg-ok-bg text-ok border border-ok-line">
                                  This device
                                </span>
                              )}
                              {(storeFilter === "all" || (device.store_code && device.store_code !== activeStore?.code)) && (
                                <span className="inline-flex items-center px-1.5 py-0.2 rounded text-xs font-mono font-semibold bg-accent-soft text-accent border border-accent" title={device.store_name || undefined}>
                                  {device.store_code || `STORE-${device.store_id}`}
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-ink-2 mt-0.5 flex items-center gap-1">
                              <span>Counter:</span>
                              <span className="font-semibold text-ink">
                                {device.counter_name || "Unassigned"}
                              </span>
                              {device.counter_code && (
                                <span className="font-mono text-xs bg-surface-subtle border border-line px-1 py-0.2 rounded">
                                  {device.counter_code}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* User & Role */}
                      <td className="py-3 px-4">
                        <div>
                          <span className="font-semibold text-ink block">
                            {device.user_name || "Cashier"}
                          </span>
                          <span className="inline-flex items-center px-1.5 py-0.2 rounded text-xs font-medium bg-surface-subtle text-ink-2 border border-line mt-0.5">
                            {device.user_role || "Cashier"}
                          </span>
                        </div>
                      </td>

                      {/* Device IPv4 */}
                      <td className="py-3 px-4">
                        <div className="space-y-1">
                          {/* Workstation Local / Device IPv4 */}
                          <div className="flex items-center gap-1.5">
                            <span
                              className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-ink bg-canvas px-2 py-0.5 rounded border border-line shadow-2xs"
                              title="Workstation Local / Device IPv4 Address"
                            >
                              <span className="text-xs font-semibold uppercase px-1 py-0.2 rounded bg-accent-soft text-accent">
                                IPv4
                              </span>
                              <span>
                                {device.device_ipv4 || device.ip_address || (device.is_this_device && thisDeviceIpv4 ? thisDeviceIpv4 : "127.0.0.1")}
                              </span>
                            </span>
                          </div>

                          {/* Public WAN IP if available and different from IPv4 */}
                          {device.public_ip && device.public_ip !== (device.device_ipv4 || device.ip_address) && (
                            <div
                              className="inline-flex items-center gap-1 text-xs text-ok font-mono"
                              title="Public WAN IP Address"
                            >
                              <Globe className="w-3 h-3 text-ok shrink-0" />
                              <span>WAN: {device.public_ip}</span>
                            </div>
                          )}

                          {/* Location */}
                          {device.location ? (
                            <div className="text-xs text-ink-2 flex items-center gap-1">
                              <MapPin className="w-3 h-3 text-ink-2 shrink-0" />
                              <span>{device.location}</span>
                            </div>
                          ) : null}
                        </div>
                      </td>

                      {/* Status */}
                      <td className="py-3 px-4">
                        {renderStatusBadge(device.status)}
                      </td>

                      {/* Sign-In Time */}
                      <td className="py-3 px-4 text-ink-2">
                        <div className="flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 opacity-60 shrink-0" />
                          <span>{formatDate(device.sign_in_time)}</span>
                        </div>
                      </td>

                      {/* Last Seen */}
                      <td className="py-3 px-4 text-ink">
                        <div className="flex items-center gap-1">
                          <Activity className={`w-3.5 h-3.5 shrink-0 ${device.status === "Active" ? "text-ok" : "text-ink-3"}`} />
                          <span className="font-medium">
                            {formatRelativeTime(device.last_seen)}
                          </span>
                        </div>
                      </td>

                      {/* App Version & Unsynced Queue */}
                      <td className="py-3 px-4">
                        <div className="flex flex-col gap-0.5">
                          <span className="font-mono text-xs text-ink">
                            {device.app_version ? `v${device.app_version}` : "Version unknown"}
                          </span>
                          {device.unsynced_items_count > 0 ? (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-warn bg-warn-bg border border-warn-line px-1.5 py-0.2 rounded w-fit">
                              <Layers className="w-2.5 h-2.5" />
                              {device.unsynced_items_count} unsynced
                            </span>
                          ) : (
                            <span className="text-xs text-ok font-medium">
                              Fully synced
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1 flex-wrap">
                          {/* Rename Button */}
                          <button
                            type="button"
                            onClick={() => openRenameModal(device)}
                            className="p-1 text-ink-2 hover:text-ok hover:bg-surface-subtle rounded transition-colors"
                            title="Rename workstation or counter"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>

                          {/* Lock / Unlock Button */}
                          {device.status !== "Revoked" && (
                            <button
                              type="button"
                              onClick={() => handleToggleLock(device)}
                              disabled={activeActionId === device.id}
                              className={`p-1 rounded transition-colors ${
                                device.status === "Locked"
                                  ? "text-accent hover:bg-accent-soft"
                                  : "text-ink-2 hover:text-accent hover:bg-surface-subtle"
                              }`}
                              title={device.status === "Locked" ? "Unlock workstation" : "Lock workstation"}
                            >
                              {device.status === "Locked" ? (
                                <Unlock className="w-3.5 h-3.5" />
                              ) : (
                                <Lock className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}

                          {/* Force Logout Button */}
                          {device.status !== "Offline" && device.status !== "Revoked" && (
                            <button
                              type="button"
                              onClick={() => handleForceLogout(device.id, device.device_name || device.counter_name)}
                              disabled={activeActionId === device.id}
                              className="p-1 text-ink-2 hover:text-warn hover:bg-warn-bg rounded transition-colors disabled:opacity-50"
                              title="Force log out active session"
                            >
                              <PowerOff className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {/* Revoke Button */}
                          {device.status !== "Revoked" && (
                            <button
                              type="button"
                              onClick={() => handleRevokeDevice(device)}
                              disabled={activeActionId === device.id}
                              className="p-1 text-ink-2 hover:text-danger hover:bg-danger-bg rounded transition-colors disabled:opacity-50"
                              title="Revoke device permanently"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Rename Dialog Modal */}
      {renameDevice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 duration-150">
          <div className="bg-surface border border-line rounded-2xl p-5 shadow-2xl max-w-sm w-full space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-ink">Rename Workstation / Counter</h3>
              <p className="text-xs text-ink-2 mt-0.5">
                Update the display name for this device across all terminals and reports.
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-ink block mb-1">
                  Device Name
                </label>
                <input
                  type="text"
                  value={renameForm.device_name}
                  onChange={(e) => setRenameForm({ ...renameForm, device_name: e.target.value })}
                  placeholder="e.g. Main Cashier PC"
                  className="w-full text-xs bg-surface-subtle border border-line rounded-lg px-3 py-1.5 text-ink focus:outline-none focus:border-ok"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-ink block mb-1">
                  Counter Name (Given at Sign-in)
                </label>
                <input
                  type="text"
                  value={renameForm.counter_name}
                  onChange={(e) => setRenameForm({ ...renameForm, counter_name: e.target.value })}
                  placeholder="e.g. Counter 1"
                  className="w-full text-xs bg-surface-subtle border border-line rounded-lg px-3 py-1.5 text-ink focus:outline-none focus:border-ok"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRenameDevice(null)}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-line text-ink-2 hover:bg-surface-subtle"
              >
                Cancel
              </button>
              <button data-enter-primary
                type="button"
                onClick={handleSaveRename}
                className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-surface hover:bg-surface-hover text-ink shadow-xs border border-line"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
