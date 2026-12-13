describe('graphql - GraphiQL in production', () => {
  process.env.NODE_ENV = 'production'
  const cds = require('@sap/cds')
  const path = require('path')

  // Same project as the development tests, which do not configure the graphiql option
  const { axios, GET } = cds.test(path.join(__dirname, '../resources/bookshop-graphql'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false
  axios.defaults.headers.Authorization = 'Basic YWxpY2U6'

  test('sanity check: running in production', () => {
    expect(cds.env.production).toBe(true)
  })

  test('GraphiQL is disabled by default', async () => {
    const response = await GET('/graphql')
    expect(response.headers['content-type']).not.toMatch(/text\/html/)
    expect(response.data).toEqual({ errors: [{ message: 'Missing query' }] })
    expect(response.headers['content-security-policy']).toBeUndefined()
  })

  test('GraphQL queries via GET still work', async () => {
    const response = await GET('/graphql?query={AdminService{Books{nodes{title}}}}')
    expect(response.data.data.AdminService.Books.nodes).toContainEqual({ title: 'Jane Eyre' })
  })
})
