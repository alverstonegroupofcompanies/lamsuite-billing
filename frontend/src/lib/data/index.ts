/**
 * The data-access seam (plan §5.1). Screens import from here, never from a
 * service that reaches the network on its own. Phase 2 adds offline
 * implementations beside these and swaps them at the seam.
 */
export * from "./types";
export * from "./commands";
export * from "./transport";
export * from "./serverDocuments";
export * from "./serverMasters";
export * from "./serverSearch";
export * from "./serverDrafts";
export * from "./serverHeldBills";
export * from "./serverInvoice";
export * from "./serverTender";
export * from "./serverStaff";
export * from "./serverShift";
export * from "./serverHealth";
export * from "./writeResolver";
export * from "./connectionStore";
export * from "./connectionBackoff";
export * from "./memoryCache";
export * from "./liveNotices";
export * from "./useConnection";
export * from "./draftAutosave";
export * from "./draftRecovery";
export * from "./canonicalReceipt";
export * from "./uncertainSavesStore";
export * from "./billingBlock";
