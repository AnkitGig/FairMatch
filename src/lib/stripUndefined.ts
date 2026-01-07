export function stripUndefinedDeep<T>(obj: T): T {
  if (Array.isArray(obj)) {
    return obj.filter((v) => v !== undefined).map(stripUndefinedDeep) as unknown as T;
  }
  if (obj && typeof obj === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v === undefined) continue; // por qué: Firestore no acepta undefined
      out[k] = stripUndefinedDeep(v as unknown);
    }
    return out as T;
  }
  return obj;
}
