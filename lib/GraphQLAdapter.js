const express = require('express')
const { generateSchema4 } = require('./schema')
const path = require('path')
const cds = require('@sap/cds')
const queryLogger = require('./logger')
const { createHandler } = require('graphql-http/lib/use/express')
const { formatError } = require('./resolvers/error')
const { resolveLimits, getValidationRules, bindLimits } = require('./queryLimits')
const { isGraphiQLEnabled } = require('./utils')

function GraphQLAdapter(options) {
  options = { ...options, graphiql: isGraphiQLEnabled(options) }

  const errorFormatter = options.errorFormatter
    ? require(path.join(cds.root, options.errorFormatter))
    : require('./errorFormatter') // default error formatter

  const schema = generateSchema4(options.services)

  const limits = resolveLimits(options.limits)
  bindLimits(schema, limits)
  const limitRules = getValidationRules(limits)
  const customRules = options.validationRules
  const validationRules =
    typeof customRules === 'function'
      ? async (...args) => [...(await customRules(...args)), ...limitRules]
      : [...limitRules, ...(customRules ?? [])]

  const queryHandler = (req, res) => {
    const context = { req, res, errorFormatter }
    return createHandler({ schema, context, formatError, ...options, validationRules })(req, res)
  }

  const router = express.Router()

  router.use(queryLogger)
  if (options.graphiql) router.use(require('../app/graphiql'))
  router.use(queryHandler)

  return router
}

module.exports = GraphQLAdapter
