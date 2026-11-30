const names = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

export function preferenceRetentionDays(): number | undefined {
  const raw = process.env.AGENTFLOW_CUSTOMER_PREFERENCE_DAYS;
  if (!raw || !/^[1-9][0-9]{0,2}$/.test(raw)) return;
  const days = Number(raw);
  if (days <= 365) return days;
}

export function preferredLanguages() {
  const options = process.env.AGENTFLOW_CUSTOMER_PREFERENCE_LANGUAGES ?? "en,ur,ar,es";
  const allowed = new Map<string, string>();
  for (const option of options.split(",")) {
    const code = option.trim().toLowerCase();
    if (!/^[a-z]{2,8}(-[a-z0-9]{1,8}){0,5}$/.test(code)) continue;
    try {
      const label = names.of(code);
      if (label) allowed.set(code, label);
    } catch {
      continue;
    }
  }
  return allowed;
}
