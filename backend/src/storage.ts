import crypto from "node:crypto";
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "./config.js";

let _s3: S3Client | undefined;

export function getS3Client(): S3Client {
  if (!_s3) {
    if (!config.s3Endpoint || !config.s3AccessKeyId || !config.s3SecretAccessKey) {
      throw new Error(
        "Object storage is not configured (AWS_ENDPOINT_URL_S3, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY).",
      );
    }
    _s3 = new S3Client({
      endpoint: config.s3Endpoint,
      region: config.s3Region,
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: {
        accessKeyId: config.s3AccessKeyId,
        secretAccessKey: config.s3SecretAccessKey,
      },
    });
  }
  return _s3;
}

export function slugifyFileName(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return (clean || "file").slice(0, 80);
}

export function buildStorageKey(userId: string, fileName: string): string {
  return `${userId}/${crypto.randomUUID()}-${slugifyFileName(fileName)}`;
}

export function isOwnedKey(userId: string, key: string): boolean {
  if (!key.startsWith(`${userId}/`)) return false;
  if (key.includes("..") || key.includes("\\")) return false;
  return key.length > userId.length + 1;
}

export async function createPresignedUploadUrl(
  key: string,
  contentType: string,
  expiresIn = 600,
): Promise<string> {
  const s3 = getS3Client();
  return getSignedUrl(
    s3,
    new PutObjectCommand({
      Bucket: config.storageBucket,
      Key: key,
      ContentType: contentType,
    }),
    { expiresIn },
  );
}

export async function createPresignedDownloadUrl(
  key: string,
  fileName: string,
  contentType: string,
  download = false,
  expiresIn = 600,
): Promise<string> {
  const s3 = getS3Client();
  const safeName = fileName.replace(/["\\\r\n]/g, "_").slice(0, 150) || "file";
  const disposition = download ? `attachment; filename="${safeName}"` : `inline; filename="${safeName}"`;
  return getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: config.storageBucket,
      Key: key,
      ResponseContentDisposition: disposition,
      ResponseContentType: contentType || "application/octet-stream",
    }),
    { expiresIn },
  );
}

export async function removeStorageObjects(keys: string[]): Promise<void> {
  const unique = [...new Set(keys.filter(Boolean))];
  if (unique.length === 0) return;
  const s3 = getS3Client();
  if (unique.length === 1) {
    await s3.send(
      new DeleteObjectCommand({
        Bucket: config.storageBucket,
        Key: unique[0]!,
      }),
    );
    return;
  }
  for (let i = 0; i < unique.length; i += 1000) {
    const batch = unique.slice(i, i + 1000);
    await s3.send(
      new DeleteObjectsCommand({
        Bucket: config.storageBucket,
        Delete: {
          Objects: batch.map((Key) => ({ Key })),
          Quiet: true,
        },
      }),
    );
  }
}
