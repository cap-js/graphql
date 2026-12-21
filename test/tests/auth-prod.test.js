describe('graphql - services without roles in production', () => {
  process.env.NODE_ENV = 'production'
  process.env.CDS_CONFIG = JSON.stringify({
    requires: { auth: { kind: 'basic', users: { alice: { password: 'secret', roles: [] } } } }
  })
  const cds = require('@sap/cds')
  const path = require('path')

  const { axios, POST } = cds.test('serve', 'srv/public.cds').in(path.join(__dirname, '../resources/auth'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false

  const query = '{ PublicService { Books { nodes { title } } } }'

  // As for OData and REST: in production, services without roles require authenticated users by default
  test('anonymous users get 401', async () => {
    const response = await POST('/graphql', { query })
    expect(response.status).toBe(401)
    expect(response.headers['www-authenticate']).toMatch(/^Basic/)
  })

  test('authenticated users get data', async () => {
    const response = await POST('/graphql', { query }, { auth: { username: 'alice', password: 'secret' } })
    expect(response.data).toEqual({ data: { PublicService: { Books: { nodes: [{ title: 'Wuthering Heights' }] } } } })
  })
})
