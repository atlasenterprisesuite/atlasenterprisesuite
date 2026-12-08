// Deterministic task classifier, v1 (Addendum B.2.1 — Nemotron 3.5 Decision pattern).
// Pure rules over intent + keywords (Spanish and English); no model is called.
// It NEVER decides alone on write actions: any write signal escalates to council.
// A small designated classifier model may replace these rules later; the interface
// (classifyTask returning task/confidence/signals/escalate_to_council) stays the same.

const SIGNALS = Object.freeze({
  finance: ['financ', 'contab', 'presupuesto', 'budget', 'factura', 'invoice', 'nomina', 'nómina', 'payroll', 'impuesto', 'tax', 'tesorer', 'treasury', 'flujo de caja', 'cash flow', 'balance', 'auditor'],
  health: ['salud', 'health', 'paciente', 'patient', 'clinic', 'clínic', 'medic', 'médic', 'hospital', 'doctor', 'enfermer', 'sintoma', 'síntoma', 'symptom', 'diagnos', 'tratamiento', 'treatment'],
  legal: ['legal', 'contrato', 'contract', 'clausul', 'cláusul', 'clause', 'demanda', 'lawsuit', 'litigio', 'normativa', 'regulaci', 'regulation', 'cumplimiento', 'compliance', 'abogado', 'lawyer'],
  long_code: ['refactor', 'migraci', 'migration', 'reescrib', 'rewrite', 'codigo largo', 'código largo', 'long code', 'legacy', 'monolito', 'ultralargo', 'ultra-largo'],
  from_scratch_code: ['nuevo modulo', 'nuevo módulo', 'new module', 'crear modulo', 'crear módulo', 'desde cero', 'from scratch', 'nuevo componente', 'new component'],
  computer_use: ['device os', 'vision', 'visión', 'camara', 'cámara', 'camera', 'computer use', 'pantalla', 'screen', 'escritorio', 'desktop', 'dispositivo', 'device', 'robot'],
  orchestration: ['orquest', 'orchestrat', 'agente', 'agent', '777', 'megaorquestador', 'megaorchestrator', 'multi-agente', 'multi-agent', 'flujo', 'workflow', 'automatizaci', 'automation', 'coordinar', 'coordinate'],
});

const WRITE_SIGNALS = Object.freeze([
  'crea', 'create', 'actualiza', 'update', 'modifica', 'modify', 'elimina', 'delete', 'borra',
  'despliega', 'deploy', 'escrib', 'write', 'corrig', 'corrige', 'fix', 'implementa', 'implement',
  'merge', 'pull request', 'publica', 'publish', 'guarda', 'save', 'genera codigo', 'genera código',
]);

const COUNCIL_SIGNALS = Object.freeze([
  'compara', 'compare', 'segunda opinion', 'segunda opinión', 'second opinion', 'council',
  'consejo', 'varios modelos', 'multiple models', 'consenso', 'consensus',
]);

// Tie-break: the action (what is being done) wins over the domain (what it is about),
// then the most specific domain wins over the generic orchestrator default.
const TIE_BREAK = Object.freeze(['from_scratch_code', 'long_code', 'legal', 'health', 'finance', 'computer_use', 'orchestration']);

function normalize(value) {
  return String(value || '').toLowerCase();
}

function matchedSignals(message, signals) {
  const text = normalize(message);
  return signals.filter((signal) => text.includes(signal));
}

export function classifyTask({ message = '', module = 'atlas', intent = 'balanced', capabilities_requested = ['generation'] } = {}) {
  const text = normalize(message);
  const scores = new Map();
  const signals = [];
  for (const [task, keywords] of Object.entries(SIGNALS)) {
    const hits = matchedSignals(text, keywords);
    if (hits.length) {
      scores.set(task, hits.length);
      for (const hit of hits) signals.push(hit);
    }
  }
  let task = 'orchestration';
  let top = 0;
  for (const candidate of TIE_BREAK) {
    const score = scores.get(candidate) || 0;
    if (score > top) {
      top = score;
      task = candidate;
    }
  }
  const writeSignals = matchedSignals(text, WRITE_SIGNALS);
  const write_action = writeSignals.length > 0;
  const councilSignals = matchedSignals(text, COUNCIL_SIGNALS);
  const escalate_to_council = write_action || councilSignals.length > 0;
  const confidence = top >= 3 ? 'high' : top >= 1 ? 'medium' : 'low';
  const reason = top === 0
    ? 'no_task_signals_default_orchestration'
    : escalate_to_council
      ? 'write_action_escalates_to_council'
      : 'keyword_signals';
  return Object.freeze({
    task,
    confidence,
    signals: Object.freeze([...new Set(signals)]),
    escalate_to_council,
    write_action,
    module: String(module || 'atlas'),
    intent: String(intent || 'balanced'),
    capabilities_requested: Object.freeze([...capabilities_requested]),
    reason,
  });
}
