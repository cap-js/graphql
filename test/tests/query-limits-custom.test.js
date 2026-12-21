describe('graphql - query limits with custom configuration', () => {
  process.env.CDS_CONFIG = JSON.stringify({
    protocols: { graphql: { limits: { depth: 6, aliases: 2, fields: 10, cost: 15000 } } }
  })
  const cds = require('@sap/cds')
  const path = require('path')
  const { gql, limitsQueries } = require('../util')

  const { axios, POST } = cds.test(path.join(__dirname, '../resources/bookshop-graphql'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false
  axios.defaults.headers.Authorization = 'Basic YWxpY2U6'

  test('configured maximum depth is applied', async () => {
    let response = await POST('/graphql', { query: limitsQueries.nested(6) })
    expect(response.data.errors).toBeUndefined()

    response = await POST('/graphql', { query: limitsQueries.nested(7) })
    expect(response.data).toEqual({
      errors: [
        expect.objectContaining({
          message: expect.stringMatching(/maximum depth of 6 \(found 7\).*cds\.protocols\.graphql\.limits\.depth/)
        })
      ]
    })
  })

  test('configured maximum number of aliases is applied', async () => {
    let response = await POST('/graphql', { query: limitsQueries.aliases(2) })
    expect(response.data.errors).toBeUndefined()

    response = await POST('/graphql', { query: limitsQueries.aliases(3) })
    expect(response.data).toEqual({
      errors: [
        expect.objectContaining({
          message: expect.stringMatching(/maximum of 2 aliases \(found 3\).*cds\.protocols\.graphql\.limits\.aliases/)
        })
      ]
    })
  })

  test('configured maximum number of fields is applied to the document with expanded fragments', async () => {
    const fragment = gql`
      fragment GenreFields on AdminService_Genres {
        ID
        name
        descr
      }
    `
    // 10 fields once the fragment is expanded
    let query = gql`
      {
        AdminService {
          Genres {
            nodes {
              ...GenreFields
              parent {
                ...GenreFields
              }
            }
          }
        }
      }
    `
    let response = await POST('/graphql', { query: query + fragment })
    expect(response.data.errors).toBeUndefined()

    // Only 8 fields as written, but 14 fields once the fragment is expanded for every spread
    query = gql`
      {
        AdminService {
          Genres {
            nodes {
              ...GenreFields
              parent {
                ...GenreFields
                parent {
                  ...GenreFields
                }
              }
            }
          }
        }
      }
    `
    response = await POST('/graphql', { query: query + fragment })
    expect(response.data).toEqual({
      errors: [
        expect.objectContaining({
          message: expect.stringMatching(
            /maximum of 10 fields after fragment expansion \(found 14\).*cds\.protocols\.graphql\.limits\.fields/
          )
        })
      ]
    })
  })

  test('configured maximum cost is applied', async () => {
    const query = top => `{ AdminService { Authors(top: 1) { nodes { books(top: ${top}) { nodes { ID } } } } } }`
    // AdminService + Authors + nodes + books + top * (nodes + ID)
    let response = await POST('/graphql', { query: query(7498) })
    expect(response.data.errors).toBeUndefined()

    response = await POST('/graphql', { query: query(7499) })
    expect(response.data).toEqual({
      errors: [
        expect.objectContaining({
          message: expect.stringMatching(
            /maximum estimated cost of 15000 \(found 15002\).*cds\.protocols\.graphql\.limits\.cost/
          )
        })
      ]
    })
  })
})
