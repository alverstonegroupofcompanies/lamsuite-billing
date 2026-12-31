import React, { useState, useEffect, useRef, useMemo } from "react";
import { storeToday } from "../lib/dateTimeUtils";
import {
  Printer,
  FileDown,
  Share2,
  X,
  ZoomIn,
  ZoomOut,
  RotateCw,
  Settings2,
  Copy,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Smartphone,
  Mail,
  FileText,
  Sliders,
  Check,
  Tag,
  Zap,
  Maximize2,
  Minimize2,
  Table,
  ArrowUp,
  ArrowDown,
  Save,
  Plus,
  Trash2,
} from "lucide-react";
import {
  printingEngine,
  PrintRenderOptions,
  InvoicePrintData,
  CreditNotePrintData,
  DebitNotePrintData,
  generateWhatsAppShareUrl,
  generateEmailShareUrl,
  PrintColumnConfig,
  resolvePrintColumns,
  AVAILABLE_PRINT_COLUMNS,
} from "../lib/printing/printingEngine";
import { buildThermalPrintJob, clampTearOffMm } from "../lib/printing/thermalRaster";
import { TearOffLengthInput } from "./TearOffLengthInput";
import { whatsappService } from "../lib/integrations/whatsappService";
import { WhatsAppDispatchDialog } from "./WhatsAppDispatchDialog";
import {
  printerManagerService,
  SystemPrinterInfo,
  PrinterProfileConfig,
  PaperSize,
  PrintJobRecord,
  isDotMatrixPaper,
  getDotMatrixColumns,
  deriveDotMatrixColumns,
  getPaperWidthFromSize,
  getPaperWidthInches,
  getPrinterCarriageColumns,
  getPrinterMaxCarriageWidthInches,
  isPaperWiderThanPrinter,
  calculateHorizontalCenteringOffset,
} from "../lib/printing/printerManagerService";
import { isTauri } from "../lib/ipc/ipcBridge";
import { dotMatrixRenderer, DotMatrixOptions } from "../lib/printing/dotMatrixRenderer";
import { companySettingsService } from "../lib/settings/companySettingsService";
import { isClinicalSupported } from "../lib/settings/storeTypePresets";
import { useModalEscape } from "../lib/ui/modalEscapeManager";

export interface PrintPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  docType?:
    | "tax_invoice"
    | "invoice"
    | "bill"
    | "sales_return"
    | "credit_note"
    | "customer_debit_note"
    | "purchase_return"
    | "debit_note"
    | "purchase"
    | "purchase_bill"
    | "barcode"
    | "report";
  title?: string;
  data: any;
  initialFormat?: "a4" | "a5" | "half_a4" | "thermal_80mm" | "thermal_58mm" | "dot_matrix_6in" | "dot_matrix_80col" | "dot_matrix_120col" | "dot_matrix_132col" | "barcode_label";
  onAfterPrint?: (result: { success: boolean; mode: string }) => void;
  customerPhone?: string;
  customerEmail?: string;
  defaultFullscreen?: boolean;
}

export const PrintPreviewModal: React.FC<PrintPreviewModalProps> = ({
  isOpen,
  onClose,
  docType = "tax_invoice",
  title = "Print Preview",
  data,
  initialFormat,
  onAfterPrint,
  customerPhone,
  customerEmail,
  defaultFullscreen,
}) => {
  const settings = companySettingsService.getSettings();

  // Fullscreen State (defaults to true for immersive full-screen view)
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => {
    if (defaultFullscreen !== undefined) return defaultFullscreen;
    try {
      return localStorage.getItem("print_preview_fullscreen") !== "false";
    } catch {
      return true;
    }
  });

  const toggleFullscreen = () => {
    setIsFullscreen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("print_preview_fullscreen", String(next));
      } catch {}
      return next;
    });
  };

  const activeStoreType = data?.store_type || settings?.store_type;
  const isPharmacy = isClinicalSupported(activeStoreType);

  // Tab State
  const [activeTab, setActiveTab] = useState<"device" | "layout" | "fields" | "share">("device");

  // Columns & Fields Customization State
  const [customColumns, setCustomColumns] = useState<PrintColumnConfig[]>(() => {
    return resolvePrintColumns(undefined, isPharmacy);
  });
  const [customPaperWidth, setCustomPaperWidth] = useState<number>(10.0);
  const [customLinesPerPage, setCustomLinesPerPage] = useState<number>(66);
  const [namedTemplateTitle, setNamedTemplateTitle] = useState<string>("");
  const [savedTemplates, setSavedTemplates] = useState<{ id: string; name: string; columns: PrintColumnConfig[] }[]>(() => {
    try {
      const raw = localStorage.getItem("lamsuite_named_print_templates");
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  // Printer Management State
  const [systemPrinters, setSystemPrinters] = useState<SystemPrinterInfo[]>([]);
  const [selectedPrinterName, setSelectedPrinterName] = useState<string>("");
  const [isRefreshingPrinters, setIsRefreshingPrinters] = useState<boolean>(false);
  const [printerProfile, setPrinterProfile] = useState<PrinterProfileConfig | null>(null);
  const [isTestingPrinter, setIsTestingPrinter] = useState<boolean>(false);
  const [lastPrintJob, setLastPrintJob] = useState<PrintJobRecord | null>(null);
  const [isWhatsAppDialogOpen, setIsWhatsAppDialogOpen] = useState<boolean>(false);

  // Print Format & Layout State
  const [paperSize, setPaperSize] = useState<PaperSize>(initialFormat || (settings.printing.paperSize as PaperSize) || "a4");
  const [copies, setCopies] = useState<number>(settings.printing.copies || 1);
  const [orientation, setOrientation] = useState<"portrait" | "landscape">("portrait");
  const [copyMarker, setCopyMarker] = useState<string>(settings.printing.defaultCopyMarker || "Original for Recipient");
  const [currencySymbolFormat, setCurrencySymbolFormat] = useState<"rupee_symbol" | "rs_text">("rupee_symbol");
  const [isDuplicate, setIsDuplicate] = useState<boolean>(false);
  const [silentPrint, setSilentPrint] = useState<boolean>(false);
  const [useSystemDialog, setUseSystemDialog] = useState<boolean>(false);

  // Customization Toggles
  const [showHsnSummary, setShowHsnSummary] = useState<boolean>(settings.printing.printHsnSummary ?? true);
  const [showUpiQr, setShowUpiQr] = useState<boolean>(settings.printing.printUpiQrCode ?? true);
  const [showDoctorPatient, setShowDoctorPatient] = useState<boolean>(settings.printing.printDoctorDetails ?? true);
  const [showDrugLicenses, setShowDrugLicenses] = useState<boolean>(settings.printing.printDrugLicenses ?? true);
  const [showTerms, setShowTerms] = useState<boolean>(true);

  // Dot Matrix View Toggles
  const [showRuler, setShowRuler] = useState<boolean>(true);
  const [showLineNumbers, setShowLineNumbers] = useState<boolean>(true);
  const [showPageBreaks, setShowPageBreaks] = useState<boolean>(true);
  const [showHexDumpModal, setShowHexDumpModal] = useState<boolean>(false);

  // Zoom & Action State
  const [zoomScale, setZoomScale] = useState<number>(100);
  const [isPrinting, setIsPrinting] = useState<boolean>(false);
  const [isSavingPdf, setIsSavingPdf] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{ text: string; type: "info" | "success" | "error" } | null>(null);
  const [savedFilePath, setSavedFilePath] = useState<string | null>(null);
  const [iframeHeight, setIframeHeight] = useState<string>("1150px");
  const [previewPageCount, setPreviewPageCount] = useState<number>(1);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const printerSelectRef = useRef<HTMLSelectElement | null>(null);
  const isExecutingPrintRef = useRef(false);
  const lastClickTimeRef = useRef(0);

  // Load Printers & Last Used Mapping on Open
  useEffect(() => {
    if (!isOpen) return;

    let mounted = true;

    const loadPrintersAndHistory = async () => {
      try {
        const printers = await printerManagerService.getSystemPrinters();
        if (!mounted) return;
        setSystemPrinters(printers);

        // Determine effective paper format
        const effectivePaper: PaperSize = initialFormat || (settings.printing.paperSize as PaperSize) || "a4";
        setPaperSize(effectivePaper);

        // Load document-specific last used settings
        const lastDocSettings = await printerManagerService.getLastUsedDocSettings(docType);
        if (mounted && lastDocSettings) {
          if (lastDocSettings.paperSize && !initialFormat) {
            setPaperSize(lastDocSettings.paperSize);
          }
          if (lastDocSettings.columns && lastDocSettings.columns.length > 0) {
            setCustomColumns(lastDocSettings.columns);
          }
          if (lastDocSettings.copies) setCopies(lastDocSettings.copies);
          if (lastDocSettings.orientation) setOrientation(lastDocSettings.orientation);
          if (lastDocSettings.showHsnSummary !== undefined) setShowHsnSummary(lastDocSettings.showHsnSummary);
          if (lastDocSettings.showUpiQr !== undefined) setShowUpiQr(lastDocSettings.showUpiQr);
          if (lastDocSettings.showDoctorPatient !== undefined) setShowDoctorPatient(lastDocSettings.showDoctorPatient);
          if (lastDocSettings.showDrugLicenses !== undefined) setShowDrugLicenses(lastDocSettings.showDrugLicenses);
          if (lastDocSettings.showTerms !== undefined) setShowTerms(lastDocSettings.showTerms);
          if (lastDocSettings.customWidth) setCustomPaperWidth(lastDocSettings.customWidth);
        }

        // Resolve last-used or default printer
        const defaultOrLastPrinter = await printerManagerService.getLastUsedPrinter(docType, effectivePaper);
        if (mounted) {
          setSelectedPrinterName(defaultOrLastPrinter);
          const prof = await printerManagerService.getProfileForPrinter(defaultOrLastPrinter);
          setPrinterProfile(prof);
          setSilentPrint(prof.silentPrint);
          setCurrencySymbolFormat(prof.currencySymbolFormat);
        }

        // Fetch last printed record for duplicate badge & audit info
        const docNo = data?.invoice_number || data?.return_number || data?.purchase_number;
        if (docNo) {
          const lastJob = await printerManagerService.getLastPrintJobForDocument(docNo);
          if (mounted && lastJob) {
            setLastPrintJob(lastJob);
            setIsDuplicate(true);
            setCopyMarker("DUPLICATE");
          }
        }
      } catch (err) {
        console.error("Error loading printer configurations:", err);
      }
    };

    loadPrintersAndHistory();
    const isWideDisplay = typeof window !== "undefined" && window.innerWidth >= 1920;
    setZoomScale(paperSize.startsWith("thermal") ? (isWideDisplay ? 120 : 110) : 95);

    return () => {
      mounted = false;
    };
  }, [isOpen, initialFormat, docType, data]);

  // Refresh Printers Action
  const handleRefreshPrinters = async () => {
    setIsRefreshingPrinters(true);
    try {
      const printers = await printerManagerService.getSystemPrinters(true);
      setSystemPrinters(printers);
      setStatusMessage({ text: `Found ${printers.length} system printer(s)`, type: "info" });
    } catch (err: any) {
      setStatusMessage({ text: "Failed to scan system printers", type: "error" });
    } finally {
      setIsRefreshingPrinters(false);
    }
  };

  // Switch Selected Printer
  const handleSelectPrinter = async (printerName: string) => {
    setSelectedPrinterName(printerName);
    const prof = await printerManagerService.getProfileForPrinter(printerName);
    setPrinterProfile(prof);
    setSilentPrint(prof.silentPrint);
    setCurrencySymbolFormat(prof.currencySymbolFormat);
    await printerManagerService.setLastUsedPrinter(docType, paperSize, printerName);
  };

  // Column Customization Actions
  const handleToggleColumnVisibility = (colId: string) => {
    setCustomColumns((prev) => {
      const updated = prev.map((c) => (c.id === colId ? { ...c, visible: c.visible === false } : c));
      printerManagerService.setLastUsedDocSettings(docType, {
        paperSize,
        copies,
        orientation,
        showHsnSummary,
        showUpiQr,
        showDoctorPatient,
        showDrugLicenses,
        showTerms,
        columns: updated,
        printerName: selectedPrinterName,
      });
      return updated;
    });
  };

  const handleRenameColumn = (colId: string, newLabel: string) => {
    setCustomColumns((prev) => {
      const updated = prev.map((c) => (c.id === colId ? { ...c, label: newLabel } : c));
      printerManagerService.setLastUsedDocSettings(docType, {
        paperSize,
        copies,
        orientation,
        showHsnSummary,
        showUpiQr,
        showDoctorPatient,
        showDrugLicenses,
        showTerms,
        columns: updated,
        printerName: selectedPrinterName,
      });
      return updated;
    });
  };

  const handleMoveColumn = (index: number, direction: "up" | "down") => {
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= customColumns.length) return;
    setCustomColumns((prev) => {
      const list = [...prev];
      const temp = list[index];
      list[index] = list[targetIndex];
      list[targetIndex] = temp;
      const reordered = list.map((c, i) => ({ ...c, order: i + 1 }));
      printerManagerService.setLastUsedDocSettings(docType, {
        paperSize,
        copies,
        orientation,
        showHsnSummary,
        showUpiQr,
        showDoctorPatient,
        showDrugLicenses,
        showTerms,
        columns: reordered,
        printerName: selectedPrinterName,
      });
      return reordered;
    });
  };

  const handleResetColumns = () => {
    const def = resolvePrintColumns(undefined, isPharmacy);
    setCustomColumns(def);
    setStatusMessage({ text: "Columns reset to defaults", type: "info" });
  };

  const handleSaveAsStoreDefault = async () => {
    try {
      await companySettingsService.saveStoreSettings({
        printing: {
          ...settings.printing,
          paperSize: paperSize as any,
          copies,
          printHsnSummary: showHsnSummary,
          printUpiQrCode: showUpiQr,
          printDoctorDetails: showDoctorPatient,
          printDrugLicenses: showDrugLicenses,
        },
      });
      printerManagerService.setLastUsedDocSettings(docType, {
        paperSize,
        copies,
        orientation,
        showHsnSummary,
        showUpiQr,
        showDoctorPatient,
        showDrugLicenses,
        showTerms,
        columns: customColumns,
        printerName: selectedPrinterName,
      });
      setStatusMessage({ text: "Saved as store-wide default layout!", type: "success" });
    } catch (err) {
      setStatusMessage({
        text: err instanceof Error && err.message ? err.message : "Failed to save store defaults",
        type: "error",
      });
    }
  };

  const handleSaveAsNamedTemplate = () => {
    if (!namedTemplateTitle.trim()) return;
    try {
      const newTemplate = {
        id: `tpl_${Date.now()}`,
        name: namedTemplateTitle.trim(),
        columns: customColumns,
        paperSize,
      };
      const updated = [...savedTemplates, newTemplate];
      setSavedTemplates(updated);
      localStorage.setItem("lamsuite_named_print_templates", JSON.stringify(updated));
      setNamedTemplateTitle("");
      setStatusMessage({ text: `Saved template "${newTemplate.name}"`, type: "success" });
    } catch {
      setStatusMessage({ text: "Failed to save template", type: "error" });
    }
  };

  const handleLoadNamedTemplate = (tplId: string) => {
    const tpl = savedTemplates.find((t) => t.id === tplId);
    if (tpl) {
      setCustomColumns(tpl.columns);
      setStatusMessage({ text: `Loaded template "${tpl.name}"`, type: "info" });
    }
  };

  // Selected Printer Info
  const selectedPrinterInfo = useMemo(() => {
    return systemPrinters.find((p) => p.name.toLowerCase() === selectedPrinterName.toLowerCase()) || null;
  }, [systemPrinters, selectedPrinterName]);

  // Paper Compatibility Verification
  const paperCompatibility = useMemo(() => {
    if (!selectedPrinterInfo) return { compatible: true };
    return printerManagerService.validatePaperCompatibility(selectedPrinterInfo, paperSize);
  }, [selectedPrinterInfo, paperSize]);

  // Printer Carriage Width & Centering Offset for Dot Matrix
  const printerCarriageCols = useMemo(() => {
    return getPrinterCarriageColumns(selectedPrinterInfo, printerProfile);
  }, [selectedPrinterInfo, printerProfile]);

  const centeringOffset = useMemo(() => {
    const isDot = isDotMatrixPaper(paperSize);
    if (!isDot) return 0;
    const cols = getDotMatrixColumns(paperSize);
    if (printerProfile?.dotMatrixAutoCenter === false) return 0;
    return calculateHorizontalCenteringOffset(printerCarriageCols, cols, { paperSize });
  }, [paperSize, printerProfile, printerCarriageCols]);

  const carriageWidthCheck = useMemo(() => {
    return isPaperWiderThanPrinter(paperSize, selectedPrinterInfo, printerProfile, customPaperWidth);
  }, [paperSize, selectedPrinterInfo, printerProfile, customPaperWidth]);

  // Build Rendered HTML
  const renderedHtml = useMemo(() => {
    if (!isOpen || !data) return "";
    const isDot = isDotMatrixPaper(paperSize);
    if (isDot) {
      const cols = deriveDotMatrixColumns(paperSize, printerProfile?.dotMatrixPitch || "10cpi", { customWidthInches: customPaperWidth });
      const paperWidth = getPaperWidthFromSize(paperSize, customPaperWidth);
      const dotOpts: DotMatrixOptions = {
        columns: cols,
        printerCarriageColumns: printerCarriageCols,
        autoCenterPaper: printerProfile?.dotMatrixAutoCenter ?? true,
        paperWidth,
        linesPerPage: printerProfile?.linesPerPage ?? 66,
        commandSet: printerProfile?.dotMatrixCommandSet || "esc_p",
        endOfJobAction: printerProfile?.endOfJobAction || "stop_immediately",
        feedLinesForTearOff: printerProfile?.feedLinesForTearOff ?? 0,
        cpi: printerProfile?.dotMatrixPitch || "10cpi",
        doubleStrikeCarbon: printerProfile?.doubleStrikeCarbon || false,
        prePrintedStationery: printerProfile?.prePrintedStationery || false,
        leftMarginSpaces: printerProfile?.leftMarginSpaces || 0,
        topMarginLines: printerProfile?.topMarginLines || 0,
        isDuplicate,
        copyMarker: copyMarker === "None" ? undefined : copyMarker,
        showHsnSummary,
        showDoctorPatient,
        showDrugLicenses,
        showTerms,
        currencyPrefix: "Rs.",
      };
      let rawText = "";
      switch (docType) {
        case "sales_return":
        case "credit_note":
        case "customer_debit_note":
          rawText = dotMatrixRenderer.renderCreditNote(data as CreditNotePrintData, dotOpts);
          break;
        case "purchase_return":
        case "debit_note":
          rawText = dotMatrixRenderer.renderDebitNote(data as DebitNotePrintData, dotOpts);
          break;
        default:
          rawText = dotMatrixRenderer.renderInvoice(data as InvoicePrintData, dotOpts);
          break;
      }
      return dotMatrixRenderer.generateMonospaceHtmlPreview(rawText, {
        columns: cols,
        printerCarriageColumns: printerCarriageCols,
        autoCenterPaper: printerProfile?.dotMatrixAutoCenter ?? true,
        paperWidth: dotOpts.paperWidth,
        showRuler,
        showLineNumbers,
        showPageBreaks,
        endOfJobAction: printerProfile?.endOfJobAction || "stop_immediately",
        feedLinesForTearOff: printerProfile?.feedLinesForTearOff ?? 0,
      });
    }

    const options: PrintRenderOptions = {
      paperSize,
      copies,
      orientation,
      showHsnSummary,
      showUpiQr,
      showDoctorPatient,
      showDrugLicenses,
      showTerms,
      copyMarker: copyMarker === "None" ? undefined : copyMarker,
      currencySymbolFormat: "rupee_symbol",
      isDuplicate,
      printerName: selectedPrinterName,
      columns: customColumns,
    };
    const html = printingEngine.renderDocumentHtml(docType, data, options);
    if (!paperSize.startsWith("thermal")) return html;
    // Printing through the OS dialog feeds the tear-off length as bottom padding.
    const tearOff = clampTearOffMm(printerProfile?.thermalTearOffMm);
    return html.replace(
      "</head>",
      `<style>@media print { .thermal-paper { padding-bottom: ${tearOff + 3}mm !important; } }</style></head>`
    );
  }, [
    isOpen,
    docType,
    data,
    paperSize,
    copies,
    orientation,
    showHsnSummary,
    showUpiQr,
    showDoctorPatient,
    showDrugLicenses,
    showTerms,
    copyMarker,
    currencySymbolFormat,
    isDuplicate,
    selectedPrinterName,
    printerProfile,
    showRuler,
    showLineNumbers,
    showPageBreaks,
    customColumns,
    customPaperWidth,
  ]);

  // Compute Raw Spooler Hex Dump for Dot-Matrix inspection & audit
  const currentDotMatrixHexDump = useMemo(() => {
    if (!isOpen || !data) return "";
    const isDot = isDotMatrixPaper(paperSize);
    if (!isDot) return "";
    const cols = deriveDotMatrixColumns(paperSize, printerProfile?.dotMatrixPitch || "10cpi", { customWidthInches: customPaperWidth });
    const paperWidth = getPaperWidthFromSize(paperSize, customPaperWidth);
    const dotOpts: DotMatrixOptions = {
      columns: cols,
      printerCarriageColumns: printerCarriageCols,
      autoCenterPaper: printerProfile?.dotMatrixAutoCenter ?? true,
      paperWidth,
      linesPerPage: printerProfile?.linesPerPage ?? 66,
      commandSet: printerProfile?.dotMatrixCommandSet || "esc_p",
      endOfJobAction: printerProfile?.endOfJobAction || "stop_immediately",
      feedLinesForTearOff: printerProfile?.feedLinesForTearOff ?? 0,
      cpi: printerProfile?.dotMatrixPitch || "10cpi",
      doubleStrikeCarbon: printerProfile?.doubleStrikeCarbon || false,
      prePrintedStationery: printerProfile?.prePrintedStationery || false,
      leftMarginSpaces: printerProfile?.leftMarginSpaces || 0,
      topMarginLines: printerProfile?.topMarginLines || 0,
      showHsnSummary,
      showDoctorPatient,
      showDrugLicenses,
      showTerms,
      isDuplicate,
      copyMarker: copyMarker === "None" ? undefined : copyMarker,
      currencyPrefix: "Rs.",
    };
    let rawText = "";
    switch (docType) {
      case "sales_return":
      case "credit_note":
      case "customer_debit_note":
        rawText = dotMatrixRenderer.renderCreditNote(data as CreditNotePrintData, dotOpts);
        break;
      case "purchase_return":
      case "debit_note":
        rawText = dotMatrixRenderer.renderDebitNote(data as DebitNotePrintData, dotOpts);
        break;
      default:
        rawText = dotMatrixRenderer.renderInvoice(data as InvoicePrintData, dotOpts);
        break;
    }
    const bytes = dotMatrixRenderer.generateEscPBytes(rawText, dotOpts);
    return dotMatrixRenderer.formatHexDump(bytes);
  }, [
    isOpen,
    data,
    paperSize,
    printerProfile,
    docType,
    showHsnSummary,
    showDoctorPatient,
    showDrugLicenses,
    showTerms,
    isDuplicate,
    copyMarker,
  ]);

  // Register global modal escape handler to close and prevent fullscreen exit
  useModalEscape(isOpen, onClose);

  // Write HTML into preview iframe
  useEffect(() => {
    if (isOpen && iframeRef.current && renderedHtml) {
      const doc = iframeRef.current.contentDocument;
      if (doc) {
        doc.open();
        doc.write(renderedHtml);
        doc.close();

        const updatePreviewDimensions = () => {
          try {
            if (!iframeRef.current?.contentDocument) return;
            const d = iframeRef.current.contentDocument;
            const sheets = d.querySelectorAll(".a4-sheet, .page-sheet, .paper-card");
            if (sheets && sheets.length > 0) {
              setPreviewPageCount(sheets.length);
            } else {
              setPreviewPageCount(1);
            }
            // The root's scrollHeight is never below the frame's current height,
            // so a receipt is measured by its body to keep the paper exact.
            const thermal = Boolean(d.querySelector(".thermal-paper"));
            const scrollHeight = thermal
              ? d.body?.offsetHeight || 0
              : Math.max(
                  d.body?.scrollHeight || 0,
                  d.documentElement?.scrollHeight || 0,
                  d.body?.offsetHeight || 0
                );
            if (scrollHeight > 100) {
              setIframeHeight(`${thermal ? scrollHeight : scrollHeight + 30}px`);
            }
          } catch {
            // cross-origin
          }
        };

        updatePreviewDimensions();
        requestAnimationFrame(updatePreviewDimensions);
        const timer = setTimeout(updatePreviewDimensions, 100);

        try {
          const win = iframeRef.current.contentWindow;
          if (win) {
            win.addEventListener(
              "keydown",
              (e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  e.stopImmediatePropagation();
                  onClose();
                }
              },
              true
            );
          }
        } catch {
          // ignore cross-origin restrictions if any
        }

        return () => clearTimeout(timer);
      }
    }
  }, [isOpen, renderedHtml, onClose]);

  // Keyboard Shortcuts
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      } else if (e.key === "F9" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p")) {
        e.preventDefault();
        handleExecutePrint();
      } else if (e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        printerSelectRef.current?.focus();
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setZoomScale((z) => Math.min(200, z + 10));
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        setZoomScale((z) => Math.max(50, z - 10));
      } else if (e.key === "0" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setZoomScale(100);
      } else if (e.key === "F11") {
        e.preventDefault();
        toggleFullscreen();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, renderedHtml, paperSize, copies, selectedPrinterName, useSystemDialog, isDuplicate, onClose]);

  // Execute Print Job Action
  const handleExecutePrint = async () => {
    const now = Date.now();
    if (now - lastClickTimeRef.current < 1000) return;
    lastClickTimeRef.current = now;

    if (isPrinting || isExecutingPrintRef.current) return;
    isExecutingPrintRef.current = true;

    if (selectedPrinterName === "Save as PDF") {
      await handleSavePdf();
      isExecutingPrintRef.current = false;
      return;
    }

    if (useSystemDialog && iframeRef.current && iframeRef.current.contentWindow) {
      iframeRef.current.contentWindow.focus();
      iframeRef.current.contentWindow.print();
      setStatusMessage({ text: "Sent to OS system print dialog", type: "success" });
      onAfterPrint?.({ success: true, mode: "system_dialog" });
      isExecutingPrintRef.current = false;
      return;
    }

    if (!isTauri() && !selectedPrinterName.toLowerCase().includes("pdf") && !selectedPrinterName.includes("Save as PDF")) {
      if (iframeRef.current && iframeRef.current.contentWindow) {
        iframeRef.current.contentWindow.focus();
        iframeRef.current.contentWindow.print();
        setStatusMessage({ text: "Sent to browser print dialog", type: "success" });
        onAfterPrint?.({ success: true, mode: paperSize });
        isExecutingPrintRef.current = false;
        return;
      }
    }

    setIsPrinting(true);
    setStatusMessage({ text: `Sending job to ${selectedPrinterName}...`, type: "info" });

    try {
      const docNo = data.invoice_number || data.return_number || data.purchase_number || "DOC";
      const isThermal = paperSize.startsWith("thermal");
      const isDot = isDotMatrixPaper(paperSize);

      let rawEscPosBytes: Uint8Array | undefined;
      let pdfBytes: Uint8Array | undefined;

      if (isThermal) {
        rawEscPosBytes = await buildThermalPrintJob(renderedHtml, paperSize === "thermal_58mm" ? 58 : 80, {
          autoCut: printerProfile?.enableAutoCut ?? true,
          cashDrawer: printerProfile?.enableCashDrawerKick ?? true,
          tearOffMm: printerProfile?.thermalTearOffMm,
        });
      } else if (isDot) {
        const cols = getDotMatrixColumns(paperSize);
        const paperWidth = getPaperWidthFromSize(paperSize);
        const dotOpts: DotMatrixOptions = {
          columns: cols,
          printerCarriageColumns: printerCarriageCols,
          autoCenterPaper: printerProfile?.dotMatrixAutoCenter ?? true,
          paperWidth,
          linesPerPage: printerProfile?.linesPerPage ?? 66,
          commandSet: printerProfile?.dotMatrixCommandSet || "esc_p",
          endOfJobAction: printerProfile?.endOfJobAction || "stop_immediately",
          feedLinesForTearOff: printerProfile?.feedLinesForTearOff ?? 0,
          cpi: printerProfile?.dotMatrixPitch || "10cpi",
          doubleStrikeCarbon: printerProfile?.doubleStrikeCarbon || false,
          prePrintedStationery: printerProfile?.prePrintedStationery || false,
          leftMarginSpaces: printerProfile?.leftMarginSpaces || 0,
          topMarginLines: printerProfile?.topMarginLines || 0,
          showHsnSummary,
          showDoctorPatient,
          showDrugLicenses,
          showTerms,
          isDuplicate,
          copyMarker: copyMarker === "None" ? undefined : copyMarker,
          currencyPrefix: "Rs.",
        };

        let rawText = "";
        switch (docType) {
          case "sales_return":
          case "credit_note":
          case "customer_debit_note":
            rawText = dotMatrixRenderer.renderCreditNote(data as CreditNotePrintData, dotOpts);
            break;
          case "purchase_return":
          case "debit_note":
            rawText = dotMatrixRenderer.renderDebitNote(data as DebitNotePrintData, dotOpts);
            break;
          default:
            rawText = dotMatrixRenderer.renderInvoice(data as InvoicePrintData, dotOpts);
            break;
        }
        rawEscPosBytes = dotMatrixRenderer.generateEscPBytes(rawText, dotOpts);
      } else {
        pdfBytes = printingEngine.renderDocumentPdf(docType, data, {
          paperSize,
          copies,
          orientation,
          isDuplicate,
          columns: customColumns,
          copyMarker: copyMarker === "None" ? undefined : copyMarker,
          showUpiQr,
          showDrugLicenses,
        });
      }

      const res = await printerManagerService.executePrintJob({
        printerName: selectedPrinterName,
        paperSize,
        docType,
        docNumber: docNo,
        copies,
        isDuplicate,
        htmlContent: renderedHtml,
        pdfBytes,
        rawEscPosBytes,
        useSystemDialog,
        skipWebviewFallback: true,
      });

      if (res.success) {
        if (res.fallbackToWebview) {
          if (iframeRef.current && iframeRef.current.contentWindow) {
            iframeRef.current.contentWindow.focus();
            iframeRef.current.contentWindow.print();
            setStatusMessage({ text: `Document dispatched to ${selectedPrinterName}!`, type: "success" });
            onAfterPrint?.({ success: true, mode: paperSize });
            setTimeout(() => onClose(), 1500);
            return;
          }
        }
        setStatusMessage({ text: `Print job accepted by ${selectedPrinterName}!`, type: "success" });
        onAfterPrint?.({ success: true, mode: paperSize });
        setTimeout(() => onClose(), 1200);
      } else {
        setStatusMessage({ text: `Print failed: ${res.error || "Printer rejected job"}`, type: "error" });
      }
    } catch (err: any) {
      console.error("Print execution error:", err);
      setStatusMessage({ text: `Print error: ${err?.message || "Communication failed"}`, type: "error" });
    } finally {
      setIsPrinting(false);
      setTimeout(() => {
        isExecutingPrintRef.current = false;
      }, 500);
    }
  };

  // Test Print Action
  const handleTestPrint = async () => {
    if (isTestingPrinter || !selectedPrinterName) return;
    setIsTestingPrinter(true);
    setStatusMessage({ text: `Sending test slip to ${selectedPrinterName}...`, type: "info" });

    try {
      const storeHdr = companySettingsService.getStorePrintHeader();
      const testData: InvoicePrintData = {
        invoice_number: "TEST-PAGE-01",
        invoice_date: storeToday(companySettingsService.getSettings()),
        invoice_time: new Date().toLocaleTimeString(),
        store_name: storeHdr.store_name,
        store_address: storeHdr.store_address,
        store_phone: storeHdr.store_phone,
        store_gstin: storeHdr.store_gstin,
        store_type: storeHdr.store_type,
        gst_type: storeHdr.gst_type,
        lines: [
          { description: "Printer Calibration Test Item", qty: 1, rate: 100, gst_percent: 18, amount: 118 },
        ],
        subtotal: 100,
        tax_total: 18,
        round_off: 0,
        grand_total: 118,
      };

      const isDot = paperSize === "dot_matrix_80col" || paperSize === "dot_matrix_132col";
      let rawBytes: Uint8Array | undefined;
      if (isDot) {
        // 3-line calibration test print: stops immediately, no extra paper feed
        const encoder = new TextEncoder();
        const text = "\x1B@LamSuite Dot-Matrix Calibration Test\r\n" +
          `Printer: ${selectedPrinterName}\r\n` +
          "Status: Ready - Head Stopped Immediately\r\n";
        rawBytes = encoder.encode(text);
      }

      const testHtml = printingEngine.generateInvoiceHtml(testData, { paperSize });
      if (paperSize.startsWith("thermal")) {
        rawBytes = await buildThermalPrintJob(testHtml, paperSize === "thermal_58mm" ? 58 : 80, {
          autoCut: printerProfile?.enableAutoCut ?? true,
          tearOffMm: printerProfile?.thermalTearOffMm,
        });
      }

      const res = await printerManagerService.executePrintJob({
        printerName: selectedPrinterName,
        paperSize,
        docType: "test_print",
        docNumber: "TEST-01",
        copies: 1,
        htmlContent: testHtml,
        rawEscPosBytes: rawBytes,
      });

      if (res.success) {
        setStatusMessage({ text: `Test print sent successfully to ${selectedPrinterName}!`, type: "success" });
      } else {
        setStatusMessage({ text: `Test print error: ${res.error}`, type: "error" });
      }
    } catch (err: any) {
      setStatusMessage({ text: `Test print failed: ${err.message}`, type: "error" });
    } finally {
      setIsTestingPrinter(false);
    }
  };

  const sendWhatsAppTo = async (phone: string) => {
    const printData = data as InvoicePrintData;
    try {
      const res = await whatsappService.dispatchInvoice(phone, printData);
      if (res.success) {
        setStatusMessage({ text: `Invoice #${printData.invoice_number} sent to ${phone} via WhatsApp!`, type: "success" });
        return { success: true as const };
      }
      return { success: false as const, error: res.error || "Failed to dispatch WhatsApp bill via OpenWA." };
    } catch (err: any) {
      return { success: false as const, error: err?.message || "WhatsApp dispatch error via OpenWA." };
    }
  };

  // Save as High-Fidelity Vector / Monospace PDF Action
  const handleSavePdf = async () => {
    if (isSavingPdf) return;
    setIsSavingPdf(true);
    setStatusMessage({ text: "Generating PDF...", type: "info" });

    try {
      const invNo = data.invoice_number || data.return_number || data.purchase_number || "Document";
      const fileName = `${invNo.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`;
      const isDot = isDotMatrixPaper(paperSize);

      if (isDot) {
        const cols = getDotMatrixColumns(paperSize);
        const paperWidth = getPaperWidthFromSize(paperSize);
        const dotOpts: DotMatrixOptions = {
          columns: cols,
          printerCarriageColumns: printerCarriageCols,
          autoCenterPaper: printerProfile?.dotMatrixAutoCenter ?? true,
          paperWidth,
          linesPerPage: printerProfile?.linesPerPage || 66,
          isDuplicate,
          copyMarker: copyMarker === "None" ? undefined : copyMarker,
          showHsnSummary,
          showDoctorPatient,
          showDrugLicenses,
          showTerms,
        };
        let rawText = "";
        switch (docType) {
          case "sales_return":
          case "credit_note":
          case "customer_debit_note":
            rawText = dotMatrixRenderer.renderCreditNote(data as CreditNotePrintData, dotOpts);
            break;
          case "purchase_return":
          case "debit_note":
            rawText = dotMatrixRenderer.renderDebitNote(data as DebitNotePrintData, dotOpts);
            break;
          default:
            rawText = dotMatrixRenderer.renderInvoice(data as InvoicePrintData, dotOpts);
            break;
        }
        const pdfBytes = dotMatrixRenderer.generateMonospacePdf(rawText, dotOpts);
        const blob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: "application/pdf" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.click();
        URL.revokeObjectURL(url);
        setSavedFilePath(fileName);
        setStatusMessage({ text: `Monospace PDF saved successfully: ${fileName}`, type: "success" });
        return;
      }

      if (docType === "sales_return" || docType === "credit_note") {
        const pdfBytes = printingEngine.generateCreditNotePdf(data as CreditNotePrintData);
        const blob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: "application/pdf" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.click();
        URL.revokeObjectURL(url);
        setSavedFilePath(fileName);
        setStatusMessage({ text: `PDF saved successfully: ${fileName}`, type: "success" });
      } else if (docType === "purchase_return" || docType === "debit_note") {
        const pdfBytes = printingEngine.generateDebitNotePdf(data as DebitNotePrintData);
        const blob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: "application/pdf" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.click();
        URL.revokeObjectURL(url);
        setSavedFilePath(fileName);
        setStatusMessage({ text: `PDF saved successfully: ${fileName}`, type: "success" });
      } else {
        const res = await printingEngine.exportToPdf(data as InvoicePrintData, {
          paperSize,
          copies,
          orientation,
          isDuplicate,
          columns: customColumns,
          // Only the half page reads these; its saved PDF matches the print.
          ...(paperSize === "half_a4"
            ? { copyMarker: copyMarker === "None" ? undefined : copyMarker, showUpiQr, showDrugLicenses }
            : {}),
        });
        if (res.success && res.file_path) {
          setSavedFilePath(res.file_path);
          setStatusMessage({ text: `PDF saved to ${res.file_path}`, type: "success" });
        } else if (res.cancelled) {
          setStatusMessage(null);
        } else {
          setStatusMessage({ text: res.error || "Failed to save PDF", type: "error" });
        }
      }
    } catch (err: any) {
      console.error("Save PDF error:", err);
      setStatusMessage({ text: `PDF export error: ${err?.message || "Error"}`, type: "error" });
    } finally {
      setIsSavingPdf(false);
    }
  };

  // Set Current Printer as Default for Paper Size
  const handleSetAsDefault = async () => {
    if (!selectedPrinterName) return;
    await printerManagerService.setDefaultPrinterForPaperSize(paperSize, selectedPrinterName);
    setStatusMessage({ text: `'${selectedPrinterName}' set as default for ${paperSize.toUpperCase()}`, type: "success" });
  };

  if (!isOpen) return null;

  const isThermal = paperSize.startsWith("thermal");

  return (
    <div
      className={
        isFullscreen
          ? "fixed inset-0 z-[1100] flex flex-col bg-surface w-screen h-screen overflow-hidden select-none"
          : "fixed inset-0 z-[1100] flex items-center justify-center bg-scrim p-4 select-none"
      }
    >
      <div
        className={
          isFullscreen
            ? "flex flex-col h-full w-full bg-surface overflow-hidden"
            : "flex flex-col h-[95vh] w-full max-w-7xl bg-surface rounded-2xl shadow-2xl overflow-hidden border border-line duration-150"
        }
      >
        
        {/* Top Header Bar */}
        <div className="flex items-center justify-between px-6 py-3.5 bg-surface text-ink border-b border-line">
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-accent-soft text-accent rounded-lg border border-accent">
              <Printer className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-base font-semibold ">{title}</h2>
                <span className="px-2 py-0.5 text-xs font-semibold bg-accent-soft text-accent border border-accent rounded">
                  {paperSize.replace("_", " ")}
                </span>
                {isDuplicate && (
                  <span className="px-2 py-0.5 text-xs font-semibold bg-warn-bg text-warn border border-warn-line rounded flex items-center gap-1">
                    <Tag className="w-3 h-3" /> Duplicate
                  </span>
                )}
                {lastPrintJob && (
                  <span className="text-xs text-ink-3 font-mono hidden md:inline">
                    (Printed: {new Date(lastPrintJob.timestamp).toLocaleTimeString()})
                  </span>
                )}
              </div>
              <p className="text-xs text-ink-3 mt-0.5">
                Exact print & PDF match • True 100% scale • Real-time OS spooler status
              </p>
            </div>
          </div>

          {/* Zoom, Fullscreen and Close Controls */}
          <div className="flex items-center space-x-2">
            {previewPageCount > 1 && (
              <div className="flex items-center gap-1.5 px-3 py-1 bg-accent-soft border border-accent rounded text-xs font-medium text-accent">
                <FileText className="w-3.5 h-3.5 text-accent" />
                <span>{previewPageCount} Pages (Separate A4 Sheets)</span>
              </div>
            )}
            <div className="flex items-center bg-surface rounded-lg p-1 border border-line">
              <button
                type="button"
                onClick={() => setZoomScale((z) => Math.max(50, z - 10))}
                className="p-1.5 hover:bg-surface-hover text-ink-3 hover:text-ink rounded transition"
                title="Zoom Out (-)"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="px-2.5 text-xs font-semibold text-ink font-mono select-none">
                {zoomScale}%
              </span>
              <button
                type="button"
                onClick={() => setZoomScale((z) => Math.min(200, z + 10))}
                className="p-1.5 hover:bg-surface-hover text-ink-3 hover:text-ink rounded transition"
                title="Zoom In (+)"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoomScale(100)}
                className="px-2 py-1 text-xs hover:bg-surface-hover text-ink-3 hover:text-ink rounded transition border-l border-line ml-1"
                title="Reset Zoom (Ctrl+0)"
              >
                100%
              </button>
            </div>

            {/* Fullscreen Toggle */}
            <button
              type="button"
              onClick={toggleFullscreen}
              className="p-2 hover:bg-surface-hover text-ink-3 hover:text-ink rounded-lg transition"
              title={isFullscreen ? "Exit Fullscreen (F11)" : "Fullscreen (F11)"}
            >
              {isFullscreen ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-2 hover:bg-surface-hover text-ink-3 hover:text-ink rounded-lg transition"
              title="Close (Esc)"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Main Center Area: Canvas on Left + Side Panel on Right */}
        <div className="flex flex-1 overflow-hidden bg-canvas">
          
          {/* Document Canvas Preview Container */}
          <div className="flex-1 flex justify-center items-start p-6 overflow-y-auto overflow-x-auto relative select-none bg-surface-hover">
            <div
              className={`transition-transform duration-100 shrink-0 my-4 flex flex-col items-center ${
                isThermal || paperSize.startsWith("dot_matrix")
                  ? "shadow-2xl rounded-sm bg-surface overflow-hidden"
                  : ""
              }`}
              style={{
                transform: `scale(${zoomScale / 100})`,
                transformOrigin: "top center",
                width: isThermal
                  ? paperSize === "thermal_58mm"
                    ? "60mm"
                    : "82mm"
                  : paperSize === "a5"
                  ? "155mm"
                  : isDotMatrixPaper(paperSize)
                  ? printerCarriageCols >= 125 || paperSize === "dot_matrix_132col"
                    ? "350mm"
                    : printerCarriageCols >= 100 || paperSize === "dot_matrix_120col"
                    ? "320mm"
                    : printerCarriageCols > 80
                    ? "260mm"
                    : paperSize === "dot_matrix_6in" && printerProfile?.dotMatrixAutoCenter === false
                    ? "175mm"
                    : "230mm"
                  : "215mm",
                minHeight: isThermal ? undefined : paperSize === "a5" ? "210mm" : "297mm",
              }}
            >
              <iframe
                ref={iframeRef}
                title="Print Preview Frame"
                className="w-full border-0 pointer-events-auto bg-transparent"
                style={{
                  height: iframeHeight,
                  minHeight: isThermal ? undefined : paperSize === "a5" ? "210mm" : "297mm",
                }}
                sandbox="allow-same-origin allow-scripts allow-modals"
              />
              {isThermal && (
                <div
                  data-testid="tear-off-preview"
                  className="w-full flex items-end justify-center bg-surface border-b-2 border-dashed border-line text-xs text-ink-3"
                  style={{ height: `${clampTearOffMm(printerProfile?.thermalTearOffMm)}mm` }}
                >
                  {clampTearOffMm(printerProfile?.thermalTearOffMm) >= 5 && "tear-off"}
                </div>
              )}
            </div>
          </div>

          {/* Right Control Sidebar */}
          <div className="w-96 border-l border-line bg-surface flex flex-col justify-between overflow-hidden">
            
            {/* Sidebar Tab Selector */}
            <div className="flex border-b border-line bg-surface-subtle">
              <button
                type="button"
                onClick={() => setActiveTab("device")}
                className={`flex-1 py-3 text-xs font-semibold border-b-2 flex items-center justify-center gap-1 transition ${
                  activeTab === "device"
                    ? "border-accent text-accent bg-surface"
                    : "border-transparent text-ink-3 hover:text-ink"
                }`}
              >
                <Printer className="w-3.5 h-3.5" /> Printer
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("layout")}
                className={`flex-1 py-3 text-xs font-semibold border-b-2 flex items-center justify-center gap-1 transition ${
                  activeTab === "layout"
                    ? "border-accent text-accent bg-surface"
                    : "border-transparent text-ink-3 hover:text-ink"
                }`}
              >
                <Sliders className="w-3.5 h-3.5" /> Paper
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("fields")}
                className={`flex-1 py-3 text-xs font-semibold border-b-2 flex items-center justify-center gap-1 transition ${
                  activeTab === "fields"
                    ? "border-accent text-accent bg-surface"
                    : "border-transparent text-ink-3 hover:text-ink"
                }`}
              >
                <Table className="w-3.5 h-3.5" /> Fields
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("share")}
                className={`flex-1 py-3 text-xs font-semibold border-b-2 flex items-center justify-center gap-1 transition ${
                  activeTab === "share"
                    ? "border-accent text-accent bg-surface"
                    : "border-transparent text-ink-3 hover:text-ink"
                }`}
              >
                <Share2 className="w-3.5 h-3.5" /> Export
              </button>
            </div>

            {/* Tab Contents */}
            <div className="flex-1 p-5 overflow-y-auto space-y-5">
              
              {activeTab === "device" && (
                <div className="space-y-4">
                  {/* Printer Selection Header */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-xs font-semibold text-ink-2">
                        Target Printer <span className="text-ink-3 font-normal">(Alt+P)</span>
                      </label>
                      <button
                        type="button"
                        onClick={handleRefreshPrinters}
                        disabled={isRefreshingPrinters}
                        className="text-xs text-accent hover:underline flex items-center gap-1"
                        title="Scan OS for new printers"
                      >
                        <RefreshCw className={`w-3 h-3 ${isRefreshingPrinters ? "animate-spin" : ""}`} /> Refresh
                      </button>
                    </div>

                    <select
                      ref={printerSelectRef}
                      value={selectedPrinterName}
                      onChange={(e) => handleSelectPrinter(e.target.value)}
                      className="w-full text-xs font-medium bg-surface-subtle border border-line rounded-lg p-2.5 text-ink focus:ring-2 focus:ring-accent focus:outline-none"
                    >
                      {systemPrinters.map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.displayName}{p.isDefault ? " (default)" : ""} {p.status === "offline" ? "[OFFLINE]" : ""}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Printer Status Card */}
                  {selectedPrinterInfo && (
                    <div className="bg-surface-subtle border border-line rounded-lg p-3 text-xs space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-ink-3">Device Status:</span>
                        <span
                          className={`px-2 py-0.5 rounded font-semibold uppercase text-xs ${
                            selectedPrinterInfo.status === "ready"
                              ? "bg-ok-bg text-ok"
                              : "bg-danger-bg text-danger"
                          }`}
                        >
                          {selectedPrinterInfo.status}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-ink-2">
                        <span>Driver:</span>
                        <span className="font-mono text-xs truncate max-w-[180px]">{selectedPrinterInfo.driverName || "Standard Spooler"}</span>
                      </div>
                      <div className="flex items-center justify-between text-ink-2">
                        <span>Port:</span>
                        <span className="font-mono text-xs">{selectedPrinterInfo.portName || "USB"}</span>
                      </div>
                    </div>
                  )}

                  {/* Incompatibility Warning */}
                  {!paperCompatibility.compatible && (
                    <div className="bg-warn-bg border border-warn-line rounded-lg p-3 text-xs text-warn flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-warn shrink-0 mt-0.5" />
                      <div className="space-y-1.5">
                        <div className="font-semibold">{paperCompatibility.warning}</div>
                        {paperCompatibility.suggestedPaper && (
                          <button
                            type="button"
                            onClick={() => setPaperSize(paperCompatibility.suggestedPaper!)}
                            className="px-2 py-1 bg-surface hover:bg-surface-hover text-ink rounded text-xs font-semibold transition border border-line"
                          >
                            Switch to {paperCompatibility.suggestedPaper.toUpperCase()}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Graphical Driver Warning */}
                  {paperCompatibility.driverWarning && (
                    <div className="bg-warn-bg border border-warn-line rounded-lg p-2.5 text-xs text-warn flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-warn shrink-0 mt-0.5" />
                      <div className="text-xs leading-tight font-medium">
                        {paperCompatibility.driverWarning}
                      </div>
                    </div>
                  )}

                  {/* Dot Matrix on Non-Dot Matrix Printer Notice */}
                  {paperSize.startsWith("dot_matrix") && selectedPrinterInfo && selectedPrinterInfo.printerType !== "dot_matrix" && (
                    <div className="bg-accent-soft border border-accent rounded-lg p-3 text-xs text-accent flex items-start gap-2">
                      <Printer className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <div className="font-semibold">Dot Matrix Plain-Text Output Active</div>
                        <div className="text-xs text-accent leading-tight">
                          Sending this job to &apos;{selectedPrinterInfo.displayName}&apos; will print as plain text. For graphical boxed invoices on laser/inkjet printers, select <strong>A4</strong> or <strong>A5</strong>.
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Paper Format Picker */}
                  <div>
                    <label className="block text-xs font-semibold text-ink-2 mb-2">
                      Paper Size
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        { id: "a4", label: "A4 (210×297mm)" },
                        { id: "a5", label: "A5 (148×210mm)" },
                        { id: "half_a4", label: "Half-A4 (V-Cut)" },
                        { id: "thermal_80mm", label: "Thermal 80mm" },
                        { id: "thermal_58mm", label: "Thermal 58mm" },
                        { id: "dot_matrix_6in", label: "Dot Matrix 6\" Paper" },
                        { id: "dot_matrix_10in", label: "Dot Matrix 10\" Paper" },
                        { id: "dot_matrix_12in", label: "Dot Matrix 12\" Paper" },
                        { id: "dot_matrix_15in", label: "Dot Matrix 15\" Paper" },
                        { id: "dot_matrix_custom", label: "Custom Continuous Size" },
                      ].map((p) => {
                        const isSelected =
                          paperSize === p.id ||
                          (p.id === "dot_matrix_10in" && paperSize === "dot_matrix_80col") ||
                          (p.id === "dot_matrix_12in" && paperSize === "dot_matrix_120col") ||
                          (p.id === "dot_matrix_15in" && paperSize === "dot_matrix_132col");
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setPaperSize(p.id as PaperSize)}
                            className={`p-2 rounded-lg text-xs font-semibold text-left transition border ${
                              isSelected
                                ? "bg-accent-soft border-accent text-accent shadow-sm"
                                : "bg-surface border-line text-ink hover:bg-surface-subtle"
                            }`}
                          >
                            {p.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {isThermal && (
                    <TearOffLengthInput
                      value={printerProfile?.thermalTearOffMm}
                      disabled={!printerProfile}
                      onChange={(mm) => {
                        if (!printerProfile) return;
                        const updated = { ...printerProfile, thermalTearOffMm: mm };
                        setPrinterProfile(updated);
                        printerManagerService.saveProfile(updated);
                      }}
                    />
                  )}

                  {/* Dot Matrix Specific Controls */}
                  {isDotMatrixPaper(paperSize) && (
                    <div className="bg-ok-bg border border-ok-line rounded-lg p-3 space-y-3">
                      <div className="text-xs font-semibold text-ok flex items-center justify-between">
                        <span>Dot Matrix Text-Mode Settings</span>
                        <span className="text-xs font-mono uppercase bg-ok-bg px-1.5 py-0.5 rounded">
                          Fixed-Width ASCII
                        </span>
                      </div>

                      {/* Carriage Width Warning if Paper Exceeds Carriage */}
                      {carriageWidthCheck.isWider && (
                        <div className="bg-warn-bg border border-warn-line rounded-lg p-2.5 text-xs text-warn flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 text-warn shrink-0 mt-0.5" />
                          <div className="space-y-0.5">
                            <div className="font-semibold">Paper Exceeds Printer Carriage</div>
                            <div className="text-xs leading-tight">
                              Selected paper width ({carriageWidthCheck.paperWidthInches}&quot;) is wider than printer maximum carriage width ({carriageWidthCheck.maxCarriageWidthInches}&quot;). The print head cannot reach beyond the physical carriage edge.
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Loaded Paper Width Switcher */}
                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <label className="text-xs font-semibold text-ink">
                            Loaded Paper Width
                          </label>
                          <span className="text-xs font-mono font-semibold text-ok bg-ok-bg px-1.5 py-0.5 rounded">
                            {deriveDotMatrixColumns(paperSize, printerProfile?.dotMatrixPitch || "10cpi", { customWidthInches: customPaperWidth })} Columns ({getPaperWidthInches(paperSize, customPaperWidth)}&quot; Paper @ {(printerProfile?.dotMatrixPitch || "10cpi").toUpperCase()})
                          </span>
                        </div>
                        <div className="grid grid-cols-5 gap-1">
                          {[
                            { id: "dot_matrix_6in", label: "6\" Paper", desc: "6-inch Narrow Form (50 usable cols between perforations)" },
                            { id: "dot_matrix_10in", label: "10\" Paper", desc: "10-inch Standard Form" },
                            { id: "dot_matrix_12in", label: "12\" Paper", desc: "12-inch Continuous Form" },
                            { id: "dot_matrix_15in", label: "15\" Paper", desc: "15-inch Wide Carriage Form" },
                            { id: "dot_matrix_custom", label: "Custom", desc: "Custom Paper Width" },
                          ].map((pw) => {
                            const isSelected =
                              paperSize === pw.id ||
                              (pw.id === "dot_matrix_10in" && paperSize === "dot_matrix_80col") ||
                              (pw.id === "dot_matrix_12in" && paperSize === "dot_matrix_120col") ||
                              (pw.id === "dot_matrix_15in" && paperSize === "dot_matrix_132col");
                            return (
                              <button
                                key={pw.id}
                                type="button"
                                onClick={() => setPaperSize(pw.id as PaperSize)}
                                className={`px-1.5 py-1.5 rounded text-center text-xs font-medium transition ${
                                  isSelected
                                    ? "bg-surface text-ink font-semibold shadow-xs border border-line"
                                    : "bg-surface text-ink border border-line hover:bg-ok-bg"
                                }`}
                                title={pw.desc}
                              >
                                {pw.label}
                              </button>
                            );
                          })}
                        </div>
                        {paperSize === "dot_matrix_custom" && (
                          <div className="mt-2 flex items-center justify-between bg-surface p-2 rounded border border-line">
                            <label className="text-xs font-semibold text-ink">
                              Custom Width (Inches):
                            </label>
                            <input
                              type="number"
                              min={4}
                              max={18}
                              step={0.5}
                              value={customPaperWidth}
                              onChange={(e) => setCustomPaperWidth(parseFloat(e.target.value) || 10)}
                              className="w-20 text-xs p-1 bg-surface-subtle border border-line rounded text-center font-semibold"
                            />
                          </div>
                        )}
                        <p className="mt-1 text-xs text-ink-3">
                          Dynamically adjusts table layout, borders, and margins to fit the currently loaded paper width without clipping.
                        </p>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-xs font-semibold text-ink-2 mb-1">
                            Character Pitch (CPI)
                          </label>
                          <select
                            value={printerProfile?.dotMatrixPitch || "10cpi"}
                            onChange={(e) => {
                              if (printerProfile) {
                                const updated = { ...printerProfile, dotMatrixPitch: e.target.value as any };
                                setPrinterProfile(updated);
                                printerManagerService.saveProfile(updated);
                              }
                            }}
                            className="w-full text-xs bg-surface border border-line rounded p-1.5 text-ink"
                          >
                            <option value="10cpi">10 CPI (Standard Pica)</option>
                            <option value="12cpi">12 CPI (Elite)</option>
                            <option value="17cpi_condensed">17 CPI (Condensed)</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-ink-2 mb-1" title="Used only for paging long bills and form feed, never to pad short bills">
                            Page Length
                          </label>
                          <select
                            value={printerProfile?.linesPerPage ?? 66}
                            onChange={(e) => {
                              if (printerProfile) {
                                const val = parseInt(e.target.value);
                                const linesPerPage = isNaN(val) ? 66 : val;
                                const updated = { ...printerProfile, linesPerPage };
                                setPrinterProfile(updated);
                                printerManagerService.saveProfile(updated);
                              }
                            }}
                            className="w-full text-xs bg-surface border border-line rounded p-1.5 text-ink"
                          >
                            <option value={66}>66 Lines (11" Standard Continuous)</option>
                            <option value={72}>72 Lines (12" Continuous Form)</option>
                            <option value={33}>33 Lines (6" Half-Page Continuous)</option>
                            <option value={0}>Continuous (No Page Breaks / Roll)</option>
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-xs font-semibold text-ink-2 mb-1">
                            Command Set
                          </label>
                          <select
                            value={printerProfile?.dotMatrixCommandSet || "esc_p"}
                            onChange={(e) => {
                              if (printerProfile) {
                                const updated = { ...printerProfile, dotMatrixCommandSet: e.target.value as any };
                                setPrinterProfile(updated);
                                printerManagerService.saveProfile(updated);
                              }
                            }}
                            className="w-full text-xs bg-surface border border-line rounded p-1.5 text-ink"
                          >
                            <option value="esc_p">ESC/P (Epson Standard)</option>
                            <option value="tvs_native">TVS MSP Native</option>
                            <option value="plain_ascii">Generic Text Only</option>
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-xs font-semibold text-ink-2 mb-1" title="Physical printer platen/carriage width">
                            Carriage Width
                          </label>
                          <select
                            value={printerProfile?.dotMatrixCarriageWidth || printerCarriageCols}
                            onChange={(e) => {
                              if (printerProfile) {
                                const updated = { ...printerProfile, dotMatrixCarriageWidth: parseInt(e.target.value) as any };
                                setPrinterProfile(updated);
                                printerManagerService.saveProfile(updated);
                              }
                            }}
                            className="w-full text-xs bg-surface border border-line rounded p-1.5 text-ink"
                          >
                            <option value={80}>80 Col (10" Platen)</option>
                            <option value={120}>120 Col (12" Platen)</option>
                            <option value={132}>132 Col (15" Platen)</option>
                            <option value={136}>136 Col (15" Wide)</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-ink-2 mb-1">
                            Paper Centering
                          </label>
                          <label className="flex items-center gap-1.5 pt-1.5 cursor-pointer text-xs text-ink">
                            <input
                              type="checkbox"
                              checked={printerProfile?.dotMatrixAutoCenter !== false}
                              onChange={(e) => {
                                if (printerProfile) {
                                  const updated = { ...printerProfile, dotMatrixAutoCenter: e.target.checked };
                                  setPrinterProfile(updated);
                                  printerManagerService.saveProfile(updated);
                                }
                              }}
                              className="rounded border-line text-ok focus:ring-ok"
                            />
                            <span>Auto-center</span>
                          </label>
                        </div>
                      </div>

                      {centeringOffset > 0 ? (
                        <div className="text-xs bg-ok-bg text-ok px-2 py-1 rounded border border-ok-line flex items-center justify-between">
                          <span>Horizontal Alignment:</span>
                          <strong>
                            {paperSize === "dot_matrix_6in"
                              ? `Centered (+${centeringOffset}c: Platen +${Math.max(0, centeringOffset - 5)}c, Tractor +5c in ${printerCarriageCols}c)`
                              : `Centered (+${centeringOffset}c offset in ${printerCarriageCols}c)`}
                          </strong>
                        </div>
                      ) : (
                        <div className="text-xs text-ink-3">
                          {printerProfile?.dotMatrixAutoCenter === false && paperSize === "dot_matrix_6in"
                            ? "Left-aligned: tractor margin +5c past holes (Auto-centering disabled)"
                            : printerCarriageCols > (getDotMatrixColumns(paperSize, printerProfile?.dotMatrixColumns)) && printerProfile?.dotMatrixAutoCenter === false
                            ? "Auto-centering disabled; prints from extreme left"
                            : "Paper width matches carriage (0 offset)"}
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-xs font-semibold text-ink-2 mb-1">
                            After Last Line
                          </label>
                          <select
                            value={printerProfile?.endOfJobAction || "stop_immediately"}
                            onChange={(e) => {
                              if (printerProfile) {
                                const updated = { ...printerProfile, endOfJobAction: e.target.value as any };
                                setPrinterProfile(updated);
                                printerManagerService.saveProfile(updated);
                              }
                            }}
                            className="w-full text-xs bg-surface border border-line rounded p-1.5 text-ink"
                          >
                            <option value="stop_immediately">Stop immediately (default)</option>
                            <option value="feed_tear_off">Feed N lines for tear-off</option>
                            <option value="form_feed">Form feed to the top of next page</option>
                          </select>
                        </div>

                        {printerProfile?.endOfJobAction === "feed_tear_off" ? (
                          <div>
                            <label className="block text-xs font-semibold text-ink-2 mb-1">
                              Tear-Off Lines (0–10)
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={10}
                              value={printerProfile?.feedLinesForTearOff ?? 0}
                              onChange={(e) => {
                                if (printerProfile) {
                                  const val = Math.max(0, Math.min(10, parseInt(e.target.value) || 0));
                                  const updated = { ...printerProfile, feedLinesForTearOff: val };
                                  setPrinterProfile(updated);
                                  printerManagerService.saveProfile(updated);
                                }
                              }}
                              className="w-full text-xs bg-surface border border-line rounded p-1.5 text-ink"
                            />
                          </div>
                        ) : (
                          <div className="text-xs text-ink-3 flex items-center pt-5">
                            {printerProfile?.endOfJobAction === "form_feed"
                              ? "Ejects sheet to next form boundary"
                              : "Stops head immediately after last line"}
                          </div>
                        )}
                      </div>

                      <div className="pt-2 border-t border-ok-line flex items-center justify-between">
                        <span className="text-xs font-semibold text-ok">
                          Diagnostics & Hex Dump
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowHexDumpModal(true)}
                          className="px-2 py-1 text-xs font-mono font-semibold bg-ok-bg text-ok rounded hover:bg-ok-bg transition"
                        >
                          View Raw Hex Dump
                        </button>
                      </div>

                      <div className="space-y-1.5 pt-1 border-t border-ok-line">
                        <label className="flex items-center space-x-2 text-xs text-ink cursor-pointer">
                          <input
                            type="checkbox"
                            checked={showRuler}
                            onChange={(e) => setShowRuler(e.target.checked)}
                            className="rounded text-ok"
                          />
                          <span>Show Column Ruler (80/132 Cols)</span>
                        </label>

                        <label className="flex items-center space-x-2 text-xs text-ink cursor-pointer">
                          <input
                            type="checkbox"
                            checked={showLineNumbers}
                            onChange={(e) => setShowLineNumbers(e.target.checked)}
                            className="rounded text-ok"
                          />
                          <span>Show Line Numbers Gutter</span>
                        </label>

                        <label className="flex items-center space-x-2 text-xs text-ink cursor-pointer">
                          <input
                            type="checkbox"
                            checked={showPageBreaks}
                            onChange={(e) => setShowPageBreaks(e.target.checked)}
                            className="rounded text-ok"
                          />
                          <span>Show Continuous Page Breaks</span>
                        </label>

                        <label className="flex items-center space-x-2 text-xs text-ink cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(printerProfile?.doubleStrikeCarbon)}
                            onChange={(e) => {
                              if (printerProfile) {
                                const updated = { ...printerProfile, doubleStrikeCarbon: e.target.checked };
                                setPrinterProfile(updated);
                                printerManagerService.saveProfile(updated);
                              }
                            }}
                            className="rounded text-ok"
                          />
                          <span>Double-Strike Mode (Darker for Carbon Copies)</span>
                        </label>

                        <label className="flex items-center space-x-2 text-xs text-ink cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(printerProfile?.prePrintedStationery)}
                            onChange={(e) => {
                              if (printerProfile) {
                                const updated = { ...printerProfile, prePrintedStationery: e.target.checked };
                                setPrinterProfile(updated);
                                printerManagerService.saveProfile(updated);
                              }
                            }}
                            className="rounded text-ok"
                          />
                          <span>Pre-Printed Stationery (Data Only, No Borders)</span>
                        </label>
                      </div>
                    </div>
                  )}

                  {/* Copies & Quick Controls */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-ink-2 mb-1">
                        Copies
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={copies}
                        onChange={(e) => setCopies(Math.max(1, parseInt(e.target.value) || 1))}
                        className="w-full text-xs font-semibold bg-surface-subtle border border-line rounded-lg p-2 text-ink"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-ink-2 mb-1">
                        Currency Format
                      </label>
                      <select
                        disabled={paperSize.startsWith("dot_matrix")}
                        value={paperSize.startsWith("dot_matrix") ? "rs_text" : currencySymbolFormat}
                        onChange={(e) => setCurrencySymbolFormat(e.target.value as any)}
                        className={`w-full text-xs bg-surface-subtle border border-line rounded-lg p-2 text-ink ${
                          paperSize.startsWith("dot_matrix") ? "opacity-75 cursor-not-allowed" : ""
                        }`}
                      >
                        {paperSize.startsWith("dot_matrix") ? (
                          <option value="rs_text">Rs. (Fixed Plain-Text ASCII)</option>
                        ) : (
                          <>
                            <option value="rupee_symbol">₹ (Unicode)</option>
                            <option value="rs_text">Rs. (Text Mode)</option>
                          </>
                        )}
                      </select>
                    </div>
                  </div>

                  {/* Device Specific Options */}
                  <div className="space-y-2 pt-2 border-t border-line">
                    <label className="flex items-center space-x-2 text-xs text-ink cursor-pointer">
                      <input
                        type="checkbox"
                        checked={silentPrint}
                        onChange={(e) => setSilentPrint(e.target.checked)}
                        className="rounded text-accent"
                      />
                      <span>Silent Background Print (No OS popup)</span>
                    </label>

                    <label className="flex items-center space-x-2 text-xs text-ink cursor-pointer">
                      <input
                        type="checkbox"
                        checked={useSystemDialog}
                        onChange={(e) => setUseSystemDialog(e.target.checked)}
                        className="rounded text-accent"
                      />
                      <span>Force Native OS Print Dialog</span>
                    </label>

                    <label className="flex items-center space-x-2 text-xs text-ink cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isDuplicate}
                        onChange={(e) => {
                          setIsDuplicate(e.target.checked);
                          if (e.target.checked) setCopyMarker("DUPLICATE");
                        }}
                        className="rounded text-accent"
                      />
                      <span>Mark as DUPLICATE Reprint</span>
                    </label>
                  </div>

                  {/* Device Action Buttons */}
                  <div className="flex gap-2 pt-2">
                    <button
                      type="button"
                      onClick={handleSetAsDefault}
                      className="flex-1 py-2 px-3 text-xs font-semibold bg-canvas hover:bg-surface-hover text-ink rounded-lg border border-line transition"
                    >
                      Set as Paper Default
                    </button>
                    <button
                      type="button"
                      onClick={handleTestPrint}
                      disabled={isTestingPrinter}
                      className="py-2 px-3 text-xs font-semibold bg-accent-soft hover:bg-accent-soft text-accent rounded-lg border border-accent transition flex items-center gap-1"
                    >
                      <Zap className="w-3 h-3" /> Test
                    </button>
                  </div>
                </div>
              )}

              {activeTab === "layout" && (
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-ink-2 mb-2">
                      Copy Classification Marker
                    </label>
                    <select
                      value={copyMarker}
                      onChange={(e) => setCopyMarker(e.target.value)}
                      className="w-full text-xs font-medium bg-surface-subtle border border-line rounded-lg p-2.5 text-ink"
                    >
                      <option value="Original for Recipient">Original for Recipient</option>
                      <option value="Duplicate for Transporter">Duplicate for Transporter</option>
                      <option value="Triplicate for Supplier">Triplicate for Supplier</option>
                      <option value="DUPLICATE">DUPLICATE (Reprint)</option>
                      <option value="Delivery Challan">Delivery Challan / Stock Transfer</option>
                      <option value="None">None</option>
                    </select>
                  </div>

                  {/* Statutory Toggles */}
                  <div className="space-y-2.5">
                    <label className="block text-xs font-semibold text-ink-3 mb-1">
                      Statutory GST & Clinical Details
                    </label>
                    
                    <label className="flex items-center justify-between text-xs text-ink p-2 bg-surface-subtle rounded border border-line cursor-pointer">
                      <span>HSN / GST Tax Summary Table</span>
                      <input
                        type="checkbox"
                        checked={showHsnSummary}
                        onChange={(e) => setShowHsnSummary(e.target.checked)}
                        className="rounded text-accent"
                      />
                    </label>

                    <label className="flex items-center justify-between text-xs text-ink p-2 bg-surface-subtle rounded border border-line cursor-pointer">
                      <span>Dynamic UPI QR Code</span>
                      <input
                        type="checkbox"
                        checked={showUpiQr}
                        onChange={(e) => setShowUpiQr(e.target.checked)}
                        className="rounded text-accent"
                      />
                    </label>

                    <label className="flex items-center justify-between text-xs text-ink p-2 bg-surface-subtle rounded border border-line cursor-pointer">
                      <span>Doctor & Patient Metadata</span>
                      <input
                        type="checkbox"
                        checked={showDoctorPatient}
                        onChange={(e) => setShowDoctorPatient(e.target.checked)}
                        className="rounded text-accent"
                      />
                    </label>

                    <label className="flex items-center justify-between text-xs text-ink p-2 bg-surface-subtle rounded border border-line cursor-pointer">
                      <span>Drug Licenses (20B, 21B, FSSAI)</span>
                      <input
                        type="checkbox"
                        checked={showDrugLicenses}
                        onChange={(e) => setShowDrugLicenses(e.target.checked)}
                        className="rounded text-accent"
                      />
                    </label>

                    <label className="flex items-center justify-between text-xs text-ink p-2 bg-surface-subtle rounded border border-line cursor-pointer">
                      <span>Terms & Conditions & Jurisdiction</span>
                      <input
                        type="checkbox"
                        checked={showTerms}
                        onChange={(e) => setShowTerms(e.target.checked)}
                        className="rounded text-accent"
                      />
                    </label>
                  </div>
                </div>
              )}

              {/* Fields & Columns Customization Tab */}
              {activeTab === "fields" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-xs font-semibold text-ink">
                        Document Fields & Columns
                      </h4>
                      <p className="text-xs text-ink-3">
                        Choose visible columns, reorder them, or rename header titles.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleResetColumns}
                      className="text-xs font-semibold text-accent hover:underline cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>

                  {/* Columns List */}
                  <div className="border border-line rounded-lg overflow-hidden divide-y divide-line bg-surface">
                    {customColumns.map((col, idx) => {
                      if (!isPharmacy && (col.id === "batch" || col.id === "expiry")) return null;
                      return (
                        <div key={col.id} className="p-2.5 flex items-center justify-between gap-2 hover:bg-surface-subtle">
                          <div className="flex items-center gap-2 flex-1">
                            <input
                              type="checkbox"
                              id={`col-vis-${col.id}`}
                              checked={col.visible !== false}
                              onChange={() => handleToggleColumnVisibility(col.id)}
                              className="rounded border-line text-accent focus:ring-accent cursor-pointer"
                            />
                            <div className="flex-1">
                              <input
                                type="text"
                                value={col.label}
                                onChange={(e) => handleRenameColumn(col.id, e.target.value)}
                                placeholder="Column Title"
                                className="w-full text-xs font-semibold px-2 py-1 bg-surface-subtle border border-line rounded focus:border-accent focus:outline-none text-ink"
                              />
                            </div>
                            <span className="text-xs font-mono text-ink-3 uppercase bg-canvas px-1.5 py-0.5 rounded">
                              {col.id}
                            </span>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => handleMoveColumn(idx, "up")}
                              className="p-1 rounded text-ink-3 hover:bg-canvas disabled:opacity-30 cursor-pointer"
                              title="Move Column Up"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === customColumns.length - 1}
                              onClick={() => handleMoveColumn(idx, "down")}
                              className="p-1 rounded text-ink-3 hover:bg-canvas disabled:opacity-30 cursor-pointer"
                              title="Move Column Down"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Template & Default Management */}
                  <div className="bg-surface-subtle p-3 rounded-lg border border-line space-y-3">
                    <button
                      type="button"
                      onClick={handleSaveAsStoreDefault}
                      className="w-full flex items-center justify-center gap-1.5 py-2 px-3 bg-accent hover:bg-accent-hover text-accent-ink rounded-lg text-xs font-semibold shadow-xs cursor-pointer transition"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Save as Store Default</span>
                    </button>

                    <div className="pt-2 border-t border-line flex gap-2">
                      <input
                        type="text"
                        value={namedTemplateTitle}
                        onChange={(e) => setNamedTemplateTitle(e.target.value)}
                        placeholder="Template Name (e.g. Rate to Price)"
                        className="flex-1 text-xs px-2.5 py-1.5 bg-surface border border-line rounded-lg text-ink"
                      />
                      <button
                        type="button"
                        onClick={handleSaveAsNamedTemplate}
                        disabled={!namedTemplateTitle.trim()}
                        className="px-3 py-1.5 bg-surface text-ink text-xs font-semibold rounded-lg hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
                      >
                        Save
                      </button>
                    </div>

                    {savedTemplates.length > 0 && (
                      <div className="pt-2 border-t border-line">
                        <label className="block text-xs font-semibold text-ink-2 mb-1">
                          Load Named Template:
                        </label>
                        <select
                          onChange={(e) => handleLoadNamedTemplate(e.target.value)}
                          className="w-full text-xs p-1.5 bg-surface border border-line rounded-lg text-ink"
                          defaultValue=""
                        >
                          <option value="" disabled>Select a named template...</option>
                          {savedTemplates.map((t) => (
                            <option key={t.id} value={t.id}>{t.name}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activeTab === "share" && (
                <div className="space-y-4">
                  <div className="bg-surface-subtle border border-line rounded-lg p-3 text-xs space-y-2">
                    <div className="font-semibold text-ink flex items-center gap-1.5">
                      <FileDown className="w-4 h-4 text-accent" /> Digital PDF Export
                    </div>
                    <p className="text-ink-3">
                      Generates a standalone vector PDF with embedded Roboto TrueType fonts and ₹ glyph.
                    </p>
                    <button
                      type="button"
                      onClick={handleSavePdf}
                      disabled={isSavingPdf}
                      className="w-full py-2.5 bg-accent hover:bg-accent-hover text-accent-ink font-semibold rounded-lg transition shadow flex items-center justify-center gap-2"
                    >
                      <FileDown className="w-4 h-4" /> Save High-Fidelity PDF
                    </button>
                  </div>

                  {/* WhatsApp Share */}
                  <div className="bg-ok-bg border border-ok-line rounded-lg p-3 text-xs space-y-2">
                    <div className="font-semibold text-ok flex items-center gap-1.5">
                      <Smartphone className="w-4 h-4 text-ok" /> WhatsApp Customer Dispatch
                    </div>
                    <p className="text-ok">
                      Dispatches vector PDF invoice and bill summary directly to customer via OpenWA.
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setIsWhatsAppDialogOpen(true)}
                        className="flex-1 py-2 bg-surface hover:bg-surface-hover text-ink font-semibold rounded-lg transition shadow flex items-center justify-center gap-1.5 border border-line"
                      >
                        <Smartphone className="w-3.5 h-3.5" />
                        <span>Send via WhatsApp</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const phone = customerPhone || data.customer_phone || "";
                          whatsappService.openManualShare(phone, data as InvoicePrintData);
                        }}
                        title="Open WhatsApp Web chat directly"
                        className="px-2.5 py-2 border border-ok-line text-ok hover:bg-ok-bg rounded-lg text-xs font-semibold"
                      >
                        Manual Link
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Status Notifications */}
            {statusMessage && (
              <div
                className={`mx-5 mb-3 p-3 rounded-lg text-xs font-semibold flex items-start gap-2 border ${
                  statusMessage.type === "success"
                    ? "bg-ok-bg text-ok border-ok-line"
                    : statusMessage.type === "error"
                    ? "bg-danger-bg text-danger border-danger-line"
                    : "bg-accent-soft text-accent border-accent"
                }`}
              >
                {statusMessage.type === "success" ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <div className="flex-1 min-w-0">
                  <div className="break-words">{statusMessage.text}</div>
                  {statusMessage.type === "error" && (
                    <div className="mt-2 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleExecutePrint()}
                        disabled={isPrinting}
                        className="px-2.5 py-1 bg-danger hover:bg-danger text-accent-ink font-semibold text-xs rounded shadow-sm transition disabled:opacity-50"
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          printerSelectRef.current?.focus();
                        }}
                        className="px-2.5 py-1 bg-surface border border-danger-line text-danger font-semibold text-xs rounded shadow-sm hover:bg-danger-bg transition"
                      >
                        Choose another printer
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Bottom Actions */}
            <div className="p-5 border-t border-line bg-surface-subtle space-y-2.5">
              <div className="flex items-center justify-between text-xs text-ink-3 font-mono">
                <span className="truncate">Printer: {selectedPrinterName || "None"}</span>
                <span>F9 / Ctrl+P</span>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="py-2.5 px-4 text-xs font-semibold text-ink bg-surface border border-line hover:bg-canvas rounded-lg transition"
                >
                  Cancel
                </button>

                <button
                  type="button"
                  onClick={handleExecutePrint}
                  disabled={isPrinting}
                  className="flex-1 py-2.5 px-4 bg-accent hover:bg-accent-hover text-accent-ink font-semibold text-xs rounded-lg transition shadow-lg flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Printer className="w-4 h-4" />
                  {isPrinting ? "Spooling..." : "Print Document (F9)"}
                </button>
              </div>
            </div>

          </div>
        </div>

      </div>

      {/* Hex Dump Diagnostics Modal */}
      {showHexDumpModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
          <div className="bg-surface border border-line rounded-xl shadow-dialog max-w-4xl w-full max-h-[85vh] flex flex-col text-ink">
            <div className="p-4 border-b border-line flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold font-mono text-ok flex items-center gap-2">
                  <span>Raw Spooler Hex Dump Inspection</span>
                </h3>
                <p className="text-xs text-ink-3">
                  Exact byte stream dispatched to &apos;{selectedPrinterName}&apos; (check trailing bytes for 0x0C / form feed).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowHexDumpModal(false)}
                className="p-1 rounded-lg text-ink-3 hover:text-ink hover:bg-surface-hover transition"
              >
                ✕
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1 text-xs text-ink bg-surface-subtle rounded-b whitespace-pre">
              {currentDotMatrixHexDump || "// No raw dot matrix bytes generated."}
            </div>

            <div className="p-3 border-t border-line bg-scrim flex items-center justify-between text-xs text-ink-3">
              <span>End of job setting: <strong className="text-ink">{printerProfile?.endOfJobAction || "stop_immediately"}</strong></span>
              <button
                type="button"
                onClick={() => setShowHexDumpModal(false)}
                className="px-3 py-1.5 bg-surface hover:bg-surface-hover text-ink rounded font-semibold transition"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <WhatsAppDispatchDialog
        isOpen={isWhatsAppDialogOpen}
        invoiceNumber={data.invoice_number}
        customerPhone={customerPhone || data.customer_phone}
        onClose={() => setIsWhatsAppDialogOpen(false)}
        onSend={sendWhatsAppTo}
      />
    </div>
  );
};
