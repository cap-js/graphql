describe('graphql - query limits with default configuration', () => {
  const cds = require('@sap/cds')
  const path = require('path')
  const { getIntrospectionQuery } = require('graphql')
  const { gql, limitsQueries } = require('../util')

  const { axios, POST } = cds.test(path.join(__dirname, '../resources/bookshop-graphql'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false
  axios.defaults.headers.Authorization = 'Basic YWxpY2U6'

  let db
  let dbQueries
  beforeAll(async () => {
    db = await cds.connect.to('db')
    db.prepend(() => db.before('*', () => dbQueries++))
  })
  beforeEach(() => {
    dbQueries = 0
  })

  test('fragment bomb is rejected quickly without reaching the database', async () => {
    // Expands to 2^12 paths, which used to block the server for minutes
    const query = limitsQueries.fragmentBomb(12)
    const start = performance.now()
    const response = await POST('/graphql', { query })
    const duration = performance.now() - start

    expect(response.data).toEqual({
      errors: expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringMatching(
            /maximum of 1000 fields after fragment expansion \(found 12289\).*cds\.protocols\.graphql\.limits\.fields/
          )
        }),
        expect.objectContaining({
          message: expect.stringMatching(
            /maximum of 100 aliases \(found 8190\).*cds\.protocols\.graphql\.limits\.aliases/
          )
        })
      ])
    })
    expect(response.data.data).toBeUndefined()
    expect(dbQueries).toBe(0)
    expect(duration).toBeLessThan(500)
  })

  test('limit violation is a validation error with status 400 for graphql-response+json', async () => {
    const query = limitsQueries.fragmentBomb(12)
    const response = await POST('/graphql', { query }, { headers: { Accept: 'application/graphql-response+json' } })
    expect(response.status).toBe(400)
    expect(response.data.errors[0].message).toMatch(/Query exceeds the maximum/)
  })

  test('query exceeding the maximum depth is rejected', async () => {
    const response = await POST('/graphql', { query: limitsQueries.nested(21) })
    expect(response.data).toEqual({
      errors: [
        expect.objectContaining({
          message: expect.stringMatching(/maximum depth of 20 \(found 21\).*cds\.protocols\.graphql\.limits\.depth/)
        })
      ]
    })
    expect(dbQueries).toBe(0)
  })

  test('query with the maximum depth is executed', async () => {
    const response = await POST('/graphql', { query: limitsQueries.nested(20) })
    expect(response.data.errors).toBeUndefined()
    expect(response.data.data.AdminService.Genres.nodes.length).toBeGreaterThan(0)
  })

  test('alias fan-out exceeding the maximum number of aliases is rejected', async () => {
    const response = await POST('/graphql', { query: limitsQueries.aliases(101) })
    expect(response.data).toEqual({
      errors: [
        expect.objectContaining({
          message: expect.stringMatching(
            /maximum of 100 aliases \(found 101\).*cds\.protocols\.graphql\.limits\.aliases/
          )
        })
      ]
    })
    expect(dbQueries).toBe(0)
  })

  test('query with the maximum number of aliases is executed', async () => {
    const response = await POST('/graphql', { query: limitsQueries.aliases(100) })
    expect(response.data.errors).toBeUndefined()
    expect(Object.keys(response.data.data.AdminService)).toHaveLength(100)
  })

  test('realistic nested query with fragments and aliases is executed', async () => {
    // Depth 12, reusing fragments on several levels
    const query = gql`
      query BookDetails {
        AdminService {
          Books(filter: { ID: { eq: 201 } }) {
            totalCount
            nodes {
              ...BookFields
              author {
                ...AuthorFields
                books {
                  nodes {
                    ...BookFields
                    author {
                      ...AuthorFields
                      otherBooks: books(orderBy: { title: asc }) {
                        nodes {
                          ...BookFields
                          genre {
                            ...GenreFields
                            parent {
                              ...GenreFields
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
          firstAuthors: Authors(orderBy: { name: asc }, top: 2) {
            nodes {
              ...AuthorFields
            }
          }
        }
      }

      fragment BookFields on AdminService_Books {
        ID
        bookTitle: title
        stock
      }

      fragment AuthorFields on AdminService_Authors {
        ID
        name
      }

      fragment GenreFields on AdminService_Genres {
        ID
        name
      }
    `
    const book = { ID: 201, bookTitle: 'Wuthering Heights', stock: 12 }
    const author = { ID: 101, name: 'Emily Brontë' }
    const data = {
      AdminService: {
        Books: {
          totalCount: 1,
          nodes: [
            {
              ...book,
              author: {
                ...author,
                books: {
                  nodes: [
                    {
                      ...book,
                      author: {
                        ...author,
                        otherBooks: {
                          nodes: [
                            {
                              ...book,
                              genre: { ID: 11, name: 'Drama', parent: { ID: 10, name: 'Fiction' } }
                            }
                          ]
                        }
                      }
                    }
                  ]
                }
              }
            }
          ]
        },
        firstAuthors: {
          nodes: [
            { ID: 107, name: 'Charlotte Brontë' },
            { ID: 150, name: 'Edgar Allen Poe' }
          ]
        }
      }
    }
    const response = await POST('/graphql', { query })
    expect(response.data).toEqual({ data })
  })

  test('introspection query is executed', async () => {
    const response = await POST('/graphql', { query: getIntrospectionQuery() })
    expect(response.data.errors).toBeUndefined()
    expect(response.data.data.__schema.queryType).toMatchObject({ name: 'Query' })
  })
})
