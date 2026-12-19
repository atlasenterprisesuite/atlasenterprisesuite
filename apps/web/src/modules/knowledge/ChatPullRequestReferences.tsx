import { extractAtlasPullRequests } from './extractChatPullRequests';

/** Read-only navigation: no background network request or workflow action. */
export function ChatPullRequestReferences({ text }: { text: unknown }) {
  const references = extractAtlasPullRequests(text);
  if (references.length === 0) return null;
  return <div>
    <p className="muted">Referenced ATLAS pull requests (unverified). Open a reference to inspect its current status on GitHub. A mention does not prove association, authorization, or completion.</p>
    <ul aria-label="Unverified ATLAS pull request references">
      {references.map(reference => <li key={reference.number}>
        <a href={reference.href} target="_blank" rel="noopener noreferrer">ATLAS PR #{reference.number} (GitHub)</a>
      </li>)}
    </ul>
  </div>;
}
