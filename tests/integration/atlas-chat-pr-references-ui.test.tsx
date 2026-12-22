import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChatPullRequestReferences } from '../../apps/web/src/modules/knowledge/ChatPullRequestReferences';

describe('ATLAS chat pull request references', () => {
  it('shows only unverified canonical GitHub links and removes links after redaction', () => {
    const { rerender } = render(<ChatPullRequestReferences text="ATLAS PR #1120. https://example.org/pull/3" />);
    const link = screen.getByRole('link', { name: 'ATLAS PR #1120 (GitHub)' });
    expect(link.getAttribute('href')).toBe('https://github.com/atlasenterprisesuite/atlasenterprisesuite/pull/1120');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByText(/unverified/)).toBeTruthy();
    rerender(<ChatPullRequestReferences text="Redacted conversation" />);
    expect(screen.queryByRole('link')).toBeNull();
  });
});
