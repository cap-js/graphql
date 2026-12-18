const express = require('express')
const { generateSchema4 } = require('./schema')
const path = require('path')
const cds = require('@sap/cds')
const queryLogger = require('./logger')
const { createHandler } = require('graphql-http/lib/use/express')
const { formatError } = require('./resolvers/error')
const { isGraphiQLEnabled } = require('./utils')

function GraphQLAdapter(options) {
  options = { ...options, graphiql: isGraphiQLEnabled(options) }

  const errorFormatter = options.errorFormatter
    ? require(path.join(cds.root, options.errorFormatter))
    : require('./errorFormatter') // default error formatter

  const schema = generateSchema4(options.services)

  const queryHandler = (req, res) =>
    createHandler({ schema, context: { req, res, errorFormatter }, formatError, ...options })(req, res)

  const router = express.Router()

  router.use(queryLogger)
  if (options.graphiql) router.use(require('../app/graphiql'))
  router.use(queryHandler)

  return router
}

module.exports = GraphQLAdapter
