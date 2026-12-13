describe('graphql - GraphiQL explicitly enabled in production', () => {
  process.env.NODE_ENV = 'production'
  const cds = require('@sap/cds')
  const path = require('path')

  // Project configures cds.protocols.graphql.graphiql: true
  const { axios, GET } = cds.test(path.join(__dirname, '../resources/graphiql-enabled'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false
  axios.defaults.headers.Authorization = 'Basic YWxpY2U6'

  test('sanity check: running in production', () => {
    expect(cds.env.production).toBe(true)
  })

  test('GraphiQL is served with security headers', async () => {
    const response = await GET('/graphql')
    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toMatch(/text\/html/)
    expect(response.data).toMatch(/<html>[\s\S]*graphiql[\s\S]*<\/html>/)
    expect(response.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/)
    expect(response.headers['x-frame-options']).toBe('DENY')
  })
})
