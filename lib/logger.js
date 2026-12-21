const express = require('express')
const router = express.Router()
const cds = require('@sap/cds')
const { decodeURIComponent } = cds.utils
const { IS_PRODUCTION } = require('./utils')
const util = require('util')
const LOG = cds.log('graphql')
const { parse, visit, Kind, print } = require('graphql')

const _isEmptyObject = o => Object.keys(o).length === 0
const MASKED = { kind: Kind.STRING, value: '***' }
const LITERAL_KINDS = [Kind.STRING, Kind.INT, Kind.FLOAT, Kind.BOOLEAN, Kind.ENUM]
class InvalidJSON extends Error {}
InvalidJSON.prototype.name = 'Invalid JSON body'
InvalidJSON.prototype.status = 400

router.use(function jsonBodyParser(req, res, next) {
  express.json({ ...cds.env.server.body_parser })(req, res, function http_body_parser_next(err) {
    // Need to wrap, as CAP server deliberately crashes on SyntaxErrors
    if (err) return next(new InvalidJSON(err.message))
    next()
  })
})

router.use(function queryLogger(req, _, next) {
  let query = req.body?.query || (req.query.query && decodeURIComponent(req.query.query))
  // Only log requests that contain a query
  if (!query) {
    next()
    return
  }

  const operationName = req.body?.operationName || req.query?.operationName

  let variables = req.body?.variables || req.query?.variables
  if (typeof variables === 'string') {
    try {
      // variables is a JSON string if taken from req.query.variables
      variables = JSON.parse(variables)
    } catch (e) {
      // Ignore parsing errors, handled by GraphQL server
    }
  }
  if (IS_PRODUCTION && variables && !_isEmptyObject(variables)) variables = '***'

  // Only add properties to object that aren't undefined or empty
  const queryInfo = {
    ...(operationName && { operationName }),
    ...(variables && !_isEmptyObject(variables) && { variables })
  }
  // Only format queryInfo if it contains properties
  const formattedQueryInfo = _isEmptyObject(queryInfo)
    ? undefined
    : util.formatWithOptions({ colors: false, depth: null }, queryInfo)

  if (typeof query !== 'string') {
    // Not a GraphQL document, so the GraphQL server rejects it and there are no literals to locate
    query = IS_PRODUCTION ? '***' : util.formatWithOptions({ colors: false, depth: null }, query)
  } else if (IS_PRODUCTION) {
    try {
      // Mask whole argument and default values, plus any literal elsewhere, e.g. in descriptions
      const masked = visit(parse(query), {
        [Kind.ARGUMENT]: node => (node.value.kind === Kind.VARIABLE ? undefined : { ...node, value: MASKED }),
        [Kind.VARIABLE_DEFINITION]: node => (node.defaultValue ? { ...node, defaultValue: MASKED } : undefined),
        ...Object.fromEntries(LITERAL_KINDS.map(kind => [kind, () => MASKED]))
      })
      query = print(masked)
    } catch {
      // Literal values can't be located in a query that doesn't parse, so none of it can be logged
      query = '***'
    }
  } else {
    query = query.trim()
  }

  // Don't log undefined values
  LOG.info(...[req.method, formattedQueryInfo, '\n', query].filter(e => e))

  next()
})

module.exports = router
