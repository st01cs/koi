import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  Legend,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { VisualRow } from '../../../../packages/contracts/visual.ts'

const palette = ['var(--accent)', '#119b94', '#dd8834', '#ba67be', '#488fce', '#df6475']
export default function Chart({
  kind,
  title,
  rows,
  x,
  y,
  pick,
  selected,
}: {
  kind: string
  title: string
  rows: VisualRow[]
  x: string
  y: string
  pick: (value: string) => void
  selected: string | undefined
}) {
  const pie = kind === 'PieChart' || kind === 'DonutChart',
    spark = kind === 'Sparkline',
    scatter = kind === 'ScatterChart'
  const points = rows.map((row, i) => ({
    label: row[x],
    value: row[y],
    fill: selected !== undefined && selected !== String(row[x]) ? 'var(--line)' : palette[pie ? i % palette.length : 0],
  }))
  const tip = (
    <Tooltip
      cursor={{ fill: 'var(--hover)' }}
      contentStyle={{
        background: 'var(--surface)',
        border: '1px solid var(--line)',
        borderRadius: 8,
        color: 'var(--text)',
      }}
      itemStyle={{ color: 'var(--text)' }}
      isAnimationActive={false}
    />
  )
  const series = { dataKey: 'value', name: y, isAnimationActive: false, stroke: 'var(--accent)' }
  return (
    <div className="vc-chart" style={{ height: spark ? 72 : 236 }} role="img" aria-label={`${title} · ${x} / ${y}`}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        {pie ? (
          <PieChart>
            <Pie
              data={points}
              dataKey="value"
              nameKey="label"
              innerRadius={kind === 'DonutChart' ? '54%' : 0}
              outerRadius="85%"
              paddingAngle={1}
              stroke="var(--surface)"
              isAnimationActive={false}
              onClick={(_, i) => pick(String(points[i]?.label))}
            />
            {points.length <= 8 && (
              <Legend
                iconType="circle"
                iconSize={8}
                formatter={(value) => <span style={{ color: 'var(--text)' }}>{value}</span>}
              />
            )}
            {tip}
          </PieChart>
        ) : kind === 'RadarChart' ? (
          <RadarChart
            data={points}
            outerRadius="68%"
            onClick={(e) => {
              if (e.activeLabel != null) pick(String(e.activeLabel))
            }}
          >
            <PolarGrid stroke="var(--line)" />
            <PolarAngleAxis dataKey="label" tick={{ fill: 'var(--text)', fontSize: 11 }} />
            <Radar {...series} fill="var(--accent)" fillOpacity={0.22} />
            {tip}
          </RadarChart>
        ) : (
          <ComposedChart
            data={points}
            margin={{ top: 12, right: 16, left: 4, bottom: 0 }}
            onClick={(e) => {
              if (e.activeTooltipIndex != null) pick(String(points[Number(e.activeTooltipIndex)]?.label))
            }}
          >
            {!spark && <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="4 4" />}
            <XAxis
              hide={spark}
              dataKey="label"
              type={scatter ? 'number' : 'category'}
              tickLine={false}
              axisLine={false}
              minTickGap={18}
              stroke="var(--text)"
              tickFormatter={(v) => (String(v).length > 14 ? `${String(v).slice(0, 13)}…` : String(v))}
            />
            <YAxis
              hide={spark}
              dataKey="value"
              type="number"
              tickLine={false}
              axisLine={false}
              width="auto"
              stroke="var(--text)"
              tickFormatter={(v) => Intl.NumberFormat(undefined, { notation: 'compact' }).format(Number(v))}
            />
            {tip}
            {kind === 'BarChart' ? (
              <Bar {...series} stroke="none" radius={[4, 4, 0, 0]} maxBarSize={56} fill="var(--accent)" />
            ) : kind === 'AreaChart' ? (
              <Area {...series} fill="var(--accent)" fillOpacity={0.15} strokeWidth={2} dot={{ r: 3 }} />
            ) : scatter ? (
              <Scatter name={y} fill="var(--accent)" isAnimationActive={false} />
            ) : (
              <Line {...series} strokeWidth={2.5} dot={points.length < 60 ? { r: 3 } : false} />
            )}
          </ComposedChart>
        )}
      </ResponsiveContainer>
    </div>
  )
}
