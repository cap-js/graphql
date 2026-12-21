// The configuration documented in the README for hiding the schema from clients
describe('graphql - introspection and suggestions disabled', () => {
  const cds = require('@sap/cds')
  const path = require('path')
  const { NoSchemaIntrospectionCustomRule, validate, execute } = require('graphql')
  const { gql } = require('../util')

  cds.on('loaded', () => {
    Object.assign(cds.env.protocols.graphql, {
      validationRules: [NoSchemaIntrospectionCustomRule],
      validate: (schema, document, rules) => validate(schema, document, rules, { hideSuggestions: true }),
      execute: args => execute({ ...args, hideSuggestions: true })
    })
  })

  const { axios, POST } = cds.test(path.join(__dirname, '../resources/bookshop-graphql'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false

  beforeEach(() => {
    console.error = () => {} // eslint-disable-line no-console
  })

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
          CatalogService {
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
    expect(response.data.data.CatalogService.Books.nodes.length).toBeGreaterThan(0)
  })
})
