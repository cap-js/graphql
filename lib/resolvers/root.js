const { gqlName } = require('../utils')
const resolveQuery = require('./query')
const resolveMutation = require('./mutation')
const { enrichAST } = require('./parse/ast')
const { setResponse } = require('./response')
const { handleCDSError } = require('./error')
const { roles4, checkRoles } = require('../auth')
const cds = require('@sap/cds')

const _wrapResolver = (service, resolver, parallel) => {
  // Kept with the resolver, so that every schema generated for the service checks them
  const roles = roles4(service)
  return async function CDSRootResolver(root, args, context, info) {
    // Service-level roles are checked per root field, as one operation can query several services
    const error = roles && checkRoles(roles, cds.context?.user ?? cds.User.anonymous)
    if (error) throw handleCDSError(context, error)

    const response = {}

    const enrichedFieldNodes = enrichAST(info)

    const _getResponse = field => {
      const fieldName = field.name.value
      let entity = service.entities[fieldName]
      if (!entity && fieldName.endsWith('.texts')) entity = (service.entities[fieldName.slice(0, -6)]).texts
      const responseKey = field.alias?.value || fieldName

      const value = resolver(context, service, entity, field)

      return { key: responseKey, value }
    }

    const _getAndSetResponse = async field => {
      const { key, value } = _getResponse(field)
      await setResponse(context, response, key, value)
    }

    if (parallel) {
      await Promise.all(
        enrichedFieldNodes.map(fieldNode =>
          Promise.allSettled(fieldNode.selectionSet.selections.map(async field => await _getAndSetResponse(field)))
        )
      )
    } else {
      // REVISIT: should mutation resolvers run in same transaction or separate transactions?
      for (const fieldNode of enrichedFieldNodes) {
        for (const field of fieldNode.selectionSet.selections) {
          await _getAndSetResponse(field)
        }
      }
    }

    return response
  }
}

module.exports = services => {
  const Query = {}
  const Mutation = {}

  for (const key in services) {
    const service = services[key]
    const gqlServiceName = gqlName(service.name)
    Query[gqlServiceName] = _wrapResolver(service, resolveQuery, true)
    Mutation[gqlServiceName] = _wrapResolver(service, resolveMutation, false)
  }

  return { Query, Mutation }
}
