export type VisualRow = Record<string, string | number | boolean | null>
export type VisualDataset = VisualRow[]
export type TextBlock = { type: 'text'; text: string; markdown?: boolean }
export type VisualBlock = {
  type: 'visual'
  source: string
  summary: string
  origin?: 'analysis' | 'example' | 'provided' | 'external'
  period?: string
  measure?: string
}
export type ContentDocument = {
  sections?: { projectId: string; content: Omit<ContentDocument, 'sections'> }[]
  version?: 1
  interactive?: boolean
  blocks: (TextBlock | VisualBlock)[]
  datasets?: Record<string, VisualDataset>
}

const layouts = ['children']
const sections = ['title', 'children']
const chart = ['title', 'dataset', 'x', 'y']
const filter = ['label', 'dataset', 'field']
const metric = ['label', 'value', 'unit']
const ref = ['id']
export const visualParams: Record<string, string[]> = {
  Stack: layouts,
  Row: layouts,
  Grid: layouts,
  MetricGroup: layouts,
  Card: sections,
  Section: sections,
  Tabs: sections,
  Accordion: sections,
  Divider: [],
  Text: ['text'],
  Heading: ['text'],
  Badge: ['text'],
  Callout: ['text'],
  KeyValue: metric,
  Metric: metric,
  Progress: metric,
  BarChart: chart,
  LineChart: chart,
  AreaChart: chart,
  PieChart: chart,
  DonutChart: chart,
  ScatterChart: chart,
  RadarChart: chart,
  Sparkline: chart,
  DataTable: chart,
  Timeline: chart,
  Select: filter,
  SegmentedControl: filter,
  Toggle: filter,
  Search: filter,
  FollowUp: ['prompt'],
  OpenReference: ref,
  WorkItemRef: ref,
  WorkItemCard: ref,
  WorkItemList: ref,
  ParticipantRef: ref,
  ProjectRef: ref,
  StatusBadge: ref,
  EvidenceRef: ref,
  DeliveryRef: ref,
}
export const visualComponents = Object.keys(visualParams)
