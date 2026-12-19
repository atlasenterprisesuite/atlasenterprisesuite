import { describe, expect, it } from 'vitest';
import { preparePublicRecord, publicRecordDraft, comparePublicRecords } from '../../apps/web/src/modules/knowledge/publicIntelligence';

describe('public intelligence metadata boundary', () => {
  const date = '2026-12-19';
  it('never promotes public references to verified factual evidence', () => {
    const record = preparePublicRecord('congress', '119/hr/4405', date);
    expect(record.status).toBe('unverified');
    expect(publicRecordDraft(record)).toMatchObject({ kind: 'evidence', sourceType: 'document', sensitivity: 'restricted' });
    expect(comparePublicRecords(record, record).verified).toBe(false);
  });
  it('rejects arbitrary URLs, free text, and invalid dates', () => {
    expect(() => preparePublicRecord('archives', 'Private name', date)).toThrow();
    expect(() => preparePublicRecord('fred', 'https://example.org', date)).toThrow();
    expect(() => preparePublicRecord('fred', 'GDP', '2026-02-30')).toThrow();
  });
});
