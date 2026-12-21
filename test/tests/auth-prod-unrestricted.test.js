describe('graphql - services without roles in production with restrict_all_services: false', () => {
  process.env.NODE_ENV = 'production'
  process.env.CDS_CONFIG = JSON.stringify({ requires: { auth: { kind: 'basic', restrict_all_services: false } } })
  const cds = require('@sap/cds')
  const path = require('path')

  const { axios, POST } = cds.test('serve', 'srv/public.cds').in(path.join(__dirname, '../resources/auth'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false

  test('anonymous users get data', async () => {
    const response = await POST('/graphql', { query: '{ PublicService { Books { nodes { title } } } }' })
    expect(response.data).toEqual({ data: { PublicService: { Books: { nodes: [{ title: 'Wuthering Heights' }] } } } })
  })
})
