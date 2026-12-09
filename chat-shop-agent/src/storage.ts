import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { config } from "./config.ts";

let s3: S3Client | null = null;

/** Stores a file and returns a public URL for it. Works with S3 and Cloudflare R2. */
export async function putPublic(key: string, body: Buffer | string, contentType: string): Promise<string> {
  const c = config.storage;
  if (c.driver === "s3") {
    s3 ??= new S3Client({
      region: c.region,
      endpoint: c.endpoint || undefined,
      credentials: c.accessKeyId ? { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } : undefined,
    });
    await s3.send(new PutObjectCommand({ Bucket: c.bucket, Key: key, Body: body, ContentType: contentType }));
    if (!c.publicBaseUrl) throw new Error("STORAGE_PUBLIC_BASE_URL is required with STORAGE_DRIVER=s3");
    return `${c.publicBaseUrl}/${key}`;
  }
  const file = path.join(c.localDir, "files", key);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, body);
  return `${c.selfBaseUrl}/files/${key}`;
}
