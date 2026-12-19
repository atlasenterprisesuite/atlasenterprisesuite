export type DialogueReadOutcome = 'found' | 'missing' | 'unknown' | 'cancelled';
export type DialogueDelivery = 'persisted' | 'not_sent' | 'unconfirmed' | 'cancelled';
const PRE_FLIGHT_REJECTIONS = new Set(['dialogue_disabled','dialogue_zero_cost_required','invalid_dialogue_turns','invalid_dialogue_input','dialogue_busy','conversation_not_found','cost_approval_required','cost_policy_denied','capability_unavailable']);
export async function recoverDialogueDelivery({read,delivered,failure,cancelled}: {
  read: () => Promise<DialogueReadOutcome>; delivered: () => boolean; failure: string; cancelled: () => boolean;
}): Promise<DialogueDelivery> {
  if (cancelled()) return 'cancelled';
  const outcome = await read().catch((): DialogueReadOutcome => 'unknown');
  if (cancelled() || outcome === 'cancelled') return 'cancelled';
  if (outcome === 'found' || delivered()) return 'persisted';
  if (outcome === 'missing' && PRE_FLIGHT_REJECTIONS.has(failure)) return 'not_sent';
  return 'unconfirmed';
}
