// Council synthesizer / judge for the ATLAS megaorchestrator (§3.1.2).
// The judge is ATLAS: deterministic rules only. The synthesizer never invents text
// — every statement in the output is quoted verbatim from a contribution — and it
// never claims a consensus: there is no `decision` field, disagreements and
// unresolved parts are marked explicitly. A designated synthesizer provider is a
// future step; v1 uses rules only, which is stricter than the design's
// "rules + designated synthesizer".

const LABEL = Object.freeze({
  'atlas-local': 'ATLAS Local',
  openai: 'OpenAI',
  bedrock: 'OpenAI on Amazon Bedrock',
  gemini: 'Gemini',
  anthropic: 'Claude / Anthropic',
  grok: 'Grok / xAI',
  deepseek: 'DeepSeek',
  mistral: 'Mistral',
  qwen: 'Qwen',
  'codex-sovereign': 'Codex Sovereign',
  'atlas-copilot-engineer': 'Copilot Engineer',
});

const CONTRAST_MARKERS = Object.freeze([
  'sin embargo', 'however', 'no obstante', 'en cambio', 'por el contrario',
  'on the other hand', 'aunque', 'although', 'no estoy de acuerdo', 'disagree',
  'en desacuerdo', 'por contra',
]);

function fail(code, status = 400, details = {}) {
  return Object.assign(new Error(code), { code, status, ...details });
}

function splitStatements(text) {
  const out = [];
  for (const line of String(text || '').split(/\n+/)) {
    for (const part of line.split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ0-9("])/)) {
      const statement = part.trim();
      if (statement) out.push(statement);
    }
  }
  return out;
}

function normalize(statement) {
  return statement
    .toLowerCase()
    .replace(/[.,;:!?()"'«»¿¡]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(normalized) {
  return normalized.split(' ').filter(Boolean);
}

function jaccard(a, b) {
  const setA = new Set(tokens(a));
  const setB = new Set(tokens(b));
  if (!setA.size || !setB.size) return 0;
  let shared = 0;
  for (const token of setA) if (setB.has(token)) shared += 1;
  return shared / new Set([...setA, ...setB]).size;
}

function statementsAgree(left, right) {
  if (left === right) return true;
  if (tokens(left).length < 2 || tokens(right).length < 2) return false;
  return jaccard(left, right) >= 0.8;
}

function hasContrastMarker(normalized) {
  return CONTRAST_MARKERS.some((marker) => normalized.includes(marker));
}

function label(provider) {
  return LABEL[provider] || provider;
}

export function synthesizeCouncil({ contributions = [], task = null } = {}) {
  const list = [...contributions];
  if (list.length < 2) {
    throw fail('council_single_contributor', 409, { contributions: list.length, minimum_providers: 2 });
  }
  const perProvider = list.map((item) => ({
    provider: item.provider,
    model: item.model || null,
    kind: item.kind || 'provider',
    statements: splitStatements(item.text),
  }));
  const normalized = perProvider.map((entry) => ({
    ...entry,
    normalized: entry.statements.map((statement) => normalize(statement)),
  }));
  const agreements = [];
  const seen = new Set();
  for (let i = 0; i < normalized.length; i += 1) {
    for (let j = 0; j < normalized[i].normalized.length; j += 1) {
      const key = `${i}:${j}`;
      if (seen.has(key)) continue;
      const providers = [normalized[i].provider];
      let best = normalized[i].statements[j];
      for (let k = 0; k < normalized.length; k += 1) {
        if (k === i) continue;
        for (let m = 0; m < normalized[k].normalized.length; m += 1) {
          if (statementsAgree(normalized[i].normalized[j], normalized[k].normalized[m])) {
            providers.push(normalized[k].provider);
            seen.add(`${k}:${m}`);
            if (normalized[k].statements[m].length > best.length) best = normalized[k].statements[m];
          }
        }
      }
      if (providers.length >= 2) {
        seen.add(key);
        agreements.push(Object.freeze({ text: best, providers: Object.freeze([...new Set(providers)]) }));
      }
    }
  }
  const disagreements = [];
  for (const entry of normalized) {
    entry.statements.forEach((statement, index) => {
      if (hasContrastMarker(entry.normalized[index])) {
        disagreements.push(Object.freeze({ text: statement, provider: entry.provider }));
      }
    });
  }
  const unresolved = [];
  if (agreements.length === 0) {
    unresolved.push(Object.freeze({
      text: 'No shared statement was found across providers; positions differ.',
      providers: Object.freeze(perProvider.map((entry) => entry.provider)),
      reason: 'no_common_ground',
    }));
  }
  const provenance = perProvider.map((entry) => Object.freeze({
    provider: entry.provider,
    model: entry.model,
    kind: entry.kind,
    statements: entry.statements.length,
  }));
  const lines = [];
  lines.push('## Acuerdos');
  if (agreements.length) {
    for (const agreement of agreements) lines.push(`- ${agreement.text} (${agreement.providers.map(label).join(', ')})`);
  } else {
    lines.push('No se encontraron acuerdos entre proveedores.');
  }
  lines.push('', '## Posiciones por proveedor');
  for (const entry of perProvider) {
    lines.push(`### ${label(entry.provider)}${entry.kind === 'participant' ? ' (participante)' : ''}`);
    for (const statement of entry.statements) lines.push(`- ${statement}`);
  }
  lines.push('', '## Desacuerdos');
  if (disagreements.length) {
    for (const item of disagreements) lines.push(`- ${item.text} (${label(item.provider)})`);
  } else {
    lines.push('Ninguno detectado.');
  }
  lines.push('', '## Sin resolver');
  if (unresolved.length) {
    for (const item of unresolved) lines.push(`- ${item.text} (${item.providers.map(label).join(', ')})`);
  } else {
    lines.push('Ninguno.');
  }
  return Object.freeze({
    text: lines.join('\n'),
    agreements: Object.freeze(agreements),
    disagreements: Object.freeze(disagreements),
    unresolved: Object.freeze(unresolved),
    provenance: Object.freeze(provenance),
    contributors: Object.freeze(perProvider.map((entry) => entry.provider)),
    task: task || null,
  });
}
