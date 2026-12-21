describe('graphql - service-level roles', () => {
  const cds = require('@sap/cds')
  const path = require('path')

  // An adapter configured with a schema of its own, which must not replace the one the roles are bound to
  cds.on('served', () => {
    const GraphQLAdapter = require('../../lib/GraphQLAdapter')
    const { generateSchema4 } = require('../../lib/schema')
    // With a public service, the endpoint itself isn't restricted, so only the check per service applies
    const services = { PublicService: cds.services.PublicService, RequiresService: cds.services.RequiresService }
    const adapter = new GraphQLAdapter({ services, graphiql: false, schema: generateSchema4(services) })
    cds.app.use('/graphql-schema-option', cds.middlewares.before, adapter.router, cds.middlewares.after)
  })

  const { axios, POST } = cds.test(path.join(__dirname, '../resources/auth'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false

  // Mocked users are authenticated with an empty password
  const as = username => (username ? { auth: { username, password: '' } } : {})
  const booksOf = service => `{ ${service} { Books { nodes { title } } } }`
  const books = { Books: { nodes: [{ title: 'Wuthering Heights' }] } }

  test('services without roles can be accessed by anonymous users', async () => {
    const response = await POST('/graphql', { query: booksOf('PublicService') })
    expect(response.data).toEqual({ data: { PublicService: books } })
  })

  // Same outcomes as for OData and REST, where HttpAdapter.authorize checks the roles of the service
  describe.each([
    ['@requires', 'RequiresService', 'admin'],
    ['@restrict', 'RestrictService', 'admin'],
    ['@requires internal-user', 'InternalService', 'technical']
  ])('service with %s', (_, service, authorized) => {
    test('anonymous users get 401', async () => {
      const response = await POST('/graphql', { query: booksOf(service) })
      expect(response.status).toBe(200)
      expect(response.data).toEqual({
        data: { [service]: null },
        errors: [
          expect.objectContaining({
            message: 'Unauthorized',
            path: [service],
            extensions: expect.objectContaining({ code: '401' })
          })
        ]
      })
    })

    test('users lacking the roles get 403', async () => {
      const user = authorized === 'admin' ? 'user' : 'admin'
      const response = await POST('/graphql', { query: booksOf(service) }, as(user))
      expect(response.data).toEqual({
        data: { [service]: null },
        errors: [
          expect.objectContaining({
            message: expect.stringMatching(new RegExp(`^User '${user}' is lacking required roles`)),
            path: [service],
            extensions: expect.objectContaining({ code: '403' })
          })
        ]
      })
    })

    test('users with the roles get data', async () => {
      const response = await POST('/graphql', { query: booksOf(service) }, as(authorized))
      expect(response.data).toEqual({ data: { [service]: books } })
    })

    test('mutations are checked as well', async () => {
      const query = `mutation { ${service} { Books { create(input: { ID: 2, title: "Jane Eyre" }) { ID } } } }`
      const response = await POST('/graphql', { query })
      expect(response.data).toEqual({
        data: { [service]: null },
        errors: [expect.objectContaining({ path: [service], extensions: expect.objectContaining({ code: '401' }) })]
      })
    })
  })

  // The services of one operation are checked separately, so accessible services still return data
  test('an operation querying several services returns the data of the accessible ones', async () => {
    const query = `{ PublicService { Books { nodes { title } } } RequiresService { Books { nodes { title } } } }`
    const response = await POST('/graphql', { query }, as('user'))
    expect(response.status).toBe(200)
    expect(response.data).toEqual({
      data: { PublicService: books, RequiresService: null },
      errors: [
        expect.objectContaining({ path: ['RequiresService'], extensions: expect.objectContaining({ code: '403' }) })
      ]
    })
  })

  test('the endpoint itself is not restricted if any service has no roles', async () => {
    const response = await POST('/graphql', { query: '{ __typename }' })
    expect(response.data).toEqual({ data: { __typename: 'Query' } })
  })

  test('roles are checked even if a schema is passed in the options', async () => {
    const response = await POST('/graphql-schema-option', { query: booksOf('RequiresService') }, as('user'))
    expect(response.data).toEqual({
      data: { RequiresService: null },
      errors: [expect.objectContaining({ extensions: expect.objectContaining({ code: '403' }) })]
    })
  })

  // For example, a schema returned with the execution arguments of the onSubscribe hook of graphql-http
  test('roles are checked when executing a schema generated separately', async () => {
    const { graphql } = require('graphql')
    const { generateSchema4 } = require('../../lib/schema')
    const schema = generateSchema4({ RequiresService: cds.services.RequiresService })
    cds.context = { user: new cds.User({ id: 'user', roles: [] }) }
    const contextValue = { req: { get: () => undefined, headers: {} }, errorFormatter: e => e }
    const result = await graphql({ schema, source: booksOf('RequiresService'), contextValue })
    expect(result.data).toEqual({ RequiresService: null })
    expect(result.errors[0].extensions.code).toBe('403')
  })
})
