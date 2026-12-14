describe('graphql - GraphiQL with CDS_ENV=prod,hybrid', () => {
  // CDS_ENV is a profile list, and without NODE_ENV=production cds.env.production is false
  delete process.env.NODE_ENV
  process.env.CDS_ENV = 'prod,hybrid'
  const cds = require('@sap/cds')
  const path = require('path')

  const { axios, GET } = cds.test(path.join(__dirname, '../resources/bookshop-graphql'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false
  axios.defaults.headers.Authorization = 'Basic YWxpY2U6'

  test('sanity check: prod is one of several active profiles', () => {
    expect(cds.env.production).toBeFalsy()
    expect(cds.env.profiles).toEqual(expect.arrayContaining(['prod', 'hybrid']))
  })

  test('production is detected from the profile list', () => {
    expect(require('../../lib/utils').IS_PRODUCTION).toBe(true)
  })

  test('GraphiQL is disabled by default', async () => {
    const response = await GET('/graphql')
    expect(response.headers['content-type']).not.toMatch(/text\/html/)
    expect(response.data).toEqual({ errors: [{ message: 'Missing query' }] })
  })
})
