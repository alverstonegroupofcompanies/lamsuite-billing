import React, { useState, useEffect } from "react";
import {
  X,
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ArrowLeft,
  Download,
  Sparkles,
  Settings,
  Layers,
  Save,
  Check,
  RotateCcw,
  FolderOpen,
  Loader2,
} from "lucide-react";
import { entityRegistry } from "../registry/entityRegistry";
import type {
  EntityDefinition,
  ColumnMapping,
  ImportPreviewRow,
  ImportDryRunSummary,
  RowAction,
} from "../registry/types";
import { universalDataParser, type ParseResult } from "../engine/parser";
import { columnMapper, BUILTIN_SOURCE_PRESETS } from "../engine/columnMapper";
import { dataValidator } from "../engine/validator";
import { BULK_IMPORT_REFUSAL } from "../engine/transactionalImporter";
import { templateGenerator } from "../engine/templateGenerator";
import { EditablePreviewGrid } from "./EditablePreviewGrid";
// T3.9: online-only data exchange (no local DB)
import { useModalEscape } from "../../ui/modalEscapeManager";

interface ImportWizardModalProps {
  isOpen: boolean;
  initialEntityId?: string;
  onClose: () => void;
}

type WizardStep = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const ImportWizardModal: React.FC<ImportWizardModalProps> = ({
  isOpen,
  initialEntityId = "items",
  onClose,
}) => {
  useModalEscape(isOpen, onClose);

  // Wizard state
  const [currentStep, setCurrentStep] = useState<WizardStep>(1);
  const [selectedEntityId, setSelectedEntityId] = useState<string>(initialEntityId);
  const [entitySearch, setEntitySearch] = useState("");

  // File & parsing state
  const [fileName, setFileName] = useState("import.csv");
  const [pastedText, setPastedText] = useState("");
  const [parseResult, setParseResult] = useState<ParseResult | null>(null);
  const [selectedSheetIndex, setSelectedSheetIndex] = useState(0);

  // Column mapping state
  const [columnMappings, setColumnMappings] = useState<ColumnMapping[]>([]);
  const [selectedPreset, setSelectedPreset] = useState<string>("lamsuite_standard");

  // Preview & Validation state
  const [previewRows, setPreviewRows] = useState<ImportPreviewRow[]>([]);
  const [dryRunSummary, setDryRunSummary] = useState<ImportDryRunSummary | null>(null);
  const [actionPolicy, setActionPolicy] = useState<
    "create_missing_masters" | "skip_duplicates" | "update_existing" | "merge_existing"
  >("create_missing_masters");

  // Progress & Execution state
  const [isProcessing, setIsProcessing] = useState(false);
  const [downloadingFormat, setDownloadingFormat] = useState<"csv" | "excel" | null>(null);
  const [templateNotification, setTemplateNotification] = useState<{
    message: string;
    type: "success" | "error";
  } | null>(null);

  const entityDef: EntityDefinition =
    entityRegistry.get(selectedEntityId) || entityRegistry.get("items")!;

  // Keyboard shortcut Ctrl+Enter to proceed
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        if (currentStep < 7 && !isProcessing) {
          handleNextStep();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  if (!isOpen) return null;

  // STEP 2: File Upload / Text handler
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (content) {
        processUploadedContent(content, file.name);
      }
    };
    reader.readAsText(file);
  };

  const processUploadedContent = (text: string, name: string) => {
    setPastedText(text);
    const parsed = universalDataParser.parseText(text, name);
    setParseResult(parsed);
    setSelectedSheetIndex(0);

    // Initial column mapping suggestion
    const activeSheet = parsed.sheets[0];
    if (activeSheet) {
      const mappings = columnMapper.suggestMapping(activeSheet.headers, entityDef, selectedPreset);
      setColumnMappings(mappings);
    }

    if (parsed.sheets.length > 1) {
      setCurrentStep(3); // Sheet picker
    } else {
      setCurrentStep(4); // Column mapping
    }
  };

  const handleApplyPreset = (presetId: string) => {
    setSelectedPreset(presetId);
    if (parseResult) {
      const activeSheet = parseResult.sheets[selectedSheetIndex];
      if (activeSheet) {
        const mappings = columnMapper.suggestMapping(activeSheet.headers, entityDef, presetId);
        setColumnMappings(mappings);
      }
    }
  };

  const handleUpdateMapping = (sourceCol: string, targetField: string | null) => {
    setColumnMappings((prev) =>
      prev.map((m) =>
        m.sourceColumn === sourceCol
          ? { ...m, targetField, isAutoMatched: false, confidence: 1.0 }
          : m
      )
    );
  };

  // STEP 4 -> 5: Build preview data and validate
  const preparePreviewAndValidate = async () => {
    if (!parseResult) return;
    const activeSheet = parseResult.sheets[selectedSheetIndex];
    if (!activeSheet) return;

    setIsProcessing(true);
    try {
      // 1. Map columns into entity fields
      const mappingDict: Record<string, string> = {};
      columnMappings.forEach((m) => {
        if (m.targetField) mappingDict[m.sourceColumn] = m.targetField;
      });

      const mappedRows = activeSheet.rows.map((row) => {
        const entityRow: Record<string, any> = {};
        for (const [srcCol, targetField] of Object.entries(mappingDict)) {
          entityRow[targetField] = row[srcCol];
        }
        return entityRow;
      });

      // 2. Load context (existing records & foreign keys from server)
      const existing = entityDef.exportQuery ? await entityDef.exportQuery() : [];
      const foreignKeysCache: Record<string, any[]> = {};
      if (entityDef.foreignKeys) {
        for (const fk of entityDef.foreignKeys) {
          const targetDef = entityRegistry.get(fk.targetEntityId);
          if (targetDef) {
            foreignKeysCache[fk.targetEntityId] = targetDef.exportQuery
              ? await targetDef.exportQuery()
              : [];
          }
        }
      }

      // 3. Perform Dry Run
      const { previewRows: pRows, summary } = dataValidator.performDryRun(
        mappedRows,
        entityDef,
        { existingRecords: existing, foreignKeysCache },
        actionPolicy
      );

      setPreviewRows(pRows);
      setDryRunSummary(summary);
      setCurrentStep(5);
    } catch (err: any) {
      alert(`Dry run validation failed: ${err?.message || err}`);
    } finally {
      setIsProcessing(false);
    }
  };

  // In-grid row editing
  const handleUpdateRowData = (rowNumber: number, field: string, newValue: any) => {
    setPreviewRows((prev) =>
      prev.map((r) => {
        if (r.rowNumber === rowNumber) {
          return {
            ...r,
            data: { ...r.data, [field]: newValue },
          };
        }
        return r;
      })
    );
  };

  const handleUpdateRowAction = (rowNumber: number, action: RowAction) => {
    setPreviewRows((prev) =>
      prev.map((r) => (r.rowNumber === rowNumber ? { ...r, action } : r))
    );
  };

  const handleModalClose = () => onClose();

  const handleDownloadTemplate = async (format: "csv" | "excel") => {
    setDownloadingFormat(format);
    try {
      const isCsv = format === "csv";
      const content = isCsv
        ? templateGenerator.generateCsvTemplate(entityDef, true)
        : templateGenerator.generateExcelXmlTemplate(entityDef, true);
      const mime = isCsv ? "text/csv;charset=utf-8;" : "application/vnd.ms-excel";
      const fileName = `${entityDef.id}_template.${isCsv ? "csv" : "xlsx"}`;

      const res = await templateGenerator.downloadTemplate(fileName, content, format, mime);
      if (res.success) {
        setTemplateNotification({
          message: res.filePath
            ? `Template saved: ${res.filePath}`
            : `Template downloaded successfully (${fileName})`,
          type: "success",
        });
        setTimeout(() => setTemplateNotification(null), 4500);
      } else if (res.error) {
        setTemplateNotification({
          message: `Download failed: ${res.error}`,
          type: "error",
        });
        setTimeout(() => setTemplateNotification(null), 4500);
      }
    } catch (err: any) {
      setTemplateNotification({
        message: `Download failed: ${err?.message || err}`,
        type: "error",
      });
      setTimeout(() => setTemplateNotification(null), 4500);
    } finally {
      setDownloadingFormat(null);
    }
  };

  const handleDownloadErrorSpreadsheet = async () => {
    try {
      const errorRows = previewRows.filter((r) => r.errors.length > 0 || r.action === "error");
      const csv = templateGenerator.generateErrorCsv(errorRows);
      const errName = `Errors_${fileName || entityDef.id}.csv`;
      const res = await templateGenerator.downloadTemplate(errName, csv, "csv");
      if (res.success) {
        setTemplateNotification({
          message: res.filePath
            ? `Error report saved: ${res.filePath}`
            : `Downloaded ${errName}`,
          type: "success",
        });
        setTimeout(() => setTemplateNotification(null), 4500);
      }
    } catch (err: any) {
      setTemplateNotification({
        message: `Export failed: ${err?.message || err}`,
        type: "error",
      });
      setTimeout(() => setTemplateNotification(null), 4500);
    }
  };

  const handleNextStep = () => {
    if (currentStep === 1) setCurrentStep(2);
    else if (currentStep === 2) {
      if (!pastedText.trim()) {
        alert("Please select a file or paste spreadsheet data.");
        return;
      }
      processUploadedContent(pastedText, fileName);
    } else if (currentStep === 3) setCurrentStep(4);
    else if (currentStep === 4) preparePreviewAndValidate();
    else if (currentStep === 5) setCurrentStep(6);
    else if (currentStep === 6) setCurrentStep(7);
  };

  const handlePrevStep = () => {
    if (currentStep > 1) setCurrentStep((prev) => (prev - 1) as WizardStep);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 select-none">
      <div className="w-full max-w-5xl rounded-2xl bg-surface shadow-2xl border border-line overflow-hidden flex flex-col max-h-[92vh]">
        {/* Wizard Header */}
        <div className="flex items-center justify-between border-b border-line px-6 py-3.5">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-accent text-accent-ink shadow-xs">
              <Upload className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-ink">Import Wizard: {entityDef.label}</h3>
                <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-accent-soft text-accent">
                  Step {currentStep} of 7
                </span>
              </div>
              <p className="text-xs text-ink-3 font-medium">
                Reads a spreadsheet, maps its columns and reports what it found — the store server files the rows
              </p>
            </div>
          </div>
          <button
            onClick={handleModalClose}
            className="p-1.5 text-ink-3 hover:text-ink-2 rounded-lg hover:bg-surface-hover transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Step Progress Pills */}
        <div className="px-6 py-2 bg-canvas border-b border-line flex items-center justify-between text-xs font-semibold text-ink-3 overflow-x-auto">
          {[
            { s: 1, label: "1. Type" },
            { s: 2, label: "2. Upload" },
            { s: 3, label: "3. Sheet" },
            { s: 4, label: "4. Map" },
            { s: 5, label: "5. Preview" },
            { s: 6, label: "6. Dry Run" },
            { s: 7, label: "7. Policy" },
          ].map((item) => (
            <div
              key={item.s}
              className={`flex items-center gap-1.5 whitespace-nowrap px-2 py-0.5 rounded ${
                currentStep === item.s
                  ? "bg-accent text-accent-ink font-semibold"
                  : currentStep > item.s
                  ? "text-accent font-semibold"
                  : "text-ink-3"
              }`}
            >
              <span>{item.label}</span>
            </div>
          ))}
        </div>

        {/* Template Notification Toast */}
        {templateNotification && (
          <div
            className={`mx-6 mt-3 flex items-center justify-between rounded-xl px-4 py-2.5 text-xs font-semibold shadow-xs transition-colors ${
              templateNotification.type === "success"
                ? "bg-ok-bg text-ok border border-ok-line"
                : "bg-danger-bg text-danger border border-danger-line"
            }`}
          >
            <div className="flex items-center gap-2">
              {templateNotification.type === "success" ? (
                <CheckCircle2 className="h-4 w-4 text-ok shrink-0" />
              ) : (
                <AlertCircle className="h-4 w-4 text-danger shrink-0" />
              )}
              <span>{templateNotification.message}</span>
            </div>
            <button
              onClick={() => setTemplateNotification(null)}
              className="p-1 text-ink-3 hover:text-ink-2 rounded cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Wizard Main Content Body */}
        <div className="flex-1 overflow-auto p-6">
          {/* STEP 1: Choose Entity Type & Download Templates */}
          {currentStep === 1 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-semibold text-ink">Select Data Type to Import</h4>
                  <p className="text-xs text-ink-3">
                    Choose which catalog master, party directory, or transaction type to import.
                  </p>
                </div>
                {/* Download Templates Button */}
                <div className="flex gap-2">
                  <button
                    onClick={() => handleDownloadTemplate("csv")}
                    disabled={downloadingFormat !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-line bg-surface hover:bg-surface-subtle text-ink text-xs font-semibold shadow-2xs cursor-pointer disabled:opacity-60"
                  >
                    {downloadingFormat === "csv" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                    ) : (
                      <Download className="h-3.5 w-3.5 text-accent" />
                    )}
                    <span>Download CSV Template</span>
                  </button>
                  <button
                    onClick={() => handleDownloadTemplate("excel")}
                    disabled={downloadingFormat !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-ok-line bg-ok-bg hover:bg-ok-bg text-ok text-xs font-semibold shadow-2xs cursor-pointer disabled:opacity-60"
                  >
                    {downloadingFormat === "excel" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-ok" />
                    ) : (
                      <FileSpreadsheet className="h-3.5 w-3.5 text-ok" />
                    )}
                    <span>Download Excel Template</span>
                  </button>
                </div>
              </div>

              {/* Grid of 20 Entity Types */}
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 max-h-[380px] overflow-auto p-1">
                {entityRegistry.getImportable().map((def) => {
                  const isSelected = selectedEntityId === def.id;
                  return (
                    <div
                      key={def.id}
                      onClick={() => setSelectedEntityId(def.id)}
                      className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                        isSelected
                          ? "border-accent bg-accent-soft shadow-sm ring-2 ring-accent"
                          : "border-line bg-surface hover:border-line hover:bg-surface-subtle"
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-xs font-semibold text-ink">{def.label}</span>
                        {isSelected && <Check className="h-4 w-4 text-accent" />}
                      </div>
                      <p className="text-xs text-ink-3 line-clamp-2 leading-relaxed">
                        {def.description}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 2: Upload File or Paste Spreadsheet Data */}
          {currentStep === 2 && (
            <div className="space-y-4">
              <div>
                <h4 className="text-sm font-semibold text-ink">Upload Excel or CSV File</h4>
                <p className="text-xs text-ink-3">
                  Select a `.xlsx`, `.csv`, or `.tsv` file, or paste tabular spreadsheet rows directly.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Drag and drop upload box */}
                <label className="border-2 border-dashed border-line hover:border-accent rounded-2xl p-8 flex flex-col items-center justify-center cursor-pointer bg-surface-subtle hover:bg-accent-soft transition-colors text-center">
                  <FileSpreadsheet className="h-10 w-10 text-accent mb-2" />
                  <span className="text-xs font-semibold text-ink">Click to browse or drag file here</span>
                  <span className="text-xs text-ink-3 mt-1">Supports Excel (.xlsx, XML) and CSV (.csv, .tsv)</span>
                  <input
                    type="file"
                    accept=".csv,.xlsx,.xls,.tsv,.xml,.txt"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>

                {/* Paste Textarea */}
                <div className="flex flex-col">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-semibold text-ink">Or Paste Tabular Text:</span>
                    <button
                      onClick={() => {
                        const sample = templateGenerator.generateCsvTemplate(entityDef, true);
                        setPastedText(sample);
                        processUploadedContent(sample, "sample.csv");
                      }}
                      className="text-xs text-accent font-semibold hover:underline flex items-center gap-1"
                    >
                      <Sparkles className="h-3 w-3" />
                      <span>Load Sample Rows</span>
                    </button>
                  </div>
                  <textarea
                    rows={8}
                    value={pastedText}
                    onChange={(e) => setPastedText(e.target.value)}
                    placeholder="Paste CSV, TSV, or Excel copy-paste text here..."
                    className="w-full flex-1 rounded-xl border border-line p-3 font-mono text-xs focus:border-accent focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: Multi-Sheet Picker */}
          {currentStep === 3 && parseResult && (
            <div className="space-y-4">
              <div>
                <h4 className="text-sm font-semibold text-ink">Select Worksheet</h4>
                <p className="text-xs text-ink-3">
                  The uploaded file contains multiple sheets. Choose which sheet to import.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {parseResult.sheets.map((sh, idx) => (
                  <div
                    key={sh.sheetName}
                    onClick={() => {
                      setSelectedSheetIndex(idx);
                      const mappings = columnMapper.suggestMapping(sh.headers, entityDef, selectedPreset);
                      setColumnMappings(mappings);
                    }}
                    className={`p-4 rounded-xl border cursor-pointer text-left transition-colors ${
                      selectedSheetIndex === idx
                        ? "border-accent bg-accent-soft ring-2 ring-accent"
                        : "border-line bg-surface hover:bg-surface-subtle"
                    }`}
                  >
                    <div className="text-xs font-semibold text-ink mb-1">{sh.sheetName}</div>
                    <div className="text-xs text-ink-3">
                      {sh.totalRows} rows · {sh.headers.length} columns
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* STEP 4: Column Mapping with Presets */}
          {currentStep === 4 && parseResult && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-semibold text-ink">Map File Columns to Product Fields</h4>
                  <p className="text-xs text-ink-3">
                    Verify and map spreadsheet headers. Use presets for Marg ERP, Busy, or Tally.
                  </p>
                </div>

                {/* Preset Selector */}
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-ink-2">Source Preset:</span>
                  <select
                    value={selectedPreset}
                    onChange={(e) => handleApplyPreset(e.target.value)}
                    className="text-xs font-semibold rounded-lg border border-line p-1.5 bg-surface text-ink focus:border-accent"
                  >
                    {BUILTIN_SOURCE_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Mapping Table */}
              <div className="border border-line rounded-xl overflow-hidden shadow-xs max-h-[380px] overflow-auto">
                <table className="app-sheet w-full text-left text-xs border-collapse">
                  <thead className="bg-surface-subtle border-b border-line font-semibold text-ink sticky top-0">
                    <tr>
                      <th className="px-4 py-2.5">Spreadsheet Column (Source)</th>
                      <th className="px-4 py-2.5">Mapping Status</th>
                      <th className="px-4 py-2.5">Destination Field ({entityDef.label})</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-soft">
                    {columnMappings.map((m) => (
                      <tr key={m.sourceColumn} className="hover:bg-surface-subtle">
                        <td className="px-4 py-2.5 font-semibold text-ink">{m.sourceColumn}</td>
                        <td className="px-4 py-2.5">
                          {m.targetField ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-ok-bg text-ok">
                              Matched ({Math.round(m.confidence * 100)}%)
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-canvas text-ink-3">
                              Ignore Column
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5">
                          <select
                            value={m.targetField || ""}
                            onChange={(e) => handleUpdateMapping(m.sourceColumn, e.target.value || null)}
                            className="w-full rounded-lg border border-line p-1.5 text-xs text-ink bg-surface font-medium focus:border-accent"
                          >
                            <option value="">-- Ignore (Do Not Import) --</option>
                            {Object.values(entityDef.fields).map((f) => (
                              <option key={f.key} value={f.key}>
                                {f.label} {f.required ? "*" : ""}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* STEP 5: Interactive Editable Grid */}
          {currentStep === 5 && (
            <div className="space-y-3 flex flex-col h-full">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-semibold text-ink">Interactive Preview & Grid Editing</h4>
                  <p className="text-xs text-ink-3">
                    Review parsed records. Invalid cells are highlighted in red. Click any cell to fix in-place.
                  </p>
                </div>
                {previewRows.some((r) => r.errors.length > 0) && (
                  <button
                    onClick={handleDownloadErrorSpreadsheet}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-danger-line bg-danger-bg hover:bg-danger-bg text-danger text-xs font-semibold"
                  >
                    <Download className="h-3.5 w-3.5 text-danger" />
                    <span>Download Error File</span>
                  </button>
                )}
              </div>

              <EditablePreviewGrid
                rows={previewRows}
                entityDef={entityDef}
                onUpdateRowData={handleUpdateRowData}
                onUpdateRowAction={handleUpdateRowAction}
              />
            </div>
          )}

          {/* STEP 6: Dry Run Summary */}
          {currentStep === 6 && dryRunSummary && (
            <div className="space-y-4">
              <div>
                <h4 className="text-sm font-semibold text-ink">Dry Run Validation Results</h4>
                <p className="text-xs text-ink-3">
                  Pre-computation of exactly what will be created, updated, or skipped before writing to database.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-4 rounded-xl border border-ok-line bg-ok-bg">
                  <div className="text-xs font-semibold text-ok uppercase">To Create</div>
                  <div className="text-lg font-semibold text-ok mt-1">
                    {dryRunSummary.toCreateCount}
                  </div>
                  <div className="text-xs text-ok">Brand new records</div>
                </div>

                <div className="p-4 rounded-xl border border-accent bg-accent-soft">
                  <div className="text-xs font-semibold text-accent uppercase">To Update</div>
                  <div className="text-lg font-semibold text-accent mt-1">
                    {dryRunSummary.toUpdateCount}
                  </div>
                  <div className="text-xs text-accent">Matching existing keys</div>
                </div>

                <div className="p-4 rounded-xl border border-line bg-surface-subtle">
                  <div className="text-xs font-semibold text-ink-2 uppercase">To Skip</div>
                  <div className="text-lg font-semibold text-ink mt-1">
                    {dryRunSummary.toSkipCount}
                  </div>
                  <div className="text-xs text-ink-3">Ignored rows</div>
                </div>

                <div className="p-4 rounded-xl border border-danger-line bg-danger-bg">
                  <div className="text-xs font-semibold text-danger uppercase">Errors</div>
                  <div className="text-lg font-semibold text-danger mt-1">
                    {dryRunSummary.errorRowsCount}
                  </div>
                  <div className="text-xs text-danger">Must be fixed or skipped</div>
                </div>
              </div>

              {/* Missing Masters Notice */}
              {dryRunSummary.missingMasters.length > 0 && (
                <div className="p-4 rounded-xl border border-warn-line bg-warn-bg">
                  <div className="flex items-center gap-2 text-warn font-semibold text-xs mb-1">
                    <AlertTriangle className="h-4 w-4 text-warn" />
                    <span>Referenced Masters Not Found</span>
                  </div>
                  <p className="text-xs text-warn mb-2">
                    The following groups, brands or units were not found in local registries:
                  </p>
                  <div className="space-y-1">
                    {dryRunSummary.missingMasters.map((mm) => (
                      <div key={mm.entityId} className="text-xs text-warn">
                        <span className="font-semibold capitalize">{mm.entityId}:</span>{" "}
                        {mm.values.join(", ")}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* STEP 7: Action policy for the server-side batch */}
          {currentStep === 7 && (
            <div className="space-y-4">
              <div>
                <h4 className="text-sm font-semibold text-ink">Conflict Resolution & Action Policy</h4>
                <p className="text-xs text-ink-3">
                  Choose how existing duplicate items and missing master records should be resolved.
                </p>
              </div>

              <div className="rounded-xl border border-warn-line bg-warn-bg p-4">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="h-4 w-4 text-warn shrink-0 mt-0.5" />
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-warn">
                      This till reviews the file — the store server runs the import.
                    </div>
                    <p className="text-xs text-warn leading-relaxed">
                      {BULK_IMPORT_REFUSAL} Pick the policy above, note what the dry run found, and repeat the import
                      there with this same file.
                    </p>
                    {dryRunSummary && dryRunSummary.missingMasters.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {dryRunSummary.missingMasters.map((mm) => (
                          <span
                            key={mm.entityId}
                            className="px-2 py-0.5 rounded bg-surface border border-warn-line text-warn font-semibold text-xs"
                          >
                            Needs {mm.entityId}: {mm.values.join(", ")}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <label
                  className={`flex items-start gap-3 p-4 rounded-xl border cursor-pointer transition-colors ${
                    actionPolicy === "create_missing_masters"
                      ? "border-accent bg-accent-soft"
                      : "border-line bg-surface hover:bg-surface-subtle"
                  }`}
                >
                  <input
                    type="radio"
                    name="policy"
                    checked={actionPolicy === "create_missing_masters"}
                    onChange={() => setActionPolicy("create_missing_masters")}
                    className="mt-1"
                  />
                  <div>
                    <div className="text-xs font-semibold text-ink">
                      Auto-create Missing Masters & Update Existing Records (Recommended)
                    </div>
                    <div className="text-xs text-ink-3 mt-0.5">
                      Automatically creates new categories, brands, or units if they do not exist, and updates prices/stock for existing barcodes.
                    </div>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-3 p-4 rounded-xl border cursor-pointer transition-colors ${
                    actionPolicy === "skip_duplicates"
                      ? "border-accent bg-accent-soft"
                      : "border-line bg-surface hover:bg-surface-subtle"
                  }`}
                >
                  <input
                    type="radio"
                    name="policy"
                    checked={actionPolicy === "skip_duplicates"}
                    onChange={() => setActionPolicy("skip_duplicates")}
                    className="mt-1"
                  />
                  <div>
                    <div className="text-xs font-semibold text-ink">Skip Existing Records (Insert New Only)</div>
                    <div className="text-xs text-ink-3 mt-0.5">
                      Never modifies existing items or parties. Only inserts records with unseen barcodes or phone numbers.
                    </div>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-3 p-4 rounded-xl border cursor-pointer transition-colors ${
                    actionPolicy === "update_existing"
                      ? "border-accent bg-accent-soft"
                      : "border-line bg-surface hover:bg-surface-subtle"
                  }`}
                >
                  <input
                    type="radio"
                    name="policy"
                    checked={actionPolicy === "update_existing"}
                    onChange={() => setActionPolicy("update_existing")}
                    className="mt-1"
                  />
                  <div>
                    <div className="text-xs font-semibold text-ink">Overwrite & Replace Existing Records</div>
                    <div className="text-xs text-ink-3 mt-0.5">
                      Completely replaces existing catalog prices, MRPs, and metadata with the spreadsheet contents.
                    </div>
                  </div>
                </label>
              </div>
            </div>
          )}

        </div>

        {/* Wizard Footer Controls */}
        <div className="border-t border-line bg-surface-subtle px-6 py-3 flex justify-between items-center">
          <div>
            {currentStep > 1 && currentStep < 8 && !isProcessing && (
              <button
                onClick={handlePrevStep}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-3.5 py-1.5 text-xs font-semibold text-ink hover:bg-canvas"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back</span>
              </button>
            )}
          </div>

          <div className="flex gap-2">
            <button
              onClick={handleModalClose}
              className="rounded-lg border border-line bg-surface px-4 py-1.5 text-xs font-semibold text-ink hover:bg-canvas"
            >
              Cancel
            </button>

            {currentStep < 7 && (
              <button
                onClick={handleNextStep}
                disabled={isProcessing}
                className="inline-flex items-center gap-1 rounded-lg bg-accent px-5 py-1.5 text-xs font-semibold text-accent-ink shadow-sm hover:bg-accent-hover disabled:opacity-50"
              >
                <span>Continue</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}

            {currentStep === 7 && (
              <button
                onClick={handleModalClose}
                className="inline-flex items-center gap-1.5 rounded-lg bg-surface px-5 py-1.5 text-xs font-semibold text-ink shadow-sm hover:bg-surface-hover border border-line"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Finish Review</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
