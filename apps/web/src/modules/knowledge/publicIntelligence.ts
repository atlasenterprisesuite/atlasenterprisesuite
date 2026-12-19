// Metadata-only intake for Knowledge Atlas. A canonical URI is not proof of
// publication, authenticity or the truth of a claim. No network or storage here.
export const PUBLIC_SOURCES = ['congress', 'federal-register', 'fred', 'archives'] as const;
export type PublicSource = typeof PUBLIC_SOURCES[number];

const domains = {
  congress: 'legislative',
  'federal-register': 'legal',
  fred: 'economic',
  archives: 'historical'
} as const;

function isoDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.trim() !== value) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function preparePublicRecord(source: string, id: string, observedOn: string) {
  if (!(PUBLIC_SOURCES as readonly string[]).includes(source) || typeof id !== 'string' ||
      id.length > 80 || id.trim() !== id || !isoDay(observedOn)) {
    throw new Error('invalid_public_reference');
  }
  const key = source as PublicSource;
  let url: string;
  if (key === 'congress') {
    const match = /^([1-9][0-9]{0,2})\/(hr|s)\/([1-9][0-9]{0,7})$/.exec(id);
    if (!match) throw new Error('invalid_bill_id');
    const n = Number(match[1]);
    const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' :
      ({1:'st',2:'nd',3:'rd'} as Record<number,string>)[n % 10] || 'th';
    url = 'https://www.congress.gov/bill/' + n + suffix + '-congress/' +
      (match[2] === 'hr' ? 'house-bill' : 'senate-bill') + '/' + match[3];
  } else if (key === 'federal-register') {
    if (!/^\d{4}-\d{5}$/.test(id)) throw new Error('invalid_rule_id');
    url = 'https://www.federalregister.gov/d/' + id;
  } else if (key === 'fred') {
    if (!/^[A-Z][A-Z0-9_]{0,39}$/.test(id)) throw new Error('invalid_series_id');
    url = 'https://fred.stlouisfed.org/series/' + id;
  } else {
    if (!/^[1-9][0-9]{0,15}$/.test(id)) throw new Error('invalid_archive_id');
    url = 'https://catalog.archives.gov/id/' + id;
  }
  return { source: key, id, domain: domains[key], url, observedOn,
    status: 'unverified' as const, privacy: 'metadata-only' as const };
}

export type PublicRecord = ReturnType<typeof preparePublicRecord>;

export async function fingerprintPublicReference(record: PublicRecord): Promise<string> {
  const r = preparePublicRecord(record.source, record.id, record.observedOn);
  const bytes = await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify([r.source,r.id,r.url,r.observedOn])));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

export function publicRecordDraft(record: Pick<PublicRecord,'source'|'id'|'observedOn'>) {
  const r = preparePublicRecord(record.source, record.id, record.observedOn);
  return {
    kind: 'evidence' as const, title: r.domain + ' reference: ' + r.id,
    summary: 'Unverified public reference; no factual claim or document content retained.',
    content: JSON.stringify(r),
    sourceType: 'document' as const, sourceRef: r.url,
    tags: ['public-intelligence',r.domain,'unverified'],
    sensitivity: 'restricted' as const
  };
}

export function comparePublicRecords(first: PublicRecord, second: PublicRecord) {
  const a = preparePublicRecord(first.source, first.id, first.observedOn);
  const b = preparePublicRecord(second.source, second.id, second.observedOn);
  return { status: a.url === b.url ? 'same-reference' : 'different-reference',
    scenario: 'Review official records before assessing impact.', verified: false as const };
}
