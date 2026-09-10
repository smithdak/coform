/** Also handles selecting the same proposal link twice without a URL change. */
export function focusProposalCard(proposalId: string): boolean {
  const card = document.getElementById(`proposal-${proposalId}`);
  if (!card) return false;
  const history = card.closest('details');
  if (history) history.open = true;
  card.scrollIntoView({ block: 'center' });
  card.focus({ preventScroll: true });
  return true;
}
