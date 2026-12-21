const { IS_PRODUCTION, keepStack } = require('./utils')

const ALLOWED_PROPERTIES_IN_PRODUCTION = ['code', 'message', 'target', 'details']

const _sanitizeProperty = (key, value, out) => {
  if (key === 'stack')
    return keepStack() && typeof value === 'string' ? (out['stacktrace'] = value.split('\n')) : undefined

  if (IS_PRODUCTION) {
    if (ALLOWED_PROPERTIES_IN_PRODUCTION.includes(key)) return (out[key] = value)
    if (key.startsWith('$')) return (out[key] = value)
    return
  }

  return (out[key] = value)
}

const errorFormatterFn = err => {
  const error = {}

  let properties = Object.keys(err).concat('message', 'stack')

  // No stack for outer error of multiple errors, since the stack is not meaningful
  if (err.details) properties = properties.filter(k => k !== 'stack')

  properties.forEach(k => _sanitizeProperty(k, err[k], error))

  return error
}

module.exports = errorFormatterFn
