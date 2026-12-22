const cds = require('@sap/cds')
const { i18n } = cds
const LOG = cds.log('graphql')
const { GraphQLError } = require('graphql')
const { IS_PRODUCTION, keepStack } = require('../utils')

// The error helpers of HttpAdapter in @sap/cds 10+, or undefined for @sap/cds 9, whose HttpAdapter has none
let _base
const _base4 = () => {
  if (_base !== undefined) return _base
  const { prototype } = require('@sap/cds/lib/srv/protocols/http')
  return (_base = typeof prototype.normalized === 'function' ? prototype : null)
}

// normalizeError of @sap/cds 9 reads headers from the request
const _noRequest = { get: () => undefined, headers: {} }

// @sap/cds 9 only: a module kept for compatibility, which is to be removed in later versions
const _normalizeError = (...args) => require('@sap/cds/libx/odata/middleware/error').normalizeError(...args)

/**
 * Infers status and code, and looks up the message in the default language, as `normalized` of `HttpAdapter`.
 * As for REST, the code of the top-level error is a string, falling back to the status.
 */
const normalized = (err, req) => {
  const base = _base4()
  if (!base) return _normalizeError(err, { __proto__: req ?? _noRequest, locale: '' }, false)
  err = base.normalized(err)
  if (typeof err.code !== 'string') err.code = String(err.code || err.status || '')
  return err
}

/**
 * Looks up the messages of an error in the given locale, else the request's one, after normalizing it,
 * as `HttpAdapter` does.
 */
const localized = (err, req, locale) => {
  const base = _base4()
  if (base) return base.localized(normalized(err, req), locale)
  // normalizeError of @sap/cds 9 looks up messages by their keys, so it can't localize normalized errors again,
  // and it localizes them when the error is serialized
  return _normalizeError(
    err,
    locale !== undefined ? { __proto__: req ?? _noRequest, locale } : (req ?? _noRequest),
    false
  )
}

const _applyToJSON = error => {
  // Make stack enumerable so it isn't stripped by toJSON function
  if (error.stack) Object.defineProperty(error, 'stack', { value: error.stack, enumerable: true })
  // Call toJSON function to apply i18n
  return error.toJSON ? error.toJSON() : error
}

const _reorderProperties = error => {
  // 'stack' and 'stacktrace' to cover both common cases that a custom error formatter might return
  let { code, message, details, stack, stacktrace } = error
  if (details) details = details.map(_reorderProperties)
  return { code, message, ...error, stack, stacktrace, details }
}

// A custom context option replaces the adapter's context value, which has the request and the error formatter,
// so the adapter also binds its error formatter to the request
const _req4 = context => context?.req ?? cds.context?.http?.req
const _errorFormatters = new WeakMap()
const bindErrorFormatter = (req, errorFormatter) => _errorFormatters.set(req, errorFormatter)
const _errorFormatter4 = (context, req) => {
  if (context?.errorFormatter) return context.errorFormatter
  // A custom context's req may be another request object than the one the adapter bound its error formatter to
  for (const r of [cds.context?.http?.req, req]) if (r && _errorFormatters.has(r)) return _errorFormatters.get(r)
  return require('../errorFormatter')
}

const toGraphQLError = (context, err) => {
  const req = _req4(context)
  const errorFormatter = _errorFormatter4(context, req)
  let error = localized(err, req)

  error = _applyToJSON(error)
  if (error.details) error.details = error.details.map(_applyToJSON)

  // In case of 5xx errors in production don't reveal details to clients
  if (IS_PRODUCTION && error.status >= 500 && error.$sanitize !== false) {
    const { stack } = error
    error = {
      message: i18n.messages.at(error.status, cds.context?.locale) || 'Internal Server Error',
      code: String(error.status) // toJSON is intentionally gone
    }
    // As in the base class, stack traces are kept in production if configured, which the error formatter applies
    if (cds.env.server.keep_error_stack) error.stack = stack
  }

  // Apply error formatter to error details first if they exist, then apply error formatter to outer error
  if (error.details) error.details = error.details.map(errorFormatter)
  error = errorFormatter(error)

  // Ensure error properties are ordered nicely for the client
  error = _reorderProperties(error)

  const { message } = error
  const extensions = error

  // Top level message is already passed to GraphQLError to be used beside extensions -> not needed in extensions
  delete extensions.message

  const graphQLError = new GraphQLError(message, { extensions })

  return Object.defineProperty(graphQLError, '_cdsError', { value: true, writable: false, enumerable: false })
}

const _clone = obj => Object.create(Object.getPrototypeOf(obj), Object.getOwnPropertyDescriptors(obj))

// Logs errors and warnings on the adapter's logger, with messages in the default language
const _log = (error, req) => {
  if (!LOG._warn && !LOG._error) return
  // Clone of the original error object to prevent mutation and unintended side-effects, as the
  // original error message is localized for the response, whereas the log uses the default language
  let error2log = _clone(error)
  if (error.details) {
    error2log.details = error.details.map(error => _clone(error))

    // Excluding the stack trace for the outer error as the inner stack trace already
    // contains the initial segment of the outer stack trace.
    delete error2log.stack
  }

  error2log = normalized(error2log, req)

  // Logged without the status in front, unlike the final error handler does, as the JSON log format of
  // production keeps structured fields such as code and target only for a single error argument
  const { status } = error2log
  if (status >= 400 && status < 500) LOG._warn && LOG.warn(error2log)
  else LOG._error && LOG.error(error2log)
}

const _ensureError = error => (error instanceof Error ? error : new Error(error))

const handleCDSError = (context, error) => {
  error = _ensureError(error)
  _log(error, _req4(context))
  return toGraphQLError(context, error)
}

const formatError = error => {
  // Note: error is not always an instance of GraphQLError

  // CDS errors have already been logged and already have a stacktrace in extensions
  if (error.originalError?._cdsError) return error

  if (LOG._error) LOG.error(error)

  // error does not have an extensions property when it is not an instance of GraphQLError
  if (keepStack() && error.extensions && error.stack) error.extensions.stacktrace = error.stack.split('\n')

  return error
}

module.exports = {
  handleCDSError,
  formatError,
  toGraphQLError,
  normalized,
  localized,
  bindErrorFormatter,
  hasErrorHelpers: () => !!_base4()
}
