/**
 * Decides whether a message is an explicit "yes, place it". This is code, not the
 * model, and it is deliberately strict: anything that also changes the order or
 * asks a question is not an approval.
 */
const YES = /^(yes|yeah|yep|yup|ya|sure|ok|okay|confirm(ed)?|approved?|go ahead|do it|haan|han|haa|ha|ji|theek hai|thik hai|bilkul|place (it|(the|this|my) order)|order (it|kar ?do)|kar ?do|proceed|looks good|perfect|sounds good)\b/;
const FILLER = /\b(yes|yeah|yep|yup|ya|sure|ok|okay|confirm(ed)?|approved?|go ahead|do it|haan|han|haa|ha|ji|theek|thik|hai|bilkul|place|it|the|this|that|my|order|kar|do|de|proceed|looks|sounds|good|perfect|please|pls|now|and|with|i|want|to|thanks|thank|you|great|genie|again|amount|total|for|is|fine|all)\b/g;
const NEGATIVE = /\b(no|not|don'?t|dont|do not|never|nahi|nahin|mat|wait|stop|cancel|hold|later|but|change|instead|unless|if|maybe)\b/;

const tidy = (text: string) => text.trim().toLowerCase().replaceAll(/[.!,\u{1F300}-\u{1FAFF}]/gu, " ").replaceAll(/\s+/g, " ").trim();

export function isExplicitApproval(text: string): boolean {
  const t = tidy(text);
  if (!t || t.length > 90 || t.includes("?") || NEGATIVE.test(t) || !YES.test(t)) return false;
  // Nothing meaningful may be left over, so "yes, make it two" is an edit, not an approval.
  return t.replaceAll(FILLER, " ").replaceAll(/[^a-z0-9]+/g, "") === "";
}
export function isDecline(text: string): boolean {
  return /^(no|nope|nah|not now|not yet|don'?t|do not|stop|wait|hold on|never ?mind|cancel( it| that| this)?$|nahi|nahin|mat karo|later)\b/.test(tidy(text));
}

/** A model-supplied address is only accepted if the user actually typed it. */
export function addressCameFromUser(address: string, userMessages: readonly string[]): boolean {
  const norm = (s: string) => s.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, " ").trim();
  const wanted = norm(address);
  return wanted.length >= 5 && userMessages.some((m) => norm(m).includes(wanted));
}
