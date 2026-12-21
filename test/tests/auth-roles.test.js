// Compares the roles checked by the GraphQL adapter with those checked by HttpAdapter of @sap/cds,
// so that both keep granting and rejecting access to a service in the same cases
describe('graphql - service-level roles match HttpAdapter', () => {
  const cds = require('@sap/cds')
  const { roles4, checkRoles } = require('../../lib/auth')
  const HttpAdapter = require('@sap/cds/lib/srv/protocols/http')
  const IS_CDS_9 = cds.version.startsWith('9.')

  // The role check is the `authorize` getter in @sap/cds 10 and the `requires` getter in @sap/cds 9
  const baseCheck = srv => {
    const getter = Object.getOwnPropertyDescriptor(HttpAdapter.prototype, IS_CDS_9 ? 'requires' : 'authorize').get
    return getter.call(Object.create(HttpAdapter.prototype, { service: { value: srv } }))
  }

  // Outcome of the base check: 'ok', 401 or 403
  const outcomeOfBase = (srv, user) => {
    const check = baseCheck(srv)
    if (!check) return 'ok'
    cds.context = { user }
    let outcome
    try {
      check({}, {}, err => (outcome = err ?? 'ok'))
    } catch (e) {
      outcome = e.status
    }
    return outcome
  }

  const outcomeOfGraphQL = (srv, user) => {
    const roles = roles4(srv)
    return (roles && checkRoles(roles, user)?.status) || 'ok'
  }

  const users = {
    anonymous: cds.User.anonymous,
    'without roles': new cds.User({ id: 'user', roles: [] }),
    admin: new cds.User({ id: 'admin', roles: ['admin'] }),
    'internal-user': new cds.User({ id: 'technical', roles: ['internal-user'] }),
    privileged: cds.User.privileged
  }

  const definitions = {
    'no annotations': {},
    '@requires string': { '@requires': 'admin' },
    '@requires array': { '@requires': ['admin', 'other'] },
    '@requires any': { '@requires': 'any' },
    '@requires authenticated-user': { '@requires': 'authenticated-user' },
    '@requires internal-user': { '@requires': 'internal-user' },
    '@restrict with to': { '@restrict': [{ grant: '*', to: 'admin' }] },
    '@restrict with several to': [
      { grant: '*', to: ['admin', 'other'] },
      { grant: 'READ', to: 'reader' }
    ],
    '@restrict without to': { '@restrict': [{ grant: 'READ' }] },
    // The entry without `to` is dropped, so only admin is required
    '@restrict with and without to': { '@restrict': [{ grant: 'READ' }, { grant: 'WRITE', to: 'admin' }] }
  }
  definitions['@restrict with several to'] = { '@restrict': definitions['@restrict with several to'] }

  const cases = Object.entries(definitions).flatMap(([d, definition]) =>
    Object.entries(users).map(([u, user]) => [d, u, { definition }, user])
  )

  test.each(cases)('%s, %s user', (_, __, srv, user) => {
    expect(outcomeOfGraphQL(srv, user)).toEqual(outcomeOfBase(srv, user))
  })

  // @sap/cds 9 reads NODE_ENV when loading HttpAdapter, so production can only be switched for @sap/cds 10
  describe('in production', () => {
    const NODE_ENV = process.env.NODE_ENV
    beforeAll(() => (process.env.NODE_ENV = 'production'))
    afterAll(() => (process.env.NODE_ENV = NODE_ENV))

    const _test = IS_CDS_9 ? test.skip : test
    _test.each(cases)('%s, %s user', (_, __, srv, user) => {
      expect(outcomeOfGraphQL(srv, user)).toEqual(outcomeOfBase(srv, user))
    })
  })
})
