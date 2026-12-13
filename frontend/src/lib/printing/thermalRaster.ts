/**
 * Thermal receipts are printed as a picture of the previewed HTML, so the paper
 * shows the same layout, fonts, ₹ sign and QR code as the screen.
 */

export type ThermalWidthMm = 58 | 80;

/** Printable width of a 203 dpi head: 72mm on an 80mm roll, 48mm on a 58mm roll. */
const PRINT_DOTS: Record<ThermalWidthMm, number> = { 80: 576, 58: 384 };
const PRINT_MM: Record<ThermalWidthMm, number> = { 80: 72, 58: 48 };
const DOTS_PER_MM = 8;

export const DEFAULT_TEAR_OFF_MM = 12;
export const MAX_TEAR_OFF_MM = 60;

export function clampTearOffMm(value: unknown): number {
  const mm = typeof value === "number" ? value : parseFloat(String(value ?? ""));
  if (!Number.isFinite(mm)) return DEFAULT_TEAR_OFF_MM;
  return Math.max(0, Math.min(MAX_TEAR_OFF_MM, Math.round(mm)));
}

export interface ThermalJobOptions {
  autoCut?: boolean;
  cashDrawer?: boolean;
  tearOffMm?: number;
}

/** Feeds the tear-off length (ESC J, in dots) and then cuts if asked to. */
export function thermalTrailerBytes(options?: ThermalJobOptions): number[] {
  const bytes: number[] = [];
  let dots = clampTearOffMm(options?.tearOffMm) * DOTS_PER_MM;
  while (dots > 0) {
    const step = Math.min(255, dots);
    bytes.push(0x1b, 0x4a, step);
    dots -= step;
  }
  // GS V A 0: advance to the cutter, then full cut.
  if (options?.autoCut !== false) bytes.push(0x1d, 0x56, 0x41, 0x00);
  return bytes;
}

export interface RgbaBitmap {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/** Turns an RGBA bitmap into an ESC/POS job of GS v 0 raster bands. */
export function bitmapToEscPos(bitmap: RgbaBitmap, options?: ThermalJobOptions): Uint8Array {
  const { width, height, data } = bitmap;
  const rowBytes = Math.ceil(width / 8);
  const bytes: number[] = [0x1b, 0x40];
  if (options?.cashDrawer) bytes.push(0x1b, 0x70, 0x00, 0x19, 0xfa);

  // Short bands keep small printer buffers from overflowing.
  const BAND = 128;
  for (let top = 0; top < height; top += BAND) {
    const rows = Math.min(BAND, height - top);
    bytes.push(0x1d, 0x76, 0x30, 0x00, rowBytes & 0xff, rowBytes >> 8, rows & 0xff, rows >> 8);
    for (let y = top; y < top + rows; y++) {
      for (let xb = 0; xb < rowBytes; xb++) {
        let packed = 0;
        for (let bit = 0; bit < 8; bit++) {
          const x = xb * 8 + bit;
          if (x >= width) break;
          const i = (y * width + x) * 4;
          const alpha = data[i + 3] / 255;
          const luminance = 255 - alpha * (255 - (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]));
          // Above mid-grey on purpose: thin glyph edges drop out on thermal paper otherwise.
          if (luminance < 170) packed |= 0x80 >> bit;
        }
        bytes.push(packed);
      }
    }
  }

  // A loop rather than push(...spread): the job can be hundreds of kilobytes.
  for (const b of thermalTrailerBytes(options)) bytes.push(b);
  return new Uint8Array(bytes);
}

/** Draws the receipt HTML off screen at the preview's own layout width. */
export async function renderThermalHtml(html: string, widthMm: ThermalWidthMm): Promise<RgbaBitmap> {
  const { default: html2canvas } = await import("html2canvas");

  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  // Scripts in the preview HTML (the Escape relay) must not run here.
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${widthMm + 2}mm;height:10px;border:0;`;
  document.body.appendChild(frame);

  try {
    const doc = frame.contentDocument;
    if (!doc) throw new Error("Receipt renderer is not available");
    doc.open();
    doc.write(html);
    doc.close();
    await doc.fonts?.ready;

    const sheet = doc.querySelector<HTMLElement>(".thermal-paper") ?? doc.body;
    sheet.style.boxShadow = "none";
    sheet.style.border = "none";
    frame.style.height = `${doc.documentElement.scrollHeight}px`;

    const dots = PRINT_DOTS[widthMm];
    const scale = dots / ((PRINT_MM[widthMm] * 96) / 25.4);
    const shot = await html2canvas(sheet, { scale, backgroundColor: "#ffffff", logging: false });

    // Trim the paper's side margins: the head cannot print there anyway.
    const out = document.createElement("canvas");
    out.width = dots;
    out.height = shot.height;
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("Receipt renderer is not available");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(shot, Math.round((dots - shot.width) / 2), 0);
    return ctx.getImageData(0, 0, out.width, out.height);
  } finally {
    frame.remove();
  }
}

export async function buildThermalPrintJob(
  html: string,
  widthMm: ThermalWidthMm,
  options?: ThermalJobOptions
): Promise<Uint8Array> {
  return bitmapToEscPos(await renderThermalHtml(html, widthMm), options);
}
