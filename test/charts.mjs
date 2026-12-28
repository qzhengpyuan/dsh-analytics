// Chart models, the subtitle that goes under the title, and the grid that binds
// several charts into one picture. Pure: no engine, no browser.
import assert from 'node:assert/strict'

import { assertFiniteNumbers, assertFiniteSvg, buildChartModel, composeChartGrid, computeScatter, renderSvg } from '../lib/charts.js'
import { rasterizeSvg, svgToPng } from '../lib/raster.js'
import { pngSize } from '../lib/office.js'

let checks = 0
const check = (name, fn) => {
  try {
    fn()
    checks += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    console.error(`FAIL  ${name}: ${error.message}`)
    process.exitCode = 1
  }
}

const dataset = (values) => ({
  variables: [
    { name: 'score', type: 'numeric', label: '', width: 12, decimals: 2, format: 'F12.2', measure: 'scale', role: 'input', missing: [], valueLabels: {} },
    { name: 'gender', type: 'string', label: '', width: 8, decimals: 0, format: 'A8', measure: 'nominal', role: 'input', missing: [], valueLabels: {} },
  ],
  rows: values.map((value, index) => [value, index % 2 === 0 ? '男' : '女']),
})

const bar = (extra = {}) => buildChartModel(dataset([3, 5, 8, 2, 6, 7, 4, 9]), 'bar', { variable: 'score', ...extra })

check('an unknown chart kind names the kinds that do exist', () => {
  // 「只报 unsupported chart type」在中文面板上等于没说下一步（Win10 0740 的 P2-3）。
  assert.throws(
    () => buildChartModel(dataset([1, 2, 3]), 'qqq', { variable: 'score' }),
    (error) => /不认识的图型：qqq/.test(error.message) && /可用：/.test(error.message) && /pareto/.test(error.message)
      && !/可用：[^）]*km/.test(error.message),
  )
})

check('a subtitle rides under the title, and an empty one removes it', () => {
  const withSub = buildChartModel(dataset([1, 2, 3, 4]), 'bar', { variable: 'score', subtitle: 'N = 4，M = 2.50' })
  assert.equal(withSub.subtitle, 'N = 4，M = 2.50')
  const svg = renderSvg(withSub)
  assert.match(svg, /N = 4，M = 2\.50/, 'the subtitle is drawn')
  // Above the plot area, below the title: y=22 is the title, y=36 the subtitle.
  assert.ok(svg.indexOf('y="36"') > svg.indexOf('y="22"'), 'and it sits under the title')
  const cleared = buildChartModel(dataset([1, 2, 3]), 'bar', { variable: 'score', subtitle: '' })
  assert.equal(cleared.subtitle, undefined, 'an empty subtitle is a request to remove one')
  assert.doesNotMatch(renderSvg(cleared), /y="36" text-anchor="middle" font-size="10"/, 'and nothing is drawn for it')
})

check('the grid is one document with a cell per chart, in the order given', () => {
  const first = renderSvg(bar({ title: '第一张' }))
  const second = renderSvg(bar({ title: '第二张' }))
  const third = renderSvg(bar({ title: '第三张' }))
  const grid = composeChartGrid([first, second, third], '2x2')
  assert.equal((grid.match(/<svg /g) ?? []).length, 1, 'nested viewports are not used — the rasteriser cannot read them')
  assert.equal((grid.match(/<g transform="translate\(/g) ?? []).length, 3, 'each chart is one group')
  const order = ['第一张', '第二张', '第三张'].map((title) => grid.indexOf(title))
  assert.ok(order[0] < order[1] && order[1] < order[2], 'the order is the one the caller gave')
  // Two columns: the third chart starts a new row.
  const translates = [...grid.matchAll(/<g transform="translate\((\d+(?:\.\d+)?),(\d+(?:\.\d+)?)\)"/g)].map((match) => [Number(match[1]), Number(match[2])])
  assert.equal(translates[2][1], translates[0][1] + 360 + 12, 'the second row starts below the first cell')
  assert.equal(translates[1][0], translates[0][0] + 560 + 12, 'the second column starts beside the first')
})

check('a layout that cannot hold the charts says so instead of dropping one', () => {
  const svg = renderSvg(bar())
  assert.throws(() => composeChartGrid([svg, svg, svg], '1x2'), /只有 2 格/)
  assert.throws(() => composeChartGrid([], '2x2'), /至少要有一张图/)
})

check('the grid rasterises to a picture whose every cell has ink', () => {
  const one = renderSvg(bar({ title: 'A' }))
  const two = renderSvg(bar({ title: 'B' }))
  const grid = composeChartGrid([one, two], '1x2')
  const { width, height, rgba } = rasterizeSvg(grid, 1)
  // 8 + 560 + 12 + 560 + 8 = 1148 wide, 8 + 360 + 8 = 376 tall.
  assert.equal(width, 1148)
  assert.equal(height, 376)
  const inkIn = (x0, y0, x1, y1) => {
    let ink = 0
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const offset = (y * width + x) * 4
        if (rgba[offset] < 200 || rgba[offset + 1] < 200 || rgba[offset + 2] < 200) ink += 1
      }
    }
    return ink
  }
  assert.ok(inkIn(0, 0, 570, 376) > 500, 'the left cell is drawn')
  assert.ok(inkIn(578, 0, 1148, 376) > 500, 'the right cell is drawn')
  assert.equal(inkIn(560, 0, 576, 376), 0, 'the gap between cells stays empty')
})


check('a PNG exported at 3x has three times the pixels', () => {
  const svg = renderSvg(bar())
  const one = pngSize(svgToPng(svg, 1))
  const three = pngSize(svgToPng(svg, 3))
  assert.deepEqual([one.width * 3, one.height * 3], [three.width, three.height], 'scale is exact, not rounded')
})

// 散点图按类别着色：每类一个系列、颜色不同、图例在图上。
check('a grouped scatter draws one colour per category and a legend', () => {
  const grouped = {
    variables: [
      { name: 'x', type: 'numeric', label: '', width: 8, decimals: 1, format: 'F8.1', measure: 'scale', role: 'input', missing: [], valueLabels: {} },
      { name: 'y', type: 'numeric', label: '', width: 8, decimals: 1, format: 'F8.1', measure: 'scale', role: 'input', missing: [], valueLabels: {} },
      { name: 'g', type: 'string', label: '组', width: 8, decimals: 0, format: 'A8', measure: 'nominal', role: 'input', missing: [], valueLabels: {} },
    ],
    rows: [[1, 3, 'A'], [2, 5, 'A'], [4, 7, 'B'], [6, 9, 'B'], [3, 4, '']],
  }
  const model = buildChartModel(grouped, 'scatterplot', { x: 'x', y: 'y', group: 'g' })
  assert.deepEqual([...model.series.map((entry) => entry.label)].sort(), ['A', 'B', '（缺失）'].sort(), 'one series per label, empty bucket included')
  assert.equal(model.points.length, 5, 'the axis still covers every case')
  const svg = renderSvg(model)
  assert.match(svg, /#2f6fbb/, 'the first colour is used')
  assert.match(svg, /#d98f3a/, 'and the second')
  assert.match(svg, /fill-opacity="0\.88"/, 'the legend has a plate so it stays readable')
  const single = renderSvg(buildChartModel(grouped, 'scatterplot', { x: 'x', y: 'y' }))
  assert.doesNotMatch(single, /fill-opacity="0\.88"/, 'without a group there is no legend')
  assert.throws(() => buildChartModel(grouped, 'scatterplot', { x: 'x', y: 'y', group: 'nope' }), /没有这个变量：/, 'an unknown group variable is refused')
})

// 分类变量的条形图：柱高是计次，勾百分比就换成占比（SPSS 的「条形图：分类变量」）。
check('a text variable is counted, and percent turns the counts into shares', () => {
  const text = {
    variables: [
      { name: 'g', type: 'string', label: '组别', width: 8, decimals: 0, format: 'A8', measure: 'nominal', role: 'input', missing: [], valueLabels: {} },
    ],
    rows: [['甲'], ['甲'], ['乙'], ['丙'], ['丙'], [''], ['丙']],
  }
  const counted = buildChartModel(text, 'bar', { variable: 'g', statistic: 'COUNT' })
  assert.equal(counted.yLabel, '个案数', 'the axis says cases')
  assert.deepEqual(counted.categories.map((entry) => [entry.label, entry.value]), [['丙', 3], ['甲', 2], ['乙', 1]], 'counted per category, empty cells left out')
  assert.match(counted.title, /个案数/, 'the title says what is counted')
  const percent = buildChartModel(text, 'bar', { variable: 'g', statistic: 'COUNT', percent: true })
  assert.equal(percent.yLabel, '百分比（%）', 'the axis switches to percent')
  const shares = percent.categories.reduce((sum, entry) => sum + entry.value, 0)
  assert.ok(Math.abs(shares - 100) < 0.2, 'the shares add up to 100')
  assert.equal(percent.categories.find((entry) => entry.label === '丙').value, 50, 'three of six valid cases is half')
  assert.throws(() => buildChartModel(text, 'bar', { variable: 'g' }), /文本变量/, 'a text variable cannot be averaged')
})

// P-P / Q-Q：PSPP 的 NPPLOT 只出检验表，图由插件按同一批个案算。
check('the probability plots stick to the diagonal and stay inside 0..1', () => {
  const ds = {
    variables: [{ name: 'x', label: '得分', type: 'numeric', width: 8, decimals: 1 }],
    rows: Array.from({ length: 12 }, (_, index) => [index * 2 + (index % 4 === 0 ? 1 : 0)]),
  }
  const pp = buildChartModel(ds, 'ppplot', { variable: 'x' })
  assert.equal(pp.kind, 'scatter', 'it reuses the scatter renderer')
  assert.equal(pp.diagonal, true, 'and asks for the reference line')
  assert.equal(pp.points.length, 12, 'one point per case')
  for (const [observed, expected] of pp.points) {
    assert.ok(observed > 0 && observed < 1, `observed cumulative probability stays inside (0,1): ${observed}`)
    assert.ok(expected >= 0 && expected <= 1, `expected cumulative probability is a probability: ${expected}`)
  }
  assert.match(pp.title, /P-P/, 'the title names the plot')
  const qq = buildChartModel(ds, 'ppplot', { variable: 'x', plot: 'qq' })
  assert.match(qq.title, /Q-Q/)
  assert.deepEqual(qq.points.map((point) => point[0]).sort((a, b) => a - b), [1, 2, 4, 6, 9, 10, 12, 14, 17, 18, 20, 22], 'the x axis is the observed value itself')
  // 中位秩对称：第一点与最后一点的期望分位数关于均值对称。
  const first = qq.points[0][1]
  const last = qq.points.at(-1)[1]
  const mean = ds.rows.reduce((sum, row) => sum + row[0], 0) / ds.rows.length
  assert.ok(Math.abs((first + last) / 2 - mean) < 0.01, `the expected quantiles are symmetric: ${first} ${last} ${mean}`)
  const svg = renderSvg(pp)
  assert.match(svg, /stroke-dasharray="4 3"/, 'the diagonal is drawn dashed')
})

check('the probability plots refuse what they cannot draw', () => {
  const ds = {
    variables: [
      { name: 'x', type: 'numeric', width: 8, decimals: 1 },
      { name: 'g', type: 'string', width: 8, format: 'A8' },
    ],
    rows: [[1, 'a'], [2, 'a'], [3, 'b']],
  }
  assert.throws(() => buildChartModel(ds, 'ppplot', { variable: 'nope' }), /没有这个变量：/)
  assert.throws(() => buildChartModel(ds, 'ppplot', { variable: 'g' }), /不是数值变量/)
  assert.throws(() => buildChartModel({ variables: ds.variables, rows: [[1, 'a'], [2, 'a']] }, 'ppplot', { variable: 'x' }), /不足 3 个/)
  assert.throws(
    () => buildChartModel({ variables: ds.variables, rows: [[5, 'a'], [5, 'a'], [5, 'a']] }, 'ppplot', { variable: 'x' }),
    /全都一样/,
  )
})

// 拟合线：SPSS 的图表编辑器能加，PSPP 不画，所以插件自己最小二乘。
check('the scatter fit line is the least-squares line, with R²', () => {
  const ds = {
    variables: [
      { name: 'x', type: 'numeric' }, { name: 'y', type: 'numeric' }, { name: 'g', type: 'numeric' },
    ],
    rows: [[1, 3, 1], [2, 5, 1], [3, 7, 1], [1, 2.9, 2], [2, 5.1, 2], [3, 7.05, 2]],
  }
  // 完美直线只取第一组：两组拼起来是「两条平行线 + 截距差」，不是一条直线。
  const exact = { variables: ds.variables, rows: ds.rows.filter((row) => row[2] === 1) }
  const plain = buildChartModel(exact, 'scatterplot', { x: 'x', y: 'y', fit: 'linear' })
  assert.equal(plain.fits.length, 1, 'one line for the whole cloud')
  assert.equal(plain.fits[0].slope, 2, 'the slope is exact on a perfect line')
  assert.equal(plain.fits[0].intercept, 1, 'and so is the intercept')
  assert.equal(plain.fits[0].r2, 1, 'R² is 1 when every point sits on the line')
  assert.match(renderSvg(plain), /R² = 1/, 'the R² is written on the chart')
  const grouped = buildChartModel(ds, 'scatterplot', { x: 'x', y: 'y', group: 'g', fit: true })
  assert.equal(grouped.fits.length, 2, 'one line per series when the points are coloured by a variable')
  assert.deepEqual(grouped.fits.map((fit) => fit.label), ['1', '2'], 'each line is labelled with its category')
  assert.ok(grouped.fits.every((fit) => fit.r2 > 0.98), `each series is very nearly a line: ${JSON.stringify(grouped.fits)}`)
  const none = buildChartModel(ds, 'scatterplot', { x: 'x', y: 'y' })
  assert.equal(none.fits, undefined, 'no line unless it is asked for')
})

check('a fit line that cannot be drawn is dropped, not faked', () => {
  const flat = {
    variables: [{ name: 'x', type: 'numeric' }, { name: 'y', type: 'numeric' }],
    rows: [[5, 1], [5, 2], [5, 3]],
  }
  assert.equal(buildChartModel(flat, 'scatterplot', { x: 'x', y: 'y', fit: 'linear' }).fits, undefined, 'x never changes, so there is no slope')
  // 斜率很陡时线会被裁到绘图区里（直接连两端点会画到框外）。
  const steep = {
    variables: [{ name: 'x', type: 'numeric' }, { name: 'y', type: 'numeric' }],
    rows: [[0, 0], [1, 1000], [2, 2000]],
  }
  const svg = renderSvg(buildChartModel(steep, 'scatterplot', { x: 'x', y: 'y', fit: 'linear' }))
  const line = /<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" stroke="#b4453a" stroke-width="1.6"\/>/.exec(svg)
  assert.ok(line, 'the steep line is drawn')
  assert.ok(Number(line[2]) >= 0 && Number(line[2]) <= 360, `the start stays inside the viewport: ${line[2]}`)
  assert.ok(Number(line[4]) >= 0 && Number(line[4]) <= 360, `and so does the end: ${line[4]}`)
})

check('a pareto chart sorts the bars and accumulates the share', () => {
  const dataset = {
    variables: [{ name: 'defect', type: 'string' }],
    rows: [['A'], ['A'], ['A'], ['B'], ['B'], ['C'], ['C'], ['D']],
  }
  const model = buildChartModel(dataset, 'pareto', { variable: 'defect' })
  assert.equal(model.kind, 'pareto')
  assert.deepEqual(model.bars.map((bar) => bar.label), ['A', 'B', 'C', 'D'], 'most frequent first, ties by code')
  assert.deepEqual(model.bars.map((bar) => bar.count), [3, 2, 2, 1])
  assert.deepEqual(model.bars.map((bar) => bar.cumulative), [37.5, 62.5, 87.5, 100], 'the last point is always 100%')
  assert.equal(model.reference, 80, 'the default reference line sits at 80%')
  assert.equal(model.total, 8)
  const svg = renderSvg(model)
  assert.match(svg, /参考线 80%/, 'the reference line is labelled')
  assert.match(svg, /87\.5/, 'the cumulative points are drawn')
})

check('a pareto chart can fold the tail, and refuses a bad reference', () => {
  const dataset = {
    variables: [{ name: 'defect', type: 'string' }],
    rows: [['A'], ['A'], ['A'], ['B'], ['B'], ['C'], ['C'], ['D']],
  }
  const folded = buildChartModel(dataset, 'pareto', { variable: 'defect', maxCategories: 2, reference: 70 })
  assert.deepEqual(folded.bars.map((bar) => bar.label), ['A', 'B', '其他'], 'the tail becomes one bar')
  assert.equal(folded.bars[2].count, 3)
  assert.equal(folded.bars[2].folded, 2, 'and it remembers how many categories it swallowed')
  assert.equal(folded.bars[2].cumulative, 100, 'the folded bar closes the curve')
  assert.throws(() => buildChartModel(dataset, 'pareto', { variable: 'defect', reference: 100 }), /参考线/, 'a reference of 100% is refused')
  assert.throws(() => buildChartModel(dataset, 'pareto', { variable: 'nope' }), /没有这个变量：/, 'an unknown variable is named')
})

check('a pareto chart ignores missing values instead of counting them', () => {
  const dataset = {
    variables: [{ name: 'defect', type: 'string' }],
    rows: [['A'], [null], ['B'], [null], ['A']],
  }
  const model = buildChartModel(dataset, 'pareto', { variable: 'defect' })
  assert.equal(model.total, 3, 'blanks are not a category')
  assert.deepEqual(model.bars.map((bar) => bar.label), ['A', 'B'])
})

check('an X̄–R chart uses the average range for both sets of limits', () => {
  const rows = []
  // Two tidy subgroups: means 12 and 22, both with a range of 4.
  for (const value of [10, 11, 12, 13, 14]) rows.push([1, value])
  for (const value of [20, 21, 22, 23, 24]) rows.push([2, value])
  const dataset = {
    variables: [{ name: 'g', type: 'numeric' }, { name: 'w', type: 'numeric' }],
    rows,
  }
  const model = buildChartModel(dataset, 'control', { variable: 'w', subgroup: 'g' })
  assert.equal(model.size, 5, 'the subgroup size comes from the data')
  assert.deepEqual(model.points.map((point) => point.mean), [12, 22])
  assert.deepEqual(model.points.map((point) => point.range), [4, 4])
  // A2 = 0.577 for n = 5: 17 ± 0.577 × 4 = 19.308 / 14.692.
  assert.equal(model.meanChart.cl, 17)
  assert.equal(model.meanChart.ucl, 19.31)
  assert.equal(model.meanChart.lcl, 14.69)
  // D4 = 2.114, D3 = 0 for n = 5.
  assert.equal(model.rangeChart.cl, 4)
  assert.equal(model.rangeChart.ucl, 8.46)
  assert.equal(model.rangeChart.lcl, 0)
  assert.deepEqual(model.violations.mean, [0, 1], 'the first mean is below LCL and the second above UCL')
  assert.deepEqual(model.violations.range, [], 'both ranges sit inside the limits')
  const svg = renderSvg(model)
  assert.match(svg, /height="480"/, 'the two panels need a taller canvas')
  assert.match(svg, /UCL 19\.31/, 'the limits are printed next to their lines')
  assert.match(svg, /LCL/, 'and the lower one too')
})

check('an X̄–R chart refuses what it cannot compute', () => {
  const dataset = {
    variables: [{ name: 'w', type: 'numeric' }, { name: 't', type: 'string' }],
    rows: [[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd'], [5, 'e'], [6, 'f']],
  }
  assert.throws(() => buildChartModel(dataset, 'control', { variable: 't' }), /数值变量/, 'a text variable is named')
  assert.throws(() => buildChartModel(dataset, 'control', { variable: 'w', size: 11 }), /2 到 10/, 'the constant table stops at ten')
  // Six cases with size 4 leaves one full subgroup plus a dropped tail, and one
  // subgroup cannot carry a range chart.
  assert.throws(() => buildChartModel(dataset, 'control', { variable: 'w', size: 4 }), /至少要两个子组/, 'a single subgroup is not a chart')
})

check('an X̄–R chart splits the cases in order when no subgroup variable is given', () => {
  const rows = []
  for (const value of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 99]) rows.push([value])
  const dataset = { variables: [{ name: 'w', type: 'numeric' }], rows }
  const model = buildChartModel(dataset, 'control', { variable: 'w', size: 5 })
  assert.equal(model.points.length, 2, 'the trailing 99 is dropped rather than making a one-case subgroup')
  assert.deepEqual(model.points.map((point) => point.mean), [3, 8])
  assert.deepEqual(model.points.map((point) => point.range), [4, 4])
})

check('a biplot draws both sets of points with their labels', () => {
  const svg = renderSvg({
    kind: 'biplot',
    title: '对应分析',
    xLabel: '维 1（80.0%）',
    yLabel: '维 2（20.0%）',
    rowName: 'r',
    columnName: 'c',
    rows: [{ label: '甲', x: 0.4, y: 0.1 }, { label: '乙', x: -0.3, y: -0.2 }],
    columns: [{ label: 'X', x: 0.35, y: -0.15 }, { label: 'Y', x: -0.25, y: 0.18 }],
  })
  assert.match(svg, />甲</, 'the row point label is drawn')
  assert.match(svg, />X</, 'the column point label is drawn')
  assert.match(svg, /<circle cx=/, 'row points are circles')
  assert.match(svg, /<rect x=/, 'column points are squares')
  assert.match(svg, /stroke-dasharray="4 4"/, 'the origin crosshair is drawn when zero is inside the range')
  assert.match(svg, /行点：r/, 'the legend names the row variable')
  // 全正坐标时不画原点十字（画了也在框外）。
  const positive = renderSvg({
    kind: 'biplot', title: 't', rows: [{ label: 'A', x: 1, y: 2 }], columns: [{ label: 'B', x: 1.5, y: 2.5 }],
  })
  assert.doesNotMatch(positive, /stroke-dasharray="4 4"/, 'no crosshair when zero is outside the range')
})

check('a scatter plot draws the curve it is handed, and drops the part outside the box', () => {
  const pairs = []
  for (let index = 1; index <= 20; index += 1) pairs.push({ x: index, y: 2 * Math.exp(0.1 * index) })
  const dataset = {
    variables: [{ name: 'x', type: 'numeric' }, { name: 'y', type: 'numeric' }],
    rows: pairs.map((row) => [row.x, row.y]),
  }
  const curve = []
  for (let step = 0; step <= 40; step += 1) curve.push([1 + step * 0.5, 2 * Math.exp(0.1 * (1 + step * 0.5))])
  // 再叠一段飞到画布外的点：渲染时要断开，不能画一条冲出绘图区的线。
  curve.push([21, 400], [22, 900], [23, 2000])
  const model = computeScatter(dataset, { x: 'x', y: 'y', curve })
  assert.equal(model.curve.length, 44, 'the curve is carried on the model')
  const svg = renderSvg(model)
  assert.ok(svg.includes('<polyline'), 'the curve is drawn as a polyline')
  const polylines = svg.match(/<polyline[^>]*>/g) ?? []
  for (const line of polylines) {
    for (const pair of line.match(/points="([^"]*)"/)[1].split(' ')) {
      const [, y] = pair.split(',')
      assert.ok(Number(y) >= 0 && Number(y) <= 360, `point stays inside the plot: ${pair}`)
    }
  }
})

// 0.120.0 §3.4：图表走 SVG 字符串，`.toFixed(1)` 遇到 NaN 会写出字面量
// "NaN"，Chromium 判定属性非法后把那个图元整个丢掉，jsdom 一声不吭 ——
// 与 0.119.0 工具栏四个圆点消失是同一个病根。所以每个画图入口都先断言
// 模型里的数是有限数，再断言产出的每个属性值里没有 NaN/Infinity。
check('every chart kind draws only finite coordinates', () => {
  const nums = {
    variables: [
      { name: 'x', type: 'numeric', width: 8, decimals: 1, format: 'F8.1' },
      { name: 'y', type: 'numeric', width: 8, decimals: 1, format: 'F8.1' },
      { name: 'g', type: 'string', width: 8, format: 'A8' },
    ],
    rows: [[1, 2, '甲'], [2, 5, '甲'], [3, 9, '乙'], [4, 4, '乙'], [5, 7, ''], [6, 12, '乙']],
  }
  const cases = [
    ['bar', { variable: 'y', by: 'g' }],
    ['histogram', { variable: 'y', bins: 3 }],
    ['scatterplot', { x: 'x', y: 'y' }],
    ['boxplot', { variable: 'y', by: 'g' }],
    ['line', { variable: 'y', by: 'x' }],
    ['pie', { variable: 'g' }],
    ['area', { variable: 'y', by: 'g' }],
    ['ppplot', { variable: 'y' }],
    ['pareto', { variable: 'g' }],
    ['control', { variable: 'y', size: 2 }],
  ]
  for (const [kind, options] of cases) {
    const model = buildChartModel(nums, kind, options)
    assertFiniteNumbers(model, `图型 ${kind}`)
    const svg = renderSvg(model)
    assertFiniteSvg(svg, kind)
    const primitives = svg.match(/<(rect|line|path|circle|text|polyline|polygon)\b/g) ?? []
    assert.ok(primitives.length > 5, `${kind} draws more than a bare frame: ${primitives.length}`)
  }
})

check('a NaN coordinate is refused at the entry point instead of being painted', () => {
  const model = buildChartModel(dataset([3, 5, 8, 2]), 'bar', { variable: 'score' })
  const broken = structuredClone(model)
  broken.categories[0].value = NaN
  assert.throws(() => renderSvg(broken), /不是有限数/, 'the model gate names the path')
  // 第二道闸：布局算出来的 NaN 只能在这一层被抓到。
  assert.throws(() => assertFiniteSvg('<svg><line x1="0" y1="NaN" x2="10" y2="10"/></svg>', '图'), /y1/)
  assert.doesNotThrow(() => assertFiniteSvg('<svg><text x="1" y="2">NaN</text></svg>'), 'a category named NaN is text, not a coordinate')
  assert.throws(
    () => composeChartGrid(['<svg xmlns="x" width="560" height="360"><g transform="translate(NaN,0)"></g></svg>'], '1x2'),
    /拼版 的 SVG 属性 transform/,
    'the grid gate catches a bad translate',
  )
})

check('chart text is XML-escaped through the shared escaper', () => {
  const data = {
    variables: [
      { name: 'g', type: 'string', label: 'g<&"\u0001', missing: [], valueLabels: {} },
      { name: 'x', type: 'numeric', label: '', missing: [], valueLabels: {} },
    ],
    rows: [['a<&"\u0001', 1], ['b', 2]],
  }
  const svg = renderSvg(buildChartModel(data, 'bar', { variable: 'x', by: 'g' }))
  assert.ok(svg.includes('&lt;'), 'markup is escaped')
  assert.ok(svg.includes('&amp;'), 'ampersands are escaped')
  assert.equal(svg.includes('\u0001'), false, 'control characters are stripped')
})

const chartVar = (name, type = 'numeric', extra = {}) => ({
  name, type, label: '', width: 8, decimals: 2, format: type === 'string' ? 'A8' : 'F8.2', measure: type === 'string' ? 'nominal' : 'scale', role: 'input', missing: [], valueLabels: {}, ...extra,
})

check('a SUM bar puts its error whisker around the total, not the mean', () => {
  const data = {
    variables: [chartVar('score'), chartVar('g', 'string')],
    rows: [[1, 'a'], [3, 'a'], [10, 'b'], [14, 'b']],
  }
  const model = buildChartModel(data, 'bar', { variable: 'score', by: 'g', statistic: 'SUM', errorBars: 'sd' })
  const a = model.categories.find((entry) => entry.label === 'a')
  const b = model.categories.find((entry) => entry.label === 'b')
  assert.equal(a.value, 4, 'the bar height is the SUM')
  assert.equal(b.value, 24)
  const sdA = Math.sqrt(2)
  const sdB = Math.sqrt(8)
  assert.ok(Math.abs(a.errorLow - (4 - sdA)) < 0.02, `a low ${a.errorLow}`)
  assert.ok(Math.abs(a.errorHigh - (4 + sdA)) < 0.02, `a high ${a.errorHigh}`)
  assert.ok(Math.abs(b.errorLow - (24 - sdB)) < 0.02, `b low ${b.errorLow}`)
  assert.ok(Math.abs(b.errorHigh - (24 + sdB)) < 0.02, `b high ${b.errorHigh}`)
  const svg = renderSvg(model)
  assert.equal((svg.match(/stroke="#24405f" stroke-width="1"/g) ?? []).length, 6, 'two whiskers per bar, each a vertical line plus two caps')
  const sumWhiskers = [...svg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" stroke="#24405f" stroke-width="1"\/>/g)]
    .map((match) => ({ x: Number(match[1]), x2: Number(match[3]), y1: Number(match[2]), y2: Number(match[4]) }))
    .filter((entry) => entry.x === entry.x2)
  const sumBars = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="[\d.]+" fill="[^"]+" stroke="[^"]+" stroke-width="1"\/>/g)]
    .map((match) => ({ x: Number(match[1]), y: Number(match[2]), width: Number(match[3]) }))
    .filter((entry) => entry.y >= 40)
  assert.equal(sumWhiskers.length, 2)
  assert.equal(sumBars.length, 2)
  for (const bar of sumBars) {
    const center = bar.x + bar.width / 2
    const whisker = sumWhiskers.find((entry) => Math.abs(entry.x - center) < 0.2)
    assert.ok(whisker, `a whisker sits on the bar at x=${center}`)
    assert.ok(Math.abs((whisker.y1 + whisker.y2) / 2 - bar.y) < 0.2, 'the whisker midpoint is the bar top (the SUM), not the mean')
    assert.ok(whisker.y1 < bar.y && whisker.y2 > bar.y, 'the whisker straddles the bar top')
  }
})

check('a stacked bar draws its error whisker at the cumulative segment position', () => {
  const data = {
    variables: [chartVar('score'), chartVar('cat', 'string'), chartVar('s', 'string')],
    rows: [
      [10, 'A', 's1'], [12, 'A', 's1'], [20, 'A', 's2'], [24, 'A', 's2'],
      [5, 'B', 's1'], [7, 'B', 's1'], [8, 'B', 's2'], [10, 'B', 's2'],
    ],
  }
  const model = buildChartModel(data, 'bar', { variable: 'score', by: 'cat', stack: 's', statistic: 'MEAN', errorBars: 'sd' })
  assert.equal(model.shape, 'stacked')
  assert.equal(model.errorBars, 'sd')
  const svg = renderSvg(model)
  const xForA = 56 + (486 / 2) / 2
  const whiskers = [...svg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" stroke="#24405f" stroke-width="1"\/>/g)]
    .map((match) => ({ x: Number(match[1]), x2: Number(match[3]), y1: Number(match[2]), y2: Number(match[4]) }))
    .filter((entry) => entry.x === entry.x2)
  const aWhiskers = whiskers.filter((entry) => Math.abs(entry.x - xForA) < 0.2)
  assert.equal(aWhiskers.length, 2, 'one whisker per stacked segment')
  assert.ok(aWhiskers[1].y2 < aWhiskers[0].y1, 'the second segment whisker sits above the first, at the cumulative total')
  const bars = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="[\d.]+" height="[\d.]+" fill="[^"]+" stroke="[^"]+" stroke-width="1"\/>/g)]
    .map((match) => ({ x: Number(match[1]), y: Number(match[2]) }))
    .filter((entry) => entry.x < 300 && entry.y >= 40)
  const stackTop = Math.min(...bars.map((entry) => entry.y))
  assert.ok(aWhiskers[1].y1 < stackTop, 'the upper whisker extends above the cumulative stack top')
  assert.ok(aWhiskers[0].y2 > stackTop, 'the lower segment whisker stays inside the stack')

  const percent = buildChartModel(data, 'bar', { variable: 'score', by: 'cat', stack: 's', shape: 'stacked100', statistic: 'MEAN', errorBars: 'sd' })
  assert.equal(percent.shape, 'stacked100')
  const percentSvg = renderSvg(percent)
  const percentWhiskers = [...percentSvg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" stroke="#24405f" stroke-width="1"\/>/g)]
    .map((match) => ({ x: Number(match[1]), x2: Number(match[3]), y1: Number(match[2]), y2: Number(match[4]) }))
    .filter((entry) => entry.x === entry.x2)
    .filter((entry) => Math.abs(entry.x - xForA) < 0.2)
  assert.equal(percentWhiskers.length, 2)
  const percentBars = [...percentSvg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="[\d.]+" height="[\d.]+" fill="[^"]+" stroke="[^"]+" stroke-width="1"\/>/g)]
    .map((match) => ({ x: Number(match[1]), y: Number(match[2]) }))
    .filter((entry) => entry.x < 300 && entry.y >= 40)
  const percentTop = Math.min(...percentBars.map((entry) => entry.y))
  assert.ok(percentWhiskers[1].y1 < percentTop, 'a percentage stack whisker stays in percentage coordinates and can pass 100%')
  assert.ok(percentWhiskers[1].y1 >= 39.9, 'the whisker above 100% stays inside the plot area instead of being clipped')
  const tick100 = [...percentSvg.matchAll(/<text x="48\.0" y="([\d.]+)" text-anchor="end" font-size="10" fill="#555">100<\/text>/g)].map((match) => Number(match[1]))
  assert.equal(tick100.length, 1, 'the axis labels 100%')
  assert.ok(tick100[0] > 40.5, 'the 100% tick sits below the plot top, so the axis extends past 100%')
  assert.ok(Math.abs(tick100[0] - 3.5 - percentTop) < 0.2, 'the 100% tick aligns with the full-height bar top')
})

check('sortCategories orders bar categories the way the renderer draws them', () => {
  const data = {
    variables: [chartVar('score'), chartVar('g', 'string')],
    rows: [[1, 'a'], [10, 'b'], [5, 'c']],
  }
  const desc = buildChartModel(data, 'bar', { variable: 'score', by: 'g', sortCategories: 'desc' })
  assert.deepEqual(desc.categories.map((entry) => entry.label), ['b', 'c', 'a'])
  const svg = renderSvg(desc)
  const xb = svg.indexOf('>b</text>')
  const xc = svg.indexOf('>c</text>')
  const xa = svg.indexOf('>a</text>')
  assert.ok(xb >= 0 && xb < xc && xc < xa, `axis labels follow the sort: ${xb}, ${xc}, ${xa}`)
  const asc = buildChartModel(data, 'bar', { variable: 'score', by: 'g', sortCategories: 'asc' })
  assert.deepEqual(asc.categories.map((entry) => entry.label), ['a', 'c', 'b'])
  const ascSvg = renderSvg(asc)
  assert.ok(ascSvg.indexOf('>a</text>') < ascSvg.indexOf('>c</text>') && ascSvg.indexOf('>c</text>') < ascSvg.indexOf('>b</text>'))
  const plain = buildChartModel(data, 'bar', { variable: 'score', by: 'g' })
  assert.deepEqual(plain.categories.map((entry) => entry.label), ['a', 'b', 'c'], 'without sortCategories the code order stays')
})

check('sortCategories orders stacked and clustered bars by the bar total', () => {
  const stackedData = {
    variables: [chartVar('score'), chartVar('cat', 'string'), chartVar('s', 'string')],
    rows: [[100, 'A', 's1'], [1, 'A', 's2'], [90, 'B', 's1'], [80, 'B', 's2']],
  }
  const desc = buildChartModel(stackedData, 'bar', { variable: 'score', by: 'cat', stack: 's', statistic: 'SUM', sortCategories: 'desc' })
  assert.deepEqual(desc.categories.map((entry) => entry.label), ['B', 'B', 'A', 'A'])
  assert.deepEqual(desc.categories.map((entry) => entry.value), [90, 80, 100, 1])
  assert.ok(renderSvg(desc).indexOf('>B</text>') < renderSvg(desc).indexOf('>A</text>'), 'the stacked axis puts the larger total first')
  const asc = buildChartModel(stackedData, 'bar', { variable: 'score', by: 'cat', stack: 's', statistic: 'SUM', sortCategories: 'asc' })
  assert.deepEqual(asc.categories.map((entry) => entry.label), ['A', 'A', 'B', 'B'])
  assert.ok(renderSvg(asc).indexOf('>A</text>') < renderSvg(asc).indexOf('>B</text>'), 'and the smaller total first ascending')

  const clusteredData = {
    variables: [chartVar('score'), chartVar('cat', 'string'), chartVar('grp', 'string')],
    rows: [[60, 'A', 'c1'], [40, 'A', 'c1'], [1, 'A', 'c2'], [50, 'B', 'c1'], [40, 'B', 'c1'], [10, 'B', 'c2'], [70, 'B', 'c2']],
  }
  const clustered = buildChartModel(clusteredData, 'bar', { variable: 'score', by: 'cat', cluster: 'grp', statistic: 'MEAN', sortCategories: 'desc' })
  assert.equal(clustered.shape, 'clustered')
  assert.deepEqual([...new Set(clustered.categories.map((entry) => entry.label))], ['B', 'A'], 'B totals 45+40=85 over A 50+1=51')
  assert.deepEqual(clustered.categories.map((entry) => entry.clusterKey), ['c1', 'c2', 'c1', 'c2'])
  const clusteredSvg = renderSvg(clustered)
  assert.ok(clusteredSvg.indexOf('>B</text>') < clusteredSvg.indexOf('>A</text>'), 'clustered axis labels follow the total order')
  const clusteredAsc = buildChartModel(clusteredData, 'bar', { variable: 'score', by: 'cat', cluster: 'grp', statistic: 'MEAN', sortCategories: 'asc' })
  assert.deepEqual([...new Set(clusteredAsc.categories.map((entry) => entry.label))], ['A', 'B'])
  const clusteredAscSvg = renderSvg(clusteredAsc)
  assert.ok(clusteredAscSvg.indexOf('>A</text>') < clusteredAscSvg.indexOf('>B</text>'))
})

check('sortCategories reorders Pareto bars and recomputes the cumulative curve', () => {
  const data = {
    variables: [chartVar('defect', 'string')],
    rows: [['A'], ['A'], ['A'], ['B'], ['B'], ['C']],
  }
  const asc = buildChartModel(data, 'pareto', { variable: 'defect', sortCategories: 'asc' })
  assert.deepEqual(asc.bars.map((bar) => bar.label), ['C', 'B', 'A'])
  assert.deepEqual(asc.bars.map((bar) => bar.count), [1, 2, 3])
  assert.deepEqual(asc.bars.map((bar) => bar.cumulative), [16.67, 50, 100])
  const svg = renderSvg(asc)
  assert.ok(svg.indexOf('>C</text>') < svg.indexOf('>B</text>') && svg.indexOf('>B</text>') < svg.indexOf('>A</text>'), 'bars and axis labels share the order')
  const desc = buildChartModel(data, 'pareto', { variable: 'defect', sortCategories: 'desc' })
  assert.deepEqual(desc.bars.map((bar) => bar.label), ['A', 'B', 'C'])
  assert.deepEqual(desc.bars.map((bar) => bar.cumulative), [50, 83.33, 100])
})

check('sortCategories keeps area labels, points and series in one order', () => {
  const data = {
    variables: [chartVar('score'), chartVar('g', 'string')],
    rows: [[1, 'a'], [10, 'b'], [5, 'c']],
  }
  const area = buildChartModel(data, 'area', { variable: 'score', by: 'g', sortCategories: 'desc' })
  assert.deepEqual(area.labels, ['b', 'c', 'a'])
  assert.deepEqual(area.points.map((point) => point.label), ['b', 'c', 'a'])
  assert.deepEqual(area.points.map((point) => point.value), [10, 5, 1])
  assert.deepEqual(area.series[0].points.map((point) => point.label), ['b', 'c', 'a'])
  assert.deepEqual(area.series[0].points.map((point) => point.value), [10, 5, 1])
  const svg = renderSvg(area)
  assert.ok(svg.indexOf('>b</text>') < svg.indexOf('>c</text>') && svg.indexOf('>c</text>') < svg.indexOf('>a</text>'), 'axis labels are drawn in the sorted order')
})

check('a scatter group value that is a user missing code joins the missing series', () => {
  const data = {
    variables: [chartVar('x'), chartVar('y'), chartVar('g', 'numeric', { missing: [9] })],
    rows: [[1, 2, 1], [2, 4, 2], [3, 6, 9]],
  }
  const model = buildChartModel(data, 'scatterplot', { x: 'x', y: 'y', group: 'g' })
  const labels = model.series.map((entry) => entry.label)
  assert.ok(!labels.includes('null'), `series labels: ${labels.join(',')}`)
  assert.ok(labels.includes('（缺失）'), `series labels: ${labels.join(',')}`)
  const missing = model.series.find((entry) => entry.label === '（缺失）')
  assert.deepEqual(missing.points, [[3, 6]])
})

console.log(`${checks} checks passed`)
