describe('graphql - query limits with a custom context', () => {
  // A user-supplied context replaces the adapter's context value,
  // so the configured limits must not depend on being passed through it
  process.env.CDS_CONFIG = JSON.stringify({
    protocols: { graphql: { limits: { depth: 30 }, context: { custom: true } } }
  })
  const cds = require('@sap/cds')
  const path = require('path')
  const GraphQLAdapter = require('../../lib/GraphQLAdapter')
  const { limitsQueries } = require('../util')

  // graphql-http also accepts a function that returns the context, which cannot be configured via cds.env
  cds.on('served', () => {
    const adapter = GraphQLAdapter({
      services: { AdminService: cds.services.AdminService },
      limits: { depth: 30 },
      graphiql: false,
      context: () => ({ custom: true })
    })
    cds.app.use('/graphql-context-function', cds.middlewares.before, adapter, cds.middlewares.after)

    // Custom rules apply in addition to the specified rules and the limits, given as array or as function
    const { GraphQLError } = require('graphql')
    const NoTotalCountRule = context => ({
      Field(node) {
        if (node.name.value === 'totalCount') context.reportError(new GraphQLError('totalCount is not allowed'))
      }
    })
    for (const [endpoint, validationRules] of [
      ['/graphql-custom-rules', [NoTotalCountRule]],
      ['/graphql-custom-rules-function', async (req, args, specifiedRules) => [...specifiedRules, NoTotalCountRule]]
    ]) {
      const adapter = GraphQLAdapter({
        services: { AdminService: cds.services.AdminService },
        graphiql: false,
        validationRules
      })
      cds.app.use(endpoint, cds.middlewares.before, adapter, cds.middlewares.after)
    }
  })

  const { axios, POST } = cds.test(path.join(__dirname, '../resources/bookshop-graphql'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false
  axios.defaults.headers.Authorization = 'Basic YWxpY2U6'

  describe.each(['/graphql', '/graphql-context-function'])('%s', endpoint => {
    test('raised limit applies to a query exceeding the default', async () => {
      const response = await POST(endpoint, { query: limitsQueries.nested(25) })
      expect(response.data.errors).toBeUndefined()
      expect(response.data.data.AdminService.Genres.nodes.length).toBeGreaterThan(0)
    })

    test('raised limit is still enforced', async () => {
      const response = await POST(endpoint, { query: limitsQueries.nested(31) })
      expect(response.data).toEqual({
        errors: [expect.objectContaining({ message: expect.stringMatching(/maximum depth of 30 \(found 31\)/) })]
      })
    })
  })

  describe.each(['/graphql-custom-rules', '/graphql-custom-rules-function'])('%s', endpoint => {
    test('custom rules, specified rules and limits apply', async () => {
      const _messages = async query => (await POST(endpoint, { query })).data.errors?.map(e => e.message)
      expect(await _messages('{ AdminService { Genres { totalCount } } }')).toEqual(['totalCount is not allowed'])
      expect(await _messages('{ AdminService { Genres { unknown } } }')).toEqual([
        expect.stringMatching(/Cannot query field "unknown"/)
      ])
      expect(await _messages(limitsQueries.nestedToMany(2))).toEqual([
        expect.stringMatching(/maximum estimated cost of 100000000 /)
      ])
      expect(await _messages('{ AdminService { Genres(top: 1) { nodes { ID } } } }')).toBeUndefined()
    })
  })
})
