describe('graphql - query limits disabled by configuration', () => {
  process.env.CDS_CONFIG = JSON.stringify({
    protocols: { graphql: { limits: { depth: false, aliases: false, fields: false, cost: false } } }
  })
  const cds = require('@sap/cds')
  const path = require('path')
  const { limitsQueries } = require('../util')

  const { axios, POST } = cds.test(path.join(__dirname, '../resources/bookshop-graphql'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false
  axios.defaults.headers.Authorization = 'Basic YWxpY2U6'

  test('query exceeding the default maximum depth is executed', async () => {
    const response = await POST('/graphql', { query: limitsQueries.nested(30) })
    expect(response.data.errors).toBeUndefined()
    expect(response.data.data.AdminService.Genres.nodes.length).toBeGreaterThan(0)
  })

  test('query exceeding the default maximum number of aliases is executed', async () => {
    const response = await POST('/graphql', { query: limitsQueries.aliases(150) })
    expect(response.data.errors).toBeUndefined()
    expect(Object.keys(response.data.data.AdminService)).toHaveLength(150)
  })

  test('query exceeding the default maximum number of fields after fragment expansion is executed', async () => {
    // 1537 fields after expansion
    const response = await POST('/graphql', { query: limitsQueries.fragmentBomb(9) })
    expect(response.data.errors).toBeUndefined()
    expect(response.data.data.AdminService.Genres.nodes.length).toBeGreaterThan(0)
  })

  test('query exceeding the default maximum cost is executed', async () => {
    const response = await POST('/graphql', { query: limitsQueries.nestedToMany(3) })
    expect(response.data.errors).toBeUndefined()
    expect(response.data.data.AdminService.Authors.nodes.length).toBeGreaterThan(0)
  })
})
