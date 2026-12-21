const cds = require('@sap/cds')

/**
 * Returns the roles required to access a service through the endpoint, or null if there are none.
 * Same rule as `HttpAdapter.authorize` in `@sap/cds` 9 and 10: `@requires`, else the roles of `@restrict`,
 * else `authenticated-user` in production, unless `cds.requires.auth.restrict_all_services` is false.
 * @returns {string[]|null}
 */
const roles4 = srv => {
  const d = srv.definition
  if (!d) return null
  const rr =
    d['@requires'] ||
    d['@restrict']
      ?.map?.(r => r.to)
      .flat()
      .filter(r => r)
  if (rr?.length) return Array.isArray(rr) ? rr : [rr]
  const restrict_all = process.env.NODE_ENV === 'production' && cds.env.requires.auth?.restrict_all_services !== false
  return restrict_all ? ['authenticated-user'] : null
}

const _unauthorized = () => Object.assign(new Error('Unauthorized'), { status: 401, code: '401' })
const _forbidden = (user, roles) =>
  Object.assign(new Error(`User '${user.id}' is lacking required roles` + (roles ? `: [${roles}]` : '')), {
    status: 403,
    code: '403'
  })

/**
 * Returns an error if the user has none of the roles, else undefined.
 * @param {string[]} roles
 * @param {import('@sap/cds').User} user
 * @param {object} [o]
 * @param {boolean} [o.listRoles] - whether the error message lists the roles, as in the base class
 */
const checkRoles = (roles, user, { listRoles = true } = {}) => {
  if (roles.some(role => user.has(role))) return
  return user._is_anonymous ? _unauthorized() : _forbidden(user, listRoles && roles)
}

// Keyed by schema, like the query limits, as users can replace the context value
const _schemaRoles = new WeakMap()
const bindRoles = (schema, roles) => _schemaRoles.set(schema, roles)

/**
 * Returns the roles required for a service of the given schema, or undefined if there are none.
 * Schemas not served by the adapter, e.g. compiled via `cds compile --to gql`, have no bound roles.
 */
const rolesOf = (schema, srv) => _schemaRoles.get(schema)?.get(srv)

module.exports = { roles4, checkRoles, bindRoles, rolesOf }
