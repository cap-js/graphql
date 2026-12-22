// With a custom schema, the endpoint check counts the services among its root fields. If there are none, or the
// schema is a function, which returns its schema only per request, after the endpoint check, all of the adapter's
// services count
describe('graphql - endpoint roles with a custom schema', () => {
  const cds = require('@sap/cds')
  const path = require('path')

  const endpoints = {}
  cds.on('served', () => {
    const GraphQLAdapter = require('../../lib/GraphQLAdapter')
    const { generateSchema4 } = require('../../lib/schema')
    const { PublicService, RequiresService } = cds.services
    const restricted = generateSchema4({ RequiresService })
    const public_ = generateSchema4({ PublicService })
    const renamed = schema => {
      const { GraphQLSchema, GraphQLObjectType } = require('graphql')
      const { RequiresService: field } = schema.getQueryType().getFields()
      const Query = new GraphQLObjectType({
        name: 'Query',
        fields: { books: { type: field.type, resolve: field.resolve } }
      })
      return new GraphQLSchema({ query: Query })
    }
    Object.assign(endpoints, {
      // Served services include a public one, which the schema leaves out
      '/restricted-schema': { services: { PublicService, RequiresService }, schema: restricted },
      '/restricted-schema-function': { services: { PublicService, RequiresService }, schema: () => restricted },
      // Served services all require roles, which the schema leaves out
      '/public-schema': { services: { RequiresService }, schema: public_ },
      '/public-schema-function': { services: { RequiresService }, schema: () => public_ },
      // Root fields not named after services
      '/renamed-schema': { services: { RequiresService }, schema: renamed(restricted) }
    })
    for (const [endpoint, options] of Object.entries(endpoints)) {
      const adapter = new GraphQLAdapter(options)
      cds.app.use(
        endpoint,
        cds.middlewares.before,
        adapter.router,
        cds.middlewares.after.map(h => h.bind(adapter))
      )
    }
  })

  const { axios, POST } = cds
    .test('serve', 'srv/public.cds', 'srv/restricted.cds')
    .in(path.join(__dirname, '../resources/auth'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false

  const introspection = '{ __schema { queryType { fields { name } } } }'

  test.each([
    ['/restricted-schema', 401],
    ['/restricted-schema-function', 200],
    ['/public-schema', 401],
    ['/public-schema-function', 401],
    ['/renamed-schema', 401]
  ])('%s: anonymous introspection gets %i', async (endpoint, status) => {
    const response = await POST(endpoint, { query: introspection })
    expect(response.status).toBe(status)
  })

  // Passing the endpoint check doesn't grant access, as the root resolvers check the roles of their service
  test('/restricted-schema-function: anonymous users get no data of a service requiring roles', async () => {
    const response = await POST('/restricted-schema-function', {
      query: '{ RequiresService { Books { nodes { title } } } }'
    })
    expect(response.data).toEqual({
      data: { RequiresService: null },
      errors: [expect.objectContaining({ message: 'Unauthorized' })]
    })
  })
})
