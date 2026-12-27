const TEXTUAL = [
  "text/",
  "application/json",
  "application/xml",
  "application/javascript",
  "application/x-yaml",
  "application/sql",
];

const TEXT_EXTENSIONS = [
  "txt","md","csv","tsv","json","xml","yml","yaml","html","htm","css","js","jsx","ts","tsx",
  "py","rb","go","rs","java","c","h","cpp","sh","sql","log","ini","toml","env","srt","vtt",
];

export function isTextual(file: { type: string; name: string }) {
  if (TEXTUAL.some((t) => file.type.startsWith(t))) return true;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return TEXT_EXTENSIONS.includes(ext);
}

export function isImage(file: { type: string }) {
  return file.type.startsWith("image/");
}

async function readAsDataUrl(file: Blob) {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Very light PDF text scrape: pulls readable strings out of the raw bytes. */
async function scrapePdf(file: Blob) {
  const buf = new Uint8Array(await file.slice(0, 400_000).arrayBuffer());
  let raw = "";
  for (let i = 0; i < buf.length; i++) raw += String.fromCharCode(buf[i]!);
  const chunks = raw.match(/\((?:\\.|[^\\()]){3,}\)/g) ?? [];
  const text = chunks
    .map((c) => c.slice(1, -1).replace(/\\[nrt]/g, " ").replace(/\\(.)/g, "$1"))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 40 ? text.slice(0, 6000) : "";
}

export type Extraction = { excerpt: string; imageDataUrl: string | null };

/** Downscale images for fast, small AI payloads (stays well under Vercel's 4.5 MB limit). */
export async function imageToAiDataUrl(file: Blob, maxSide = 1024): Promise<string> {
  if (typeof document !== "undefined" && typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, width, height);
        bitmap.close();
        return canvas.toDataURL("image/jpeg", 0.8);
      }
      bitmap.close();
    } catch {
      // Fall back to raw data URL for unsupported formats
    }
  }
  return readAsDataUrl(file);
}

export async function extractContent(file: File): Promise<Extraction> {
  try {
    if (isImage(file) && file.size < 15_000_000) {
      return { excerpt: "", imageDataUrl: await imageToAiDataUrl(file) };
    }
    if (isTextual(file)) {
      const text = await file.slice(0, 200_000).text();
      return { excerpt: text.slice(0, 8000), imageDataUrl: null };
    }
    if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
      return { excerpt: await scrapePdf(file), imageDataUrl: null };
    }
  } catch {
    // fall through to name-only classification
  }
  return { excerpt: "", imageDataUrl: null };
}

export function formatBytes(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}