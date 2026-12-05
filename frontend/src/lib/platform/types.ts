/**
 * WEB-002 — the capability surface one front end needs from whatever hosts it.
 *
 * A screen asks for a service (print this, save that, read the device token) and
 * never learns whether a shell answered or the browser improvised. `kind` exists
 * for the rare label that must say where it ran, not for branching behaviour.
 */

export type PlatformKind = "tauri" | "browser";

export interface PrintRequest {
  html?: string;
  pdfBase64?: string;
  rawBytes?: number[];
  printer?: string;
  paperSize?: "thermal" | "a4";
  documentType?: string;
  documentNumber?: string;
  copies?: number;
  silent?: boolean;
  autoCut?: boolean;
  cashDrawer?: boolean;
}

export interface PrintOutcome {
  sent: boolean;
  via: "native" | "window" | "unavailable";
  jobId?: string;
  error?: string;
}

export interface SaveFileRequest {
  filename: string;
  /** A download needs an ArrayBuffer-backed view, which is what a generated file is. */
  data: string | Uint8Array<ArrayBuffer>;
  mimeType?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface SaveFileOutcome {
  saved: boolean;
  via: "dialog" | "download" | "unavailable";
  path?: string;
  error?: string;
}

export interface TokenStore {
  /** Where a token physically lives, so a UI can say whether it survives a restart. */
  readonly location: "os-vault" | "memory";
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface UpdaterState {
  supported: boolean;
  available: boolean;
  status: string;
  error?: string;
}

export interface PlatformAdapter {
  readonly kind: PlatformKind;
  readonly print: {
    listPrinters(): Promise<string[]>;
    send(job: PrintRequest): Promise<PrintOutcome>;
  };
  readonly tokens: TokenStore;
  readonly files: {
    save(request: SaveFileRequest): Promise<SaveFileOutcome>;
    open(path: string): Promise<boolean>;
    reveal(path: string): Promise<boolean>;
  };
  readonly scanner: {
    /** Both hosts take the barcode gun as keystrokes into the focused field. */
    readonly mode: "keyboard-wedge";
    readonly native: boolean;
  };
  readonly updater: {
    readonly enabled: boolean;
    check(endpoint?: string): Promise<UpdaterState>;
    install(endpoint?: string): Promise<UpdaterState>;
    onStatus(handler: (state: UpdaterState) => void): Promise<() => void>;
  };
  readonly window: {
    /** The shell's own menu asking the app to route somewhere; no-op in a browser. */
    onNavigate(handler: (target: string) => void): Promise<() => void>;
    openExternal(url: string): Promise<boolean>;
    relaunch(): Promise<boolean>;
  };
}
