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
    const adapter = new GraphQLAdapter({
      services: { AdminService: cds.services.AdminService },
      limits: { depth: 30 },
      graphiql: false,
      context: () => ({ custom: true })
    })
    cds.app.use(
      '/graphql-context-function',
      cds.middlewares.before,
      adapter.router,
      cds.middlewares.after.map(h => h.bind(adapter))
    )

    // The schemas returned by a schema function are checked against the configured limits as well
    const { generateSchema4 } = require('../../lib/schema')
    const schema = generateSchema4({ AdminService: cds.services.AdminService })
    const withSchemaFunction = new GraphQLAdapter({
      services: { AdminService: cds.services.AdminService },
      limits: { depth: 30 },
      graphiql: false,
      schema: () => schema
    })
    cds.app.use(
      '/graphql-schema-function',
      cds.middlewares.before,
      withSchemaFunction.router,
      cds.middlewares.after.map(h => h.bind(withSchemaFunction))
    )
  })

  const { axios, POST } = cds.test(path.join(__dirname, '../resources/bookshop-graphql'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false
  axios.defaults.headers.Authorization = 'Basic YWxpY2U6'

  describe.each(['/graphql', '/graphql-context-function', '/graphql-schema-function'])('%s', endpoint => {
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
})
