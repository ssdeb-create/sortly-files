import { apiRequest } from "./api";

export type SummarizeInput = {
  fileName: string;
  mimeType: string;
  excerpt?: string;
  imageDataUrl?: string | null | undefined;
};

export type FileSummary = {
  summary: string;
  keyPoints: string[];
  tags: string[];
};

export async function summarizeFile({ data }: { data: SummarizeInput }): Promise<FileSummary> {
  return apiRequest<FileSummary>("/api/ai/summarize", {
    method: "POST",
    body: data,
  });
}
