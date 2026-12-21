describe('graphql - query logging with sanitization in production', () => {
  process.env.NODE_ENV = 'production'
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

    test('Log should not contain literal values', async () => {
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
      expect(_format(_info[0])).not.toContain(secretTitle)
    })

    test('Log should not contain literal values that contain parentheses', async () => {
      const secretTitle = 'secret'
      const query = gql`
        mutation {
          AdminService {
            Books {
              create (input: { title: "() ${secretTitle}" }) {
                title
              }
            }
          }
        }
      `
      await POST('/graphql', { query })
      expect(_format(_info[0])).not.toContain(secretTitle)
    })

    test('Log should not contain literal values that contain unmatched opening parentheses', async () => {
      const secretTitle = 'secret'
      const query = gql`
        mutation {
          AdminService {
            Books {
              create (input: { title: "${secretTitle} (" }) {
                title
              }
            }
          }
        }
      `
      await POST('/graphql', { query })
      expect(_format(_info[0])).not.toContain(secretTitle)
    })

    test('Log should not contain literal values that contain unmatched closing parentheses', async () => {
      const secretTitle = 'secret'
      const query = gql`
        mutation {
          AdminService {
            Books {
              create (input: { title: ") ${secretTitle}" }) {
                title
              }
            }
          }
        }
      `
      await POST('/graphql', { query })
      expect(_format(_info[0])).not.toContain(secretTitle)
    })

    test('Log should contain the query with literal values replaced', async () => {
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
      const log = _format(_info[0])
      // Production logs are JSON, so the quotes of the replaced value are escaped
      expect(log).toMatch(/create\(input: \\"\*\*\*\\"\)/)
      expect(log).not.toContain(secretTitle)
    })

    test('Log should not contain default values of variables', async () => {
      const secretTitle = 'secret'
      const query = gql`
        query ($title: String = "${secretTitle}") {
          AdminService {
            Books(filter: { title: { ne: $title } }) {
              nodes {
                title
              }
            }
          }
        }
      `
      await POST('/graphql', { query })
      const log = _format(_info[0])
      expect(log).toMatch(/\$title: String = \\"\*\*\*\\"/)
      expect(log).not.toContain(secretTitle)
    })

    test('Log should not contain literal values of directive arguments', async () => {
      const secretTitle = 'secret'
      // Unknown directive, so that any string argument is accepted by the parser
      const query = gql`
        {
          AdminService {
            Books {
              nodes {
                title @custom(arg: "${secretTitle}")
              }
            }
          }
        }
      `
      await POST('/graphql', { query })
      const log = _format(_info[0])
      expect(log).toMatch(/@custom\(arg: \\"\*\*\*\\"\)/)
      expect(log).not.toContain(secretTitle)
    })

    test('Log should not contain a query that is not a string', async () => {
      const secretTitle = 'secret'
      const response = await POST('/graphql', { query: { title: secretTitle } })
      expect(response.status).toEqual(400)
      expect(response.data).toEqual({ errors: [{ message: 'Invalid query' }] })
      const log = _format(_info[0])
      expect(log).toContain('POST')
      expect(log).toContain('***')
      expect(log).not.toContain(secretTitle)
    })

    test('Log should not contain any part of a query that cannot be parsed', async () => {
      const secretTitle = 'secret'
      // Unterminated string literal
      const query = gql`
        mutation {
          AdminService {
            Books {
              create (input: { title: "${secretTitle} }) {
                title
              }
            }
          }
        }
      `
      const response = await POST('/graphql', { query })
      expect(response.data.errors[0].message).toMatch(/^Syntax Error/)
      const log = _format(_info[0])
      expect(log).toContain('POST')
      expect(log).toContain('***')
      expect(log).not.toContain(secretTitle)
      expect(log).not.toContain('AdminService')
    })

    test('Log should not contain variable values', async () => {
      const secretTitle = 'secret'
      const query = gql`
        mutation ($input: [AdminService_Books_C]!) {
          AdminService {
            Books {
              create(input: $input) {
                title
              }
            }
          }
        }
      `
      const variables = { input: { title: secretTitle } }
      await POST('/graphql', { query, variables })
      expect(_format(_info[0])).not.toContain(secretTitle)
    })
  })

  describe('GET requests', () => {
    test('Do not log requests with undefined queries', async () => {
      const response = await GET('/graphql')
      expect(response.status).toEqual(400)
      expect(response.data.errors[0]).toEqual({ message: 'Missing query' }) // GraphiQL is disabled in production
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

    test('Log should not contain literal values', async () => {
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
      expect(_format(_info[0])).not.toContain(secretTitle)
    })

    test('Log should not contain literal values that contain parentheses', async () => {
      const secretTitle = 'secret'
      const query = gql`
        mutation {
          AdminService {
            Books {
              create (input: { title: "() ${secretTitle}" }) {
                title
              }
            }
          }
        }
      `
      await GET(`/graphql?query=${query}`)
      expect(_format(_info[0])).not.toContain(secretTitle)
    })

    test('Log should not contain literal values that contain unmatched opening parentheses', async () => {
      const secretTitle = 'secret'
      const query = gql`
        mutation {
          AdminService {
            Books {
              create (input: { title: "${secretTitle} (" }) {
                title
              }
            }
          }
        }
      `
      await GET(`/graphql?query=${query}`)
      expect(_format(_info[0])).not.toContain(secretTitle)
    })

    test('Log should not contain literal values that contain unmatched closing parentheses', async () => {
      const secretTitle = 'secret'
      const query = gql`
        mutation {
          AdminService {
            Books {
              create (input: { title: ") ${secretTitle}" }) {
                title
              }
            }
          }
        }
      `
      await GET(`/graphql?query=${query}`)
      expect(_format(_info[0])).not.toContain(secretTitle)
    })

    test('Log should not contain any part of a query that cannot be parsed', async () => {
      const secretTitle = 'secret'
      // Literal value without a closing brace for the enclosing input object
      const query = gql`
        query {
          AdminService {
            Books(filter: { title: { ne: "${secretTitle}" }) {
              nodes {
                title
              }
            }
          }
        }
      `
      const response = await GET(`/graphql?query=${query}`)
      expect(response.data.errors[0].message).toMatch(/^Syntax Error/)
      const log = _format(_info[0])
      expect(log).toContain('GET')
      expect(log).toContain('***')
      expect(log).not.toContain(secretTitle)
      expect(log).not.toContain('AdminService')
    })

    test('Log should not contain variable values', async () => {
      const secretTitle = 'secret'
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
      const variables = { filter: { title: { ne: secretTitle } } }
      await GET(`/graphql?query=${query}&variables=${JSON.stringify(variables)}`)
      expect(_format(_info[0])).not.toContain(secretTitle)
    })
  })

  describe('Error log', () => {
    // Messages of request errors can quote the request, so only category and position are logged.
    // The response to the client keeps the full message.

    const _expectLoggedWithoutMessage = (category, sentinel) => {
      expect(_error.length).toEqual(1)
      const log = _format(_error[0])
      expect(log).toContain(category)
      expect(log).toContain('locations')
      expect(log).not.toContain('stacktrace')
      expect(log).not.toContain(sentinel)
    }

    test('Syntax error is logged without message', async () => {
      const secretTitle = 'secret'
      const query = `{ AdminService { Books(filter: { title: { ne: "a" "${secretTitle}" } }) { nodes { title } } } }`
      const response = await POST('/graphql', { query })
      expect(response.data.errors[0].message).toEqual(`Syntax Error: Expected Name, found String "${secretTitle}".`)
      _expectLoggedWithoutMessage('Syntax Error', secretTitle)
    })

    test('Syntax error with a line that looks like a stack frame is logged without message', async () => {
      const secretTitle = 'secret'
      // The block string keeps the indented line, which the parser quotes in its message
      const query = `{ AdminService { Books(filter: { title: { ne: "a" """\nx\n at ${secretTitle}""" } }) { nodes { title } } } }`
      const response = await POST('/graphql', { query })
      expect(response.data.errors[0].message).toContain(`\n at ${secretTitle}`)
      _expectLoggedWithoutMessage('Syntax Error', secretTitle)
    })

    test('Validation error is logged without message', async () => {
      const secretTitle = 'secret'
      // Unquoted, so the value is parsed as an enum value instead of a string
      const query = `{ AdminService { Books(filter: { title: { ne: ${secretTitle} } }) { nodes { title } } } }`
      const response = await POST('/graphql', { query })
      expect(response.data.errors[0].message).toEqual(`String cannot represent a non string value: ${secretTitle}`)
      _expectLoggedWithoutMessage('Invalid request', secretTitle)
    })

    test('Validation error of a custom scalar is logged without message', async () => {
      const secretDate = 'secret'
      const query = `{ AdminService { Authors(filter: { dateOfBirth: { eq: "${secretDate}" } }) { nodes { name } } } }`
      const response = await POST('/graphql', { query })
      expect(response.data.errors[0].message).toContain(secretDate)
      _expectLoggedWithoutMessage('Invalid request', secretDate)
    })

    test('Variable error is logged without message', async () => {
      const secretNumber = 1234567
      const query = gql`
        mutation ($input: [AdminService_Books_C]!) {
          AdminService {
            Books {
              create(input: $input) {
                title
              }
            }
          }
        }
      `
      const variables = { input: { title: secretNumber } }
      const response = await POST('/graphql', { query, variables })
      expect(response.data.errors[0].message).toContain(`value: ${secretNumber}`)
      _expectLoggedWithoutMessage('Invalid request', String(secretNumber))
    })

    describe('formatError', () => {
      const {
        GraphQLError,
        GraphQLScalarType,
        GraphQLSchema,
        GraphQLObjectType,
        GraphQLString,
        parse,
        validate
      } = require('graphql')
      const { formatError } = require('../../lib/resolvers/error')

      test('Validation error of a scalar that throws a plain error is logged without message', () => {
        const secret = 'secret'
        const Custom = new GraphQLScalarType({
          name: 'Custom',
          parseValue: value => value,
          parseLiteral: node => {
            throw new Error(`cannot parse ${node.value}`)
          }
        })
        const schema = new GraphQLSchema({
          query: new GraphQLObjectType({
            name: 'Query',
            fields: { f: { type: GraphQLString, args: { a: { type: Custom } } } }
          })
        })
        const [error] = validate(schema, parse(`{ f(a: "${secret}") }`))
        expect(error.message).toContain(secret)
        expect(formatError(error).message).toEqual(error.message)
        _expectLoggedWithoutMessage('Invalid request', secret)
      })

      test('Error raised while resolving a field is logged with message', () => {
        const message = 'visible'
        formatError(new GraphQLError(message, { path: ['AdminService', 'Books'] }))
        expect(_format(_error[0])).toContain(message)
      })
    })
  })
})
