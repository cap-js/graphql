describe('graphql - query logging in development', () => {
  const cds = require('@sap/cds')
  const path = require('path')
  const { gql } = require('../util')
  const util = require('util')

  const { axios, GET, POST, data } = cds.test(path.join(__dirname, '../resources/bookshop-graphql'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false

  const _format = e => util.formatWithOptions({ colors: false, depth: null }, ...(Array.isArray(e) ? e : [e]))

  let _info = []
  let _error = []

  beforeEach(() => {
    console.info = (...s) => _info.push(s) // eslint-disable-line no-console
    console.error = (...s) => _error.push(s) // eslint-disable-line no-console
  })

  afterEach(() => {
    _info = []
    _error = []
  })

  describe('POST requests', () => {
    test('Do not log requests with undefined queries', async () => {
      const response = await POST('/graphql')
      expect(response.status).toEqual(400)
      expect(response.data.errors[0]).toEqual({ message: 'Missing query' })
      expect(_info.length).toEqual(0)
    })

    test('Log should contain HTTP method', async () => {
      const query = gql`
        {
          AdminService {
            Books {
              nodes {
                title
              }
            }
          }
        }
      `
      await POST('/graphql', { query })
      expect(_format(_info[0])).toContain('POST')
    })

    test('Log should not contain operationName if none was provided', async () => {
      const query = gql`
        {
          AdminService {
            Books {
              nodes {
                title
              }
            }
          }
        }
      `
      await POST('/graphql', { query })
      expect(_format(_info[0])).not.toContain('operationName')
    })

    test('Log should not contain variables if none were provided', async () => {
      const query = gql`
        {
          AdminService {
            Books {
              nodes {
                title
              }
            }
          }
        }
      `
      await POST('/graphql', { query })
      expect(_format(_info[0])).not.toContain('variables')
    })

    test('Log should contain operationName and its value', async () => {
      const operationName = 'ListBooks'
      const query = gql`
        query ListAuthors {
          AdminService {
            Authors {
              nodes {
                name
              }
            }
          }
        }
        query ${operationName} {
          AdminService {
            Books {
              nodes {
                title
              }
            }
          }
        }
      `
      await POST('/graphql', { operationName, query })
      expect(_format(_info[0])).toContain(`operationName: '${operationName}'`)
    })

    test('Log should contain literal values', async () => {
      const secretTitle = 'secret'
      const query = gql`
        mutation {
          AdminService {
            Books {
              create (input: { title: "${secretTitle}" }) {
                title
              }
            }
          }
        }
      `
      await POST('/graphql', { query })
      expect(_format(_info[0])).toContain(secretTitle)
    })

    test('Log should contain a query that cannot be parsed as is', async () => {
      const title = 'visible'
      const query = `{ AdminService { Books(filter: { title: { ne: "${title}" }) { nodes { title } } } }`
      await POST('/graphql', { query })
      expect(_format(_info[0])).toContain(query)
    })

    test('Log should contain a query that is not a string as is', async () => {
      const response = await POST('/graphql', { query: { title: 'visible' } })
      expect(response.status).toEqual(400)
      expect(_format(_info[0])).toContain("{ title: 'visible' }")
    })

    test('Error log should contain literal values', async () => {
      const title = 'visible'
      const query = `{ AdminService { Books(filter: { title: { ne: "a" "${title}" } }) { nodes { title } } } }`
      await POST('/graphql', { query })
      expect(_format(_error[0])).toContain(`Syntax Error: Expected Name, found String "${title}".`)
    })

    test('Log should contain variables and their values', async () => {
      const query = gql`
        query ($filter: [AdminService_Books_filter]) {
          AdminService {
            Books(filter: $filter) {
              nodes {
                title
              }
            }
          }
        }
      `
      const variables = { filter: { ID: { ge: 250 } } }
      await POST('/graphql', { query, variables })
      expect(_format(_info[0])).toContain(`variables: ${_format(variables)}`)
    })
  })

  describe('GET requests', () => {
    test('Do not log requests with undefined queries', async () => {
      const response = await GET('/graphql')
      expect(response.status).toEqual(200)
      expect(response.data).toMatch(/html/i) // GraphiQL is returned
      expect(_info.length).toEqual(0)
    })

    test('Log should contain HTTP method', async () => {
      const query = gql`
        {
          AdminService {
            Books {
              nodes {
                title
              }
            }
          }
        }
      `
      await GET(`/graphql?query=${query}`)
      expect(_format(_info[0])).toContain('GET')
    })

    test('Log should not contain operationName if none was provided', async () => {
      const query = gql`
        {
          AdminService {
            Books {
              nodes {
                title
              }
            }
          }
        }
      `
      await GET(`/graphql?query=${query}`)
      expect(_format(_info[0])).not.toContain('operationName')
    })

    test('Log should not contain variables if none were provided', async () => {
      const query = gql`
        {
          AdminService {
            Books {
              nodes {
                title
              }
            }
          }
        }
      `
      await GET(`/graphql?query=${query}`)
      expect(_format(_info[0])).not.toContain('variables')
    })

    test('Log should contain operationName and its value', async () => {
      const operationName = 'ListBooks'
      const query = gql`
        query ListAuthors {
          AdminService {
            Authors {
              nodes {
                name
              }
            }
          }
        }
        query ${operationName} {
          AdminService {
            Books {
              nodes {
                title
              }
            }
          }
        }
      `
      await GET(`/graphql?operationName=${operationName}&query=${query}`)
      expect(_format(_info[0])).toContain(`operationName: '${operationName}'`)
    })

    test('Log should contain literal values', async () => {
      const secretTitle = 'secret'
      const query = gql`
        query {
          AdminService {
            Books(filter: { title: { ne: "${secretTitle}"}}) {
              nodes {
                title
              }
            }
          }
        }
      `
      await GET(`/graphql?query=${query}`)
      expect(_format(_info[0])).toContain(secretTitle)
    })

    test('Log should contain variables and their values', async () => {
      const query = gql`
        query ($filter: [AdminService_Books_filter]) {
          AdminService {
            Books(filter: $filter) {
              nodes {
                title
              }
            }
          }
        }
      `
      const variables = { filter: { ID: { ge: 250 } } }
      await GET(`/graphql?query=${query}&variables=${JSON.stringify(variables)}`)
      expect(_format(_info[0])).toContain(`variables: ${_format(variables)}`)
    })
  })
})
