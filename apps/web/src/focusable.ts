/** Native disclosures can retain client rects for descendants that cannot take focus. */
function canTabTo(element: HTMLElement) {
  if (element.tabIndex < 0 || element.matches(':disabled') || !element.getClientRects().length || element.closest('[inert], [hidden]')) return false;
  if (getComputedStyle(element).visibility !== 'visible') return false;
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor.tagName !== 'DETAILS' || ancestor.hasAttribute('open')) continue;
    const summary = Array.from(ancestor.children).find(child => child.tagName === 'SUMMARY');
    if (!summary?.contains(element)) return false;
  }
  return true;
}

export function tabbableElements(container: ParentNode | null) {
  return Array.from(container?.querySelectorAll<HTMLElement>('button, a[href], input, textarea, select, summary, [contenteditable="true"], [tabindex]') ?? []).filter(canTabTo);
}
