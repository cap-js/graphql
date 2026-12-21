// ActionsService has no roles, but is left out of the schema, so it doesn't turn off the endpoint check
describe('graphql - endpoint roles if all services require roles', () => {
  const cds = require('@sap/cds')
  const path = require('path')

  const { axios, POST } = cds
    .test('serve', 'srv/restricted.cds', 'srv/actions.cds')
    .in(path.join(__dirname, '../resources/auth'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false

  const as = username => ({ auth: { username, password: '' } })
  const query = '{ RequiresService { Books { nodes { title } } } }'

  test('ActionsService is served', () => {
    expect(cds.services.ActionsService).toBeDefined()
  })

  // Rejected before the operation is executed, with the same status codes as OData and REST
  test('anonymous users get 401 with a login challenge', async () => {
    const response = await POST('/graphql', { query })
    expect(response.status).toBe(401)
    expect(response.headers['www-authenticate']).toMatch(/^Basic/)
  })

  test('introspection is rejected for anonymous users', async () => {
    const response = await POST('/graphql', { query: '{ __schema { queryType { fields { name } } } }' })
    expect(response.status).toBe(401)
  })

  test('users with none of the roles get 403', async () => {
    const response = await POST('/graphql', { query }, as('user'))
    expect(response.status).toBe(403)
    expect(response.data).toEqual({
      errors: [
        expect.objectContaining({
          // The roles aren't listed, as they are those of all services
          message: "User 'user' is lacking required roles",
          extensions: expect.objectContaining({ code: '403' })
        })
      ]
    })
  })

  // Passing the endpoint check doesn't grant access to the other services
  test('users with the roles of one service can only access that one', async () => {
    const response = await POST('/graphql', { query: `{ InternalService { Books { nodes { title } } } }` }, as('admin'))
    expect(response.status).toBe(200)
    expect(response.data).toEqual({
      data: { InternalService: null },
      errors: [expect.objectContaining({ extensions: expect.objectContaining({ code: '403' }) })]
    })
  })

  test('users with the roles get data', async () => {
    const response = await POST('/graphql', { query }, as('admin'))
    expect(response.data).toEqual({ data: { RequiresService: { Books: { nodes: [{ title: 'Wuthering Heights' }] } } } })
  })
})
