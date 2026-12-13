import { useEffect, useState } from "react";
import { printerManagerService, type PrinterProfileConfig } from "../lib/printing/printerManagerService";
import { clampTearOffMm, MAX_TEAR_OFF_MM } from "../lib/printing/thermalRaster";

/** How much paper a thermal printer feeds after a receipt. Saved per printer. */
export function TearOffLengthInput({
  value,
  disabled,
  onChange,
}: {
  value: number | undefined;
  disabled?: boolean;
  onChange: (mm: number) => void;
}) {
  return (
    <label className="block">
      <span className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
        Tear-off length (mm)
      </span>
      <input
        type="number"
        min={0}
        max={MAX_TEAR_OFF_MM}
        step={1}
        disabled={disabled}
        value={clampTearOffMm(value)}
        onChange={(e) => onChange(clampTearOffMm(e.target.value === "" ? 0 : e.target.value))}
        className="w-24 text-xs bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded p-1.5 text-slate-800 dark:text-slate-100"
      />
      <span className="block text-[10px] text-slate-500 dark:text-slate-400 mt-1">
        Extra paper fed after the last line, before the cut or tear (0–{MAX_TEAR_OFF_MM}).
      </span>
    </label>
  );
}

export function PrinterTearOffSetting({ printerName }: { printerName: string }) {
  const [profile, setProfile] = useState<PrinterProfileConfig | null>(null);

  useEffect(() => {
    let live = true;
    setProfile(null);
    printerManagerService.getProfileForPrinter(printerName).then((p) => {
      if (live) setProfile(p);
    });
    return () => {
      live = false;
    };
  }, [printerName]);

  return (
    <TearOffLengthInput
      value={profile?.thermalTearOffMm}
      disabled={!profile}
      onChange={(mm) => {
        if (!profile) return;
        const updated = { ...profile, thermalTearOffMm: mm };
        setProfile(updated);
        printerManagerService.saveProfile(updated);
      }}
    />
  );
}
