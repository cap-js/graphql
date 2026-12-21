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

  test('fragment bomb is rejected without reaching the database', async () => {
    // Expands to 2^12 paths, enough to block the server for minutes if the document was expanded
    const query = limitsQueries.fragmentBomb(12)
    const response = await POST('/graphql', { query })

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

  test('nested to-many selections exceeding the maximum cost are rejected', async () => {
    const response = await POST('/graphql', { query: limitsQueries.nestedToMany(3) })
    expect(response.data).toEqual({
      errors: [
        expect.objectContaining({
          message: expect.stringMatching(
            /maximum estimated cost of 100000000 \(found 2003003002002\).*cds\.protocols\.graphql\.limits\.cost/
          ),
          extensions: expect.objectContaining({ code: 'QUERY_LIMIT_COST' })
        })
      ]
    })
    expect(dbQueries).toBe(0)
  })

  test('root connection with two unpaged nested to-many levels is rejected', async () => {
    const response = await POST('/graphql', { query: limitsQueries.nestedToMany(2) })
    expect(response.data).toEqual({
      errors: [
        expect.objectContaining({
          message: expect.stringMatching(/maximum estimated cost of 100000000 \(found 2003002002\)/)
        })
      ]
    })
    expect(dbQueries).toBe(0)
  })

  test('root connection with one unpaged nested to-many level is executed', async () => {
    const response = await POST('/graphql', { query: limitsQueries.nestedToMany(1) })
    expect(response.data.errors).toBeUndefined()
    expect(response.data.data.AdminService.Authors.nodes.length).toBeGreaterThan(0)
  })

  test('nested to-many selections paged with top are executed', async () => {
    const query = limitsQueries.nestedToMany(3).replace(/books \{/g, 'books(top: 1) {')
    const response = await POST('/graphql', { query })
    expect(response.data.errors).toBeUndefined()
    expect(response.data.data.AdminService.Authors.nodes.length).toBeGreaterThan(0)
  })

  test('top passed as variable is checked against the maximum cost before execution', async () => {
    const query = `query ($top: Int) ${limitsQueries.nestedToMany(1).replace('books {', 'books(top: $top) {')}`
    const headers = { Accept: 'application/graphql-response+json' }
    let response = await POST('/graphql', { query, variables: { top: 100000 } }, { headers })
    // Rejected like any other validation error, i.e. without data
    expect(response.status).toBe(400)
    expect(response.data).toEqual({
      errors: [
        expect.objectContaining({
          message: expect.stringMatching(/maximum estimated cost of 100000000 \(found 200002002\)/),
          extensions: expect.objectContaining({ code: 'QUERY_LIMIT_COST' })
        })
      ]
    })
    expect(dbQueries).toBe(0)

    // Also for default values of variables
    const defaulted = query.replace('$top: Int', '$top: Int = 100000')
    response = await POST('/graphql', { query: defaulted }, { headers })
    expect(response.status).toBe(400)
    expect(response.data.data).toBeUndefined()

    response = await POST('/graphql', { query, variables: { top: 1 } })
    expect(response.data.errors).toBeUndefined()
    expect(response.data.data.AdminService.Authors.nodes.length).toBeGreaterThan(0)
  })

  test('root fields sharing a top variable are checked together before reaching the database', async () => {
    const aliases = count => Array.from({ length: count }, (_, i) => `a${i}: Authors { ...Nested }`).join(' ')
    const query = count => gql`
      query ($top: Int) {
        AdminService {
          ${aliases(count)}
        }
      }
      fragment Nested on AdminService_Authors_connection {
        nodes {
          books(top: $top) {
            nodes {
              title
            }
          }
        }
      }
    `
    // A single root field with top: 2000 is within the limit, 40 of them are not
    let response = await POST('/graphql', { query: query(1), variables: { top: 2000 } })
    expect(response.data.errors).toBeUndefined()

    dbQueries = 0
    response = await POST('/graphql', { query: query(40), variables: { top: 2000 } })
    expect(response.data).toEqual({
      errors: [expect.objectContaining({ message: expect.stringMatching(/maximum estimated cost of 100000000/) })]
    })
    expect(dbQueries).toBe(0)
  })

  test('only the executed operation of a document is checked', async () => {
    const small = 'query Small { AdminService { Genres(top: 1) { nodes { ID } } } }'
    let response = await POST('/graphql', {
      query: `${small} query Large ${limitsQueries.nestedToMany(3)}`,
      operationName: 'Small'
    })
    expect(response.data.errors).toBeUndefined()
    expect(response.data.data.AdminService.Genres.nodes).toHaveLength(1)

    // Without an operation name, all operations are checked
    dbQueries = 0
    response = await POST('/graphql', { query: `${small} query Large ${limitsQueries.nestedToMany(3)}` })
    expect(response.data).toEqual({
      errors: [expect.objectContaining({ extensions: expect.objectContaining({ code: 'QUERY_LIMIT_COST' }) })]
    })
    // and a document within the limits is rejected anyway, as the operation to execute is unknown
    response = await POST('/graphql', { query: `${small} query Other ${limitsQueries.nestedToMany(1)}` })
    expect(response.data).toEqual({ errors: [expect.objectContaining({ message: 'Unable to detect operation AST' })] })
    expect(dbQueries).toBe(0)
  })

  test('realistic nested query with fragments and aliases is executed', async () => {
    // Depth 12, reusing fragments on several levels, with an estimated cost of about 10^7,
    // as top limits the root read and leaves two unpaged nested to-many levels
    const query = gql`
      query BookDetails {
        AdminService {
          Books(filter: { ID: { eq: 201 } }, top: 1) {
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
