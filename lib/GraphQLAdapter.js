const express = require('express')
const { generateSchema4 } = require('./schema')
const path = require('path')
const { STATUS_CODES } = require('http')
const cds = require('@sap/cds')
const log_request = require('./logger')
const { createHandler } = require('graphql-http/lib/use/express')
const { GraphQLSchema } = require('graphql')
const {
  formatError,
  toGraphQLError,
  normalized,
  localized,
  bindErrorFormatter,
  hasErrorHelpers
} = require('./resolvers/error')
const { resolveLimits, getValidationRules, bindLimits } = require('./queryLimits')
const { isGraphiQLEnabled, gqlName } = require('./utils')
const { roles4, checkRoles } = require('./auth')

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
    if (this.authorize) router.use(this.authorize) // before all other handlers, as in the base class
    router.use(this.body_parser)
    router.use(this.log_request)
    if (this.options.graphiql) router.use(require('../app/graphiql'))
    router.use(this.handler)
    return router
  }

  /**
   * Returns a handler that rejects requests of users who may access none of the services, or null if
   * any service can be accessed without roles. Unlike in the base class, which checks a single service,
   * the roles of each service are also checked when resolving its root field, see `lib/resolvers/root.js`.
   * @returns {express.RequestHandler|null}
   */
  get authorize() {
    const roles = [...this.roles.values()]
    if (!roles.length || roles.some(rr => !rr)) return (super.authorize = null)
    const all = [...new Set(roles.flat())]
    return (super.authorize = function check_roles(req, res, next) {
      // Not listing the roles, as they are those of all services
      const error = checkRoles(all, cds.context?.user ?? cds.User.anonymous, { listRoles: false })
      if (!error) return next()
      next(error.status === 401 ? 401 : error) //> 401 requests a login
    })
  }

  /**
   * The roles required per service, or null for services that can be accessed without roles.
   * Only services in the schema count, so services left out of it, e.g. as they have no entities,
   * don't affect the endpoint's check. The roles of each service are checked by its root resolver anyway.
   * For a custom schema without root fields named after services, or a schema function, all services count.
   * @returns {Map<object, string[]|null>}
   */
  get roles() {
    const { schema } = this
    const services = Object.values(this.services)
    const fields =
      typeof schema === 'function'
        ? {}
        : { ...schema.getQueryType()?.getFields(), ...schema.getMutationType()?.getFields() }
    let served = services.filter(srv => gqlName(srv.name) in fields)
    // A schema function returns its schema only per request, and a custom schema needn't name its root fields
    // after services, so then all services count
    if (!served.length && this.options.schema) served = services
    return (super.roles = new Map(served.map(srv => [srv, roles4(srv)])))
  }

  /**
   * The GraphQL schema generated from all services, unless one is configured in the `schema` option.
   * @returns {import('graphql').GraphQLSchema}
   */
  get schema() {
    return (super.schema = this.options.schema ?? generateSchema4(this.services))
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

    const limits = resolveLimits(options.limits)
    let { schema } = this
    if (typeof schema !== 'function') bindLimits(schema, limits)
    else {
      // A schema function returns the schema per request, or a response, so its schemas are bound when returned
      const schema4 = schema
      schema = async (...args) => {
        const result = await schema4(...args)
        if (result instanceof GraphQLSchema) bindLimits(result, limits)
        return result
      }
    }
    const limitRules = getValidationRules(limits)
    const customRules = options.validationRules
    const validationRules =
      typeof customRules === 'function'
        ? async (...args) => [...(await customRules(...args)), ...limitRules]
        : [...limitRules, ...(customRules ?? [])]

    // Bound to the request, as a custom context replaces the adapter's context value, which has the error formatter
    const custom = options.context
    const context = (req, params) => {
      bindErrorFormatter(req.raw, errorFormatter)
      if (!custom) return { req: req.raw, res: req.context.res, errorFormatter }
      return typeof custom === 'function' ? custom(req, params) : custom
    }
    return (super.handler = createHandler({ formatError, ...options, context, schema, validationRules }))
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
    // The final error handler of @sap/cds 9 normalizes errors itself, and they can't be normalized twice there
    else if (hasErrorHelpers()) err = this.normalized(err)
    return next(err)
  }

  /**
   * Infers status and code of an error, and looks up its messages in the default language.
   * @see `normalized` of `HttpAdapter` in `@sap/cds` 10
   */
  normalized(err) {
    return normalized(err, cds.context?.http?.req)
  }

  /**
   * Looks up the messages of an error in the given locale, else the request's one.
   * @see `localized` of `HttpAdapter` in `@sap/cds` 10
   */
  localized(err, locale) {
    return localized(err, cds.context?.http?.req, locale)
  }

  /**
   * Constructs the response body for errors raised before a GraphQL operation is executed,
   * for example invalid JSON. Called by the final error handler in `cds.middlewares.after`,
   * which is bound to this adapter.
   * @param {{ error?: object }} outcomes
   */
  response4({ error }) {
    return { errors: [toGraphQLError({ errorFormatter: this.errorFormatter }, error).toJSON()] }
  }
}

// Calling it without `new` returns the router, as the factory function in earlier versions did
module.exports = new Proxy(GraphQLAdapter, {
  apply: (Adapter, _, args) => new Adapter(...args).router
})
