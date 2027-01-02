import React, { useState } from "react";
import { formatINR } from "./ui/format";
import { X, Upload, FileSpreadsheet, CheckCircle, AlertCircle, ArrowRight, Sparkles } from "lucide-react";
import {
  interStoreTransferService,
  type InterStoreTransferLine,
  type TransferRateBasis,
  type TransferGstTreatment,
} from "../lib/stock/interStoreTransferService";
import { useModalEscape } from "../lib/ui/modalEscapeManager";

interface CsvTransferImportModalProps {
  isOpen: boolean;
  rateBasis: TransferRateBasis;
  gstTreatment: TransferGstTreatment;
  onClose: () => void;
  onImportSuccess: (lines: InterStoreTransferLine[]) => void;
}

export const CsvTransferImportModal: React.FC<CsvTransferImportModalProps> = ({
  isOpen,
  rateBasis,
  gstTreatment,
  onClose,
  onImportSuccess,
}) => {
  useModalEscape(isOpen, onClose);

  const [pastedText, setPastedText] = useState("");
  const [parsedResult, setParsedResult] = useState<{
    validLines: InterStoreTransferLine[];
    invalidRows: Array<{ row: number; raw: string; error: string }>;
    summary: { totalRows: number; validCount: number; invalidCount: number };
  } | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  if (!isOpen) return null;

  const handleValidate = async () => {
    if (!pastedText.trim()) return;
    setIsProcessing(true);
    try {
      const result = await interStoreTransferService.importFromCsv(pastedText, rateBasis, gstTreatment);
      setParsedResult(result);
    } catch (err) {
      console.error(err);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (content) {
        setPastedText(content);
        interStoreTransferService.importFromCsv(content, rateBasis, gstTreatment).then(setParsedResult);
      }
    };
    reader.readAsText(file);
  };

  const handleApply = () => {
    if (parsedResult && parsedResult.validLines.length > 0) {
      onImportSuccess(parsedResult.validLines);
      onClose();
    }
  };

  const handleLoadSample = () => {
    const sample = `Barcode\tBatch\tQty
8901234567890\tDL-101\t5
8909876543210\tBN-55\t10
8901112223334\tP-99\t2.5`;
    setPastedText(sample);
    interStoreTransferService.importFromCsv(sample, rateBasis, gstTreatment).then(setParsedResult);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 select-none font-sans duration-100">
      <div className="w-full max-w-3xl rounded bg-surface shadow-dialog border border-line overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-6 py-4 bg-canvas">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded bg-accent-soft text-accent">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-ink">Bulk Import Transfer Lines</h3>
              <p className="text-xs text-ink-2">
                Upload CSV / Excel or paste table data (Barcode/Product, Batch, Transfer Quantity)
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-ink-2 hover:text-ink rounded hover:bg-surface transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <label className="cursor-pointer inline-flex items-center gap-2 px-3 py-1.5 bg-canvas hover:bg-surface-hover text-ink font-semibold text-xs rounded-lg border border-line transition-colors shadow-2xs">
                <Upload className="h-3.5 w-3.5 text-accent" />
                <span>Upload CSV / Excel File</span>
                <input type="file" accept=".csv,.tsv,.txt" onChange={handleFileUpload} className="hidden" />
              </label>
              <button
                type="button"
                onClick={handleLoadSample}
                className="text-xs font-semibold text-accent hover:text-accent underline inline-flex items-center gap-1"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Load Sample Template
              </button>
            </div>

            {parsedResult && (
              <div className="flex items-center gap-3 text-xs font-semibold">
                <span className="text-ok bg-ok-bg border border-ok-line px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                  <CheckCircle className="h-3.5 w-3.5 text-ok" />
                  {parsedResult.summary.validCount} Valid Lines
                </span>
                {parsedResult.summary.invalidCount > 0 && (
                  <span className="text-danger bg-danger-bg border border-danger-line px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                    <AlertCircle className="h-3.5 w-3.5 text-danger" />
                    {parsedResult.summary.invalidCount} Invalid Rows
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Paste Input Area */}
          <div>
            <textarea
              rows={5}
              value={pastedText}
              onChange={(e) => setPastedText(e.target.value)}
              placeholder={`Paste your tabular data here (tab or comma-separated)...\nExample:\n8901234567890\tDL-101\t5\n8909876543210\tBN-55\t10`}
              className="w-full rounded-xl border border-line p-3 font-mono text-xs text-ink focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <div className="flex justify-end mt-1.5">
              <button
                type="button"
                onClick={handleValidate}
                disabled={!pastedText.trim() || isProcessing}
                className="px-3.5 py-1.5 bg-surface hover:bg-surface-hover text-ink font-semibold text-xs rounded-lg transition-colors disabled:opacity-50 border border-line"
              >
                {isProcessing ? "Validating..." : "Validate & Preview Rows"}
              </button>
            </div>
          </div>

          {/* Validation Preview Tables */}
          {parsedResult && (
            <div className="space-y-3 pt-2">
              {/* Valid lines preview */}
              {parsedResult.validLines.length > 0 && (
                <div className="rounded-xl border border-ok-line bg-ok-bg p-3.5">
                  <h4 className="text-xs font-semibold text-ok mb-2 flex items-center gap-1.5">
                    <CheckCircle className="h-4 w-4 text-ok" />
                    Ready to Import ({parsedResult.validLines.length} lines)
                  </h4>
                  <div className="max-h-40 overflow-y-auto rounded-lg border border-ok-line bg-surface">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-ok-bg text-ok font-semibold border-b border-ok-line">
                        <tr>
                          <th className="p-2">#</th>
                          <th className="p-2">Product Name</th>
                          <th className="p-2">Batch</th>
                          <th className="p-2">Expiry</th>
                          <th className="p-2 text-right">Transfer Qty</th>
                          <th className="p-2 text-right">Rate (₹)</th>
                          <th className="p-2 text-right">Line Total (₹)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line-soft">
                        {parsedResult.validLines.map((line, idx) => (
                          <tr key={idx} className="hover:bg-surface-subtle">
                            <td className="p-2 text-ink-3 font-mono">{idx + 1}</td>
                            <td className="p-2 font-semibold text-ink">{line.product_name}</td>
                            <td className="p-2 font-mono text-ink-2">{line.batch_no}</td>
                            <td className="p-2 text-ink-3">{line.expiry_date}</td>
                            <td className="p-2 text-right font-semibold text-accent">
                              {line.transfer_packs > 0 ? `${line.transfer_packs} pk ` : ""}
                              {line.transfer_loose > 0 ? `${line.transfer_loose} ${line.loose_unit_name}` : ""}
                            </td>
                            <td className="p-2 text-right text-ink">{formatINR(line.unit_rate)}</td>
                            <td className="p-2 text-right font-semibold text-ink">{formatINR(line.total_amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Invalid rows feedback */}
              {parsedResult.invalidRows.length > 0 && (
                <div className="rounded-xl border border-danger-line bg-danger-bg p-3.5">
                  <h4 className="text-xs font-semibold text-danger mb-2 flex items-center gap-1.5">
                    <AlertCircle className="h-4 w-4 text-danger" />
                    Invalid Rows ({parsedResult.invalidRows.length}) - will be skipped
                  </h4>
                  <div className="max-h-32 overflow-y-auto rounded-lg border border-danger-line bg-surface">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-danger-bg text-danger font-semibold border-b border-danger-line">
                        <tr>
                          <th className="p-2 w-12">Row</th>
                          <th className="p-2">Raw Content</th>
                          <th className="p-2">Validation Error</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-danger-line">
                        {parsedResult.invalidRows.map((err, idx) => (
                          <tr key={idx} className="hover:bg-danger-bg">
                            <td className="p-2 font-mono font-semibold text-danger">{err.row}</td>
                            <td className="p-2 font-mono text-ink-2">{err.raw}</td>
                            <td className="p-2 font-semibold text-danger">{err.error}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="border-t border-line bg-canvas px-6 py-3.5 flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-line bg-surface px-4 py-2 text-xs font-semibold text-ink-2 hover:text-ink transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button data-enter-primary
            type="button"
            onClick={handleApply}
            disabled={!parsedResult || parsedResult.validLines.length === 0}
            className="rounded bg-accent hover:opacity-90 px-5 py-2 text-xs font-semibold text-accent-ink shadow-xs transition-colors disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer"
          >
            <span>Import {parsedResult?.validLines.length || 0} Lines to Transfer</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
