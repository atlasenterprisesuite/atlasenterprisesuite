const CANONICAL_PULL_BASE = 'https://github.com/atlasenterprisesuite/atlasenterprisesuite/pull/';
const MAX_TEXT_LENGTH = 12000;
const MAX_REFERENCES = 20;

export type AtlasChatPullRequestReference = { number: number; href: string };

/**
 * Unverified references only. No URL is taken from a transcript, no request is
 * made, and these references never confer permission or a release status.
 * Re-derive from the currently reviewed text so redaction removes references.
 */
export function extractAtlasPullRequests(text: unknown): AtlasChatPullRequestReference[] {
  if (typeof text !== 'string' || text.length > MAX_TEXT_LENGTH) return [];
  const pattern = /(?:^|[\s([{"'])((?:https:\/\/github\.com\/atlasenterprisesuite\/atlasenterprisesuite\/pull\/|ATLAS[ \t]+PR[ \t]+#)([1-9][0-9]{0,8}))(?=$|[\s)\]}"',.;!?])/gi;
  const seen = new Set<number>();
  const result: AtlasChatPullRequestReference[] = [];
  for (const match of text.matchAll(pattern)) {
    const number = Number(match[2]);
    if (seen.has(number)) continue;
    seen.add(number);
    result.push({ number, href: CANONICAL_PULL_BASE + number });
    if (result.length === MAX_REFERENCES) break;
  }
  return result;
}
