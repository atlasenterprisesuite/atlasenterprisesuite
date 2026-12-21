// Describes canonical implementation/integration coverage only.
// It is never a production-verification verdict. Production readiness is derived from current gate evidence.
export type AtlasModuleReadiness = 'implemented' | 'partial' | 'external-gated';
export type AtlasModuleEvolution = 'active' | 'continuous' | 'none';

export type AtlasModuleDefinition = {
  id: string;
  title: string;
  navLabel: string;
  area: string;
  route: string;
  readiness: AtlasModuleReadiness;
  evolution?: AtlasModuleEvolution;
  requiresAuth: boolean;
  description: string;
  showInNavigation: boolean;
};

export const ATLAS_MODULES: readonly AtlasModuleDefinition[] = [
  {
    id: 'certificate-lifecycle',
    title: 'ATLAS Certificate Lifecycle & Trust Management',
    navLabel: 'Certificates',
    area: 'Platform',
    route: '/security/certificates',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Authenticated RLS certificate inventory and accessible security dashboard; active TLS observations and mTLS compliance remain evidence-gated.',
    showInNavigation: true
  },
  {
    id: 'cloud',
    title: 'ATLAS Cloud',
    navLabel: 'Cloud',
    area: 'Platform',
    route: '/cloud',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Documentation, service discovery and governed administrative control over the existing ATLAS ecosystem.',
    showInNavigation: true
  },
  {
    id: 'work',
    title: 'ATLAS Work Soberano',
    navLabel: 'Work',
    area: 'Platform',
    route: '/work',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Governed sovereign work orchestration over the Universal Execution Engine.',
    showInNavigation: true
  },
  {
    id: 'automations',
    title: 'ATLAS Automations',
    navLabel: 'Automations',
    area: 'Platform',
    route: '/automations',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Governed automation orchestration over ATLAS Work, execution readiness and assistant intelligence.',
    showInNavigation: false
  },
  {
    id: 'assistant',
    title: 'ATLAS Assistant',
    navLabel: 'Assistant',
    area: 'Intelligence',
    route: '/assistant',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Governed multi-provider intelligence workspace with conversation history and verified provider readiness.',
    showInNavigation: true
  },
  {
    id: 'knowledge',
    title: 'Knowledge Atlas',
    navLabel: 'Knowledge',
    area: 'Intelligence',
    route: '/knowledge',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Governed organizational memory for approved decisions, requirements, workflows, configuration and evidence.',
    showInNavigation: true
  },
  {
    id: 'bible-os',
    title: 'ATLAS Bible OS',
    navLabel: 'Bible OS',
    area: 'Intelligence',
    route: '/knowledge/bible',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Evidence-first biblical textual research with canon comparison, manuscript provenance, textual variants and typed relationships.',
    showInNavigation: false
  },
  {
    id: 'business',
    title: 'Business Suite',
    navLabel: 'Business',
    area: 'Business',
    route: '/business',
    readiness: 'implemented',
    requiresAuth: false,
    description: 'Executive business command center connecting customers, revenue, finance, people, purchasing, advisory, analytics and governed growth operations.',
    showInNavigation: true
  },
  {
    id: 'revenue',
    title: 'ATLAS Revenue Operations',
    navLabel: 'Revenue',
    area: 'Business',
    route: '/revenue',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Canonical revenue operations across CRM, commerce, business growth and financial reconciliation.',
    showInNavigation: false
  },
  {
    id: 'advisory',
    title: 'ATLAS Advisory Office',
    navLabel: 'Advisory',
    area: 'Business',
    route: '/advisory',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Firm, client, engagement and Business Launch 360 operations with governed external boundaries.',
    showInNavigation: true
  },
  {
    id: 'finance',
    title: 'Finance',
    navLabel: 'Finance',
    area: 'Finance',
    route: '/finance',
    readiness: 'implemented',
    requiresAuth: false,
    description: 'Governed accounting and financial operations with live organization-scoped control-center state protected by session and RLS.',
    showInNavigation: true
  },
  {
    id: 'accounting',
    title: 'ATLAS Accounting',
    navLabel: 'Accounting',
    area: 'Finance',
    route: '/finance/accounting',
    readiness: 'implemented',
    requiresAuth: false,
    description: 'Canonical accounting entry point across payable, receivable, inventory, reporting and governed finance workflows.',
    showInNavigation: false
  },
  {
    id: 'pay',
    title: 'ATLAS Pay',
    navLabel: 'Pay',
    area: 'Finance',
    route: '/finance/pay',
    readiness: 'external-gated',
    requiresAuth: false,
    description: 'Public ATLAS Pay product experience with the operational wallet, balance evidence, issuing and payout workspace protected behind identity.',
    showInNavigation: true
  },
  {
    id: 'tax',
    title: 'ATLAS Tax',
    navLabel: 'Tax',
    area: 'Finance',
    route: '/tax',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Versioned personal and business tax preparation with source-document mapping, jurisdiction gates and filing boundaries.',
    showInNavigation: true
  },
  {
    id: 'crm',
    title: 'CRM',
    navLabel: 'CRM',
    area: 'Business',
    route: '/crm',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Organization-scoped CRM with provider-backed integrations.',
    showInNavigation: true
  },
  {
    id: 'commerce',
    title: 'ATLAS Commerce',
    navLabel: 'Commerce',
    area: 'Business',
    route: '/commerce',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Governed catalog, checkout and order operations with fail-closed providers.',
    showInNavigation: true
  },
  {
    id: 'inventory',
    title: 'ATLAS Inventory & Purchasing',
    navLabel: 'Inventory',
    area: 'Operations',
    route: '/inventory/procure-to-pay',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'PO receiving, packing-slip evidence, three-way AP matching, weighted inventory costing and governed margin pricing.',
    showInNavigation: true
  },
  {
    id: 'analytics',
    title: 'ATLAS Business Analytics',
    navLabel: 'Analytics',
    area: 'Business',
    route: '/analytics',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Source-backed Business Insights capability surfaced through Business while the canonical analytics route remains available for compatibility.',
    showInNavigation: false
  },
  {
    id: 'connect',
    title: 'ATLAS Connect',
    navLabel: 'Connect',
    area: 'Communications',
    route: '/connect',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Governed communications and carrier-provider connections with truthful capability gates.',
    showInNavigation: true
  },
  {
    id: 'telecom',
    title: 'ATLAS Telecom',
    navLabel: 'Telecom',
    area: 'Communications',
    route: '/telecom',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Canonical telecom entry point over Connect, Device OS and Voice with carrier actions fail-closed.',
    showInNavigation: false
  },
  {
    id: 'people',
    title: 'ATLAS People',
    navLabel: 'People',
    area: 'People',
    route: '/people',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'People operations entry point spanning payroll, learning and governed workforce administration.',
    showInNavigation: false
  },
  {
    id: 'payroll',
    title: 'ATLAS Payroll',
    navLabel: 'Payroll',
    area: 'People',
    route: '/payroll',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Governed payroll workspace and commercial payroll foundation.',
    showInNavigation: true
  },
  {
    id: 'learning',
    title: 'ATLAS Learning',
    navLabel: 'Learning',
    area: 'People',
    route: '/learning',
    readiness: 'implemented',
    requiresAuth: false,
    description: 'Structured learning, practice and measurable progress.',
    showInNavigation: true
  },
  {
    id: 'health',
    title: 'ATLAS Health',
    navLabel: 'Health',
    area: 'Health',
    route: '/health',
    readiness: 'implemented',
    requiresAuth: false,
    description: 'Research and wellbeing tooling with explicit evidence boundaries.',
    showInNavigation: true
  },
  {
    id: 'care',
    title: 'ATLAS Care',
    navLabel: 'Care',
    area: 'Health',
    route: '/care',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Governed participant and family care coordination across eligibility, caregivers, care plans, timecards and payroll handoff with payer/EHR integrations fail-closed.',
    showInNavigation: true
  },
  {
    id: 'insurance',
    title: 'ATLAS Insurance',
    navLabel: 'Insurance',
    area: 'Protection',
    route: '/insurance',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Secure insurance access, member and policy verification, and governed coverage workflows.',
    showInNavigation: false
  },
  {
    id: 'studio',
    title: 'ATLAS Studio',
    navLabel: 'Creator',
    area: 'Creative',
    route: '/studio',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Governed media creation and provider-aware execution.',
    showInNavigation: true
  },
  {
    id: 'site-review',
    title: 'ATLAS Site Review',
    navLabel: 'Site Review',
    area: 'Creative',
    route: '/site-review',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Governed review entry point for web launch, content intelligence and execution evidence.',
    showInNavigation: false
  },
  {
    id: 'voice',
    title: 'ATLAS Voice',
    navLabel: 'Voice',
    area: 'Creative',
    route: '/voice',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Universal governed voice control, conversational intelligence and agent workspace across ATLAS.',
    showInNavigation: true
  },
  {
    id: 'events',
    title: 'ATLAS Events & Entertainment',
    navLabel: 'Events',
    area: 'Entertainment',
    route: '/events',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Governed live entertainment operations across talent, venues, production, commerce and settlement.',
    showInNavigation: true
  },
  {
    id: 'frontier',
    title: 'ATLAS FRONTIER',
    navLabel: 'Frontier',
    area: 'Entertainment',
    route: '/frontier',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Governed sandbox vertical slice with server-authoritative progression, organization scope and append-only gameplay audit.',
    showInNavigation: true
  },
  {
    id: 'hospitality',
    title: 'ATLAS Hospitality',
    navLabel: 'Hospitality',
    area: 'Hospitality',
    route: '/hospitality',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Hospitality operations with truthful provider access boundaries.',
    showInNavigation: true
  },
  {
    id: 'automotive-intelligence',
    title: 'ATLAS Automotive Intelligence',
    navLabel: 'Vehicle Intelligence',
    area: 'Mobility',
    route: '/automotive',
    readiness: 'external-gated',
    evolution: 'active',
    requiresAuth: false,
    description: 'Public source-backed McLaren model comparison and browser-local photo reference; automated image recognition and vehicle-level VIN and price verification remain gated.',
    showInNavigation: true
  },
  {
    id: 'ride',
    title: 'ATLAS Ride',
    navLabel: 'Ride',
    area: 'Mobility',
    route: '/ride',
    readiness: 'implemented',
    evolution: 'active',
    requiresAuth: true,
    description: 'Governed mobility and driver-compliance workflows.',
    showInNavigation: true
  },
  {
    id: 'gps',
    title: 'ATLAS GPS 4D',
    navLabel: 'GPS 4D',
    area: 'Mobility',
    route: '/gps',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Governed live mapping, route intelligence and location-aware mobility surface.',
    showInNavigation: true
  },
  {
    id: 'city',
    title: 'ATLAS Digital City',
    navLabel: 'Digital City',
    area: 'Spatial',
    route: '/city',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Governed Orlando digital-district pilot that orchestrates spatial, mobility, device and network capabilities with explicit simulation/live boundaries.',
    showInNavigation: true
  },
  {
    id: 'aviation',
    title: 'ATLAS Aviation',
    navLabel: 'Aviation',
    area: 'Mobility',
    route: '/mobility/aviation',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Evidence-aware aircraft, certification and advanced-air-mobility intelligence.',
    showInNavigation: true
  },
  {
    id: 'galaxy',
    title: 'ATLAS Galaxy',
    navLabel: 'Galaxy',
    area: 'Platform',
    route: '/galaxy',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Spatial navigation and truthful module-state overview.',
    showInNavigation: true
  },
  {
    id: 'device-os',
    title: 'ATLAS Device OS',
    navLabel: 'Device OS',
    area: 'Platform',
    route: '/device-os',
    readiness: 'external-gated',
    requiresAuth: true,
    description: 'Governed software control plane for ATLAS devices, Device DNA, Phoenix recovery, adaptive computing and future modular hardware.',
    showInNavigation: true
  },
  {
    id: 'release-control',
    title: 'ATLAS Release Control',
    navLabel: 'Release',
    area: 'Platform',
    route: '/release',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Internal release and production-readiness entry point for governed deployment evidence.',
    showInNavigation: false
  },
  {
    id: 'execution',
    title: 'Universal Execution',
    navLabel: 'Execution',
    area: 'Platform',
    route: '/execution/manager/readiness',
    readiness: 'implemented',
    requiresAuth: true,
    description: 'Guided execution, readiness and governed action orchestration.',
    showInNavigation: true
  }
] as const;

export const ATLAS_NAV_ITEMS = [
  { to: '/', label: 'Home' },
  { to: '/suite', label: 'All Modules' },
  ...ATLAS_MODULES
    .filter((module) => module.showInNavigation)
    .map((module) => ({ to: module.route, label: module.navLabel })),
  { to: '/finance/accounting/accounts-payable', label: 'Payables' },
  { to: '/finance/accounting/accounts-receivable', label: 'Receivables' },
  { to: '/finance/accounting/reconciliation', label: 'Reconciliation' },
  { to: '/finance/accounting/reports/automotive-sales', label: 'Automotive' }
] as const;
