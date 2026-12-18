describe('graphql - GraphiQL with CDS_ENV=prod', () => {
  // Without NODE_ENV=production, cds.env.production is false, but the package still treats CDS_ENV=prod as production
  delete process.env.NODE_ENV
  process.env.CDS_ENV = 'prod'
  const cds = require('@sap/cds')
  const path = require('path')

  const { axios, GET } = cds.test(path.join(__dirname, '../resources/bookshop-graphql'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false
  axios.defaults.headers.Authorization = 'Basic YWxpY2U6'

  test('sanity check: cds.env.production is not set', () => {
    expect(cds.env.production).toBeFalsy()
  })

  test('GraphiQL is disabled by default', async () => {
    const response = await GET('/graphql')
    expect(response.headers['content-type']).not.toMatch(/text\/html/)
    expect(response.data).toEqual({ errors: [{ message: 'Missing query' }] })
  })
})
