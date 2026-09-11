/** A bounded preview keeps the current destination and pending responses reachable. */
export function navigationPreview<T extends { id: string }>(items: T[], selectedId?: string | null, needsAttention: (item: T) => boolean = () => false, limit = 3): T[] {
  const selected = items.find(item => item.id === selectedId);
  const priority = [...(selected ? [selected] : []), ...items.filter(needsAttention), ...items];
  const included = new Set([...new Set(priority.map(item => item.id))].slice(0, limit));
  return items.filter(item => included.has(item.id));
}
