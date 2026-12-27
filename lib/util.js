import { isNumeric as numeric, isUserMissing } from './missing.js'

export { numeric }

export function round(value, digits = 4) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function round4(value) {
  return Math.round(value * 10000) / 10000
}

export function blank(value) {
  return value === null || value === undefined || value === ''
}

export function columnOf(dataset, name) {
  return (dataset.variables ?? []).findIndex((variable) => variable.name === name)
}

export function columnRequired(dataset, name) {
  const index = columnOf(dataset, name)
  if (index < 0) throw new Error(`没有这个变量：${name}`)
  return index
}

export function valueOf(variable, raw) {
  if (raw === null || raw === undefined || raw === '') return null
  if (isUserMissing(variable, raw)) return null
  if (!numeric(variable)) return String(raw)
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

export function numericValue(variable, raw) {
  if (raw === null || raw === undefined || raw === '') return null
  if (isUserMissing(variable, raw)) return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

export function quantile(values, p, sorted = false) {
  const list = sorted ? values : [...values].sort((left, right) => left - right)
  if (list.length === 0) return null
  const position = (list.length - 1) * p
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  if (lower === upper) return list[lower]
  return list[lower] + (list[upper] - list[lower]) * (position - lower)
}

export function zeros(width) {
  return Array.from({ length: width }, () => 0)
}

export function zeroMatrix(width) {
  return Array.from({ length: width }, () => Array.from({ length: width }, () => 0))
}

export function dot(left, right) {
  let sum = 0
  for (let i = 0; i < left.length; i += 1) sum += left[i] * right[i]
  return sum
}

export function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

export function fixed(value, digits = 4) {
  return Number(value).toFixed(digits)
}

export function pText(value) {
  if (!Number.isFinite(value)) return '—'
  if (value < 0.001) return '< 0.001'
  return fixed(value, 6).replace(/0+$/, '').replace(/\.$/, '')
}

export function labelFor(variable, value) {
  const labels = variable?.valueLabels ?? variable?.labels ?? null
  if (Array.isArray(labels)) {
    for (const entry of labels) {
      let matched = false
      let text = ''
      if (Array.isArray(entry)) {
        matched = String(entry[0]) === String(value)
        text = entry[1] === undefined || entry[1] === null ? '' : String(entry[1])
      } else if (entry && typeof entry === 'object') {
        matched = String(entry.value) === String(value)
        text = entry.label === undefined || entry.label === null ? '' : String(entry.label)
      }
      if (matched) return text !== '' ? text : String(value)
    }
    return String(value)
  }
  if (labels && typeof labels === 'object' && Object.prototype.hasOwnProperty.call(labels, String(value))) {
    const text = labels[String(value)]
    if (text !== undefined && text !== null && String(text) !== '') return String(text)
  }
  return String(value)
}

export function sortKeys(values) {
  const numericValues = values.every((value) => value !== '' && Number.isFinite(Number(value)))
  if (numericValues) return [...values].sort((left, right) => Number(left) - Number(right))
  return [...values].sort((left, right) => String(left).localeCompare(String(right), 'zh-Hans-CN'))
}

export function categoryOf(variable, raw) {
  if (raw === null || raw === undefined || raw === '') return null
  if (isUserMissing(variable, raw)) return null
  if (numeric(variable)) {
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
  }
  const text = String(raw).trim()
  return text === '' ? null : text
}

export function labelOf(value) {
  return typeof value === 'number' ? String(round(value, 6)) : String(value)
}

export function sortCategories(values) {
  const list = [...values]
  if (list.every((value) => typeof value === 'number')) return list.sort((left, right) => left - right)
  return list.sort((left, right) => String(left).localeCompare(String(right), 'zh-Hans-CN'))
}
