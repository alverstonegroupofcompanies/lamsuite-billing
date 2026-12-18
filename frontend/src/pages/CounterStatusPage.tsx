import React, { useState } from "react";
import { Monitor, RefreshCw } from "lucide-react";
import { LoggedInDevicesTable } from "../components/devices/LoggedInDevicesTable";
import { CashShiftPanel } from "../components/devices/CashShiftPanel";

export const CounterStatusPage: React.FC = () => {
  const [deviceCounts, setDeviceCounts] = useState<{ active: number; total: number }>({
    active: 0,
    total: 0,
  });

  return (
    <div className="space-y-6">
      {/* Title & Stats */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-ink flex items-center gap-2">
            <Monitor className="w-5 h-5 text-ok" />
            <span>Counter Topology & Connected Workstations</span>
          </h2>
          <p className="text-xs text-ink-2 mt-0.5">
            Real-time backend connection status, signed-in cashiers, app versions, and synchronization health.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-line bg-surface text-xs text-ink-2">
            <span>Active Workstations:</span>
            <span className="font-semibold text-ok font-mono">
              {deviceCounts.active} / {deviceCounts.total}
            </span>
          </div>
        </div>
      </div>

      {/* Cash shift open/close and drawer count for the signed-in counter */}
      <CashShiftPanel />

      {/* Real-time backend connected devices table (Item 2) */}
      <LoggedInDevicesTable
        onDeviceCountChange={(active, total) => setDeviceCounts({ active, total })}
      />
    </div>
  );
};
