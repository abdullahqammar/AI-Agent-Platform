import "server-only";
import { cacheTag } from "next/cache";
import { getConnection } from "@/db/connection";

import type { Images } from "./identity-images";

export const defaultIdentity = {
  name: "AgentFlow",
  tagline: "Built around your business.",
  title: "AgentFlow",
  description: "Your business assistant workspace.",
  social_title: "",
  social_description: "",
  images: {} as Images,
};
export type Identity = typeof defaultIdentity;

async function storedIdentity(): Promise<Identity> {
  "use cache";
  cacheTag("platform-site-identity");
  const [row] = await getConnection()<Identity[]>`
    select name,tagline,title,description,social_title,social_description,images from site_identity_versions order by version desc limit 1`;
  return row ?? defaultIdentity;
}

export async function publicIdentity(): Promise<Identity> {
  try {
    return await storedIdentity();
  } catch {
    console.warn("AgentFlow could not load public site identity.");
    return defaultIdentity;
  }
}

export async function isPlatformAdmin(sessionUserId: string) {
  const [row] = await getConnection()`select 1 from platform_admins where user_id=${sessionUserId}`;
  return Boolean(row);
}
