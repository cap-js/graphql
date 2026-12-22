// The server.js documented in the README for hiding the schema from clients in production
describe('graphql - introspection and suggestions disabled', () => {
  process.env.NODE_ENV = 'production'
  const cds = require('@sap/cds')
  const fs = require('fs')
  const path = require('path')
  const { gql } = require('../util')

  const project = path.join(__dirname, '../resources/introspection-disabled')
  const { axios } = cds.test(project)
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false
  const POST = (url, data) => axios.post(url, data, { auth: { username: 'admin', password: '' } })

  test('the server.js is the one in the README', () => {
    const readme = fs.readFileSync(path.join(__dirname, '../../README.md'), 'utf8')
    const snippet = readme
      .slice(readme.indexOf('for example in a custom `server.js`'))
      .match(/```js\r?\n([\s\S]*?)```/)[1]
    expect(fs.readFileSync(path.join(project, 'server.js'), 'utf8')).toBe(snippet)
  })

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => jest.restoreAllMocks())

  test('introspection queries are rejected', async () => {
    const response = await POST('/graphql', { query: '{ __schema { types { name } } }' })
    expect(response.data.errors[0].message).toMatch(/introspection has been disabled/)
    expect(response.data).not.toHaveProperty('data.__schema')
  })

  test('validation errors suggest no names', async () => {
    const queries = [
      [
        /^Cannot query field "AdminServic" on type "Query"\.$/,
        gql`
          {
            AdminServic {
              Books {
                nodes {
                  ID
                }
              }
            }
          }
        `
      ],
      [
        /^Value "ascx" does not exist in "SortDirection" enum\.$/,
        gql`
          {
            AdminService {
              Books(orderBy: { title: ascx }) {
                nodes {
                  ID
                }
              }
            }
          }
        `
      ]
    ]
    for (const [message, query] of queries) {
      const response = await POST('/graphql', { query })
      expect(response.data.errors).toEqual([expect.objectContaining({ message: expect.stringMatching(message) })])
    }
  })

  test('errors for values of variables suggest no names', async () => {
    const query = gql`
      query ($orderBy: [AdminService_Books_orderBy]) {
        AdminService {
          Books(orderBy: $orderBy) {
            nodes {
              ID
            }
          }
        }
      }
    `
    // Values of variables are coerced by execute, after validation
    const cases = [
      [{ titl: 'asc' }, /not to include unknown field "titl", found: { titl: "asc" }\.$/],
      [{ title: 'ascx' }, /Value "ascx" does not exist in "SortDirection" enum\.$/]
    ]
    for (const [orderBy, message] of cases) {
      const response = await POST('/graphql', { query, variables: { orderBy } })
      expect(response.data.errors).toEqual([expect.objectContaining({ message: expect.stringMatching(message) })])
    }
  })

  test('other queries are executed', async () => {
    const response = await POST('/graphql', {
      query: gql`
        {
          AdminService {
            Books {
              nodes {
                ID
              }
            }
          }
        }
      `
    })
    expect(response.data.errors).toBeUndefined()
    expect(response.data.data.AdminService.Books.nodes.length).toBeGreaterThan(0)
  })
})
