/** Hand-written deep copy of plain data (structuredClone is unavailable in the Horizon runtime). */
export function cloneDeep<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    for (let i = 0; i < value.length; i++) out[i] = cloneDeep(value[i]);
    return out as unknown as T;
  }
  if (value instanceof Map) {
    const m = new Map();
    value.forEach((v, k) => m.set(cloneDeep(k), cloneDeep(v)));
    return m as unknown as T;
  }
  if (value instanceof Set) {
    const st = new Set();
    value.forEach((v) => st.add(cloneDeep(v)));
    return st as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(src)) out[k] = cloneDeep(src[k]);
  return out as T;
}
