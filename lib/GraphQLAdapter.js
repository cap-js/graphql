const express = require('express')
const { generateSchema4 } = require('./schema')
const path = require('path')
const { STATUS_CODES } = require('http')
const cds = require('@sap/cds')
const log_request = require('./logger')
const { createHandler } = require('graphql-http/lib/use/express')
const { formatError, toGraphQLError } = require('./resolvers/error')
const { resolveLimits, getValidationRules, bindLimits } = require('./queryLimits')
const { isGraphiQLEnabled } = require('./utils')

class InvalidJSON extends Error {}
InvalidJSON.prototype.name = 'Invalid JSON body'
InvalidJSON.prototype.status = 400

/**
 * Serves all GraphQL services through a single endpoint and schema.
 *
 * Mirrors the member names and signatures of the `HttpAdapter` base class in `@sap/cds` 10,
 * so it can later become a subclass of it. It does not extend it yet, because the base class
 * in `@sap/cds` 9 has a different contract, for example its constructor returns the router.
 */
class GraphQLAdapter {
  /**
   * @param {object} options - the `cds.protocols.graphql` configuration, plus the served `services`
   */
  constructor(options) {
    this.kind = 'graphql'
    this.options = { ...options, graphiql: isGraphiQLEnabled(options) }
    this.services = this.options.services
    this.errorFormatter = this.options.errorFormatter
      ? require(path.join(cds.root, this.options.errorFormatter))
      : require('./errorFormatter') // default error formatter
    const router = this.router
    router.use(this.error.bind(this))
  }

  /**
   * The adapter's express.Router, constructed once on first access.
   * @returns {express.Router}
   */
  get router() {
    const router = (super.router = new express.Router())
    router.use(this.body_parser)
    router.use(this.log_request)
    if (this.options.graphiql) router.use(require('../app/graphiql'))
    router.use(this.handler)
    return router
  }

  /**
   * Options for body parsers, as in the base class, but without per-service limits,
   * as one endpoint serves all services.
   * @returns {object}
   */
  get body_parser_options() {
    return (super.body_parser_options = cds.env.server.body_parser)
  }

  /**
   * Parses JSON request bodies.
   * @returns {express.RequestHandler}
   */
  get body_parser() {
    const parse = express.json({ ...this.body_parser_options })
    return (super.body_parser = function jsonBodyParser(req, res, next) {
      parse(req, res, function http_body_parser_next(err) {
        // Wrapped, as the CAP server deliberately crashes on SyntaxErrors
        if (err instanceof SyntaxError) return next(new InvalidJSON(err.message))
        next(err)
      })
    })
  }

  /**
   * Logs incoming GraphQL operations.
   * @returns {express.RequestHandler}
   */
  get log_request() {
    return (super.log_request = log_request)
  }

  get logger() {
    return (super.logger = cds.log(this.kind))
  }

  /**
   * The graphql-http request handler for the schema generated from all services.
   * @returns {express.RequestHandler}
   */
  get handler() {
    const { options, errorFormatter } = this
    const schema = generateSchema4(this.services)

    const limits = resolveLimits(options.limits)
    bindLimits(schema, limits)
    const limitRules = getValidationRules(limits)
    const customRules = options.validationRules
    const validationRules =
      typeof customRules === 'function'
        ? async (...args) => [...(await customRules(...args)), ...limitRules]
        : [...limitRules, ...(customRules ?? [])]

    const context = req => ({ req: req.raw, res: req.context.res, errorFormatter })
    // Configured options come after the defaults, so a custom context replaces the adapter's one
    return (super.handler = createHandler({ schema, context, formatError, ...options, validationRules }))
  }

  /**
   * Error handling middleware, passing errors on to the final error handlers in `cds.middlewares.after`.
   * As in the base class, 401 is passed on as is to trigger a login, and status codes like `next(403)`
   * are turned into error objects, as the final error handler of `@sap/cds` 10 expects one.
   * @type {import('express').ErrorRequestHandler}
   */
  error(err, req, res, next) {
    if (err === 401 || err.status == 401 || err.code == 401) return next(err)
    if (typeof err === 'number') err = { status: err, code: String(err), message: STATUS_CODES[err] }
    return next(err)
  }

  /**
   * Constructs the response body for errors raised before a GraphQL operation is executed,
   * for example invalid JSON. Called by the final error handler in `cds.middlewares.after`,
   * which is bound to this adapter.
   * @param {{ error?: object }} outcomes
   */
  response4({ error }) {
    // normalizeError of @sap/cds 9 reads headers from the request
    const req = cds.context?.http?.req ?? { get: () => undefined, headers: {} }
    return { errors: [toGraphQLError({ req, errorFormatter: this.errorFormatter }, error).toJSON()] }
  }
}

// Calling it without `new` returns the router, as the factory function in earlier versions did
module.exports = new Proxy(GraphQLAdapter, {
  apply: (Adapter, _, args) => new Adapter(...args).router
})
