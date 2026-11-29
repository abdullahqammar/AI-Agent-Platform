"use server";

import { notFound, redirect } from "next/navigation";
import { revalidatePath, updateTag } from "next/cache";
import { z } from "zod";
import { getConnection } from "@/db/connection";
import { verifiedSession } from "@/lib/workspace";
import { defaultIdentity, type Identity } from "@/lib/platform-identity";

import { prepareImage, slots } from "@/lib/identity-images";

const fields = z.object({
  name: z.string().trim().min(1).max(80),
  tagline: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(120),
  social_title: z.string().trim().max(120).default(""),
  social_description: z.string().trim().max(320).default(""),
  description: z.string().trim().min(1).max(320),
});

export async function saveIdentity(expectedVersion: number, form: FormData) {
  const session = await verifiedSession();
  if (!session) notFound();
  const outcome = await getConnection().begin(async tx => {
    // A concurrent revocation must either precede or follow this entire edit.
    const [admin] = await tx`select user_id from platform_admins where user_id=${session.user.id} for share`;
    if (!admin) return "denied";
    const parsed = fields.safeParse(Object.fromEntries(form));
    if (!parsed.success) return "invalid";
    await tx`lock table site_identity_versions in share row exclusive mode`;
    const [row] = await tx<(Identity & { version: number })[]>`
      select version,name,tagline,title,description,social_title,social_description,images from site_identity_versions order by version desc limit 1`;
    const version = row?.version ?? 0;
    if (version !== expectedVersion) return "stale";
    const prior = row ?? defaultIdentity;
    const next = parsed.data;
    const images = { ...prior.images };
    const prepared = [];
    for (const slot of slots) {
      const file = form.get(slot);
      if (file instanceof File && file.size) {
        if (form.has(`remove_${slot}`)) return "image";
        const image = await prepareImage(file, slot);
        if (!image) return "image";
        images[slot] = image.digest;
        prepared.push(image);
      } else if (form.has(`remove_${slot}`)) {
        delete images[slot];
      }
    }
    if ((Object.keys(next) as (keyof typeof next)[]).every(key => next[key] === prior[key])
        && slots.every(slot => images[slot] === prior.images[slot])) return "same";
    for (const image of prepared) {
      await tx`insert into site_identity_images(digest,png) values(${image.digest},${image.png})
        on conflict (digest) do nothing`;
    }
    await tx`insert into site_identity_versions(version,actor_id,name,tagline,title,description,social_title,social_description,images)
      values(${version+1},${session.user.id},${next.name},${next.tagline},${next.title},${next.description},
             ${next.social_title},${next.social_description},${JSON.stringify(images)}::text::jsonb)`;
    return "saved";
  });
  if (outcome === "denied") notFound();
  if (outcome === "saved") {
    updateTag("platform-site-identity");
    revalidatePath("/", "layout");
  }
  redirect("/admin/settings/site-identity?notice=" + outcome);
}
