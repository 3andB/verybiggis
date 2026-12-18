// Demonstration research engine. Builds structured "Ask verybiggis" responses by
// reasoning over the ILLUSTRATIVE county model. No AI request is made here; the
// SubQ service adapter (services/subq.js) swaps this for live structured results.

import { value, population, YEARS } from './model.js';
import { METRICS } from './topics.js';
import { STATES } from './geography.js';
import { fmt, clamp } from '../lib/util.js';

export const RESEARCH_STAGES = [
  { id: 'gather', label: 'Gathering geographic evidence', detail: 'Locating every county, boundary and facility relevant to the question' },
  { id: 'organize', label: 'Organizing datasets', detail: 'Aligning indicators to a common geography and vintage' },
  { id: 'context', label: 'Building comprehensive context', detail: 'Assembling all 3,100+ counties into a single analytical context' },
  { id: 'analyze', label: 'Analyzing relationships', detail: 'Comparing how access, aging, income and distance interact' },
  { id: 'validate', label: 'Validating geographic findings', detail: 'Checking findings against neighboring areas and alternative measures' },
  { id: 'prepare', label: 'Preparing visual results', detail: 'Linking findings to map layers and locations' },
];

const DATASET_LIBRARY = {
  acs: { name: 'American Community Survey, 5-year', owner: 'U.S. Census Bureau', vintage: '2019–2023' },
  hrsa: { name: 'Health workforce & shortage area designations', owner: 'HRSA', vintage: '2024' },
  cms: { name: 'Provider of Services & facility files', owner: 'CMS', vintage: '2024' },
  routing: { name: 'Road network travel-time model', owner: 'GeoAmCan routing', vintage: '2024' },
  hud: { name: 'Comprehensive Housing Affordability Strategy', owner: 'HUD', vintage: '2017–2021' },
  bls: { name: 'Quarterly Census of Employment & Wages', owner: 'BLS', vintage: '2019–2024' },
  fcc: { name: 'National Broadband Map', owner: 'FCC', vintage: '2024' },
  nces: { name: 'School & early-childhood program locations', owner: 'NCES / state agencies', vintage: '2023' },
  fema: { name: 'National Risk Index', owner: 'FEMA', vintage: '2023' },
  usaspend: { name: 'Federal assistance & capital spending', owner: 'USAspending', vintage: '2015–2024' },
  pop: { name: 'Population estimates & projections', owner: 'Census Bureau / state demographers', vintage: '2010–2030' },
  cdc: { name: 'Local health outcome estimates', owner: 'CDC PLACES', vintage: '2023' },
};

const INTENTS = [
  { id: 'aging', test: /aging|ageing|older|elder|senior|\b65\b|retire|grey|gray/i, metric: 'share65', year: 2030, topic: 'healthcare',
    title: 'How aging will reshape American communities',
    score: c => value(c, 'share65', 2030) + (value(c, 'share65', 2030) - value(c, 'share65', YEARS.now)) * 1.2,
    datasets: ['pop', 'acs', 'cms', 'routing', 'hrsa'],
    needs: ['Home- and community-based care for older adults living alone', 'Transportation to appointments where driving becomes difficult', 'Skilled nursing and memory-care capacity in fast-aging rural counties', 'Caregiver workforce in places where working-age populations are shrinking'],
    further: ['Where will skilled nursing capacity fall short by 2030?', 'Which aging counties are farthest from emergency care?', 'How does aging overlap with broadband access for telehealth?'] },
  { id: 'care', test: /health|care\b|hospital|doctor|clinic|medical|nurs|behavioral|mental|physician|emergency/i, metric: 'shortage', topic: 'healthcare',
    title: 'Where America needs more healthcare',
    score: c => value(c, 'shortage') + 0.000004 * Math.min(population(c), 400000),
    datasets: ['hrsa', 'cms', 'routing', 'acs', 'cdc', 'pop'],
    needs: ['Primary care capacity within a 30-minute drive', 'Emergency and obstetric services in counties beyond an hour from a hospital', 'Outpatient behavioral health in communities with no local provider', 'Transportation and telehealth bridges for older and low-income residents'],
    further: ['If America had $1 billion for healthcare access, where should it go?', 'Which counties lost hospital access in the last decade?', 'Compare the Mississippi Delta with the Northern Great Plains'], scenario: true },
  { id: 'invest', test: /invest|fund|dollar|\$|grant|spend|infrastructure|money|budget/i, metric: 'investGap', topic: 'investment',
    title: 'Where public investment could make the greatest difference',
    score: c => value(c, 'investGap') + 0.000002 * Math.min(population(c), 500000),
    datasets: ['usaspend', 'acs', 'hrsa', 'fcc', 'fema', 'hud'],
    needs: ['Capacity support so high-need places can compete for grants', 'Multi-purpose investments that address care, connectivity and housing together', 'Matching-fund relief for rural and tribal governments', 'Long-horizon maintenance funding, not only new construction'],
    further: ['Where would healthcare investment reach the most residents?', 'Which high-need counties have received the least federal investment?', 'How would $500 million in broadband change school opportunity?'], scenario: true },
  { id: 'behind', test: /left behind|behind|poverty|poor|struggl|job|econom|income|wage|work|unemploy|opportunit/i, metric: 'poverty', topic: 'economy',
    title: 'Which communities are being left behind',
    score: c => value(c, 'poverty') * 1.6 - value(c, 'jobGrowth') * 1.4 + (100 - value(c, 'broadband')) * 0.35,
    datasets: ['acs', 'bls', 'fcc', 'usaspend', 'pop'],
    needs: ['Pathways into growing industries close to home', 'Reliable broadband for remote work, school and telehealth', 'Small-business capital in places banks have left', 'Child care that lets parents return to work'],
    further: ['Where is job growth reaching rural America?', 'Which left-behind communities have strong civic assets to build on?', 'How does broadband access relate to income here?'] },
  { id: 'housing', test: /hous|rent|afford|home|mortgage|evict/i, metric: 'housingBurden', topic: 'housing',
    title: 'Where housing is becoming hardest to afford',
    score: c => value(c, 'housingBurden') + (value(c, 'housingBurden', 2030) - value(c, 'housingBurden')) * 2.5,
    datasets: ['hud', 'acs', 'bls', 'pop'],
    needs: ['Workforce housing for teachers, nurses and service workers', 'Rental assistance where wages lag rents', 'Zoning and infrastructure that allow new homes near jobs', 'Protection for long-time residents in fast-appreciating towns'],
    further: ['Which growing towns face the steepest rent burdens?', 'Where are home values rising fastest relative to income?', 'How does housing cost affect healthcare staffing?'] },
  { id: 'education', test: /school|child|educat|broadband|internet|student|kid|learn|teacher|early/i, metric: 'childOpp', topic: 'education', invert: true,
    title: 'Where children have the fewest supports',
    score: c => (100 - value(c, 'childOpp')) + (60 - value(c, 'earlyEd')) * 0.5 + (100 - value(c, 'broadband')) * 0.4,
    datasets: ['nces', 'acs', 'fcc', 'cdc'],
    needs: ['Licensed child care in counties with fewer than 20 seats per 100 young children', 'Home broadband for students and families', 'School-based health and nutrition services', 'Early literacy programs that reach rural families'],
    further: ['Where are child care deserts most severe?', 'Which communities lack home broadband for students?', 'Where are opportunity gains happening fastest?'] },
  { id: 'resilience', test: /climate|resilien|hurricane|fire|flood|disaster|storm|heat|risk|recover/i, metric: 'hazard', topic: 'resilience',
    title: 'Where climate risk meets limited capacity to recover',
    score: c => value(c, 'hazard') * 1.0 + (100 - value(c, 'resilience')) * 0.9,
    datasets: ['fema', 'acs', 'fcc', 'cms', 'usaspend'],
    needs: ['Hardened clinics and shelters in high-exposure, low-capacity counties', 'Redundant communications and backup power', 'Pre-disaster mitigation funding that does not require large local matches', 'Recovery case management for older and lower-income residents'],
    further: ['Which coastal communities have the least recovery capacity?', 'Where would resilience investment protect the most people?', 'How does wildfire exposure overlap with aging populations?'] },
];

const FALLBACK = INTENTS[1];

function detectState(q) {
  const lower = q.toLowerCase();
  for (const [fips, [name]] of Object.entries(STATES)) {
    if (new RegExp(`\\b${name.toLowerCase()}\\b`).test(lower)) return { fips, name };
  }
  return null;
}

export function classify(question) {
  return INTENTS.find(i => i.test.test(question)) || FALLBACK;
}

export function buildResponse(model, question, opts = {}) {
  const intent = opts.intentId ? INTENTS.find(i => i.id === opts.intentId) : classify(question);
  const state = detectState(question);
  const pool = state ? model.counties.filter(c => c.fips.startsWith(state.fips)) : model.counties.filter(c => !/^(02|15)/.test(c.fips));
  const year = intent.year || YEARS.now;
  const metric = intent.metric;
  const def = METRICS[metric];
  const scored = pool.map(c => ({ c, s: intent.score(c, model) })).sort((a, b) => b.s - a.s);
  const topN = Math.max(12, Math.round(pool.length * (state ? 0.2 : 0.07)));
  const top = scored.slice(0, topN).map(x => x.c);

  // group into regions (or individual counties for a state question)
  const groups = new Map();
  for (const c of top) {
    const key = c.region.id;
    const name = c.region.name;
    if (!groups.has(key)) groups.set(key, { id: key, name, list: [] });
    groups.get(key).list.push(c);
  }
  const natMedian = median(model.counties.map(c => value(c, metric, year)));
  const fv = v => formatMetric(metric, v);
  const findings = [...groups.values()]
    .sort((a, b) => b.list.length - a.list.length)
    .slice(0, 4)
    .map((g, i) => {
      const avg = mean(g.list.map(c => value(c, metric, year)));
      const pop = g.list.reduce((s, c) => s + population(c, year), 0);
      const names = g.list.slice(0, 3).map(c => `${c.name}, ${c.st}`);
      const strength = strengthFor(g.list);
      return {
        id: `f${i}`, region: g.name, fips: g.list.map(c => c.fips), count: g.list.length, avg, pop,
        title: g.name,
        text: `${g.list.length} counties stand out, home to about ${fmt.compact(pop)} residents in this model. ${def.short} averages ${fv(avg)}, compared with a national median of ${fv(natMedian)}. Examples include ${names.join('; ')}. ${strength}`,
      };
    });
  const flaggedPop = top.reduce((s, c) => s + population(c, year), 0);
  const ruralShare = top.filter(c => c.rural > 0.55).length / top.length;
  const stats = [
    { label: 'Counties examined', value: fmt.int(pool.length), note: state ? state.name : 'Contiguous U.S.' },
    { label: 'Counties flagged', value: fmt.int(top.length), note: `Top ${Math.round(top.length / pool.length * 100)}% by combined need` },
    { label: 'Residents in flagged areas', value: fmt.compact(flaggedPop), note: 'Illustrative model population' },
    { label: 'Rural share of flagged areas', value: fmt.pct0(ruralShare * 100), note: 'Counties under ~25 people / sq mi' },
  ];
  const chart = {
    title: `${def.label}${year !== YEARS.now ? ` (${year} projection)` : ''}`,
    unit: def.unit,
    rows: [...findings.map(f => ({ label: f.region, value: f.avg, display: fv(f.avg), tone: 'warm' })), { label: 'National median', value: natMedian, display: fv(natMedian), tone: 'base' }],
  };
  const where = state ? `in ${state.name}` : 'across the United States';
  const lead = findings.slice(0, 3).map(f => f.region);
  const summary = `${intro(intent.id)} ${where}, the clearest concentrations of need appear in ${listJoin(lead)}. ${
    ruralShare > 0.6 ? 'Most flagged communities are rural, where distance compounds every other barrier.' : 'Need appears in both rural counties and dense urban cores, which call for different solutions.'
  } ${closer(intent.id)}`;
  const datasets = intent.datasets.map(k => DATASET_LIBRARY[k]);
  const indicators = Object.keys(model.counties[0].m).length;
  const years = YEARS.end - YEARS.start + 1;
  return {
    id: `r${Date.now().toString(36)}`,
    question, intent: intent.id, topic: intent.topic, metric, year, state: state?.name || null,
    title: state ? `${intent.title} — ${state.name}` : intent.title,
    summary, findings, stats, chart,
    needs: intent.needs, further: intent.further, scenario: !!intent.scenario,
    evidence: datasets.map(d => ({ ...d })),
    flagged: top.map(c => c.fips),
    transparency: {
      datasets,
      areas: `${fmt.int(pool.length)} counties${state ? ` in ${state.name}` : ' in the contiguous United States'}`,
      records: `${fmt.int(pool.length * indicators * years)} demonstration values (${fmt.int(pool.length)} counties × ${indicators} indicators × ${years} years)`,
      tokens: `≈ ${fmt.compact(estimateTokens(pool.length, indicators, datasets.length))} (illustrative estimate of context size, not a measured run)`,
      vintage: datasets.map(d => d.vintage).filter((v, i, a) => a.indexOf(v) === i).join(' · '),
      limitations: [
        'All values in this demonstration are modeled from geography and are not verified statistics.',
        'County averages can hide differences between neighborhoods; zoom to neighborhood view for texture.',
        'Need indicators describe conditions, not the strength or worth of a community.',
        'Projections beyond 2024 assume recent trends continue.',
      ],
    },
  };
}

// Conventional limited-context retrieval vs comprehensive long-context analysis (conceptual)
export function contextComparison(model, intentId = 'care') {
  const intent = INTENTS.find(i => i.id === intentId) || FALLBACK;
  const all = model.counties.map(c => ({ c, s: intent.score(c, model) })).sort((a, b) => b.s - a.s);
  const truth = all.slice(0, 40).map(x => x.c.fips);
  // A retriever that returns the k passages most often written about: large-population places
  const k = 12;
  const retrieved = [...model.counties].sort((a, b) => b.pop - a.pop).slice(0, k);
  const retrievedRanked = retrieved.map(c => ({ c, s: intent.score(c, model) })).sort((a, b) => b.s - a.s);
  const overlap = retrieved.filter(c => truth.includes(c.fips)).length;
  const regionsFound = new Set(all.slice(0, 160).map(x => x.c.region.name));
  return {
    k, total: model.counties.length, overlap,
    limited: { fips: retrieved.map(c => c.fips), top: retrievedRanked.slice(0, 3).map(x => `${x.c.name}, ${x.c.st}`) },
    full: { fips: all.slice(0, 160).map(x => x.c.fips), top: all.slice(0, 3).map(x => `${x.c.name}, ${x.c.st}`), regions: [...regionsFound].slice(0, 5) },
  };
}

export function formatMetric(id, v) {
  if (v == null || Number.isNaN(v)) return '—';
  const f = METRICS[id]?.fmt;
  switch (f) {
    case 'pct': return fmt.pct(v);
    case 'min': return fmt.min(v);
    case 'one': return fmt.one(v);
    case 'kusd': return `$${fmt.int(v)}K`;
    case 'usd': return `$${fmt.int(v)}`;
    case 'signed': return `${v >= 0 ? '+' : '−'}${fmt.one(Math.abs(v))}%`;
    default: return fmt.int(v);
  }
}

function intro(id) {
  return {
    care: 'Looking at clinician supply, drive time to emergency care, aging and poverty together',
    aging: 'Projecting the share of residents 65 and older forward to 2030',
    invest: 'Comparing combined community need with historical per-resident public investment',
    behind: 'Reading poverty, job growth and connectivity together',
    housing: 'Tracking rent burden and how quickly it is rising',
    education: 'Combining childhood opportunity, child care supply and home broadband',
    resilience: 'Overlaying climate hazard exposure with the capacity to recover',
  }[id];
}
function closer(id) {
  return {
    care: 'Small, well-placed investments in primary care and transportation could reach many residents who now travel the farthest.',
    aging: 'The fastest change is in places already distant from care, which raises the stakes for planning now.',
    invest: 'These are places where need is high and past investment has been comparatively thin.',
    behind: 'Many of these places also hold real assets — land, institutions, close-knit civic life — that a recovery can build on.',
    housing: 'Pressure is spreading from coastal metros into fast-growing inland towns.',
    education: 'Gaps cluster where poverty and distance overlap, and early childhood is often the first missing piece.',
    resilience: 'Preparation investments here would protect residents who have the least cushion after a disaster.',
  }[id];
}
function strengthFor(list) {
  const avgBroad = mean(list.map(c => value(c, 'broadband')));
  const avgJobs = mean(list.map(c => value(c, 'jobGrowth')));
  if (avgJobs > 3) return 'Local job growth is a strength to build on.';
  if (avgBroad > 84) return 'Strong home connectivity makes telehealth and remote services practical.';
  return 'Community institutions and land are assets that new investment can work alongside.';
}
function estimateTokens(counties, indicators, datasets) { return counties * (indicators * 14 + 60) + datasets * 18000 + 25000; }
function mean(a) { return a.reduce((s, x) => s + x, 0) / (a.length || 1); }
function median(a) { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }
function listJoin(a) { return a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`; }
export { clamp };
