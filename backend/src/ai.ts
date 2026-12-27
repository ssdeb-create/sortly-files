import { z } from "zod";
import { aiMode, config } from "./config.js";

export class AiNotConfiguredError extends Error {
  constructor() {
    super(
      "AI is not configured yet. Add GEMINI_API_KEY (or AI_BASE_URL, AI_API_KEY, and AI_MODEL) in Render environment variables.",
    );
    this.name = "AiNotConfiguredError";
  }
}

export const FolderHintSchema = z.object({
  name: z.string().max(120),
  description: z.string().max(500).nullable().optional(),
});

export const ClassifyInputSchema = z.object({
  fileName: z.string().min(1).max(300),
  mimeType: z.string().max(150).default("application/octet-stream"),
  size: z.number().nonnegative().default(0),
  excerpt: z.string().max(20_000).default(""),
  imageDataUrl: z.string().max(10_000_000).nullable().optional(),
  folders: z.array(FolderHintSchema).max(200).default([]),
});

export const SummarizeInputSchema = z.object({
  fileName: z.string().min(1).max(300),
  mimeType: z.string().max(150).default("application/octet-stream"),
  excerpt: z.string().max(20_000).default(""),
  imageDataUrl: z.string().max(10_000_000).nullable().optional(),
});

const SortDecisionSchema = z.object({
  folder: z.string(),
  folderDescription: z.string(),
  isNewFolder: z.boolean(),
  summary: z.string(),
  tags: z.array(z.string()),
  reason: z.string(),
  confidence: z.number(),
});

const FileSummarySchema = z.object({
  summary: z.string(),
  keyPoints: z.array(z.string()),
  tags: z.array(z.string()),
});

export type SortDecision = z.infer<typeof SortDecisionSchema>;
export type FileSummary = z.infer<typeof FileSummarySchema>;

const CLASSIFY_JSON_SCHEMA = {
  type: "object",
  properties: {
    folder: { type: "string" },
    folderDescription: { type: "string" },
    isNewFolder: { type: "boolean" },
    summary: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    reason: { type: "string" },
    confidence: { type: "number" },
  },
  required: [
    "folder",
    "folderDescription",
    "isNewFolder",
    "summary",
    "tags",
    "reason",
    "confidence",
  ],
};

const SUMMARIZE_JSON_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    keyPoints: { type: "array", items: { type: "string" } },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["summary", "keyPoints", "tags"],
};

function parseDataUrl(dataUrl: string | null | undefined): { mimeType: string; data: string } | null {
  if (!dataUrl) return null;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) return null;
  return {
    mimeType: match[1]!,
    data: match[2]!.replace(/\s+/g, ""),
  };
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) return JSON.parse(fenced[1].trim());
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error("Model did not return valid JSON.");
  }
}

async function callGemini(params: {
  system: string;
  prompt: string;
  imageDataUrl: string | null | undefined;
  schema: Record<string, unknown>;
}): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    config.geminiModel,
  )}:generateContent`;

  const parts: Array<Record<string, unknown>> = [{ text: params.prompt }];
  const parsedImage = parseDataUrl(params.imageDataUrl);
  if (parsedImage) {
    parts.push({
      inline_data: {
        mime_type: parsedImage.mimeType,
        data: parsedImage.data,
      },
    });
  }

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": config.geminiApiKey!,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: params.system }],
      },
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
        responseJsonSchema: params.schema,
      },
    }),
  });

  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new Error(`Gemini API error (${res.status}): ${detail}`);
  }

  const payload = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = payload.candidates?.[0]?.content?.parts
    ?.map((p) => p.text ?? "")
    .join("")
    .trim();
  if (!text) throw new Error("Gemini returned an empty response.");
  return text;
}

async function callOpenAiCompatible(params: {
  system: string;
  prompt: string;
  imageDataUrl: string | null | undefined;
  schemaHint: string;
}): Promise<string> {
  const content: Array<Record<string, unknown>> = [
    {
      type: "text",
      text: `${params.prompt}\n\nRespond with a single JSON object matching this shape:\n${params.schemaHint}`,
    },
  ];
  const parsedImage = parseDataUrl(params.imageDataUrl);
  if (parsedImage) {
    content.push({
      type: "image_url",
      image_url: { url: `data:${parsedImage.mimeType};base64,${parsedImage.data}` },
    });
  }

  const res = await fetch(`${config.aiBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.aiApiKey!}`,
    },
    body: JSON.stringify({
      model: config.aiModel,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: params.system },
        { role: "user", content },
      ],
    }),
  });

  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new Error(`AI API error (${res.status}): ${detail}`);
  }

  const payload = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = payload.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("AI provider returned an empty response.");
  return text;
}

async function generateJson(params: {
  system: string;
  prompt: string;
  imageDataUrl: string | null | undefined;
  schema: Record<string, unknown>;
  schemaHint: string;
}): Promise<unknown> {
  const mode = aiMode();
  if (mode === "unconfigured") throw new AiNotConfiguredError();

  const rawText =
    mode === "gemini"
      ? await callGemini(params)
      : await callOpenAiCompatible(params);

  return extractJsonObject(rawText);
}

export async function classifyFileWithAI(
  data: z.infer<typeof ClassifyInputSchema>,
): Promise<SortDecision> {
  const existing = data.folders.length
    ? data.folders
        .map((f) => `- ${f.name}${f.description ? `: ${f.description}` : ""}`)
        .join("\n")
    : "(none yet)";

  const system = [
    "You are a filing assistant that sorts files by their CONTENT, not by file extension.",
    "Pick the single best existing folder when one clearly fits the content.",
    "If no existing folder fits, invent a new, short topical folder name for that domain",
    "(e.g. 'Tax & Finance', 'Medical Records', 'Travel', 'Machine Learning Papers').",
    "Folder names: 1-3 words, Title Case, no emojis, no dates.",
    "Keep the summary under 200 characters and return at most 5 short lowercase tags.",
    "Set isNewFolder true only when the folder is not in the existing list.",
    "confidence is between 0 and 1.",
  ].join(" ");

  const prompt = [
    `File name: ${data.fileName}`,
    `Type: ${data.mimeType}`,
    `Size: ${data.size} bytes`,
    `Existing folders:\n${existing}`,
    data.excerpt
      ? `Content excerpt:\n"""\n${data.excerpt.slice(0, 8000)}\n"""`
      : "Content excerpt: (not extractable — judge from name, type and any image provided)",
  ].join("\n\n");

  const raw = await generateJson({
    system,
    prompt,
    imageDataUrl: data.imageDataUrl,
    schema: CLASSIFY_JSON_SCHEMA,
    schemaHint: JSON.stringify({
      folder: "string",
      folderDescription: "string",
      isNewFolder: true,
      summary: "string",
      tags: ["string"],
      reason: "string",
      confidence: 0.85,
    }),
  });

  const parsed = SortDecisionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      folder: "Unsorted",
      folderDescription: "Files the assistant could not classify",
      isNewFolder: true,
      summary: "",
      tags: [],
      reason: "The assistant could not read this file's content.",
      confidence: 0,
    };
  }

  return {
    folder: parsed.data.folder.trim() || "Unsorted",
    folderDescription: parsed.data.folderDescription ?? "",
    isNewFolder: Boolean(parsed.data.isNewFolder),
    summary: (parsed.data.summary ?? "").slice(0, 240),
    tags: (parsed.data.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 5),
    reason: parsed.data.reason ?? "",
    confidence: Math.max(0, Math.min(1, Number(parsed.data.confidence) || 0.5)),
  };
}

export async function summarizeFileWithAI(
  data: z.infer<typeof SummarizeInputSchema>,
): Promise<FileSummary> {
  const system = [
    "You summarize a single file for someone skimming it inside a file manager.",
    "Write a plain, concrete summary of what the file actually contains (max 320 characters).",
    "Then give 2-5 short key points (max 90 characters each) and at most 5 lowercase tags.",
    "Never invent details that are not in the content.",
  ].join(" ");

  const prompt = [
    `File name: ${data.fileName}`,
    `Type: ${data.mimeType}`,
    data.excerpt
      ? `Content:\n"""\n${data.excerpt.slice(0, 12000)}\n"""`
      : "Content: (not extractable as text — judge from the name, type and any image provided)",
  ].join("\n\n");

  const raw = await generateJson({
    system,
    prompt,
    imageDataUrl: data.imageDataUrl,
    schema: SUMMARIZE_JSON_SCHEMA,
    schemaHint: JSON.stringify({
      summary: "string",
      keyPoints: ["string"],
      tags: ["string"],
    }),
  });

  const parsed = FileSummarySchema.safeParse(raw);
  if (!parsed.success) {
    return { summary: "", keyPoints: [], tags: [] };
  }

  return {
    summary: (parsed.data.summary ?? "").trim().slice(0, 400),
    keyPoints: (parsed.data.keyPoints ?? []).filter(Boolean).slice(0, 5),
    tags: (parsed.data.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 5),
  };
}
