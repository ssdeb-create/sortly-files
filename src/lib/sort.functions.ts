import { apiRequest } from "./api";

export type FolderHint = {
  name: string;
  description?: string | null | undefined;
};

export type ClassifyInput = {
  fileName: string;
  mimeType: string;
  size: number;
  excerpt?: string;
  imageDataUrl?: string | null | undefined;
  folders?: FolderHint[];
};

export type SortDecision = {
  folder: string;
  folderDescription: string;
  isNewFolder: boolean;
  summary: string;
  tags: string[];
  reason: string;
  confidence: number;
};

export async function classifyFile({ data }: { data: ClassifyInput }): Promise<SortDecision> {
  return apiRequest<SortDecision>("/api/ai/classify", {
    method: "POST",
    body: data,
  });
}
