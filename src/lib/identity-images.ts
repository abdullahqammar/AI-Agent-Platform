import "server-only";
import { createHash } from "node:crypto";
import sharp from "sharp";

export const imageSlots = {
  logo: "Primary logo",
  alternate: "Logo for dark backgrounds",
  favicon: "Browser icon",
  app: "Application icon",
  sharing: "Social sharing image",
} as const;
export type Slot = keyof typeof imageSlots;
export type Images = Partial<Record<Slot, string>>;
export const slots = Object.keys(imageSlots) as Slot[];
export const imagePath = (digest: string) => `/identity-images/${digest}`;
export const maxImageBytes = 160 * 1024;

export async function prepareImage(file: File, slot: Slot) {
  if (file.size > maxImageBytes || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) return null;
  try {
    const decoder = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 2048 ** 2, failOn: "warning" });
    const { width, height, format, pages } = await decoder.metadata();
    if (`image/${format}` !== file.type || (pages ?? 1) !== 1 || width > 2048 || height > 2048) return null;
    if (slot === "app" || slot === "favicon") {
      if (width !== height || width < (slot === "app" ? 192 : 16)) return null;
    }
    if (slot === "sharing" && (width < 300 || height < 157)) return null;
    const png = await decoder.autoOrient().resize({width: 1200, height: 1200, fit: "inside", withoutEnlargement: true})
      .png().toBuffer();
    if (png.length > 1024 * 1024) return null;
    return { digest: createHash("sha256").update(png).digest("hex"), png: png.toString("base64") };
  } catch {
    return null;
  }
}
