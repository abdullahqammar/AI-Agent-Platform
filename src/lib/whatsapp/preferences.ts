import { z } from "zod";

export const preferredLanguage = z.enum(["en", "ur", "ar", "es"]);
export const languageLabel = { en: "English", ur: "Urdu", ar: "Arabic", es: "Spanish" } as const;
